// TrackTime time board: shows the lap time TrackTime sends over Bluetooth LE.
//
// Board: "ESP32 Dev Module", Tools > Partition Scheme > "Minimal SPIFFS (1.9MB APP with OTA)"
// (two app slots, so TrackTime can send a new version over Bluetooth; the old
// "Huge APP" scheme has only one and can't be updated that way). Libraries:
// "ESP32 HUB75 LED MATRIX PANEL DMA Display" (mrcodetastic) + Adafruit GFX.
// Bluetooth comes with the ESP32 board package.
//
// Updates over Bluetooth: TrackTime (Settings > Time board > Update board)
// sends the firmware built from main by GitHub Actions (.github/workflows/
// board.yml) to the update characteristic (UPDATE_UUID, protocol in js/boardFw.js).
// The board writes it to the spare slot and only switches to it once the whole
// file arrived and checks out; anything else leaves this version running.
// Bump FW_VERSION with every change: TrackTime offers the update when the
// board's number is lower than the one built from main.
//
// TrackTime (Settings > Time board > Connect) writes plain text to one
// characteristic: the time to show, e.g. "23.8", "1:02.3" or "--".
// A message starting with "!B" sets the brightness instead, e.g. "!B80" (0-255),
// optionally with the lap ignore time in seconds: "!B80N14" (see NAP_S).
// Optional colour in front, letter + '|': "g|23.8" green (on target),
// "o|24.6" orange (slow), "r|25.4" red (too slow), "p|22.9" purple (fast),
// "w|..." white, "a|" or no prefix: amber. Optional riding line at the end:
// "g|23.8|b" adds a bar on the right edge: r red, b blue, y yellow.
// SHORT_TIME (on by default) shows only the last digit of the seconds and the
// tenths: "20.9" shows as "0.9", "1:02.3" as "2.3", in bigger, wider-spaced digits.
// Waiting screen: NAP_S seconds after a lap time (when the next lap can come)
// the time gives way to a waiting screen (WAIT_STYLE), so the next time lands
// on a fresh screen instead of replacing the old one.

#include <ESP32-HUB75-MatrixPanel-I2S-DMA.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLE2902.h>
#include <Update.h>

// Firmware version: bump with every change (TrackTime compares it).
#define FW_VERSION 5

// ---- wiring (same as the tests) ----
const int CLK_PIN = 16;  // RX2  (33 if you wired D33)
const int D_PIN   = 17;  // TX2  (32 if you wired D32)

// ---- Bluetooth ids (TrackTime looks for this service) ----
#define BOARD_NAME   "TrackTime Board"
#define SERVICE_UUID "7a1e0001-5c2b-4d8e-9f00-7472616b7469"
#define TEXT_UUID    "7a1e0002-5c2b-4d8e-9f00-7472616b7469"
#define UPDATE_UUID  "7a1e0003-5c2b-4d8e-9f00-7472616b7469"   // read: "fw 2 mtu 517"; firmware update

// Idle screen: while TrackTime isn't connected (after a 5 s grace for short
// drop-outs), a "TT" box floats around and changes colour at each bounce.
const bool IDLE_BOUNCE = true;
// Demo: instead of the idle screen, cycle sample lap times in every colour.
const bool DEMO = false;
// Wiring check: a still pattern of 1-pixel lines and dots. If the lines smear
// sideways or dots go missing here too, the cause is the wires/clock, not the
// drawing code. Set true, upload, look, set back to false.
const bool LINE_TEST = false;

// Short time: show only the last digit of the seconds + tenths ("20.9" -> "0.9").
// Laps run 16-27 s, so the riders know the tens. false = the whole time.
const bool SHORT_TIME = true;

// Waiting screen after the lap ignore time (NAP_S) has passed since a time:
// 0 off (old time stays), 1 three dots lighting up in turn, 2 the old time
// dimmed, 3 a short bar sliding left and right, 4 blank.
const int WAIT_STYLE = 1;

