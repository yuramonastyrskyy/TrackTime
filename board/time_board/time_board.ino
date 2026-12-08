// TrackTime time board: shows the lap time TrackTime sends over Bluetooth LE.
//
// Board: "ESP32 Dev Module", Tools > Partition Scheme > "Huge APP (3MB No OTA)". Libraries: "ESP32 HUB75 LED MATRIX PANEL DMA Display"
// (mrcodetastic) + Adafruit GFX. Bluetooth comes with the ESP32 board package.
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
// tenths: "20.9" shows as "0.9", "1:02.3" as "2.3", in bigger, wider-spaced, rounded digits.

#include <ESP32-HUB75-MatrixPanel-I2S-DMA.h>
#include <BLEDevice.h>
#include <BLEServer.h>

// ---- wiring (same as the tests) ----
const int CLK_PIN = 16;  // RX2  (33 if you wired D33)
const int D_PIN   = 17;  // TX2  (32 if you wired D32)

// ---- Bluetooth ids (TrackTime looks for this service) ----
#define BOARD_NAME   "TrackTime Board"
#define SERVICE_UUID "7a1e0001-5c2b-4d8e-9f00-7472616b7469"
#define TEXT_UUID    "7a1e0002-5c2b-4d8e-9f00-7472616b7469"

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
// Rounded digits: corner radius as a multiple of the stroke width
// (0 = square corners, 0.3 slight, 0.5 soft, 1 very round). Ends are always round.
const float ROUND = 0.5;

const char *DEMO_LAPS[] = {"g|23.8", "o|24.6", "p|22.9", "r|25.7", "g|18.4", "o|1:02.3", "p|9.9", "--"};

// Quiet radio: fewer radio bursts = less noise on the panel wires.
// After a lap time arrives the next one can't come for NAP_S seconds (TrackTime
// ignores the line for 14 s by default), so the board asks the phone for a slow
// link (one check-in every ~0.5 s) right after a time, and switches back to the
// normal fast link WAKE_EARLY_S before the window ends, so the next time shows
// without delay. Switching takes a few seconds, hence the early wake.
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

portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
char pending[16] = "--";
volatile bool dirty = true;
volatile bool connected = false;
volatile uint32_t lastTextMs = 0;     // when TrackTime last sent a time
volatile uint32_t linkChangeMs = 0;   // when the link last connected or dropped
bool shownConnected = false;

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

// Each segment is a line between two of six nodes: 0 TL 1 TR 2 ML 3 MR 4 BL 5 BR.
// A digit is drawn as a thick pen along those lines (round ends), and where two
// lines meet at a right angle the corner is a quarter circle of radius ROUND*t.
const uint8_t SEG_NODES[7][2] = {{0, 1}, {1, 3}, {3, 5}, {4, 5}, {2, 4}, {0, 2}, {2, 3}};

struct Line { float x0, y0, x1, y1; };
struct Arc { float cx, cy, nx, ny; int8_t d1x, d1y, d2x, d2y; };

static int sgn(float v) { return v > 0.01f ? 1 : v < -0.01f ? -1 : 0; }

float lineDist(float px, float py, const Line &l) {
  float vx = l.x1 - l.x0, vy = l.y1 - l.y0, len = vx * vx + vy * vy;
  float u = len > 0 ? ((px - l.x0) * vx + (py - l.y0) * vy) / len : 0;
  u = constrain(u, 0.0f, 1.0f);
  return hypotf(px - l.x0 - u * vx, py - l.y0 - u * vy);
}

float arcDist(float px, float py, const Arc &a, float r) {
  float qx = px - a.cx, qy = py - a.cy;
  if (-(qx * a.d1x + qy * a.d1y) >= 0 && -(qx * a.d2x + qy * a.d2y) >= 0) return fabsf(hypotf(qx, qy) - r);
  return min(hypotf(px - a.nx - r * a.d1x, py - a.ny - r * a.d1y),
             hypotf(px - a.nx - r * a.d2x, py - a.ny - r * a.d2y));
}

