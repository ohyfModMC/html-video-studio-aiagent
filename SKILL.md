---
name: html-video-studio
description: Produce video from HTML/AVG scenes — write HTML/CSS scenes, render them frame-accurately to an MP4 with headless Chrome, and synthesize/mix sound effects with JavaScript (Web Audio) via the html-video-studio engine. Use when the user asks to make, render, or export a video, an animated HTML page, a visual-novel / AVG cutscene, a title card, or a slideshow with sound, or to inspect frames of such a render.
---

# HTML / AVG video studio

> 面向人的完整文档：根目录 `README.md`（安装/编译/脚本/各 agent 接入全在里面）；`USAGE.md` 是详细版。
> 提示词模板见 `prompts/PROMPTS.md`；DSH 插件编译安装见 README §5。本文件是给 AI 的作业手册。

`<studio>` below means **this folder** (wherever you unzipped/cloned it); the engine resolves all its
own paths relatively, so nothing is hard-coded. The engine is zero-dependency: Node >= 20, a Chromium
browser (Chrome/Edge, discovered via `DSH_CHROME_PATH` then common install paths then PATH) and
`ffmpeg` (via `DSH_FFMPEG_PATH` then common paths then PATH). No npm install, no browser download.

Three layers:

1. **Scene HTML** — any self-contained HTML/CSS/JS page, rendered at `width × height`.
2. **Project JSON** — the timeline (scenes + durations), fps, resolution, output, and the audio program.
3. **Audio program** — a JS function evaluated in the browser's `OfflineAudioContext`; sound effects are
   *written as code* with the built-in kit (oscillators, noise, filters, FM bells, reverb, sequencer).

## Quick start

```powershell
cd <studio>
node bin/render.mjs check                       # chrome + ffmpeg discovery
node bin/render.mjs state  examples/avg-demo/project.json
node bin/render.mjs scenes examples/avg-demo/project.json
node bin/render.mjs frame  examples/avg-demo/project.json --at 2.5 --out out/still.png
node bin/render.mjs import examples/avg-demo/project.json C:\path\bg.png
node bin/render.mjs render examples/avg-demo/project.json --progress-json
node bin/render.mjs audio  examples/avg-demo/project.json --out out/audio.wav
```

`render` writes `out/<name>.mp4` (H.264 + AAC). It prints one JSON line per progress event on
stderr (`@@PROGRESS {...}`) and the final result JSON on stdout. Add `--workers N` (1–4) to
parallelize frames across independent headless Chrome processes.

Inside DSH the same engine is exposed as tools (`video_studio_info`, `video_render`,
`video_studio_job`, `video_frame`, `video_review`, `video_import_image`) and as the Studio panel
in the run card (preview + scrub + render).

## Project format

```json
{
  "name": "my-video",
  "width": 1280, "height": 720, "fps": 30,
  "capture": "jpeg", "quality": 95,
  "scenes": [
    { "id": "s1", "name": "开场", "html": "scenes/01-open.html", "duration": 5 },
    { "id": "s2", "inline": "<!doctype html><html>…</html>", "duration": 3.5 }
  ],
  "audio": {
    "sampleRate": 44100, "seed": 20240612,
    "code": "async (ctx, kit, info) => { kit.pad({ chord: [110, 164.81, 220] }); kit.chime({ start: 5.8 }) }",
    "files": [{ "path": "assets/music.mp3", "start": 0, "gain": 0.6, "loop": true }]
  },
  "render": { "preset": "ultrafast", "crf": 18, "workers": 2, "out": "out/my-video.mp4" }
}
```

- `scenes[].html` is a file path relative to the project; `inline` embeds the HTML instead.
- `duration` is seconds; total = sum. `fps` defaults to 30, `capture` to `jpeg` (PNG is sharper but ~2× slower).
- `audio.code` is an **expression** returning an async function `(ctx, kit, info)`, or use
  `audio.body` for a raw function body. `info = { duration, sampleRate, width, height, fps }`.
- `audio.files` are mixed by ffmpeg with `start` (seconds), `gain`, and optional `loop`.

## Scene contract — deterministic frames

The renderer injects a harness before your scene scripts and, for every frame, calls:

```js
window.__avgSeek(milliseconds, seconds)
```

Order of effects per frame: your optional `window.__seek(seconds, ms)` hook runs first, then
**all CSS/Web-Animations are paused and seeked to that exact time**. That means ordinary
`@keyframes` animations are frame-accurate for free — no timing drift, no reliance on wall clock.

Rules for scenes:

- Drive anything imperative from `window.__seek(seconds)` (text typing, counters, canvas drawing).
- Never use `Date.now()`, `requestAnimationFrame` deltas, or unseeded `Math.random()` for timeline
  state — renders must be reproducible. A seeded PRNG is fine (see the demo scenes).