const char *DEMO_LAPS[] = {"g|23.8", "o|24.6", "p|22.9", "r|25.7", "g|18.4", "o|1:02.3", "p|9.9", "--"};

// Quiet radio: fewer radio bursts = less noise on the panel wires.
// After a lap time arrives the next one can't come for NAP_S seconds (TrackTime
// ignores the line for 14 s by default), so the board asks the phone for a slow
// link (one check-in every ~0.25-0.3 s) right after a time, and switches back
// to the normal fast link half way through the window (or WAKE_EARLY_S before
// its end, if that is sooner): 7 s after the time at 14 s. Switching takes a
// second or two, so the link is fast well before the next time can come. If the
// link is still slow after that, the board keeps asking every second (gapEvent
// tracks the interval the phone actually set; the Serial Monitor prints it).
// With each lap time the board tells TrackTime the interval the link had when
// the time arrived ("link 15", or "link 300 nap"), so its log shows whether the
// nap held a time back.
// While waiting for TrackTime: "find me" once a second.
// Set QUIET_RADIO false to go back to the fast default schedule.
const bool QUIET_RADIO = true;
uint32_t NAP_S = 14;              // TrackTime's ignore time; TrackTime sends its own ("!B60N14")
const uint32_t WAKE_EARLY_S = 5;

const uint8_t DEFAULT_BRIGHTNESS = 60;   // keeps the panel well under 2 A

MatrixPanel_I2S_DMA *panel = nullptr;
uint16_t digitColor;

uint16_t colorFor(char c) {
  switch (c) {
    case 'g': return panel->color565(0, 255, 0);      // on target
    case 'o': return panel->color565(255, 90, 0);     // slow
    case 'r': return panel->color565(255, 0, 0);      // too slow
    case 'p': return panel->color565(150, 0, 255);    // fast
    case 'w': return panel->color565(255, 255, 255);
    case 'b': return panel->color565(0, 60, 255);     // blue line
    case 'y': return panel->color565(255, 200, 0);    // yellow line
    default:  return panel->color565(255, 150, 0);    // amber
  }
}

uint16_t dim565(uint16_t c, int pct) {
  int r = ((c >> 11) & 31) * pct / 100, g = ((c >> 5) & 63) * pct / 100, b = (c & 31) * pct / 100;
  return (r << 11) | (g << 5) | b;
}

portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
char pending[16] = "--";
volatile bool dirty = true;
volatile bool connected = false;
volatile uint32_t lastTextMs = 0;     // when TrackTime last sent a time
char shown[16] = "";                  // what drawTime last showed
bool shownIsTime = false;             // ...and it was a lap time, not "--"
bool waiting = false;                 // waiting screen is up
volatile uint32_t linkChangeMs = 0;   // when the link last connected or dropped
bool shownConnected = false;
// Firmware update state (see "firmware update over Bluetooth").
BLECharacteristic *updChar = nullptr;
volatile bool otaActive = false;
volatile uint32_t otaSize = 0, otaGot = 0;
volatile uint32_t restartAt = 0;
uint32_t otaShownPct = 999;
volatile bool otaAsked = false;   // asked for a missing piece, waiting for it

// ---------- big 7-segment style digits ----------
// Segment bits: a=top b=top-right c=bottom-right d=bottom e=bottom-left f=top-left g=middle
const uint8_t SEG[10] = {0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F};
const int TOP = 1, H = 30;

int charWidth(char ch, int w, int t) {
  if (ch >= '0' && ch <= '9') return w;
  if (ch == '-') return w;
  if (ch == '.' || ch == ':') return t;
  return 0;
}

