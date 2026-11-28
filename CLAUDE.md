# StrideCast: notes for Claude

## Project

- A Raspberry Pi reads a Kettler ELYX 5 cross trainer over USB, offers it over Bluetooth LE (FTMS, Cycling Power), and serves live stats to a browser on the TV.
- Not a Fun-with-Quantum family member: no family footer, no Umami, no family links unless Jan says so.
- Background notes, patches and build scripts: `~/GitHub/FwQ-Coordinator/docs/projects/elyx-kettler/`.
- The qz logs in `~/GitHub/RasQberry-Two/.local/elyx-kettler/` contain heart-rate data. Never commit or copy them anywhere.

## Code

- `web/`: the pages (plain HTML, CSS and ES modules, no build step). `web/assets/stats.js` holds the pure functions; keep them testable in Node.
- `server/dev.mjs`: dev server with example data (`server/simulator.mjs`) and live reload. It binds to 127.0.0.1 only; keep it that way.
- `extension/`: Chrome extension (Manifest V3) with the overlay on YouTube, YouTube Music, Teams recordings (sharepoint.com, Teams web) WhatsApp Web, Prusa Connect and PrusaLink on the Core One. Its service worker fetches `/api/now` from the Pi bridge, falling back to the dev server; the content script draws the bar and panel in a shadow root. `extension/lib/stats.js` is a copy of `web/assets/stats.js`, kept identical by a test.
- `bridge/`: runs on the Pi Zero 2 W `StrideCast-Pi2w.local` (user `rasqberry`, service `stridecast-bridge`, port 3000). CommonJS; `ble/` is vendored MIT code from kettlerUSB2BLE. Deploy with rsync + `npm ci` on the Pi (native builds need the `allowScripts` entries; the Zero needs extra swap to compile). See `bridge/README.md`.
- The bridge also serves `web/` (deployed to `~/stridecast/web` with rsync), so the pages work from the Pi alone.
- `npm run dev:pi`: the dev server takes the values from the bridge instead of the simulator.
- `mcp/control.mjs`: MCP server (stdio, no dependencies) that controls Chrome through the extension (tabs, video, scrolling, YouTube search, playlists, channels, /tv). It posts to `/api/control` on the dev server (`server/control.mjs`), which the extension long-polls (`extension/control.js`). Two tools run in the dev server instead: `tv_plug` (the TV's Hue plug, `server/hue.mjs`, config `~/.config/hue/hue.json`, only `plugs["elyx-tv"]`) and `distance_skip` (`server/distance-skip.mjs`). Answers never carry page content (no tab titles, mail or chat text); content reading belongs in a separate server for a local model only.
- `server/assistant.mjs`: voice commands (`/api/ask`) with a local model in LM Studio and the control tools; `extension/voice.js` sends pasted dictation (VoiceInk) or an Alt+V field to it. Commands skip the model's second round; only questions get one.
- `listener/`: hands-free voice mode on the Mac (`npm run listen`; microphone: the AirPods by default, re-attached after a Bluetooth drop; music on the TV). `listen.swift` (Apple Speech, on-device, built with swiftc) prints utterances; `listen.mjs` finds the wake word, posts to `/api/ask` and speaks the reply with `say`. "Stride, Claude: …" types into Jan's Claude Code terminal (`claude.mjs`, `claude.applescript`); only the listener may do that, never an HTTP route or a control tool. Never a login item.
- `server/mail.mjs` + `mail.applescript`: Apple Mail by voice (osascript). The control answer carries no sender or subject; only the answer's `say` for the local listener does.
- `server/cameras.mjs`: the network cameras (Prusa Core One, RasQberry rig) as MJPEG for `/tv`, via `ffmpeg` on the Mac.
- `test/`: `npm test` (`node --test`). The root package has no npm dependencies.
- Live data shape (`/api/live`, server-sent events): `power`, `targetPower` (W), `rpm`, `speed` (km/h), `hr` (bpm), `distance` (km), `energy` (kJ), `elapsed` (s), `source` (`example` or the device).
- Jan views the pages in the Claude desktop app's browser panel at `http://127.0.0.1:3700/`; they reload themselves on every change.

## Licensing

- This repo is Apache-2.0.
- Never copy GPL code from qdomyos-zwift (QZ) into this repo. Reference upstream and install it instead.
- MIT code (e.g. gnep88/kettlerUSB2BLE) may be included, with its license notice kept.

## Devices

- `rasq-pi5` is the RasQberry rig Pi and is shared. Check with the RasQberry session before using it, and leave it as you found it.
- No credentials on any device.

## Commits and PRs

- Branch from `main`, open a PR, merge after green checks with `gh pr merge --squash --delete-branch`.
- No force-push; use follow-up commits.
- Commits end with the `Co-Authored-By: Claude …` line and the session line; PR bodies end with the "Generated with Claude Code" line and the session URL.

## Needs Jan's own word

- Going public with anything new (site, domain, app store, TV app store).
- Privacy or legal text.
- Secrets, costs, budgets.
- Deleting content.
- Contacting outside projects. Jan submits upstream PRs and issues himself; draft them for him.

## Other

- Never enter passwords or create accounts; Jan logs in himself. Never ask for tokens in chat. Secrets go in `~/.config/<name>/` (mode 600) and are used without printing.
- `~/ClaudeLogs` is private: never commit, copy or send it.
- American spelling in new texts. Compute every number you state.