- CSS `transition` is not seekable — use `@keyframes` with `animation` instead.
- Keep the page free of scrollbars; the harness forces `margin:0; overflow:hidden`.
- The renderer waits for `document.fonts.ready` and all `<img>` before the first frame of a scene.

## Sound effects written as code

The audio program runs offline (faster than real time) inside the page. `kit` helpers (all times in
seconds, positions absolute on the project timeline):

| helper | purpose |
| --- | --- |
| `kit.tone({freq,to,start,dur,gain,type,attack,release,pan,filter,wet,detune})` | oscillator with ADSR; `to` glides pitch |
| `kit.noise({start,dur,type,freq,to,q,gain,pan,wet})` | filtered noise hit (impact, wind, riser) |
| `kit.kick({start,gain,freq,to,dur})` / `kit.snare({...})` / `kit.hat({...})` | drum kit |
| `kit.bell({freq,start,dur,gain,ratio,index,pan,wet})` | FM bell |
| `kit.chime({notes:[f...],start,step,dur,gain})` | arpeggiated bells |
| `kit.pad({chord:[f...],start,dur,gain,cutoff,open,type,wet})` | filtered evolving pad |
| `kit.whoosh({start,dur,from,to,gain,q})` | band-passed noise sweep |
| `kit.impact({start,gain,low})` | sub boom + noise burst |
| `kit.blip({freq,start,dur,gain})` | UI click |
| `kit.typing({start,count,step,gain})` | dialogue typing clicks (seeded random) |
| `kit.seq({notes,start,step,dur,type,gain})` | stepped melody |
| `kit.lfo({rate,depth,target,start,dur})` | modulate any AudioParam |
| `kit.fadeMaster({in,out})` | master fade in/out over the whole timeline |
| `kit.hz('A4')` | note name → frequency |
| `kit.send(node, wet)` / `kit.master` / `kit.reverbIn` | reverb send and master bus |
| `kit.rng()` / `kit.rand(min,max)` / `kit.pick(list)` | seeded randomness (stable re-renders) |

The master bus ends in a limiter, so aggressive layering stays clean. Example:

```js
async (ctx, kit, info) => {
  kit.pad({ chord: [110, 164.81, 220, 329.63], start: 0, dur: 5.2, gain: .085, cutoff: 620, wet: .55 })
  kit.noise({ start: 0, dur: 5.2, type: 'lowpass', freq: 380, gain: .045 })
  kit.typing({ start: .92, count: 25, step: .08, gain: .06 })
  kit.whoosh({ start: 4.5, dur: 1.1, from: 300, to: 4200, gain: .22 })
  kit.impact({ start: 5.0, gain: .32 })
  kit.chime({ start: 5.82, notes: [523.25, 659.25, 783.99, 1046.5], gain: .16 })
  kit.fadeMaster({ in: .5, out: 1 })
}
```

To iterate on sound alone, render only the program: `node bin/render.mjs audio <project> --out out/audio.wav`.

## Existing video / image inputs

Besides generating scenes from scratch, the engine can ingest media:

```powershell
node bin/render.mjs probe  clip.mp4                        # duration / resolution / fps / codecs
node bin/render.mjs frames clip.mp4 --fps 2 --out frames/  # sample frames to PNG files
node bin/render.mjs frames clip.mp4 --times 0.5,3,7.25 --out frames/
node bin/render.mjs sheet  clip.mp4 --fps 1 --cols 4 --rows 3 --out sheet.jpg
node bin/render.mjs analyze clip.mp4 --fps 2 --out report.json
node bin/render.mjs overlay clip.mp4 --image logo.png --x 40 --y 40 --width 220 --opacity .9 --start 1 --end 6 --out out/logo.mp4
node bin/render.mjs image  pic.png --width 1280 --height 720 --crop 1280:720 --format jpeg --out out/pic.jpg
```

Inside DSH the same operations are tools: `media_probe`, `media_frames`, `media_analyze`,
`media_overlay`, `media_image`, `media_review`.

### Frame-by-frame analysis

`media_analyze` (or the `analyze` command) returns a machine report, not a guess:

- `samples[]` — per-sample luma + saturation timeline (`fps` controls sampling, default 2/s)
- `cuts[]` — hard cuts with ffmpeg scene scores (threshold configurable, lower = more sensitive)
- `silence[]` — silence spans from `silencedetect`
- `volume` — mean/max dB from `volumedetect`
- `summary.verdict` — e.g. `dark, gentle motion, 3 hard cut(s)`