void drawDigit(int x, uint8_t bits, int w, int t) {
  int h2 = H / 2, y = TOP;
  if (bits & 0x01) panel->fillRect(x, y, w, t, digitColor);                       // a
  if (bits & 0x02) panel->fillRect(x + w - t, y, t, h2 + t / 2, digitColor);        // b
  if (bits & 0x04) panel->fillRect(x + w - t, y + h2 - t / 2, t, H - h2 + t / 2, digitColor); // c
  if (bits & 0x08) panel->fillRect(x, y + H - t, w, t, digitColor);               // d
  if (bits & 0x10) panel->fillRect(x, y + h2 - t / 2, t, H - h2 + t / 2, digitColor);         // e
  if (bits & 0x20) panel->fillRect(x, y, t, h2 + t / 2, digitColor);              // f
  if (bits & 0x40) panel->fillRect(x, y + h2 - t / 2, w, t, digitColor);          // g
}

// "23.8" -> "3.8", "1:02.3" -> "2.3", "9.9" -> "9.9"; anything else ("--") as is.
const char *shortTime(char *buf) {
  char *dot = strchr(buf, '.');
  if (!dot || dot == buf || dot[-1] < '0' || dot[-1] > '9') return buf;
  return dot - 1;
}

int dimPct = 100;      // drawTime brightness, % (the dimmed waiting screen)
const int BAR_W = 3;   // riding-line bar on the right edge
const int LEFT_MARGIN = 4; // empty columns on the left: a stretched (Bluetooth glitch) first digit stays readable

void drawTime(const char *msg) {
  panel->fillScreen(0);
  digitColor = colorFor(0);
  if (msg[0] && msg[1] == '|') { digitColor = colorFor(msg[0]); msg += 2; }
  digitColor = dim565(digitColor, dimPct);
  // Optional riding line after a second '|': r (below red), b (below blue), y (above blue).
  char buf[16];
  strncpy(buf, msg, sizeof(buf) - 1); buf[sizeof(buf) - 1] = 0;
  char line = 0;
  char *bar = strchr(buf, '|');
  if (bar) { line = bar[1]; *bar = 0; }
  const char *s = buf;
  if (SHORT_TIME) s = shortTime(buf);
  const int AREA = 64 - LEFT_MARGIN - (line ? BAR_W + 2 : 0);
  if (line) panel->fillRect(64 - BAR_W, 0, BAR_W, 32, dim565(colorFor(line), dimPct));
  // Pick the widest digits that fit (22 px max). Short texts ("0.9", "--")
  // get wide gaps so the digits read apart from far away.
  int n = 0;
  for (const char *p = s; *p; p++) if (charWidth(*p, 1, 1)) n++;
  const int GAP = n <= 3 ? 5 : 2;
  int w = 22, t = 5, total = 0;
  for (; w >= 6; w--) {
    t = w >= 18 ? 5 : w >= 13 ? 4 : 3;
    total = 0;
    for (const char *p = s; *p; p++) total += charWidth(*p, w, t);
    if (n > 1) total += (n - 1) * GAP;
    if (total <= AREA) break;
  }
  int x = LEFT_MARGIN + (AREA - total) / 2;
  for (const char *p = s; *p; p++) {
    char ch = *p;
    int cw = charWidth(ch, w, t);
    if (!cw) continue;
    if (ch >= '0' && ch <= '9') drawDigit(x, SEG[ch - '0'], w, t);
    else if (ch == '-') drawDigit(x, 0x40, w, t);
    else if (ch == '.') panel->fillRect(x, TOP + H - t, t, t, digitColor);
    else if (ch == ':') { panel->fillRect(x, TOP + 8, t, t, digitColor); panel->fillRect(x, TOP + H - 8 - t, t, t, digitColor); }
    x += cw + GAP;
  }
  // Bluetooth dot, bottom corner (left when a line bar is on the right): blue when connected.
  if (connected) panel->drawPixel(line ? 0 : 63, 31, panel->color565(0, 0, 255));
}