void drawDigit(int x, uint8_t bits, int w, int t) {
  const float h = t / 2.0f, L = x + h, R = x + w - h, T = TOP + h, B = TOP + H - h, M = TOP + H / 2.0f;
  const float NX[6] = {L, R, L, R, L, R}, NY[6] = {T, T, M, M, B, B};
  const float r = max(0.0f, min(ROUND * t, min((R - L) / 2, M - T)));
  Line lines[7]; int nl = 0;
  Arc arcs[12]; int na = 0;
  for (int s = 0; s < 7; s++) {
    if (!(bits & (1 << s))) continue;
    int ends[2] = {SEG_NODES[s][0], SEG_NODES[s][1]};
    float px[2] = {NX[ends[0]], NX[ends[1]]}, py[2] = {NY[ends[0]], NY[ends[1]]};
    int dx = sgn(px[1] - px[0]), dy = sgn(py[1] - py[0]);
    for (int e = 0; e < 2; e++) {
      int node = ends[e], ox = e ? -dx : dx, oy = e ? -dy : dy;   // direction into the segment
      bool straight = false, corner = false;
      for (int o = 0; o < 7; o++) {
        if (o == s || !(bits & (1 << o))) continue;
        int a = SEG_NODES[o][0], b = SEG_NODES[o][1];
        if (a != node && b != node) continue;
        int far = a == node ? b : a;
        int qx = sgn(NX[far] - NX[node]), qy = sgn(NY[far] - NY[node]);
        if (qx == -ox && qy == -oy) straight = true;
        else if (qx * ox + qy * oy == 0) corner = true;
      }
      if (corner && !straight) { px[e] += ox * r; py[e] += oy * r; }   // make room for the arc
    }
    lines[nl++] = {px[0], py[0], px[1], py[1]};
  }
  for (int n = 0; n < 6 && r > 0; n++) {
    int dirs[3][2]; int nd = 0;
    for (int s = 0; s < 7 && nd < 3; s++) {
      if (!(bits & (1 << s))) continue;
      int a = SEG_NODES[s][0], b = SEG_NODES[s][1];
      if (a != n && b != n) continue;
      int far = a == n ? b : a;
      dirs[nd][0] = sgn(NX[far] - NX[n]); dirs[nd][1] = sgn(NY[far] - NY[n]); nd++;
    }
    for (int i = 0; i < nd; i++)
      for (int k = i + 1; k < nd; k++) {
        if (dirs[i][0] * dirs[k][0] + dirs[i][1] * dirs[k][1] != 0 || na >= 12) continue;
        arcs[na++] = {NX[n] + r * (dirs[i][0] + dirs[k][0]), NY[n] + r * (dirs[i][1] + dirs[k][1]), NX[n], NY[n],
                      (int8_t)dirs[i][0], (int8_t)dirs[i][1], (int8_t)dirs[k][0], (int8_t)dirs[k][1]};
      }
  }
  for (int j = TOP; j < TOP + H; j++)
    for (int i = x; i < x + w; i++) {
      float cx = i + 0.5f, cy = j + 0.5f, d = 1e9;
      for (int l = 0; l < nl; l++) d = min(d, lineDist(cx, cy, lines[l]));
      for (int a = 0; a < na; a++) d = min(d, arcDist(cx, cy, arcs[a], r));
      if (d <= h) panel->drawPixel(i, j, digitColor);
    }
}

// Round dot of t x t pixels.
void drawDot(int x, int y, int t) {
  float c = t / 2.0f;
  for (int j = 0; j < t; j++)
    for (int i = 0; i < t; i++)
      if (hypotf(i + 0.5f - c, j + 0.5f - c) <= c + 0.3f) panel->drawPixel(x + i, y + j, digitColor);
}

// "23.8" -> "3.8", "1:02.3" -> "2.3", "9.9" -> "9.9"; anything else ("--") as is.
const char *shortTime(char *buf) {
  char *dot = strchr(buf, '.');
  if (!dot || dot == buf || dot[-1] < '0' || dot[-1] > '9') return buf;
  return dot - 1;
}