With `vision: true` the tool also builds a 4×3 contact sheet and asks the vision model to read the
timeline cell by cell, merging the numbers with a narrative reading. For arbitrary frames, use
`media_review(images=[...])` directly — that is the general “look at these pictures” entry point.

### Compositing images onto footage

`media_overlay` shells out to ffmpeg `overlay`, so it is fast and lossless outside the overlay region:

```json
[{ "path": "logo.png", "x": 40, "y": 40, "width": 220, "opacity": 0.9, "start": 1, "end": 6 },
 { "path": "pip.png", "x": "(W-w)/2", "y": "H-h-48", "width": 360 }]
```

`x`/`y` accept numbers or ffmpeg expressions. Base may be a still image (then pass `duration` + `fps`
to get a video out). Original audio is re-encoded to AAC and kept.

### Video as a scene background

A scene can play a real video under HTML text and images — this is how you “put images on top of
existing footage” with pixel-level control (titles, PiP boxes, masks, animation):

```html
<video id="bg" muted playsinline preload="auto" src="../assets/bg.mp4"></video>
<script>
  window.__seek = (seconds) => {
    window.__avgSeekVideo('#bg', seconds, { loop: false })   // exact video seek
  }
</script>
```

`__avgSeekVideo` pauses the element, sets `currentTime`, and registers the decode wait; the renderer
awaits `window.__avgFlush()` before capturing, so each frame is the *decoded* frame for that time
(verified: rendered frame vs. source frame PSNR ≈ 39–41 dB at both ends of the clip).
Combine it with `import`+`<img>` for PiP overlays, gradients/`backdrop` for veils, and the audio
program for a new soundtrack.

## Images and other assets

Scenes are loaded from `file://` with `--allow-file-access-from-files`, so relative asset paths work.
Assets are copied into the project with:

```powershell
node bin/render.mjs import examples/avg-demo/project.json C:\path\bg.png C:\path\portrait.png
```

`import` writes `<project>/assets/<name>` and returns, per scene, the exact reference to paste —
because **a scene resolves `src` against its own directory** (`scenes/`, or `.render/` for inline
scenes), not against the project root:

```json
"sceneSnippet": "<img src=\"../assets/shot.png\" alt=\"\" />"
```

Use `object-fit: cover` for backgrounds, pre-size images near the frame resolution, and remember
that an image which fails to load renders as empty space (the renderer still succeeds — check a still
or use `video_review` to confirm the asset is actually visible).

## Vision review loop

- `video_frame` / `node bin/render.mjs frame --at T` renders one PNG for inspection.
- `video_review` renders several frames and asks the **vision model** to critique them
  (this deployment resolves `deepseek-official/deepseek-v4-flash-vision-exp` automatically by
  looking for a model that advertises the `image` input modality). Pass `provider` + `model` to
  force a specific route. If no vision-capable model is configured, it returns the frame paths so a
  vision-capable agent can `read_image` them instead.

Iterate: render a still → look → adjust HTML/CSS → render again. Only render the full video when the
stills look right. A useful prompt shape: “review composition, text legibility, colour, and anything
visibly broken; be concrete”.

## Performance notes (measured on a 2-core i5-7200U)

- 1280×720, 30 fps, 2 workers: ≈180 ms/frame ⇒ an 8.5 s clip (255 frames) renders in ≈47 s.
- A `<video>` scene background costs ≈540 ms/frame (每帧都要 seek + 解码), so use 1 worker and a
  lower fps/short duration for drafts; `media_overlay` is far cheaper when you only need to stamp
  images onto footage.
- Render as a detached process, so the GUI/agent never blocks; progress arrives as `@@PROGRESS` lines.
- Expensive CSS in software rasterization: `backdrop-filter` (can also stall frame capture), large
  blurs, many `filter` layers, hundreds of animated elements. Prefer gradients, transform/opacity
  animations, and ≤100 animated nodes.
- `capture: "png"` is sharper for small text but ~2× slower; `jpeg` + `quality: 95` is usually invisible
  after H.264 encoding.
- Lower `fps` (24), resolution (960×540), or the scene count for drafts; render the final pass at full quality.

## Known pitfalls

- `Page.captureScreenshot` can hang when a fully paused page never produces a compositor frame.
  The engine mitigates this by ticking a timer inside the page before each capture and retrying —
  keep that in mind before removing the `pump()` calls.
- `backdrop-filter` combined with a paused page is the classic way to stall a capture.
- If a render stalls: run with `DSH_STUDIO_DEBUG=1` and read the `[studio]` lines; stray `chrome.exe`
  processes from an earlier run can also slow frames down (kill them).
- Windows path quoting: pass absolute paths; the CLI resolves relative paths against the project dir.