// ---------- waiting screen ----------
void drawWait(uint32_t step) {
  uint16_t amber = colorFor(0);
  if (WAIT_STYLE == 2) {           // the old time, dimmed (drawn once)
    if (step == 0) { dimPct = 18; drawTime(shown); dimPct = 100; }
    return;
  }
  panel->fillScreen(0);
  if (WAIT_STYLE == 1) {           // three dots, one bright at a time
    const int D = 5, G = 7, y = 14, x0 = (64 - 3 * D - 2 * G) / 2;
    for (int i = 0; i < 3; i++)
      panel->fillRect(x0 + i * (D + G), y, D, D, i == (int)(step % 3) ? amber : dim565(amber, 20));
  } else if (WAIT_STYLE == 3) {    // short bar sliding back and forth
    const int W = 10, span = 64 - W;
    int k = step % (2 * span), x = k < span ? k : 2 * span - k;
    panel->fillRect(x, 15, W, 3, amber);
  }
  if (connected) panel->drawPixel(63, 31, panel->color565(0, 0, 255));
}

// ---------- Bluetooth ----------
esp_bd_addr_t peer;
BLEServer *bleServer = nullptr;
volatile bool napWanted = false;   // a lap time just arrived
bool napping = false;              // slow link requested
volatile uint16_t linkMs = 0;      // the link's interval now (ms), 0 = not reported yet
volatile bool linkChanged = false;
uint32_t fastAskMs = 0;            // when the fast link was last asked for

// Connection interval in units of 1.25 ms, link timeout in units of 10 ms.
void slowLink() { bleServer->updateConnParams(peer, 200, 240, 0, 600); }   // 0.25-0.3 s
void fastLink() { bleServer->updateConnParams(peer, 12, 24, 0, 400); fastAskMs = millis(); }   // 15-30 ms

// The phone reports every change of the link's interval here.
void gapEvent(esp_gap_ble_cb_event_t event, esp_ble_gap_cb_param_t *param) {
  if (event == ESP_GAP_BLE_UPDATE_CONN_PARAMS_EVT && param->update_conn_params.status == ESP_BT_STATUS_SUCCESS) {
    linkMs = param->update_conn_params.conn_int * 5 / 4;
    linkChanged = true;
  }
}

// How long the slow link lasts after a time: half the window, or until
// WAKE_EARLY_S before its end if that is sooner.
uint32_t napMs() {
  uint32_t half = NAP_S * 500, early = NAP_S > WAKE_EARLY_S ? (NAP_S - WAKE_EARLY_S) * 1000 : 0;
  return half < early ? half : early;
}

volatile bool sayLink = false;     // tell TrackTime the link's interval (a lap time just arrived)
uint16_t linkAtText = 0;
bool napAtText = false;

void napStep() {
  if (sayLink && !otaActive && updChar && connected) {
    sayLink = false;
    updChar->setValue((String("link ") + linkAtText + (napAtText ? " nap" : "")).c_str());
    updChar->notify();
  }
  if (linkChanged) { linkChanged = false; Serial.printf("link interval %u ms%s\n", linkMs, napping ? " (napping)" : ""); }
  if (!QUIET_RADIO || !connected || !bleServer || otaActive) return;
  if (napWanted) {
    napWanted = false;
    if (!napping) { napping = true; slowLink(); }
  }
  if (napping && millis() - lastTextMs > napMs()) {
    napping = false; fastLink();
  }
  // Awake but the link is still slow (the phone ignored or lost the request):
  // ask again, so the next lap time is not held back by up to half a second.
  if (!napping && linkMs > 50 && millis() - fastAskMs > 1000) {
    Serial.printf("link still %u ms: asking for the fast link again\n", linkMs);
    fastLink();
  }
}

// ---------- firmware update over Bluetooth ----------
// TrackTime writes packets to UPDATE_UUID (byte 0 says what it is, numbers are
// little-endian): 'B' + size (4 bytes) starts, 'D' + offset (4) + bytes is a
// piece of the file, 'E' ends (check + restart), 'A' aborts. The board answers
// by notification: "ok", "need <offset>" when a piece went missing (TrackTime
// goes back there), "done", or "err <why>".

