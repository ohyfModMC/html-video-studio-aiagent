import { defineTool } from '@deepseek-ai/dsh-tools'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * HTML/AVG video studio — Host half.
 *
 * Bundles the studio engine that ships inside this package (`engine/`, an exact
 * copy of `bin/` + `lib/` + `assets/` from the repository root, produced by
 * `pnpm build:sync`) and exposes it to the agent as tools. Every path is derived
 * from this module's own location, so the package works from `dsh plugin add`,
 * from a git checkout, or from any other install directory.
 *
 * @module @dsh/html-video-studio
 */

/** Absolute path of this package's directory (no hard-coded install path). */
const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)))
const ENGINE_DIR = join(PACKAGE_DIR, 'engine')
const CLI = join(ENGINE_DIR, 'bin', 'render.mjs')
const DEFAULT_PROJECT = join(ENGINE_DIR, 'examples', 'avg-demo', 'project.json')

const name = 'html-video-studio'

/** Hard dependencies: the tools registry plus the timer helpers. */
const inject = ['tools', 'timer']

const nowIso = () => new Date().toISOString()

/** One-shot process state shared by the tool handlers. */
const state = {
  project: DEFAULT_PROJECT,
  progress: null,
  last: null,
  running: false,
  error: null,
  task: null,
  infoCache: null,
  scenesCache: null,
}

function requireEngine() {
  if (!existsSync(CLI)) {
    throw new Error(`engine not found at ${CLI} — run "pnpm build:sync" in the package repository to regenerate engine/`)
  }
}

/** The runtime Node binary that is already running this plugin (always present). */
function nodeExecutable() {
  return process.execPath
}

/** Run the studio CLI, streaming `@@PROGRESS {...}` lines to onProgress. */
async function runCli(args, ctx, options = {}) {
  requireEngine()
  const subprocess = ctx.get('subprocess')
  if (subprocess === undefined) throw new Error('the subprocess service is unavailable in this profile')
  const timeoutMs = options.timeoutMs ?? 30 * 60 * 1000
  const handle = subprocess.spawn({
    argv: [nodeExecutable(), CLI, ...args],
    cwd: ENGINE_DIR,
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: 8 << 20, spill: { maxBytes: 64 << 20 } },
      stderr: { maxBytes: 2 << 20, spill: { maxBytes: 16 << 20 } },
    },
    graceMs: 4000,
  })
  let stdoutOffset = 0
  let stderrOffset = 0
  let stdout = ''
  let stderr = ''
  const pump = () => {
    const out = handle.collected.stdout
    if (out !== undefined) {
      const read = out.readFrom(stdoutOffset)
      stdoutOffset = read.nextOffset
      stdout += read.text
    }
    const err = handle.collected.stderr
    if (err !== undefined) {
      const read = err.readFrom(stderrOffset)
      stderrOffset = read.nextOffset
      stderr += read.text
      if (options.onProgress !== undefined) {
        for (const line of read.text.split('\n')) {
          const match = /^@@PROGRESS (\{.*\})$/.exec(line.trim())
          if (match !== null) {
            try {
              options.onProgress(JSON.parse(match[1]))
            } catch {
              /* ignore a malformed progress line */
            }
          }
        }
      }
    }
  }
  let settled = false
  const startedAt = Date.now()
  const done = handle.done.then((outcome) => {
    settled = true
    return outcome
  })
  while (!settled) {
    if (Date.now() - startedAt > timeoutMs) {
      handle.terminate()
      pump()
      throw new Error(`command timed out after ${Math.round(timeoutMs / 1000)}s: ${args.join(' ')}`)
    }
    await ctx.timeout(120)
    pump()
  }
  pump()
  const outcome = await done
  return { code: outcome.exitCode, stdout, stderr }
}

function parseJson(text) {
  const trimmed = String(text ?? '').trim()
  if (trimmed.length === 0) return null
  const start = trimmed.indexOf('{')
  if (start === -1) return null
  try {
    return JSON.parse(trimmed.slice(start))
  } catch {
    return null
  }
}

