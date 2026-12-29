# TrackTime

Automatic lap timing for the velodrome, with spoken lap times.

A phone on a tripod films the finish line. The app spots the first wheel crossing the line, speaks the lap time ("17.4") through a Bluetooth speaker, and ignores the line for 14 seconds afterwards, so the team behind is not counted. Riders in the neutral zone (the blue apron below the track) are ignored.

It runs in the phone's browser on iPhone and Android, works offline after the first visit, and can be added to the home screen. It can also be opened as a Telegram mini app.

## Using it at the track

1. Put the phone on a tripod at the edge of the track, lined up with the finish line, so the white line runs down the middle of the picture. A low spot on the infield works well.
2. Open the app and tap **Turn on camera**.
3. Drag the two markers onto the black centre line: **Top of track** where the line meets the top of the track, and **Inner edge** where the track ends and the neutral zone starts. The markers are remembered.
4. Connect the Bluetooth speaker and tap **Settings → Test voice**.
5. With the line clear, tap **Start timing**. The status goes from "Keep the line clear" to "Waiting for first rider". The first crossing starts the clock, and every later crossing (after the 14-second window) is announced as a lap.

Tips:
- Keep the phone plugged into a power bank. The app keeps the screen on while timing.
- **Settings → Rest between laps** (on by default): after each lap the app stops analysing the line until 1.5 s before the ignore time ends, which saves most of the detection work and keeps the phone cooler. The camera and any recording keep running, so nothing has to restart. Turn it off if you want every crossing in the log, including the team behind.
- **Ride settings → Second team** (Group ride, off by default): times the team riding 1.5–8 s behind the first one. The app measures the gap by itself and calls the second team's own lap time as it crosses, with the correction when it is off the workout's target.
- A lap shorter than the ignore time (14 s by default, **Settings → Ignore the line after each lap**) can't be counted, because that crossing falls inside the window.
- If a lap was wrong (for example someone stepped onto the line), tap **Undo** (left of the lap times) twice: the first tap shows which lap it will remove.
- **Stop**, **Undo**, **Clear laps**, closing a plan and deleting a session or recording all take two taps within 3 seconds, so a brush with a glove does nothing.
- After **Stop**, a summary shows the best and average lap (long rest laps left out) and a bar per lap.
- **Settings → Display → High contrast**: black background and filled lap colours, for a bright hall. It also turns on by itself when the phone asks for more contrast.
- **Settings → Display → Language**: English or Ukrainian (Українська). Automatic follows the Telegram language inside Telegram, otherwise the phone's. In Ukrainian the phone voice calls laps as «23 і 7»; the coach voice is Ukrainian either way, and the time board stays in English.
- **⋯** (top right of the camera screen) has Settings, **Copy lap times** (ready to paste into a chat), Move the line markers, Reset markers, Clear laps and Close camera.
- **After Stop** the picture dims and the rings hide; the sheet shows the ride with **Ride again** (same workout, same line), **Review laps** (opens it in Sessions), **Send to Pacemaker** and **Close camera**.
- **Running a workout:** the real target is the big number (the coach's "4.0" stays small, in quotes), with **Pause** and **Finish** as the two big buttons and Skip block / Mute under them. **Fix last** at the end of the lap row changes the last lap's time or removes it.
- If you hear nothing inside Telegram, set **Voice** to **Recorded clips**.

## Record + log (for testing and tuning)

**Record video** (in Ride settings) turns Start into **Start + record** (Record + time): it does everything **Start timing** does, and also films the line and keeps a log, so a session can be replayed and tuned at home. When the phone can't film (the app in Slow-motion 120 fps, an old app or Android), the switch is greyed out with the reason, and Start says Start timing.

- The video is saved in 10-minute parts (about 190 MB each), straight into the browser's storage as it records. If the page crashes, what was recorded so far is kept.
- **Mark**: tap it whenever the lead rider really crosses the line. The marks are the "true" crossings the detector is compared against.
- **Stop recording** opens **Recordings**: save or share each video part, and the log (JSON), an events table (CSV) and a setup photo with the markers. Recordings stay in the app (Sessions → Video files, or the Video tab of the session) until you delete them.
- Settings → **Record sound with the video** also records the microphone (handy for the coach's calls). On iPhone this can make the Bluetooth speaker quieter, so try it before relying on it.
- The log has every crossing the detector saw (counted, ignored by the 14-second rule), every lap, mark, undo, the markers and settings, and once a second the frame rate and how covered the line was. Times are given both from the start of the session and as the time inside each video part.

Replaying a recording with the same markers and settings:

```sh
node test/run-clip.mjs tracktime-2026-11-14_0812-part1.mp4 --log tracktime-2026-11-14_0812-log.json
```

## Workouts

A workout is a list of blocks, built like Pacemaker's track builder: each block has a length (minutes or laps), where (Above blue, Below blue, Middle, Corridor) and a lap time: one time to hold (± tolerance), two with a dash for between, two with the arrow to build up. Add rests and repeats (×2–20), and drag blocks by their grip to reorder. Lap times 13–27 s.

- **Opening the app** asks how this phone is used today: **TrackTime** (it times, on the tripod) or **Remote** (it controls the tripod phone, see Coach remote). TrackTime opens on the hub: the **TrackTime** button in the middle, with **Workouts**, **Sessions**, **Riders** and **Settings** around it. Workouts shows every saved workout and **Free riding** (lap times only, no plan): tap one to pick it, **Edit** opens it in the builder (**Ride with these numbers** for today only, or **Save** / **Save as new**). The **TrackTime** button asks the **Ride type** first: **Group ride** (then Free riding or a workout, and **Next**), **Rocket**, **Flying lap**, **Standing start** or **Pursuit** (these time laps like Free riding for now). Then **Ride settings** (coach voice, pace warnings, next block and countdown, record video, time board, who led each lap; More settings for the rest), then **Turn on camera**. The Warm-up (Розминка) comes with the app.
- **Time board and speaker on the main page.** Under the tiles: the **Time board** strip copies what the board shows (same digits, colour and line bar), with Connect, brightness, **Test** (three sample times, a second each) and **Update to version N** when a newer board firmware is out. The **Speaker** strip says where the voice goes (the Bluetooth speaker's name in the Android app; it warns when the speaker drops), sets the volume, has **Test voice**, a mute button on the picture (one mute with the workout's) and, in the app, **Pair speaker** (opens Android's Bluetooth settings). Tap a name for its full settings page.
- **Set up** shows the workout the next Start rides; **Change** goes back to the list.
- **While riding** the strip shows the block, the line and target (shorthand "4.0 · 24.0 s"), the time or laps left, total time, laps and the next block. Laps are coloured against the target and said in the coach's voice, with warnings, the next block and the countdown. **Pause** stops the clocks (the first crossing after Resume starts a new lap), **Skip** ends the block at the next crossing, **Mute** silences the voice, **Finish** (two taps) ends it. **Edit** sets the last lap's time.
- Timing stops by itself when the last block is done. The summary lists each block: done, skipped, partial or not started.
- A Pacemaker plan link becomes a workout too, and can be saved.

## Coach remote

The coach's phone controls the tripod phone: picks or edits the workout (the same list and builder), turns record video and the coach voice on or off, starts, pauses, resumes, skips, mutes and finishes, and sees the last lap, the block and every lap live. After Finish it shows the summary and **Send to Pacemaker** (sent by the tripod phone; **Open in Pacemaker** then opens on the coach's phone). Set up (placing the rings) and lap Undo/Edit stay on the tripod phone.

- **Pair once.** On the tripod phone: Ride settings › **Coach remote** › **Add a remote** (also in Settings). It shows a QR code and a 6-letter code. The coach points her phone camera at the QR: TrackTime opens in Remote mode and connects. Or open the app › **Remote** and type the code. Both phones remember each other: next time the tripod phone opens in TrackTime mode, the coach opens Remote, and it connects to the remembered phone by itself.
- **Remembered phones.** The tripod phone lists its remotes (**Remove** stops one at once; the others stay paired) and a switch to ask **Allow** each visit instead of connecting automatically. The coach's phone lists the camera phones it knows, online or offline.
- **Connection.** No hotspot: each phone uses its own mobile data or the hall Wi-Fi, through the same public MQTT relays as the stopwatch link (HiveMQ and EMQX, `tracktime/v1/r/<phone id>`). The tripod phone sends its state every 2 s and at once on a change; lap times are measured on the tripod phone, so the delay never touches them. Pairing uses an ECDH key exchange (the key never travels) and every command is signed (HMAC), so only paired phones can control the tripod phone.
- **When it drops.** The tripod phone carries on (timing, voice, recording, board) and shows `coach offline` in the top line. After 6 s without news the coach's screen greys out and its buttons do nothing: taps are never kept for later. When it is back, missed laps fill in.
- Testing: `node test/remote-e2e.mjs [shots-dir]` runs both phones in two browser pages against local brokers (`?relay=ws://…` points the app at other brokers).

## With Pacemaker

Pacemaker (the coach's training app) holds track session plans and checks the laps against them. TrackTime only times the laps.

- **Plan from a link.** Pacemaker opens TrackTime as `https://<TrackTime address>/#pm=<plan>`. The plan stays for the visit (also across a reload) and is removed from the address bar. A plan strip above the lap list shows the block ("Block 2 of 5"), the plan name, the line and target in large type ("Under blue · 24.0 s"), the time or laps left in the block, and the next block. Tap **×** twice to close the plan. A link that can't be read shows a short note and the app carries on without a plan.
- **Plan clock.** It starts at the first crossing, like the lap clock. Time blocks end on that clock, lap blocks after their last lap. A lap longer than twice the target is a break (rest, or riders off on the apron) and is not scored. A ramp's target moves evenly from `from` to `to` over the block.
- **Lap colours** (with a plan): within ±0.3 s of the target green, 0.3–0.8 s slow orange, more than 0.8 s slow red, more than 0.3 s fast violet.
- **Settings → Say gap to target** (off by default): after the lap time, says the gap, for example "24.3 … plus 0.3", and "next block" on the first lap after the plan moves on.
- **Sessions.** Every timing session (Start timing and Record + time) is saved on the phone as it goes, so a reload or crash loses nothing: start time, each lap with its phone time, the plan and the settings. The **Sessions** tab lists them, newest first, grouped by week, with filters (with video, not sent, riders to check); a recording made with a session is folded into its card. Tap a card for the review: best, average, laps and time, a lap chart coloured against the workout's targets, the laps grouped by workout block, and tabs for **Riders** and **Video** (save or delete the files). Tap a lap (or a bar) for the lap view: its photo-finish (tap to zoom), the recorded video cued to that crossing (browser recordings; app recordings say which file and where), and who led it. **⋯** has Open in Pacemaker and Delete. **Check riders** fixes unsure riders, and the fixes go with the next Send (a sent session says "Changed since sent"). Photo-finish pictures are saved with the session from this version on (IndexedDB store `finishes`), and deleted with it.
- **Send to Pacemaker.** After **Stop**, and from Sessions. Nothing is ever sent without that tap, and there are no keys or logins: Pacemaker asks the person to check and save the ride. It POSTs the laps as JSON (`Content-Type: text/plain`, so the browser sends no CORS preflight) to `<api>/api/rides?action=track`, where `<api>` is the plan's `api` or, without a plan, `https://pacemaker-theta.vercel.app` (`DEFAULT_API` in `js/plan.js`). Pacemaker's answer opens in Telegram when TrackTime runs inside Telegram, otherwise in the same tab. Without signal the session stays saved; try again later.
- For testing, `?pmapi=http://localhost:8787` sends to another address. `test/session.test.mjs` sends to a small local stub server.

## LED time board

A battery LED board at the finish line can show each lap time: just the last digit of the seconds and the tenths in big, spaced digits (a 23.8 lap shows `3.8`; set `SHORT_TIME = false` in the sketch for the whole time). When the lap ignore time (14 s) has passed, the time gives way to a waiting screen (three dots lighting up in turn; `WAIT_STYLE` in the sketch: 0 off, 2 dimmed old time, 3 sliding bar, 4 blank), so the next time lands on a fresh screen: a 64x32 P5 HUB75 panel driven by an ESP32, powered from a power bank.

1. Load `board/time_board/time_board.ino` onto the ESP32 with Arduino IDE (board "ESP32 Dev Module", Tools > Partition Scheme "Minimal SPIFFS (1.9MB APP with OTA)"; libraries "ESP32 HUB75 LED MATRIX PANEL DMA Display" and "Adafruit GFX Library"). `board/pin_test/` checks the wiring pin by pin.
2. In TrackTime: Settings > Time board > **Connect time board**, and pick "TrackTime Board". Each lap, undo and clear then updates the board; it reconnects by itself if the link drops.
3. **Updates without the cable.** Settings > Time board > **Board software** shows the board's version and, when main has a newer one, **Update to version N**: TrackTime downloads the firmware GitHub built from main and sends it over Bluetooth (about a minute; the board shows UPDATE and a bar, then restarts and reconnects). **Use a .bin file** sends one you exported from Arduino IDE (Sketch > Export Compiled Binary). If anything goes wrong the board keeps its old version. This needs Partition Scheme **"Minimal SPIFFS (1.9MB APP with OTA)"**: a board uploaded with "Huge APP" (no spare slot) needs one last upload by cable with that scheme. Bump `FW_VERSION` in the sketch with every change.

The TrackTime Android app connects through its own Bluetooth code (`TrackBoardPlugin.java`). In a browser it needs Web Bluetooth: Chrome on Android or a Mac, or Brave with brave://flags > Web Bluetooth API turned on. On an iPhone, Safari has none: open TrackTime in the free Bluefy browser (Settings > Time board shows the steps), or add a Web Bluetooth extension such as beacio to Safari. iPhones run a simpler version without photo-finish.

## Android app

The Android app (`android/`, a [Capacitor](https://capacitorjs.com) shell) opens the same live site, so every merge reaches it without a new APK, and it keeps working offline like the website. What it adds is its own camera:

- **Locked 60 fps.** The camera runs at a fixed 60 frames a second. In Set up exposure and focus are automatic; **Start timing** takes what they metered on the empty line and locks exposure, focus and white balance for the session, so a dim hall can't slow the camera down. **Stop** goes back to automatic.
- **Settings → Camera (app)** shows the frame rate (now, and since Start: the lowest second and frames dropped) and the exposure. **Darker** / **Brighter** change it in 1/3 stops (the line is re-learned; the lap clock keeps running).
- **Hundredths.** Each frame carries the camera sensor's own time, and a crossing is placed between two frames from how much of the line each one covered. The screen, sessions and Pacemaker get 17.43; the voice still says 17.4.
- Only the finish-line pixels are read from each frame (natively, from the camera's brightness plane) and handed to the same `js/detector.js`. The preview is drawn natively behind the transparent page.
- **Heavy work waits until the riders have passed.** While a team crosses, the camera thread only copies what rider recognition and the photo-finish need. Recognising the riders and stitching the photo-finish run on one low-priority worker in the spare time after each lap: once the line has been clear for a second (after the second team, if it is timed), and never in the last second before detection starts again. So frames don't drop while riders cross, lap times are unchanged, and a lap's photo-finish shows up a few seconds after the riders have passed (at the latest 30 s after the crossing). After **Stop** whatever is left runs at once. **Settings → Camera (app)** shows how many jobs are waiting.
- **Who crossed first (rider recognition).** No tags: in the first lap the app learns each rider's jersey, helmet and bike colours (plus an appearance model) from the frames around the crossing, then names who crossed first at the end of every lap. Nothing is said or asked during timing. After **Stop**, the session card shows each lap's leader; **Check riders** opens the review: laps the app was unsure about are marked **?**, tap a rider to say who it really was (or *New rider* / *Not a team rider*), tap a name to change it. The riders and names are kept for the next session (**Settings → Riders (app) → Forget** clears them). During a session riders are only matched to riders of that same session; after **Stop** each one takes the name of the kept rider they look like. The app keeps each rider's **bike** and **kits** apart, so a new jersey on a known bike is still the same person. After **Stop** the review starts with **Check these**: *New kit for …?*, *New bike for …?*, *Is this …?* A new kit or bike stays once you say yes, else it goes after a few sessions unseen. The **Riders** page has a profile per rider (sessions, laps, laps led, bike, kits, every saved ride) and a **Club gear** side for kits and bikes that several riders share: the app then tells them apart by the other half, and asks *Who is this?* when someone rides in club kit on a club bike. Riders seen fewer than 6 times are kept for that session only. **Send to Pacemaker** includes the leader of each lap and the riders' names. Works best when riders' kit or bikes differ in colour.
- **Record + time** in the app (app version 6+, Android 10+, not in slow-motion mode): the app films 720p at 60 fps, no sound, in 10-minute MP4 parts into **Movies/TrackTime** on the phone (Gallery or Files; copy them to a computer by USB). Start + record restarts the camera for a moment, then timing starts as usual. The log, events table, setup photo and photo-finish pictures are under **Sessions → Video files**; in the app their Save buttons put them in **Download/TrackTime**. About 45 MB a minute.
- **Pacemaker plans:** a plan link opens in the phone's browser; on Android it shows **Open the plan in the TrackTime app**, which hands the plan over.

Install: download `TrackTime.apk` from the newest **Release** (`https://github.com/yuramonastyrskyy/TrackTime/releases/latest/download/TrackTime.apk`) on the phone and open it (allow installs from the browser when asked). The **Android app** workflow builds it when `android/` changes. A pull request that touches the app gets a separate **TrackTime preview** app (pre-release `app-preview`) that loads `/preview/` and installs next to the real one.

The page finds the app through `window.TrackTimeNative` (`js/nativeCamera.js`; version checked, `NATIVE_MIN`). Without it, or in an older app, everything works as in the browser. Native code: `android/app/src/main/java/.../TrackCameraPlugin.java`.

## Hosting on GitHub Pages

In the repository on GitHub: **Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**. Every push to `main` then publishes the app at `https://<your-user>.github.io/TrackTime/` (see "Preview of a pull request" below).

To open it from a Telegram bot, set that address as the bot's menu button or mini app URL in BotFather.

## How the detection works

The camera looks along the finish line, so the line runs from the top of the picture (outer edge of the track) to the bottom (inner edge). The app watches two thin strips of white just beside the black centre line. It learns what the empty line looks like when timing starts, and a crossing is any frame where enough of the strip is covered. The strip continues a little past the inner edge into the neutral zone. If that part is covered around a crossing, the rider is in the neutral zone and is ignored.

Lap times use the camera's frame timestamps, so they are accurate to one frame (about 0.02 s at 60 fps). The Bluetooth speaker's delay does not affect the times.

Code:
- `js/detector.js`: line sampling, crossing detection and lap logic (no browser APIs, tested in Node).
- `js/speech.js`: announcements, using the coach's voice (`audio/coach/`), the phone's voice or the recorded clips in `audio/en/`.
- `js/app.js`: camera, markers, screens and settings.
- `js/lists.js`: Recordings (video files) and Send to Pacemaker.
- `js/sessionsView.js`: the Sessions tab, session review and lap view; `js/history.js` its rules (Node-tested). `js/ridersBookView.js`: the Riders tab (rename, merge, forget known riders).
- `js/recorder.js`: Record + log mode (video parts, IndexedDB storage, log and CSV, sharing), and storage for timing sessions.
- `js/plan.js`: Pacemaker plans: reading the link, the plan clock, targets, breaks and lap colours (no browser APIs, tested in Node).
- `js/session.js`: timing sessions and sending them to Pacemaker (tested in Node).
- `sw.js`, `manifest.webmanifest`: offline use and "Add to Home Screen".

**Coach voice** (the default) calls lap times the way the coach does: units + tenths, so 23.7 is "три-сім", in an AI clone of her voice (made with her consent), dialect included. With a plan, the gap is said the same way ("плюс" + "ноль-три") and "Наступний блок" too. All 100 calls are stored clips, so it works offline. See `audio/coach/README.md`; to change how a call sounds, edit `scripts/coach-voice/calls.txt` and regenerate it.

The clips in `audio/en/` are generated with espeak-ng. You can replace any of them with your own recordings (for example the coach's voice) as long as the file names stay the same.

## Tests

```sh
npm test                                   # lap logic, sampling, plans and sessions (prints failures + a summary)
npm run test:verbose                       # every test by name
node scripts/screenshot.mjs shot.png --click cameraBtn   # phone screenshot with a fake camera (needs Playwright)
CLIPS_DIR=path/to/video_footage npm test   # also replays trimmed_01..03.mp4 (needs ffmpeg)
node test/run-clip.mjs clip.mp4            # print what the app would announce for a video
node test/remote-e2e.mjs [shots-dir]       # coach remote: two pages, local brokers (needs Playwright + ws)
```

## Preview of a pull request

GitHub Pages is published by `.github/workflows/pages.yml` (Settings › Pages › Source must be **GitHub Actions**):

- `https://yuramonastyrskyy.github.io/TrackTime/`: the live app, from `main`.
- `https://yuramonastyrskyy.github.io/TrackTime/preview/`: the newest open pull request, rebuilt on every push to a branch. It shows a yellow **PREVIEW · PR #N** badge and keeps its own settings, sessions, recordings and offline cache, so trying it never touches the live app's data. With no open pull request it says so.
- `https://yuramonastyrskyy.github.io/TrackTime/demo/`: the live app again, for testing on recorded footage. Everything works as usual, but the last step of Ride settings is **Pick a video** instead of Turn on camera: pick a video file (a Record video part, say), and with it, if you have them, that session's log `.json` (its finish-line markers, for this run only) and rider frames `.jsonl` (`android/tools/RiderReplay.java` output for that video, for who led each lap). The video plays through detection, laps, voice, workouts, photo-finish and the summary, with lap times from the video's own clock. A bar at the top pauses it, and before Start jumps back or seeks. Its list button opens the **Log**: every crossing, lap, single rider, rest and state change, stamped with the video time; tap a line and a second player in the sheet shows that moment, paused on its frame, while the ride goes on. **Save .json** keeps it. Top right, a **simulated time board** shows what the LED board would: every text the app sends it (colour, time, riding-line bar), drawn like the firmware, and the waiting dots once the nap time has passed (on the video's clock). Record video is off there. A blue **DEMO** badge; its own settings, sessions and cache. To try a pull request on a video, open `/preview/?demo`.

`scripts/build-pages.sh` builds the site; run it locally to check a preview build.