void otaSay(const String &msg) {
  if (!updChar) return;
  updChar->setValue(msg.c_str());
  updChar->notify();
  Serial.println("update: " + msg);
}

void otaStop(const char *why) {
  if (!otaActive) return;
  Update.abort();
  otaActive = false; dirty = true; otaShownPct = 999;
  Serial.printf("update stopped: %s\n", why);
}

uint32_t le32(const uint8_t *p) { return p[0] | (p[1] << 8) | (p[2] << 16) | ((uint32_t)p[3] << 24); }

void drawUpdate() {
  uint32_t pct = otaSize ? (uint64_t)otaGot * 100 / otaSize : 0;
  if (pct == otaShownPct) return;
  otaShownPct = pct;
  uint16_t c = colorFor('b');
  panel->fillScreen(0);
  panel->setTextSize(1);
  panel->setTextColor(colorFor(0));
  panel->setCursor(14, 6);
  panel->print("UPDATE");
  panel->drawRect(4, 18, 56, 8, c);
  panel->fillRect(6, 20, 52 * pct / 100, 4, c);
}

class UpdateCb : public BLECharacteristicCallbacks {
  void onRead(BLECharacteristic *c) override {
    uint16_t mtu = bleServer ? bleServer->getPeerMTU(bleServer->getConnId()) : 23;
    c->setValue((String("fw ") + FW_VERSION + " mtu " + mtu).c_str());
  }
  void onWrite(BLECharacteristic *c) override {
    const uint8_t *d = c->getData();
    size_t n = c->getLength();
    if (!n) return;
    switch (d[0]) {
      case 'B': {
        if (n < 5) { otaSay("err bad start"); return; }
        otaStop("restarted");
        otaSize = le32(d + 1); otaGot = 0; otaAsked = false;
        if (!Update.begin(otaSize, U_FLASH)) {
          // No spare app slot: still on the "Huge APP" partition scheme.
          otaSay(String("err ") + (Update.getError() == UPDATE_ERROR_SIZE ? "nospace " : "begin ") + Update.errorString());
          return;
        }
        otaActive = true; otaShownPct = 999;
        if (bleServer) { napping = false; fastLink(); }
        otaSay("ok");
        return;
      }
      case 'D': {
        if (!otaActive || n < 6) return;
        uint32_t off = le32(d + 1);
        if (off != otaGot) {           // a piece went missing: ask once for it again
          if (off > otaGot && !otaAsked) { otaAsked = true; otaSay(String("need ") + otaGot); }
          return;
        }
        otaAsked = false;
        size_t len = n - 5;
        if (Update.write((uint8_t *)d + 5, len) != len) {
          otaSay(String("err write ") + Update.errorString());
          otaStop("write failed");
          return;
        }
        otaGot += len;
        return;
      }
      case 'E': {
        if (!otaActive) { otaSay("err not started"); return; }
        if (otaGot != otaSize) { otaSay(String("need ") + otaGot); return; }
        otaActive = false;
        if (!Update.end(true)) { otaSay(String("err check ") + Update.errorString()); dirty = true; return; }
        otaSay("done");
        restartAt = millis() + 800;    // let the notification go out first
        return;
      }
      case 'A':
        otaStop("cancelled");
        otaSay("ok");
        return;
    }
  }
};

class ServerCb : public BLEServerCallbacks {
  void onConnect(BLEServer *s, esp_ble_gatts_cb_param_t *param) override {
    memcpy(peer, param->connect.remote_bda, sizeof(esp_bd_addr_t));
    bleServer = s; napping = false; napWanted = false; linkMs = 0;
    connected = true; dirty = true; linkChangeMs = millis();
  }
  void onDisconnect(BLEServer *s) override {
    connected = false; dirty = true; linkChangeMs = millis();
    otaStop("link lost");
    delay(200);
    BLEDevice::startAdvertising();   // let TrackTime reconnect
  }
};