async function cliJson(args, ctx, options) {
  const result = await runCli(args, ctx, options)
  const parsed = parseJson(result.stdout)
  if (result.code !== 0) {
    const detail = parsed?.error ?? (result.stderr || result.stdout).slice(-900)
    throw new Error(`studio command failed (${result.code}): ${detail}`)
  }
  if (parsed === null) throw new Error(`studio command returned no JSON: ${result.stdout.slice(-500)}`)
  return parsed
}

async function loadInfo(ctx, project) {
  return await cliJson(['state', project ?? state.project], ctx)
}

function startRenderTask(ctx, options = {}) {
  if (state.task !== null) return state.task
  state.running = true
  state.error = null
  state.progress = { phase: 'starting', written: 0, total: 0, at: nowIso() }
  const args = ['render', options.project ?? state.project, '--progress-json']
  if (options.out !== undefined) args.push('--out', String(options.out))
  if (options.workers !== undefined && options.workers !== null && options.workers !== '') args.push('--workers', String(options.workers))
  if (options.noAudio === true) args.push('--no-audio')
  state.task = runCli(args, ctx, {
    timeoutMs: options.timeoutMs ?? 45 * 60 * 1000,
    onProgress: (progress) => {
      state.progress = { ...progress, at: nowIso() }
    },
  })
    .then((result) => {
      const parsed = parseJson(result.stdout)
      if (result.code !== 0 || parsed === null) {
        const detail = parsed?.error ?? (result.stderr || result.stdout).slice(-1200)
        const error = new Error(`render failed (${result.code}): ${detail}`)
        state.error = String(error.message)
        throw error
      }
      state.last = { ...parsed, finishedAt: nowIso() }
      state.progress = { phase: 'done', written: parsed.frames, total: parsed.frames, at: nowIso() }
      return state.last
    })
    .finally(() => {
      state.running = false
      state.task = null
    })
  return state.task
}

/* ---------------- vision helpers ---------------- */

