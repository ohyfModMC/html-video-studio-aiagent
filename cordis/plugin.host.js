const STUDIO_DIR = 'G:\\Deepseek\\html-video-studio'
const CLI = STUDIO_DIR + '\\bin\\render.mjs'
const DEFAULT_PROJECT = STUDIO_DIR + '\\examples\\avg-demo\\project.json'
const NODE_CANDIDATES = [
  'E:\\Program Files\\DeepSeek Harness\\resources\\runtime-node\\node.exe',
  'E:\\nvm4w\\nodejs\\node.exe',
]

const SIMPLE_VISION_PROMPT = '请逐格描述这张联系表里的画面内容（场景、运动、文字），并指出空帧或突兀的跳变。中文、分点、简明。'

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

const nowIso = () => new Date().toISOString()

async function resolveNode(subprocess) {
  for (let i = 0; i < NODE_CANDIDATES.length; i++) {
    try {
      return await subprocess.resolveExecutable(NODE_CANDIDATES[i])
    } catch {
      /* next */
    }
  }
  return await subprocess.resolveExecutable('node')
}

async function runCli(args, ctx, options) {
  const opts = options || {}
  const subprocess = ctx.get('subprocess')
  if (subprocess === undefined) throw new Error('subprocess service is unavailable')
  const nodeExe = await resolveNode(subprocess)
  const timeoutMs = opts.timeoutMs || 30 * 60 * 1000
  const handle = subprocess.spawn({
    argv: [nodeExe, CLI].concat(args),
    cwd: STUDIO_DIR,
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: 8388608, spill: { maxBytes: 67108864 } },
      stderr: { maxBytes: 2097152, spill: { maxBytes: 16777216 } },
    },
    graceMs: 4000,
  })
  let stdoutOffset = 0
  let stderrOffset = 0
  let stdout = ''
  let stderr = ''
  const pump = () => {
    if (handle.collected.stdout !== undefined) {
      const read = handle.collected.stdout.readFrom(stdoutOffset)
      stdoutOffset = read.nextOffset
      stdout += read.text
    }
    if (handle.collected.stderr !== undefined) {
      const read = handle.collected.stderr.readFrom(stderrOffset)
      stderrOffset = read.nextOffset
      stderr += read.text
      if (opts.onProgress !== undefined) {
        const lines = read.text.split('\n')
        for (let i = 0; i < lines.length; i++) {
          const match = /^@@PROGRESS (\{.*\})$/.exec(lines[i].trim())
          if (match !== null) {
            try {
              opts.onProgress(JSON.parse(match[1]))
            } catch {
              /* ignore */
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
      throw new Error('command timed out after ' + Math.round(timeoutMs / 1000) + 's: ' + args.join(' '))
    }
    await ctx.timeout(120)
    pump()
  }
  pump()
  const outcome = await done
  return { code: outcome.exitCode, stdout: stdout, stderr: stderr }
}

function parseJson(text) {
  const trimmed = String(text === null || text === undefined ? '' : text).trim()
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
    const detail = parsed !== null && parsed.error !== undefined ? parsed.error : (result.stderr || result.stdout).slice(-800)
    throw new Error('studio command failed (' + result.code + '): ' + detail)
  }
  if (parsed === null) throw new Error('studio command returned no JSON: ' + result.stdout.slice(-500))
  return parsed
}

async function loadInfo(ctx, project) {
  return await cliJson(['state', project || state.project], ctx)
}

function startRenderTask(ctx, options) {
  const opts = options || {}
  if (state.task !== null) return state.task
  state.running = true
  state.error = null
  state.progress = { phase: 'starting', written: 0, total: 0, at: nowIso() }
  const args = ['render', opts.project || state.project, '--progress-json']
  if (opts.out !== undefined) args.push('--out', String(opts.out))
  if (opts.workers !== undefined && opts.workers !== null && opts.workers !== '') args.push('--workers', String(opts.workers))
  if (opts.noAudio === true) args.push('--no-audio')
  state.task = runCli(args, ctx, {
    timeoutMs: opts.timeoutMs || 45 * 60 * 1000,
    onProgress: (progress) => {
      state.progress = Object.assign({}, progress, { at: nowIso() })
    },
  })
    .then((result) => {
      const parsed = parseJson(result.stdout)
      if (result.code !== 0 || parsed === null) {
        const detail = parsed !== null && parsed.error !== undefined ? parsed.error : (result.stderr || result.stdout).slice(-1200)
        const error = new Error('render failed (' + result.code + '): ' + detail)
        state.error = String(error.message)
        throw error
      }
      state.last = Object.assign({}, parsed, { finishedAt: nowIso() })
      state.progress = { phase: 'done', written: parsed.frames, total: parsed.frames, at: nowIso() }
      return state.last
    })
    .finally(() => {
      state.running = false
      state.task = null
    })
  return state.task
}

async function pickVisionRoute(llm) {
  const providers = llm.listProviders()
  for (let i = 0; i < providers.length; i++) {
    const provider = providers[i]
    let models = []
    try {
      models = await llm.listModels(provider.id)
    } catch {
      models = []
    }
    for (let j = 0; j < models.length; j++) {
      const model = models[j]
      const modalities = model.inputModalities || []
      if (modalities.indexOf('image') !== -1) return { provider: provider.id, model: model.id, name: model.name || model.id }
    }
  }
  return null
}

function sniffMediaType(bytes) {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes.length > 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  if (bytes.length > 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif'
  return null
}

async function streamVision(ctx, route, content, maxTokens) {
  const llm = ctx.get('llm')
  let text = ''
  let fallback = ''
  let failure = null
  for await (const chunk of llm.stream({ provider: route.provider, model: route.model, messages: [{ role: 'user', content: content }], maxTokens: maxTokens })) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'block-end' && chunk.block !== undefined && chunk.block.type === 'text' && typeof chunk.block.text === 'string') fallback += chunk.block.text
    if (chunk.type === 'finish' && chunk.reason !== undefined && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
      failure = chunk.reason.failure || chunk.reason
    }
  }
  return { text: (text.length > 0 ? text : fallback).trim(), failure: failure }
}

async function reviewImages(ctx, imagePaths, question, explicit) {
  const llm = ctx.get('llm')
  const attachments = ctx.get('attachments')
  const fs = ctx.get('fs')
  if (llm === undefined || attachments === undefined || fs === undefined) {
    return { ok: false, reason: 'llm/attachments/fs services are unavailable in this session', frames: imagePaths }
  }
  const route = explicit !== null && explicit !== undefined && explicit.provider && explicit.model
    ? { provider: explicit.provider, model: explicit.model }
    : await pickVisionRoute(llm)
  if (route === null) {
    return {
      ok: false,
      reason: 'no vision-capable model is configured (no model advertises image input)',
      providers: llm.listProviders().map((p) => p.id),
      hint: 'Images are on disk; configure a vision model in Settings or let a vision-capable agent read_image them.',
      frames: imagePaths,
    }
  }
  const refs = []
  for (let i = 0; i < imagePaths.length; i++) {
    const target = await fs.resolve(imagePaths[i])
    const bytes = await fs.readBytes(target, undefined, 25165824)
    const mediaType = sniffMediaType(bytes)
    if (mediaType === null) throw new Error('unsupported image bytes: ' + imagePaths[i])
    refs.push(await attachments.saveImage({
      data: bytes,
      mediaType: mediaType,
      name: String(imagePaths[i]).split(/[\\/]/).pop(),
    }))
  }
  const imageBlocks = []
  for (let i = 0; i < refs.length; i++) imageBlocks.push({ type: 'image', attachment: refs[i] })
  const ask = question || 'Review these frames: composition, text legibility, colour, and anything visibly broken. Concrete and terse.'
  let run = await streamVision(ctx, route, [{ type: 'text', text: ask }].concat(imageBlocks), 1600)
  if (run.failure !== null) {
    return { ok: false, reason: 'vision model call failed', failure: String(run.failure.code || run.failure.message || JSON.stringify(run.failure)), frames: imagePaths }
  }
  let usedQuestion = ask
  if (run.text.length === 0) {
    usedQuestion = SIMPLE_VISION_PROMPT
    run = await streamVision(ctx, route, [{ type: 'text', text: usedQuestion }].concat(imageBlocks), 1200)
  }
  if (run.text.length === 0) {
    return { ok: false, reason: 'vision model returned no text', model: route.provider + '/' + route.model, frames: imagePaths }
  }
  return { ok: true, model: route.provider + '/' + route.model, frames: imagePaths, question: usedQuestion, review: run.text }
}

async function reviewFrames(ctx, framePaths, question, explicit) {
  return await reviewImages(ctx, framePaths, question, explicit)
}

return {
  inject: ['timer'],
  apply(ctx) {
    const jsonOut = () => ({
      schema: { type: 'json' },
      render: (args, output) => [{ type: 'text', text: JSON.stringify(output, null, 2) }],
    })

    harness.registerTool(ctx, harness.defineTool({
      name: 'video_studio_info',
      description: 'Report the html-video-studio environment (headless Chrome + ffmpeg) and the project timeline, plus the last render result and live progress. Also returns the engine directory it resolved, so a moved install is easy to confirm.',
      parameters: {
        project: { type: 'string', description: 'Optional path to a project.json. Defaults to the bundled AVG demo project.' },
      },
      output: jsonOut(),
      async execute(args) {
        const info = await loadInfo(ctx, args.project)
        state.infoCache = info
        return Object.assign({}, info, { studioDir: STUDIO_DIR, last: state.last, progress: state.progress, running: state.running, error: state.error })
      },
    }))

    harness.registerTool(ctx, harness.defineTool({
      name: 'video_render',
      description: 'Render an HTML/AVG project to MP4: frame-accurate HTML scenes to H.264 with an optional Web-Audio sound program. Scenes may embed <video> backgrounds (seeked via window.__avgSeekVideo) and <img> overlays. Runs detached; waits for the result by default.',
      parameters: {
        project: { type: 'string', description: 'Path to project.json. Defaults to the bundled AVG demo.' },
        out: { type: 'string', description: 'Optional output .mp4 path.' },
        workers: { type: 'number', description: 'Parallel headless Chrome workers (1-4).' },
        noAudio: { type: 'boolean', description: 'Render a silent video and skip the audio program.' },
        waitMs: { type: 'number', description: 'How long this call waits before returning a running status. Default 600000.' },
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
          task.catch((error) => { result = { ok: false, error: String(error.message || error) }; return 'done' }),
          ctx.timeout(waitMs).then(() => 'timeout'),
        ])
        if (raced === 'timeout') {
          return { ok: false, status: 'running', message: 'still rendering after ' + Math.round((Date.now() - startedAt) / 1000) + 's; poll with video_studio_job', progress: state.progress }
        }
        return result
      },
    }))

    harness.registerTool(ctx, harness.defineTool({
      name: 'video_studio_job',
      description: 'Read the live render job: progress, the last completed result, and any error.',
      parameters: {},
      output: jsonOut(),
      async execute() {
        return { running: state.running, progress: state.progress, last: state.last, error: state.error }
      },
    }))

    harness.registerTool(ctx, harness.defineTool({
      name: 'video_frame',
      description: 'Render exactly one frame of an HTML/AVG project at a given time to PNG and return its path.',
      parameters: {
        project: { type: 'string', description: 'Path to project.json.' },
        at: { type: 'number', required: true, description: 'Time in seconds from the start of the project.' },
        out: { type: 'string', description: 'Optional PNG output path.' },
      },
      output: jsonOut(),
      async execute(args) {
        const frameArgs = ['frame', args.project || state.project, '--at', String(args.at)]
        if (args.out !== undefined) frameArgs.push('--out', String(args.out))
        return await cliJson(frameArgs, ctx)
      },
    }))

    harness.registerTool(ctx, harness.defineTool({
      name: 'video_review',
      description: 'Render frames of a project and ask the vision model to review them. Without a vision model it returns the frame paths.',
      parameters: {
        project: { type: 'string', description: 'Path to project.json.' },
        at: { type: 'json', description: 'Array of times in seconds to review (default [1]).' },
        question: { type: 'string', description: 'Optional custom review prompt.' },
        provider: { type: 'string', description: 'Optional explicit provider route.' },
        model: { type: 'string', description: 'Optional explicit model id.' },
      },
      output: jsonOut(),
      async execute(args) {
        const times = Array.isArray(args.at) && args.at.length > 0 ? args.at : [1]
        const frames = []
        for (let i = 0; i < times.length; i++) {
          const result = await cliJson(['frame', args.project || state.project, '--at', String(times[i])], ctx)
          frames.push(result.out)
        }
        return await reviewFrames(ctx, frames, args.question, { provider: args.provider, model: args.model })
      },
    }))

    harness.registerTool(ctx, harness.defineTool({
      name: 'video_import_image',
      description: 'Copy image files into a project assets/ directory and return the per-scene reference to use in scene HTML (usually ../assets/x.png).',
      parameters: {
        project: { type: 'string', description: 'Path to project.json.' },
        images: { type: 'json', required: true, description: 'Array of absolute or workspace-relative image file paths.' },
      },
      output: jsonOut(),
      async execute(args) {
        const list = Array.isArray(args.images) ? args.images : [args.images]
        return await cliJson(['import', args.project || state.project].concat(list.map(String)), ctx)
      },
    }))

    harness.registerTool(ctx, harness.defineTool({
      name: 'media_probe',
      description: 'Probe an existing video or image with ffprobe: duration, resolution, fps, frame count, codecs, audio layout, bitrate.',
      parameters: {
        input: { type: 'string', required: true, description: 'Absolute path to a video or image file.' },
      },
      output: jsonOut(),
      async execute(args) {
        return await cliJson(['probe', String(args.input)], ctx)
      },
    }))

    harness.registerTool(ctx, harness.defineTool({
      name: 'media_frames',
      description: 'Extract frames from an existing video as image files, by sampling fps or at explicit times.',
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
    }))

    harness.registerTool(ctx, harness.defineTool({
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
        let sheet = null
        try {
          sheet = await cliJson(['sheet', String(args.input), '--fps', '1', '--cols', '4', '--rows', '3', '--width', '360'], ctx)
        } catch (error) {
          return Object.assign({}, analysis, { vision: { ok: false, reason: String(error.message || error) } })
        }
        const summary = analysis.summary || {}
        const cutTimes = (analysis.cuts || []).map((cut) => cut.t.toFixed(2) + 's').join('、') || '无明显硬切'
        const prompt = args.question || (
          '下面是一段约 ' + Math.round(analysis.duration) + ' 秒视频的联系表，按每秒一帧采样，从左到右、从上到下阅读。\n' +
          '机器分析：' + String(summary.verdict || '') + '，硬切在 ' + cutTimes + '。\n' +
          '请逐格描述画面内容（场景、运动、屏幕上的文字），并指出空帧、破损帧或突兀的跳变。中文、分点、简明。'
        )
        const vision = await reviewImages(ctx, [sheet.out], prompt, {})
        return Object.assign({}, analysis, { sheet: sheet.out, vision: vision })
      },
    }))

    harness.registerTool(ctx, harness.defineTool({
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
    }))

    harness.registerTool(ctx, harness.defineTool({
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
    }))

    harness.registerTool(ctx, harness.defineTool({
      name: 'media_review',
      description: 'Send arbitrary image files (extracted frames, contact sheets, edited stills) to the vision model for review. This is how you analyse an existing video frame by frame once frames are on disk.',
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
    }))

    harness.handle('studio/state', async (args) => {
      if (args !== null && args !== undefined && typeof args.project === 'string' && args.project.length > 0) {
        state.project = args.project
        state.infoCache = null
        state.scenesCache = null
      }
      let info = state.infoCache
      if (info === null) {
        try {
          info = await loadInfo(ctx)
          state.infoCache = info
        } catch (error) {
          return { ok: false, studioDir: STUDIO_DIR, error: String(error.message || error), project: null, last: state.last, progress: state.progress, running: state.running }
        }
      }
      return { ok: true, studioDir: STUDIO_DIR, env: info.env, project: info.project, progress: state.progress, last: state.last, running: state.running, error: state.error }
    })

    harness.handle('studio/scenes', async () => {
      if (state.scenesCache !== null) return state.scenesCache
      const payload = await cliJson(['scenes', state.project], ctx)
      state.scenesCache = payload
      return payload
    })

    harness.handle('studio/render', async (args) => {
      if (state.running) return { ok: false, status: 'running', progress: state.progress }
      const options = args || {}
      startRenderTask(ctx, {
        project: typeof options.project === 'string' ? options.project : state.project,
        workers: options.workers,
        out: options.out,
        noAudio: options.noAudio === true,
      }).catch(() => {})
      return { ok: true, status: 'started' }
    })

    harness.handle('studio/still', async (args) => {
      const time = args !== null && args !== undefined && typeof args.at === 'number' ? args.at : 0
      return await cliJson(['frame', state.project, '--at', String(time)], ctx)
    })

    harness.handle('studio/import', async (args) => {
      const images = args !== null && args !== undefined && Array.isArray(args.images) ? args.images : []
      if (images.length === 0) return { ok: false, error: 'images must be a non-empty array' }
      return await cliJson(['import', state.project].concat(images.map(String)), ctx)
    })

    harness.handle('media/probe', async (args) => {
      const input = args !== null && args !== undefined && typeof args.input === 'string' ? args.input : ''
      if (input.length === 0) return { ok: false, error: 'input path required' }
      try {
        return await cliJson(['probe', input], ctx)
      } catch (error) {
        return { ok: false, error: String(error.message || error) }
      }
    })

    harness.handle('media/analyze', async (args) => {
      const input = args !== null && args !== undefined && typeof args.input === 'string' ? args.input : ''
      if (input.length === 0) return { ok: false, error: 'input path required' }
      try {
        const list = ['analyze', input, '--fps', String(Number(args.fps) > 0 ? Number(args.fps) : 2)]
        const analysis = await cliJson(list, ctx)
        if (args.vision !== true) return analysis
        const sheet = await cliJson(['sheet', input, '--fps', '1', '--cols', '4', '--rows', '3', '--width', '360'], ctx)
        const vision = await reviewImages(ctx, [sheet.out], null, {})
        return Object.assign({}, analysis, { sheet: sheet.out, vision: vision })
      } catch (error) {
        return { ok: false, error: String(error.message || error) }
      }
    })

    harness.handle('media/sheet', async (args) => {
      const input = args !== null && args !== undefined && typeof args.input === 'string' ? args.input : ''
      if (input.length === 0) return { ok: false, error: 'input path required' }
      try {
        return await cliJson(['sheet', input, '--fps', '1', '--cols', '4', '--rows', '3', '--width', '360'], ctx)
      } catch (error) {
        return { ok: false, error: String(error.message || error) }
      }
    })

    harness.handle('media/review', async (args) => {
      const images = args !== null && args !== undefined && Array.isArray(args.images) ? args.images.map(String) : []
      if (images.length === 0) return { ok: false, error: 'images must be a non-empty array' }
      return await reviewImages(ctx, images, args.question, {})
    })

    console.log('html-video-studio host ready:', STUDIO_DIR)
  },
}
