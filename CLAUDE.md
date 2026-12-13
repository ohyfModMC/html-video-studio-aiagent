# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## What this repository is

A zero-npm-dependency video engine: HTML/CSS scenes are rendered frame-by-frame with headless Chrome and encoded by ffmpeg; sound is synthesized in an offline Web Audio graph. The same engine is shipped four ways: the root CLI (`bin/render.mjs`), a DSH plugin package (`packages/dsh-html-video-studio`), a dynamic Cordis plugin snapshot (`cordis/`), and agent manuals (`SKILL.md`, `AGENTS.md`, `agents/`).

The three inputs are **scene HTML** (any self-contained page), **project JSON** (timeline/resolution/fps/audio program), and an **audio program** (a JS expression using the built-in kit). All engine paths resolve relative to the repo, so the install location does not matter.

`bin/`, `lib/`, `assets/`, `examples/` are the source of truth. `packages/dsh-html-video-studio/engine/` is a generated copy (gitignored) — never edit it directly.

## Commands

No install or build step is required to use the engine. `node --check` is the only syntax gate.

```bash
node bin/render.mjs check                                   # env self-check; needs "ok": true
node bin/render.mjs state  <project.json>                   # resolved timeline/scenes
node bin/render.mjs scenes <project.json>                   # scene HTML + injected harness
node bin/render.mjs frame  <project.json> --at 2.5 --out out/still.png
node bin/render.mjs render <project.json> --workers 2 --progress-json
node bin/render.mjs audio  <project.json> --out out/audio.wav
node bin/render.mjs import <project.json> <image...> [--as name.png]
node bin/render.mjs probe|frames|sheet|analyze|overlay|image|clip ...
```

Contract: the **last stdout line is result JSON**; failures print `{"ok":false,"error":...}` on stderr and exit 1. With `--progress-json`, stderr emits `@@PROGRESS {"written":..,"total":..,"fps":..,"etaMs":..}` per frame (video phase only). Rendering is long — always parse these lines instead of waiting silently.

Root npm scripts:

- `npm run check` — environment check
- `npm run demo` — render `examples/avg-demo/tiny.json` (3 s smoke)
- `npm test` — `render.mjs check` + `cordis/check-portability.mjs` (no unit framework)
- `npm run build:sync` — regenerate `packages/dsh-html-video-studio/engine/`
- `npm run build` — sync + `node --check` both plugin halves + `npm pack --dry-run`
- `npm run pack` — build the plugin tarball

End-to-end checks (there is no lint/format/unit-test runner; a "single test" is one of these commands):

```bash
node bin/render.mjs render examples/avg-demo/tiny.json --workers 1       # fast engine smoke
node scripts/sync-engine.mjs && node packages/dsh-html-video-studio/test/smoke.mjs
npm pack ./packages/dsh-html-video-studio && node scripts/verify-package.mjs   # asserts 13 tools
node cordis/check-portability.mjs                                        # zero-dep / no-DSH audit
```

`verify-package.mjs` needs a real DSH profile's `node_modules` (defaults to `~/.dsh/profiles/node_modules`) and the tarball path.

Environment overrides: `DSH_CHROME_PATH`, `DSH_FFMPEG_PATH`, `DSH_STUDIO_DEBUG=1`. `DSH_STUDIO_DIR` is honored by the dynamic Cordis host (`cordis/host.js`), **not** by the packaged plugin, which always uses its bundled `engine/`.

## Architecture

### Render pipeline (`lib/project.mjs` → `lib/render.mjs`)

1. `loadProject`/`normalizeProject` validates and fills defaults (`1280×720`, 30 fps, `capture: jpeg`, quality 95), resolves scene files against the project dir, normalizes the audio program/files, and computes `totalDuration`/`totalFrames`.
2. `planFrames` produces one entry per frame with scene index + **scene-local** ms/seconds. Scenes are concatenated; each scene's frame count is `round(duration * fps)`.
3. `materializeScenes` writes `inline` scenes to `<project>/.render/<id>.html`; `html` scenes are used in place. Scene `src` therefore resolves against the scene file's own directory, not the project root.
4. `renderFramesOnce` launches 1–4 headless Chrome workers (default: half the logical cores, capped at 3 in `defaultWorkers`, 4 by the CLI). Workers atomically claim frame indices, seek their page, capture a screenshot, and put buffers into `FrameWriter`, which **reorders out-of-order frames** and applies backpressure before piping raw images into `ffmpeg -f image2pipe`. Video-only output is H.264 (`libx264`, ultrafast, CRF 18, yuv420p, `+faststart`).
5. Audio is rendered **concurrently** in a separate 320×180 browser page using `OfflineAudioContext`, shipped back to Node in base64 chunks, wrapped by `encodeWav`.
6. `mux` combines video + WAV + any `audio.files` through an ffmpeg `filter_complex` chain (`aformat`, `adelay`, `aloop`, `volume`, `amix`) into AAC 192 kbps.

Failure recovery: capture is retried 3× with a page reload; if zero frames arrive with a capture/pipe error, the whole render is retried once; a watchdog aborts after 120 s without a delivered frame.

### Frame-determinism protocol (`assets/scene-harness.js`)

The harness is injected via `Page.addScriptToEvaluateOnNewDocument` before any scene script. For every frame the renderer calls `window.__avgSeek(ms, seconds)`, which:

1. runs the scene's optional `window.__seek(seconds, ms)` hook;
2. pauses **all** CSS/WAAPI animations and sets `currentTime = ms`.

Scene rules that follow from this: no `Date.now()`, no unseeded `Math.random()`, no CSS `transition` (not seekable). Use `@keyframes`, the `window.__seek` hook, or a seeded PRNG. For `<video>` backgrounds use `window.__avgSeekVideo(selector, seconds, opts)`; it registers a decode promise and the renderer awaits `window.__avgFlush()` before capture.

Two non-obvious mechanisms must be preserved:

- `pump()` / `#__avg_pump`: an invisible, never-paused animation keeps the compositor producing frames. A fully paused page can make `Page.captureScreenshot` hang forever.
- `__avgAsync`/`__avgFlush`: the only way a `<video>` seek is awaited; removing it silently captures the previous decoded frame.

### CDP and media layers

- `lib/cdp.mjs` is a minimal DevTools-protocol client (WebSocket, flattened sessions). `Browser.launch` spawns Chrome/Edge with `--headless=new`, `--remote-debugging-port=0`, a temp profile, and file/autoplay/hide-scrollbar flags. `Page` wraps `evaluate`, navigation/load waiting, init scripts, and screenshot.
- `lib/media.mjs` is pure ffmpeg/ffprobe child processes: probe, frame extraction (`fps` or explicit times), contact sheet, analysis (`signalstats` + `scene` + `volumedetect` + `silencedetect`, parsed from `metadata=mode=print:file=-`), image overlay, and image resize/crop/rotate.
- `lib/clip.mjs` pre-extracts a video to a numbered frame sequence so scenes can play it as `background-image` (`__avgClipFrame` / `__avgPlayClip`) — much cheaper than seeking `<video>` every frame.

### Audio kit (`assets/audio-kit.js`)

`window.__avgKit(ctx, info)` builds an offline graph: master gain → `DynamicsCompressor` limiter → destination, plus a reverb send. All randomness comes from a seeded xorshift PRNG (`info.seed`), so re-renders are identical. Helpers (`tone`, `noise`, drums, `bell`, `chime`, `pad`, `whoosh`, `impact`, `typing`, `seq`, `lfo`, `fadeMaster`) are documented in `SKILL.md`. `audio.code` is an expression returning `async (ctx, kit, info)`; `audio.body` is a raw function body. `audio.files` are external tracks mixed by ffmpeg with `start`/`gain`/`loop`.

### DSH plugin package (`packages/dsh-html-video-studio/`)

- `lib/index.js` (host half) registers the 13 `video_*`/`media_*` tools. It shells out to the bundled CLI through `ctx.get('subprocess')`, polls collected stdout/stderr, parses `@@PROGRESS` lines into shared module state, and allows only one render task at a time. Vision tools auto-select the first provider/model advertising the `image` input modality; without one they return frame paths.
- `lib/client.js` (client half) is a React slot panel (scene tabs, iframe preview, scrub, render progress, still export). It calls `POST /dsh/html-video-studio/<method>` (`state`, `scenes`, `render`, `still`, `media/*`) rather than running the engine.
- `plugins.mjs` is the loader entry; default export is `[studio]`.
- `engine/` is produced by `scripts/sync-engine.mjs`, which copies `bin/ lib/ assets/ examples/{avg-demo,image-demo,video-in-scene} package.json` and skips `out/`, `.render/`, `frames/`, `node_modules/`, and `*.mp4|wav|mov|mkv|webm`.

`cordis/` is a **separate dynamic-plugin snapshot** (not imported by the package): `host.js`/`plugin.host.js` discover the engine at runtime and expose `harness.handle('studio/state'|'studio/scenes'|'studio/render'|'studio/still'|'studio/import')`; `plugin.client.js` uses those RPC names. Edit it only when maintaining the dynamic version.

## Performance and known pitfalls

- Measured 720p/30 fps: ≈180 ms/frame (8.5 s ≈ 47 s with 2 workers). A `<video>` background costs ≈540 ms/frame — draft with 1 worker and lower fps/resolution.
- Avoid `backdrop-filter`, large blurs, many filter layers, and hundreds of animated nodes; they are slow in software rasterization and can stall captures.
- If a render stalls, set `DSH_STUDIO_DEBUG=1`, read `[studio]` lines, and kill stray `chrome.exe` processes.
- `ffprobe` is expected next to the discovered `ffmpeg` (`ffprobeFor`).
- On Windows pass absolute paths; a scene's asset references are relative to the scene file (`../assets/x.png`). `import` returns the exact per-scene snippet.
- Outputs: project `out/` (default `out/<safe-name>.mp4`), scratch `.render/`, extracted `frames/`; all are gitignored along with `*.mp4`, `*.wav`, `*.tgz`, and the generated `engine/`.

## Documentation map

`README.md` is the full manual (install, every CLI/script, DSH packaging). `SKILL.md` is the AI handbook (scene contract, complete audio-kit API, perf/troubleshooting). `USAGE.md` is the verbose supplement. `AGENTS.md` is the directory-level rules file (imported at the top). `PORTABILITY.md` covers non-DSH usage. `prompts/` holds copy-paste prompts and project/scene templates. `agents/` holds Claude Code/Cursor/generic rule files.