function sniffMediaType(bytes) {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length > 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  if (bytes.length > 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
  return null
}

const SIMPLE_VISION_PROMPT = '请逐格描述这张联系表里的画面内容（场景、运动、文字），并指出空帧或突兀的跳变。中文、分点、简明。'

async function pickVisionRoute(llm) {
  for (const provider of llm.listProviders()) {
    let models = []
    try {
      models = await llm.listModels(provider.id)
    } catch {
      models = []
    }
    for (const model of models) {
      if ((model.inputModalities ?? []).includes('image')) return { provider: provider.id, model: model.id }
    }
  }
  return null
}

async function streamVision(ctx, route, content, maxTokens) {
  const llm = ctx.get('llm')
  let text = ''
  let fallback = ''
  let failure = null
  for await (const chunk of llm.stream({ provider: route.provider, model: route.model, messages: [{ role: 'user', content }], maxTokens })) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') fallback += chunk.block.text
    if (chunk.type === 'finish' && (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted')) failure = chunk.reason.failure ?? chunk.reason
  }
  return { text: (text.length > 0 ? text : fallback).trim(), failure }
}

/**
 * Send image files to a vision-capable model on this deployment.
 * Returns `{ ok:false, frames }` when no vision model is configured, so the
 * caller can still hand the paths to a human or another agent.
 */
async function reviewImages(ctx, imagePaths, question, explicit) {
  const llm = ctx.get('llm')
  const attachments = ctx.get('attachments')
  const fs = ctx.get('fs')
  if (llm === undefined || attachments === undefined || fs === undefined) {
    return { ok: false, reason: 'llm/attachments/fs services are unavailable in this profile', frames: imagePaths }
  }
  const route = explicit?.provider && explicit?.model ? { provider: explicit.provider, model: explicit.model } : await pickVisionRoute(llm)
  if (route === null) {
    return {
      ok: false,
      reason: 'no vision-capable model is configured (no model advertises image input)',
      hint: 'The images are on disk — configure a vision model in Settings, or let a vision-capable agent read them.',
      frames: imagePaths,
    }
  }
  const refs = []
  for (const imagePath of imagePaths) {
    const target = await fs.resolve(imagePath)
    const bytes = await fs.readBytes(target, undefined, 25 << 20)
    const mediaType = sniffMediaType(bytes)
    if (mediaType === null) throw new Error(`unsupported image bytes: ${imagePath}`)
    refs.push(await attachments.saveImage({ data: bytes, mediaType, name: basename(imagePath) }))
  }
  const imageBlocks = refs.map((attachment) => ({ type: 'image', attachment }))
  const ask = question ?? 'Review these frames: composition, text legibility, colour, and anything visibly broken. Concrete and terse.'
  let run = await streamVision(ctx, route, [{ type: 'text', text: ask }, ...imageBlocks], 1600)
  if (run.failure !== null) {
    return { ok: false, reason: 'vision model call failed', failure: String(run.failure.code ?? run.failure.message ?? JSON.stringify(run.failure)), frames: imagePaths }
  }
  let usedQuestion = ask
  if (run.text.length === 0) {
    // Some models return nothing for elaborate prompts: retry once, minimal.
    usedQuestion = SIMPLE_VISION_PROMPT
    run = await streamVision(ctx, route, [{ type: 'text', text: usedQuestion }, ...imageBlocks], 1200)
  }
  if (run.text.length === 0) return { ok: false, reason: 'vision model returned no text', model: `${route.provider}/${route.model}`, frames: imagePaths }
  return { ok: true, model: `${route.provider}/${route.model}`, frames: imagePaths, question: usedQuestion, review: run.text }
}

/* ---------------- plugin ---------------- */

/**
 * Register the studio tools on the agent that mounts this plugin.
 * @param ctx - agent context carrying `tools` (and optionally `subprocess`).
 */
function apply(ctx) {
  const jsonOut = () => ({
    schema: { type: 'json' },
    render: (_args, output) => [{ type: 'text', text: JSON.stringify(output, null, 2) }],
  })

  const tool = (definition) => {
    ctx.tools.register(defineTool(definition))
  }

  tool({
    name: 'video_studio_info',
    description: 'Report the html-video-studio environment (headless Chrome + ffmpeg), the engine directory, the project timeline, the last render result and live progress. Read this before rendering.',
    parameters: {
      project: { type: 'string', description: 'Optional path to a project.json. Defaults to the bundled AVG demo project.' },
    },
    output: jsonOut(),
    async execute(args) {
      const info = await loadInfo(ctx, args.project)
      state.infoCache = info
      return { ...info, engineDir: ENGINE_DIR, project: { ...info.project, engineDir: ENGINE_DIR }, last: state.last, progress: state.progress, running: state.running, error: state.error }
    },
  })

  tool({
    name: 'video_render',
    description: 'Render an HTML/AVG project to MP4: frame-accurate HTML scenes to H.264 with an optional Web-Audio sound program. Scenes may embed <video> backgrounds (seeked via window.__avgSeekVideo) and <img> overlays. Runs detached in a background process, so the GUI stays responsive; waits for the result by default.',
    parameters: {
      project: { type: 'string', description: 'Path to project.json. Defaults to the bundled AVG demo.' },
      out: { type: 'string', description: 'Optional output .mp4 path (relative paths resolve against the project directory).' },
      workers: { type: 'number', description: 'Parallel headless Chrome workers (1-4). Default: half the logical cores.' },
      noAudio: { type: 'boolean', description: 'Render a silent video and skip the audio program.' },
      waitMs: { type: 'number', description: 'How long this call waits before returning a running status. Default 600000 (10 min).' },
    },
    output: jsonOut(),
    async execute(args) {
      const startedAt = Date.now()
      const task = startRenderTask(ctx, {
        project: args.project || state.project,
        out: args.out,
        workers: args.workers,
        noAudio: args.noAudio === true,
      })
      const waitMs = typeof args.waitMs === 'number' && args.waitMs > 0 ? args.waitMs : 600000
      let result = null
      const raced = await Promise.race([
        task.then((value) => { result = value; return 'done' }),
        task.catch((error) => { result = { ok: false, error: String(error.message ?? error) }; return 'done' }),
        ctx.timeout(waitMs).then(() => 'timeout'),
      ])
      if (raced === 'timeout') {
        return { ok: false, status: 'running', message: `still rendering after ${Math.round((Date.now() - startedAt) / 1000)}s; call video_studio_job for progress`, progress: state.progress }
      }
      return result
    },
  })

  tool({
    name: 'video_studio_job',
    description: 'Read the live render job: progress (frames written/total, fps, ETA), the last completed result, and any error. Poll after video_render returns a running status.',
    parameters: {},
    output: jsonOut(),
    async execute() {
      return { running: state.running, progress: state.progress, last: state.last, error: state.error }
    },
  })

  tool({
    name: 'video_frame',
    description: 'Render exactly one frame of a project at a given time to PNG and return its path.',
    parameters: {
      project: { type: 'string', description: 'Path to project.json. Defaults to the bundled AVG demo.' },
      at: { type: 'number', required: true, description: 'Time in seconds from the start of the project.' },
      out: { type: 'string', description: 'Optional PNG output path.' },
    },
    output: jsonOut(),
    async execute(args) {
      const frameArgs = ['frame', args.project || state.project, '--at', String(args.at)]
      if (args.out !== undefined) frameArgs.push('--out', String(args.out))
      return await cliJson(frameArgs, ctx)
    },
  })

  tool({
    name: 'video_review',
    description: 'Render frames of a project and ask the vision model on this deployment to review them. Without a vision model it returns the frame paths.',
    parameters: {
      project: { type: 'string', description: 'Path to project.json. Defaults to the bundled AVG demo.' },
      at: { type: 'json', description: 'Array of times in seconds to review (default [1]).' },
      question: { type: 'string', description: 'Optional custom review prompt.' },
      provider: { type: 'string', description: 'Optional explicit provider route for the vision call.' },
      model: { type: 'string', description: 'Optional explicit model id for the vision call.' },
    },
    output: jsonOut(),
    async execute(args) {
      const times = Array.isArray(args.at) && args.at.length > 0 ? args.at : [1]
      const frames = []
      for (const time of times) {
        const result = await cliJson(['frame', args.project || state.project, '--at', String(time)], ctx)
        frames.push(result.out)
      }
      return await reviewImages(ctx, frames, args.question, { provider: args.provider, model: args.model })
    },
  })

  tool({
    name: 'video_import_image',
    description: 'Copy image files into a project assets/ directory and return the per-scene reference to use in scene HTML (usually ../assets/x.png).',
    parameters: {
      project: { type: 'string', description: 'Path to project.json. Defaults to the bundled AVG demo.' },
      images: { type: 'json', required: true, description: 'Array of absolute or workspace-relative image file paths.' },
    },
    output: jsonOut(),
    async execute(args) {
      const list = Array.isArray(args.images) ? args.images : [args.images]
      return await cliJson(['import', args.project || state.project, ...list.map(String)], ctx)
    },
  })

  tool({
    name: 'media_probe',
    description: 'Probe an existing video or image with ffprobe: duration, resolution, fps, frame count, codecs, audio layout, bitrate.',
    parameters: {
      input: { type: 'string', required: true, description: 'Absolute path to a video or image file.' },
    },
    output: jsonOut(),
    async execute(args) {
      return await cliJson(['probe', String(args.input)], ctx)
    },
  })

  tool({
    name: 'media_frames',
    description: 'Extract frames from an existing video as image files, sampling at `fps` or at explicit `times`.',
    parameters: {
      input: { type: 'string', required: true, description: 'Absolute path to a video file.' },
      fps: { type: 'number', description: 'Sampling rate in frames per second (default 2).' },
      times: { type: 'json', description: 'Array of exact times in seconds; overrides fps.' },
      width: { type: 'number', description: 'Optional output width in pixels.' },
      format: { type: 'string', description: 'png (default) or jpeg.' },
      out: { type: 'string', description: 'Optional output directory.' },
    },
    output: jsonOut(),
    async execute(args) {
      const list = ['frames', String(args.input)]
      if (typeof args.fps === 'number') list.push('--fps', String(args.fps))
      if (Array.isArray(args.times) && args.times.length > 0) list.push('--times', args.times.map(String).join(','))
      if (typeof args.width === 'number') list.push('--width', String(args.width))
      if (typeof args.format === 'string') list.push('--format', args.format)
      if (typeof args.out === 'string') list.push('--out', args.out)
      return await cliJson(list, ctx)
    },
  })

  tool({
    name: 'media_analyze',
    description: 'Frame-by-frame analysis of an existing video: per-sample luma/saturation timeline, hard-cut detection with scene scores, silence spans, and mean/max loudness. vision=true also builds a contact sheet and asks the vision model for a shot-by-shot reading.',
    parameters: {
      input: { type: 'string', required: true, description: 'Absolute path to a video file.' },
      fps: { type: 'number', description: 'Analysis sampling rate (default 2 per second).' },
      sceneThreshold: { type: 'number', description: 'Cut-detection sensitivity 0..1 (default 0.3).' },
      vision: { type: 'boolean', description: 'Also build a contact sheet and let the vision model describe the timeline.' },
      question: { type: 'string', description: 'Optional vision prompt override.' },
      out: { type: 'string', description: 'Optional JSON report output path.' },
    },
    output: jsonOut(),
    async execute(args) {
      const list = ['analyze', String(args.input)]
      if (typeof args.fps === 'number') list.push('--fps', String(args.fps))
      if (typeof args.sceneThreshold === 'number') list.push('--scene-threshold', String(args.sceneThreshold))
      if (typeof args.out === 'string') list.push('--out', args.out)
      const analysis = await cliJson(list, ctx)
      if (args.vision !== true) return analysis
      let sheet
      try {
        sheet = await cliJson(['sheet', String(args.input), '--fps', '1', '--cols', '4', '--rows', '3', '--width', '360'], ctx)
      } catch (error) {
        return { ...analysis, vision: { ok: false, reason: String(error.message ?? error) } }
      }
      const cutTimes = (analysis.cuts ?? []).map((cut) => `${cut.t.toFixed(2)}s`).join('、') || '无明显硬切'
      const prompt = args.question ?? (
        `下面是一段约 ${Math.round(analysis.duration)} 秒视频的联系表，按每秒一帧采样，从左到右、从上到下阅读。`
        + `机器分析：${analysis.summary?.verdict ?? ''}，硬切在 ${cutTimes}。`
        + '请逐格描述画面内容（场景、运动、屏幕上的文字），并指出空帧、破损帧或突兀的跳变。中文、分点、简明。'
      )
      const vision = await reviewImages(ctx, [sheet.out], prompt, {})
      return { ...analysis, sheet: sheet.out, vision }
    },
  })

  tool({
    name: 'media_overlay',
    description: 'Composite image overlays onto an existing video (or a still image) with position, width, opacity and a time window, encoding H.264 with the original audio.',
    parameters: {
      base: { type: 'string', required: true, description: 'Absolute path to the base video or image.' },
      overlays: { type: 'json', required: true, description: 'Array like [{path,x,y,width,height,opacity,start,end}]. x/y accept numbers or ffmpeg expressions.' },
      out: { type: 'string', description: 'Optional output .mp4 path.' },
      duration: { type: 'number', description: 'Duration in seconds when the base is a still image.' },
      fps: { type: 'number', description: 'Output fps when the base is a still image.' },
    },
    output: jsonOut(),
    async execute(args) {
      const overlays = Array.isArray(args.overlays) ? args.overlays : []
      if (overlays.length === 0) throw new Error('overlays must be a non-empty array')
      const list = ['overlay', String(args.base), '--spec', JSON.stringify(overlays)]
      if (typeof args.out === 'string') list.push('--out', args.out)
      if (typeof args.duration === 'number') list.push('--duration', String(args.duration))
      if (typeof args.fps === 'number') list.push('--fps', String(args.fps))
      return await cliJson(list, ctx)
    },
  })

  tool({
    name: 'media_image',
    description: 'Process one still image with ffmpeg: resize, crop, rotate, and convert format/quality.',
    parameters: {
      input: { type: 'string', required: true, description: 'Absolute path to an image file.' },
      width: { type: 'number', description: 'Target width (keeps aspect if height is omitted).' },
      height: { type: 'number', description: 'Target height.' },
      crop: { type: 'string', description: 'Crop size as "W:H" applied before scaling.' },
      rotate: { type: 'number', description: 'Rotation in degrees (90/180/270 are exact).' },
      format: { type: 'string', description: 'png | jpeg | webp.' },
      quality: { type: 'number', description: 'Encoder quality 1-100 for jpeg/webp.' },
      out: { type: 'string', description: 'Optional output path.' },
    },
    output: jsonOut(),
    async execute(args) {
      const list = ['image', String(args.input)]
      if (typeof args.width === 'number') list.push('--width', String(args.width))
      if (typeof args.height === 'number') list.push('--height', String(args.height))
      if (typeof args.crop === 'string') list.push('--crop', args.crop)
      if (typeof args.rotate === 'number') list.push('--rotate', String(args.rotate))
      if (typeof args.format === 'string') list.push('--format', args.format)
      if (typeof args.quality === 'number') list.push('--quality', String(args.quality))
      if (typeof args.out === 'string') list.push('--out', args.out)
      return await cliJson(list, ctx)
    },
  })

  tool({
    name: 'media_review',
    description: 'Send arbitrary image files (extracted frames, contact sheets, edited stills) to the vision model for review. This is how an existing video gets analysed frame by frame once frames are on disk.',
    parameters: {
      images: { type: 'json', required: true, description: 'Array of absolute image paths.' },
      question: { type: 'string', description: 'Optional review prompt.' },
      provider: { type: 'string', description: 'Optional explicit provider route.' },
      model: { type: 'string', description: 'Optional explicit model id.' },
    },
    output: jsonOut(),
    async execute(args) {
      const images = Array.isArray(args.images) ? args.images.map(String) : [String(args.images)]
      if (images.length === 0) throw new Error('images must be a non-empty array')
      return await reviewImages(ctx, images, args.question, { provider: args.provider, model: args.model })
    },
  })

  tool({
    name: 'media_clip_frames',
    description: 'Pre-extract the frames of a clip once so an HTML scene can "play" it at render speed (window.__avgPlayClip / background-image), instead of seeking a <video> on every frame. Returns the frame directory and a URL prefix.',
    parameters: {
      input: { type: 'string', required: true, description: 'Absolute path to a video file.' },
      fps: { type: 'number', description: 'Frames per second to keep (default 24).' },
      width: { type: 'number', description: 'Optional output width in pixels.' },
      start: { type: 'number', description: 'Optional start offset in seconds.' },
      duration: { type: 'number', description: 'Optional clip length in seconds.' },
      out: { type: 'string', description: 'Optional output directory for the frames.' },
    },
    output: jsonOut(),
    async execute(args) {
      const list = ['clip', String(args.input)]
      if (typeof args.fps === 'number') list.push('--fps', String(args.fps))
      if (typeof args.width === 'number') list.push('--width', String(args.width))
      if (typeof args.start === 'number') list.push('--start', String(args.start))
      if (typeof args.duration === 'number') list.push('--duration', String(args.duration))
      if (typeof args.out === 'string') list.push('--out', args.out)
      return await cliJson(list, ctx)
    },
  })

  try {
    requireEngine()
  } catch (error) {
    // Keep the plugin loadable: the tools report the missing engine themselves.
    ctx.logger?.warn?.(error.message)
  }
}

export { apply, inject, name }
