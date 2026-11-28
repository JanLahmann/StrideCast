# StrideCast

Cross-trainer workouts on the TV: a Raspberry Pi bridges a Kettler ELYX (USB) to training apps over Bluetooth.

**Status:** early. The console protocol and both bridges below have been tested on a Pi 5. No app has connected over Bluetooth yet, and nothing runs from this repo yet.

## What it does

- A Raspberry Pi reads the Kettler ELYX 5 console over USB once per second.
- It offers the data over Bluetooth LE as a fitness machine (FTMS and Cycling Power), so training apps can use the ELYX like a smart trainer.
- It serves the live values (heart rate, cadence, speed, power, distance, time) on the home network, so any browser can show them:
  - **Training:** a route video (YouTube or your own files) that plays at your speed, with a live stats overlay.
  - **Office:** a small stats strip next to your work (video calls, a terminal) on the TV.

## Hardware

| Part | Notes |
| --- | --- |
| Kettler ELYX 5 | Console USB port with a CP2102 USB-serial chip (`10c4:ea60`), shows up as `/dev/ttyUSB0`, 9600 baud 8N1. The console answers without pedaling. |
| Raspberry Pi | Planned: Pi Zero 2 W (Bluetooth 4.2 LE, 2.4 GHz Wi-Fi). It needs a micro-USB OTG adapter for the console cable. Tested so far on a Pi 5. |
| Display | A browser on the TV (Samsung TV, Fire TV) or a laptop connected to the TV. |

## Console protocol

Send a command followed by `\r\n`. Every answer ends with `\r\n`.

| Command | Answer on the ELYX 5 |
| --- | --- |
| `VE` | `130` |
| `ID` | `SDFX3069` |
| `KI` | `SDHX<TAB>ELYX 5` |
| `CM` | `ACK` |
| `ST` | `HR RPM speed×10 distance×100m targetW energy-kJ mm:ss actualW` (tab-separated) |

Example `ST` answer while pedaling: `105 063 099 000 090 0015 00:29 090` means 105 bpm, 63 rpm, 9.9 km/h, 0 m, 90 W target, 15 kJ, 0:29, 90 W.

## Software