class TextCb : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {
    String v = String(c->getValue().c_str());
    v.trim();
    if (v.startsWith("!B")) {
      int b = constrain(v.substring(2).toInt(), 0, 255);
      panel->setBrightness8(b);
      int n = v.indexOf('N');
      if (n > 0) NAP_S = constrain(v.substring(n + 1).toInt(), 3, 60);
      return;
    }
    portENTER_CRITICAL(&mux);
    strncpy(pending, v.c_str(), sizeof(pending) - 1);
    pending[sizeof(pending) - 1] = 0;
    dirty = true;
    lastTextMs = millis();
    if (strpbrk(pending, "0123456789")) {   // a real lap time, not "--"
      napWanted = true;
      linkAtText = linkMs; napAtText = napping; sayLink = true;
    }
    portEXIT_CRITICAL(&mux);
  }
};

void setup() {
  Serial.begin(115200);
  HUB75_I2S_CFG::i2s_pins pins = {25, 26, 27, 14, 12, 13,   // R1 G1 B1 R2 G2 B2
                                  23, 19, 5, D_PIN, -1,      // A B C D E
                                  4, 15, CLK_PIN};           // LAT OE CLK
  HUB75_I2S_CFG cfg(64, 32, 1, pins);
  cfg.clkphase = false;
  // Jumper wires pick up noise: a slower clock and longer latch blanking stop
  // stray/flickering pixels.
  cfg.i2sspeed = HUB75_I2S_CFG::HZ_8M;
  cfg.latch_blanking = 4;
  cfg.driver = HUB75_I2S_CFG::FM6124;   // the panel's driver chips (labelled on the back)
  panel = new MatrixPanel_I2S_DMA(cfg);
  panel->begin();
  panel->setBrightness8(DEFAULT_BRIGHTNESS);

  BLEDevice::init(BOARD_NAME);
  BLEDevice::setCustomGapHandler(gapEvent);
  BLEDevice::setMTU(517);   // big pieces make updates quick
  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new ServerCb());
  BLEService *svc = server->createService(SERVICE_UUID);
  BLECharacteristic *text = svc->createCharacteristic(
      TEXT_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  text->setCallbacks(new TextCb());
  updChar = svc->createCharacteristic(UPDATE_UUID,
      BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_WRITE |
      BLECharacteristic::PROPERTY_WRITE_NR | BLECharacteristic::PROPERTY_NOTIFY);
  updChar->addDescriptor(new BLE2902());
  updChar->setCallbacks(new UpdateCb());
  svc->start();
  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(SERVICE_UUID);
  adv->setScanResponse(true);
  if (QUIET_RADIO) { adv->setMinInterval(1600); adv->setMaxInterval(1760); }   // 1-1.1 s (units of 0.625 ms)
  BLEDevice::startAdvertising();
  Serial.printf("Advertising as " BOARD_NAME ", firmware %d\n", FW_VERSION);
  makeBoxArt();
  if (LINE_TEST) drawLineTest();
}

// ---------- idle bounce ----------
// The box is drawn once into a small off-screen bitmap; every step the whole
// panel is rewritten pixel by pixel from it. No partial erase and none of the
// library's fast line/rect paths, so nothing can be left behind or stretched.
const int BOX_W = 19, BOX_H = 11;
GFXcanvas1 boxArt(BOX_W, BOX_H);
float bx = 5, by = 4, bdx = 0.6, bdy = 0.4;
int bcol = 0;
bool idling = false;

uint16_t bounceColor() {
  const char order[] = "gopwr";
  return colorFor(order[bcol % 5]);
}

void makeBoxArt() {
  boxArt.fillScreen(0);
  boxArt.drawRoundRect(0, 0, BOX_W, BOX_H, 3, 1);
  boxArt.setTextSize(1);
  boxArt.setTextColor(1);
  boxArt.setCursor(4, 2);
  boxArt.print("TT");
}