const int BAR_W = 3;   // riding-line bar on the right edge

void drawTime(const char *msg) {
  panel->fillScreen(0);
  digitColor = colorFor(0);
  if (msg[0] && msg[1] == '|') { digitColor = colorFor(msg[0]); msg += 2; }
  // Optional riding line after a second '|': r (below red), b (below blue), y (above blue).
  char buf[16];
  strncpy(buf, msg, sizeof(buf) - 1); buf[sizeof(buf) - 1] = 0;
  char line = 0;
  char *bar = strchr(buf, '|');
  if (bar) { line = bar[1]; *bar = 0; }
  const char *s = buf;
  if (SHORT_TIME) s = shortTime(buf);
  const int AREA = line ? 64 - BAR_W - 2 : 64;
  if (line) panel->fillRect(64 - BAR_W, 0, BAR_W, 32, colorFor(line));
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
  int x = (AREA - total) / 2;
  for (const char *p = s; *p; p++) {
    char ch = *p;
    int cw = charWidth(ch, w, t);
    if (!cw) continue;
    if (ch >= '0' && ch <= '9') drawDigit(x, SEG[ch - '0'], w, t);
    else if (ch == '-') drawDigit(x, 0x40, w, t);
    else if (ch == '.') drawDot(x, TOP + H - t, t);
    else if (ch == ':') { drawDot(x, TOP + 8, t); drawDot(x, TOP + H - 8 - t, t); }
    x += cw + GAP;
  }
  // Bluetooth dot, bottom corner (left when a line bar is on the right): blue when connected.
  if (connected) panel->drawPixel(line ? 0 : 63, 31, panel->color565(0, 0, 255));
}

// ---------- Bluetooth ----------
esp_bd_addr_t peer;
BLEServer *bleServer = nullptr;
volatile bool napWanted = false;   // a lap time just arrived
bool napping = false;              // slow link requested

// Connection interval in units of 1.25 ms, link timeout in units of 10 ms.
void slowLink() { bleServer->updateConnParams(peer, 400, 480, 0, 600); }   // 0.5-0.6 s
void fastLink() { bleServer->updateConnParams(peer, 12, 24, 0, 400); }     // 15-30 ms

void napStep() {
  if (!QUIET_RADIO || !connected || !bleServer) return;
  if (napWanted) {
    napWanted = false;
    if (!napping) { napping = true; slowLink(); }
  }
  if (napping && millis() - lastTextMs > (NAP_S - WAKE_EARLY_S) * 1000) {
    napping = false; fastLink();
  }
}

class ServerCb : public BLEServerCallbacks {
  void onConnect(BLEServer *s, esp_ble_gatts_cb_param_t *param) override {
    memcpy(peer, param->connect.remote_bda, sizeof(esp_bd_addr_t));
    bleServer = s; napping = false; napWanted = false;
    connected = true; dirty = true; linkChangeMs = millis();
  }
  void onDisconnect(BLEServer *s) override {
    connected = false; dirty = true; linkChangeMs = millis();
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
    if (strpbrk(pending, "0123456789")) napWanted = true;   // a real lap time, not "--"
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
  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new ServerCb());
  BLEService *svc = server->createService(SERVICE_UUID);
  BLECharacteristic *text = svc->createCharacteristic(
      TEXT_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  text->setCallbacks(new TextCb());
  svc->start();
  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(SERVICE_UUID);
  adv->setScanResponse(true);
  if (QUIET_RADIO) { adv->setMinInterval(1600); adv->setMaxInterval(1760); }   // 1-1.1 s (units of 0.625 ms)
  BLEDevice::startAdvertising();
  Serial.println("Advertising as " BOARD_NAME);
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
    Serial.printf("show '%s'%s\n", s, connected ? " (connected)" : "");
  }
  delay(10);
}