- **Node bridge (planned core):** a port of [gnep88/kettlerUSB2BLE](https://github.com/gnep88/kettlerUSB2BLE) (MIT) to Node 24. It reads the console, advertises "KettlerBLE" (FTMS and Cycling Power, with target power via `PW`), and pushes live values over socket.io on port 3000. It will live in this repo with its MIT notice.
- **Alternative: [qdomyos-zwift](https://github.com/cagnulein/qdomyos-zwift) (QZ, GPL-3.0).** QZ supports Kettler consoles over USB on Linux. The fix that makes it read the ELYX correctly ([#5507](https://github.com/cagnulein/qdomyos-zwift/pull/5507)) was merged on 2026-10-29, so use a nightly or release built after that. Install QZ from upstream; it is not part of this repo.

Only one program can hold `/dev/ttyUSB0` at a time, so run either the bridge or QZ.

## The pages on the TV

The bridge on the Pi serves the pages too, on port 80 as well as 3000: open `http://<pi name>/` (e.g. `http://stridecast-pi2w/` on a Fritz!Box network) in any browser on the home network, e.g. the TV's, and it shows the dashboard. Nothing has to run on a computer. Older browsers without JavaScript modules (like the one in some Samsung displays) get a simpler script that polls the values.

## Fire TV on the Mac (capture card)

`/tv` shows an HDMI source through a USB capture card (tested with a MiraBox HSV321 and a Fire TV stick) with the live values on top. Chrome asks once for camera and microphone: that is the card's picture and sound.

- **P** picture in picture (the TV picture floats above other windows), **F** full screen, **Alt+S** shows or hides the values (as on YouTube), **X** stops the capture card (picture and sound off; Start opens it again).
- **Sound:** pick the output at the bottom left (e.g. the TV over HDMI); everything else on the Mac keeps its default. The page remembers the choice.
- No sound? The card takes stereo PCM only. On the Fire TV set Settings → Display & Sounds → Audio → Surround Sound to **PCM**, then unplug the card's USB cable once and reload the page.
- Copy-protected apps (Netflix, Prime Video) stay black through a capture card.
- **C** or **Camera** shows a network camera in the bottom right corner: off → the 3D printer → the rig → off. The dev server on the Mac turns their RTSP streams into a picture the browser can show (needs `ffmpeg`); set `STRIDECAST_CAMERAS=name=rtsp://…,…` for other cameras.

## Try the pages (example data)

The web pages run on any computer with Node.js 20 or newer, without the ELYX:

```sh
npm run dev    # http://127.0.0.1:3700/
npm test
```

- **Ride:** a route video (a file on your computer or a YouTube link) that plays at your speed, with live stats.
- **Dashboard:** big numbers and the last 10 minutes.

The dev server sends example data once per second, reloads open pages when a file under `web/` changes, and only accepts connections from the same computer.

## Stats on YouTube (Chrome extension)

The extension in `extension/` shows your live values on top of youtube.com, music.youtube.com, Teams recordings (Teams web and the SharePoint/Stream player) WhatsApp Web, Prusa Connect and the Core One printer page (PrusaLink, `http://prusa-core-one.fritz.box`), also in full screen. It reads them straight from the bridge on the Pi (`http://stridecast-pi2w.local:3000`), so nothing has to run on the Mac. If the Pi is off, it falls back to the dev server above (`npm run dev`, example data).

1. Open `chrome://extensions`, turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose the `extension` folder of this repo.
3. Open YouTube. The stats bar appears at the top right.

- The overlay appears only while the ELYX is in use (cadence or power above zero) and hides itself 2 minutes after you stop. Alt+S shows it for 2 minutes anyway. Hiding it with × lasts until your next workout.
- **Alt+S** or the StrideCast toolbar icon switches between the small bar, a larger panel with a 10-minute chart, and hidden.
- **Sound:** the panel's header picks the output for the video (e.g. the TV over HDMI); the rest of the Mac keeps its default. The first time, choose "Choose output…": Chrome asks once for the microphone on that site, which it needs to show the output names (the microphone is closed right away). The choice is remembered for all sites.
- Drag the bar or the panel's title to move them; drag the panel's corner to resize it. Both are remembered.
- While the dev server runs (`npm run dev` or `npm run dev:pi`), the extension reloads itself within a few seconds after a change to its files and puts the new overlay into the open tabs. Without the dev server, click the reload icon on its card in `chrome://extensions`, then reload the tab.

## Remote control (MCP)

`mcp/control.mjs` is an MCP server (stdio, no dependencies) that controls Chrome through the extension, for Claude Code (`.mcp.json` in this repo) and for a local model in LM Studio. It needs the dev server (`npm run dev` or `npm run dev:pi`), which passes each command to the extension.

- **show_tab:** brings a tab to the front, or opens it: youtube, music, tv, whatsapp, teams, outlook, printer, prusa. **list_tabs:** which of them are open.
- **media:** play, pause, toggle, forward/back, restart, volume, mute, next (YouTube), fullscreen (the Chrome window), in the front tab or a named one.
- **youtube_search**, **youtube_open** (the n-th video on the page), **tv** (start, stop, camera, values), **overlay** (bar, panel, hidden), **live** (the current values).
- **youtube_playlist:** Watch Later or Liked videos, from the n-th entry, optionally shuffled. **playlist_remove:** removes the playing video (now, or once it has ended) or one named by a part of its title from the playlist; only when asked. **youtube_channel:** the channel of the playing video, and one of its videos by title or number. **scroll:** the front tab, by screen pages.
- **tv_plug:** switches the TV's power plug (a Hue smart plug) on or off. It runs in the dev server, over the Hue bridge's local API, with the bridge address, API key and plug name from `~/.config/hue/hue.json` (`plugs["elyx-tv"]`); it switches that plug only.
- **mail:** Apple Mail on the Mac, the selected mail in the message list: down (next), up (previous), trash (to the Trash, with Mail's delete), move (to a folder of the same account, by its exact name or the only one that matches ignoring case), status. It runs in the dev server with `osascript` (`server/mail.applescript`): up and down press the arrow keys in Mail, so Mail's main window needs the focus in its message list; trash and move first move the selection to the next mail. It never opens a message window. The answer says only what happened; the sender and subject go only into the spoken reply on the Mac (see Hands-free voice mode).
- **audio_output:** where YouTube and YouTube Music play their sound, by a part of the device name ("AirPods", "SyncMaster" for the TV over HDMI, "default"), in all their open tabs; remembered like the choice in the overlay panel. Chrome shows the output names only on sites that may use the microphone (allowed once with "Choose output…" in the panel).
- **distance_skip:** next video at every full 0.5 km (or another step, from a minimum distance on), from the live values in the dev server; off and status.
- The answers say what happened, never what a page shows: no tab titles, mail or chat text. Reading content will be a separate server, for a local model only.
- LM Studio: add the server to `~/.lmstudio/mcp.json` with the absolute path, e.g. `{"mcpServers": {"stridecast-control": {"command": "node", "args": ["/Users/you/GitHub/StrideCast/mcp/control.mjs"]}}}`. Calling it through LM Studio's API needs "Require Authentication" and a token that allows servers from mcp.json.

## Voice commands (local model)

Spoken commands run on this Mac, with a model in LM Studio (default identifier `gemma`) and the tools above. Nothing goes to a cloud service.

1. Dictate with VoiceInk (or another dictation app that pastes the text). When no text field in the page has the focus, the extension (`extension/voice.js`) takes the pasted text as a command. On YouTube, YouTube Music, WhatsApp, Teams, the printer pages and `/tv`.
2. Alt+V opens a field for a typed or dictated command, e.g. when a WhatsApp message box would otherwise take the paste.
3. The dev server (`server/assistant.mjs`, `POST /api/ask`) asks the model which tools to run and runs them. Commands (pause, show a tab, search YouTube) take one round, about 2 s; questions (live values, open tabs) a second one for the answer in words. The answer shows briefly at the top of the page.

- The dev server loads the model when it starts (`STRIDECAST_VOICE=0` skips that). `LMSTUDIO_URL` and `STRIDECAST_MODEL` change the defaults.
- With authentication on in LM Studio, the token goes in `~/.config/lmstudio/token` (mode 600).
- From the command line: `node server/assistant.mjs "pause the video"`.

## Hands-free voice mode (Mac)

Always listening, for commands that start with the wake word, e.g. "Stride, nächste Mail", "Stride, lösch die Mail", "Stride, nach Old", "Stride, Musik auf die AirPods", "Stride, Pause". Saying only "Stride" and pausing plays a short sound; the next sentence is then the command. The listener sends the command to the voice commands above (`POST /api/ask`, the dev server must run) and speaks the answer with `say` (voice Anna). While it speaks, it doesn't listen.

```sh
npm run listen -- --list-mics             # the microphones
npm run listen                            # start, microphone: the AirPods (Ctrl+C ends it)
npm run listen -- --mic "Jabra"           # another microphone (a part of its name; "default": the system input)
npm run listen:stop                       # end it from another terminal
```

- **Setup: microphone in the AirPods, music on the TV.** The listener uses the AirPods Pro's microphone by default (the first input whose name contains "AirPods"; `--mic` or `STRIDECAST_MIC` picks another, e.g. "Jabra" or "TONOR"). The spoken replies go to the Mac's sound output, i.e. the AirPods while they are connected. The music plays on the TV: "Ton auf den Fernseher" (audio_output, SyncMaster over HDMI).
- While their microphone is in use, macOS switches the AirPods to the headset profile (HFP): their sound gets poor, so music in the AirPods is not recommended while the listener runs ("Musik auf die AirPods" works, but sounds like a phone call). With music in the AirPods, use a Mac microphone (`--mic "Jabra"`) instead.
- AirPods that disconnect (Bluetooth drop, back in the case) and come back: the listener says "waiting for the microphone" and listens again on its own once they are back, no restart needed.
- macOS may pause the playing video when the AirPods leave the ears (automatic ear detection) or switch to the iPhone. So the iPhone doesn't take them over: on the Mac, System Settings > (the AirPods) > "Connect to This Mac": "When Last Connected to This Mac". Turn off "Automatic Ear Detection" there if the pauses get in the way.
- Speech recognition is Apple's, on this Mac only (`requiresOnDeviceRecognition`), German by default (`--locale en-US` for English; German recognition understands most English commands). Nothing is downloaded and nothing goes to a server.
- `listener/listen.swift` is a small command-line tool, built with `swiftc` on the first start (Xcode command line tools) into `listener/.build/`. `listener/listen.mjs` finds the wake word and talks to the dev server.
- The wake word is "Stride" (`--wake` or `STRIDECAST_WAKE` changes it); near misses such as "Streit", "Straight" or "Strайд" count too, more in `STRIDECAST_WAKE_ALIASES` (comma-separated). `--voice` picks another German voice.
- The spoken mail reply names the sender and the subject of the mail now selected, e.g. "Gelöscht. Jetzt: o2, Online-Rechnung." It stays on the Mac: the MCP answer (Claude's side), the dev server's log and the answer shown in the browser tab carry only what happened.
- **"Stride, Claude: <text>"** (also "Klaus", "Claud" and other near misses) types <text> into Jan's Claude Code session in the VS Code terminal as his own prompt, presses Return and says "An Claude geschickt." Start the listener with the session's terminal: `npm run listen -- --claude-tty ttys030` (`tty` in that terminal shows it; `STRIDECAST_CLAUDE_TTY` sets it too). The listener finds the `claude` process on that terminal, raises the VS Code window of its folder (`--claude-window` overrides it), focuses the terminal named `claude` through Quick Open (`term claude`; `--claude-terminal` for another name), checks that the focus is in that terminal (its accessibility label names it; otherwise it stops with Escape and types nothing), pastes the text and gives the clipboard (text) and the front app back. `--claude-dry-run` checks the session and the window without typing anything.
  - Only the listener can do this: no HTTP endpoint, MCP tool or extension command types into the terminal. What the microphone hears counts, though: a video in the room that says "Stride, Claude …" would be typed too, so keep the TV's sound away from the microphone (AirPods) and the window's Claude session in a mode that asks before risky actions.
  - It needs Accessibility for the app that runs `npm run listen` (keys through System Events) and Automation (System Events, VS Code).
- It never starts by itself (no login item).
- macOS asks once each: microphone and speech recognition for `stridecast-listen` itself (it starts itself as its own process for macOS's privacy settings, so the terminal app needs no speech-recognition permission; signed with your "Apple Development" certificate when there is one, so the permissions stay across rebuilds; signed ad hoc, a rebuild asks again; `STRIDECAST_SIGN_IDENTITY` picks the certificate). `STRIDECAST_LISTEN_DEBUG=1` prints the permissions, the microphone's level every 2 s and recognition errors; `--file test.aiff` (e.g. from `say -o test.aiff "Stride, wie viel Watt"`) runs a recording through the same recognition instead of the microphone. For the mail commands, the app that runs the dev server needs Automation (Mail, System Events) and Accessibility (the arrow keys go through System Events).

## Quick start (QZ, until the bridge is in this repo)

1. Plug the ELYX console into the Pi and check that `/dev/ttyUSB0` appears.
2. Install a QZ Linux build that includes #5507.
3. In `/root/.config/Roberto Viola/qDomyos-Zwift.conf`, set:
   ```ini
   kettler_usb_serialport=/dev/ttyUSB0
   kettler_usb_baudrate=9600
   ```
4. Start it as root without a display:
   ```sh
   QT_QPA_PLATFORM=offscreen ./qdomyos-zwift -no-gui -log
   ```
5. Pair the training app with the Pi over Bluetooth.

## License

Apache-2.0, see [LICENSE](LICENSE). Code included from other projects keeps its own license notice.