void drawIdleFrame() {
  int x0 = (int)bx, y0 = (int)by;
  uint16_t c = bounceColor();
  for (int y = 0; y < 32; y++)
    for (int x = 0; x < 64; x++) {
      int u = x - x0, v = y - y0;
      bool on = u >= 0 && u < BOX_W && v >= 0 && v < BOX_H && boxArt.getPixel(u, v);
      panel->drawPixel(x, y, on ? c : 0);
    }
}

void idleStep() {
  int ox = (int)bx, oy = (int)by;
  bx += bdx; by += bdy;
  bool hit = false;
  if (bx <= 0 || bx >= 64 - BOX_W) { bdx = -bdx; bx = constrain(bx, 0.0f, (float)(64 - BOX_W)); hit = true; }
  if (by <= 0 || by >= 32 - BOX_H) { bdy = -bdy; by = constrain(by, 0.0f, (float)(32 - BOX_H)); hit = true; }
  if (hit) bcol++;
  if ((int)bx == ox && (int)by == oy && !hit) return;   // nothing moved on screen
  drawIdleFrame();
}

void drawLineTest() {
  uint16_t c = colorFor('p');
  for (int y = 0; y < 32; y++)
    for (int x = 0; x < 64; x++) {
      bool on = (y == 0 || y == 31 || x == 0 || x == 63)       // frame on the edges
             || (y == 10 && x >= 20 && x < 40)                 // short line mid-panel
             || (x == 30 && y >= 14 && y < 26)                 // short upright
             || (y == 20 && x % 4 == 2);                       // lone dots
      panel->drawPixel(x, y, on ? c : 0);
    }
}

void loop() {
  if (restartAt && (int32_t)(millis() - restartAt) >= 0) ESP.restart();
  if (otaActive || restartAt) { drawUpdate(); delay(20); return; }
  napStep();
  bool wantIdle = IDLE_BOUNCE && !DEMO && !connected &&
                  (linkChangeMs == 0 || millis() - linkChangeMs > 5000);
  if (LINE_TEST) { delay(50); return; }
  if (wantIdle) {
    static uint32_t lastStep = 0;
    if (!idling) { idling = true; drawIdleFrame(); }
    if (millis() - lastStep >= 30) { lastStep = millis(); idleStep(); }
    delay(5);
    return;
  }
  if (idling) { idling = false; dirty = true; }
  static uint32_t lastDemo = 0;
  static int demoIx = 0;
  if (DEMO && !connected && millis() - lastDemo > 2000) {
    lastDemo = millis();
    portENTER_CRITICAL(&mux);
    strncpy(pending, DEMO_LAPS[demoIx], sizeof(pending) - 1);
    dirty = true;
    portEXIT_CRITICAL(&mux);
    demoIx = (demoIx + 1) % (sizeof(DEMO_LAPS) / sizeof(DEMO_LAPS[0]));
  }
  if (dirty) {
    char s[16];
    portENTER_CRITICAL(&mux);
    memcpy(s, pending, sizeof(s));
    dirty = false;
    portEXIT_CRITICAL(&mux);
    drawTime(s);
    memcpy(shown, s, sizeof(shown));
    shownIsTime = strpbrk(s, "0123456789") != nullptr;
    waiting = false;
    Serial.printf("show '%s'%s\n", s, connected ? " (connected)" : "");
  }
  // Waiting screen once the next lap can come (NAP_S after the last time).
  static uint32_t waitStart = 0, waitStep = 0;
  if (WAIT_STYLE && connected && shownIsTime && !waiting && millis() - lastTextMs > NAP_S * 1000) {
    waiting = true; waitStart = millis(); waitStep = 0;
    drawWait(0);
  } else if (waiting) {
    uint32_t step = (millis() - waitStart) / (WAIT_STYLE == 3 ? 40 : 400);
    if (step != waitStep) { waitStep = step; drawWait(step); }
  }
  delay(10);
}
