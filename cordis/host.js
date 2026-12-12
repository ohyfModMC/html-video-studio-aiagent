/* Host half module mirror (the live copy is defined through cordis_define). */
const fs = require('node:fs')
const path = require('node:path')

/*
 * Location is discovered, not hard-coded:
 *   1. DSH_STUDIO_DIR (if it points at a folder containing bin/render.mjs)
 *   2. the folder this plugin's source mirror lives in, walked upwards to a bin/render.mjs
 *   3. G:\Deepseek\html-video-studio (this machine's install)
 */
function findStudioDir() {
  const looksLikeStudio = (dir) => {
    try {
      return fs.existsSync(path.join(dir, 'bin', 'render.mjs'))
    } catch {
      return false
    }
  }
  const fromEnv = process.env.DSH_STUDIO_DIR
  if (fromEnv && looksLikeStudio(fromEnv)) return path.resolve(fromEnv)
  let cursor = null
  try {
    cursor = path.dirname(require.resolve ? path.dirname(__filename) : '')
  } catch {
    cursor = null
  }
  try {
    if (typeof __dirname === 'string' && __dirname.length > 0) cursor = __dirname
  } catch {
    /* not available in every sandbox */
  }
  for (let depth = 0; cursor && depth < 6; depth++) {
    if (looksLikeStudio(cursor)) return cursor
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return 'G:\\Deepseek\\html-video-studio'
}

const STUDIO_DIR = findStudioDir()
const CLI = path.join(STUDIO_DIR, 'bin', 'render.mjs')
const DEFAULT_PROJECT = path.join(STUDIO_DIR, 'examples', 'avg-demo', 'project.json')
const NODE_CANDIDATES = [
  process.execPath,
  'E:\\Program Files\\DeepSeek Harness\\resources\\runtime-node\\node.exe',
  'E:\\nvm4w\\nodejs\\node.exe',
].filter((item) => typeof item === 'string' && item.length > 0)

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
  for (const candidate of NODE_CANDIDATES) {
    try {
      return await subprocess.resolveExecutable(candidate)
    } catch {
      /* try the next candidate */
    }
  }
  return await subprocess.resolveExecutable('node')
}

async function runCli(args, ctx, options = {}) {
  const subprocess = ctx.get('subprocess')
  if (subprocess === undefined) throw new Error('subprocess service is unavailable')
  const nodeExe = await resolveNode(subprocess)
  const timeoutMs = options.timeoutMs ?? 30 * 60 * 1000
  const handle = subprocess.spawn({
    argv: [nodeExe, CLI, ...args],
    cwd: STUDIO_DIR,
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: 4 << 20, spill: { maxBytes: 32 << 20 } },
      stderr: { maxBytes: 2 << 20, spill: { maxBytes: 16 << 20 } },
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
      if (options.onProgress !== undefined) {
        for (const line of read.text.split('\n')) {
          const match = /^@@PROGRESS (\{.*\})$/.exec(line.trim())
          if (match !== null) {
            try {
              options.onProgress(JSON.parse(match[1]))
            } catch {
              /* ignore malformed progress lines */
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

async function cliJson(args, ctx, options = {}) {
  const result = await runCli(args, ctx, options)
  const parsed = parseJson(result.stdout)
  if (result.code !== 0) {
    const detail = parsed !== null && parsed.error !== undefined ? parsed.error : (result.stderr || result.stdout).slice(-800)
    throw new Error(`studio command failed (${result.code}): ${detail}`)
  }
  if (parsed === null) throw new Error(`studio command returned no JSON: ${result.stdout.slice(-500)}`)
  return parsed
}

async function loadInfo(ctx, project = state.project) {
  return await cliJson(['state', project], ctx)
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
        const detail = parsed !== null && parsed.error !== undefined ? parsed.error : (result.stderr || result.stdout).slice(-1200)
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

async function pickVisionRoute(llm) {
  const providers = llm.listProviders()
  for (const provider of providers) {
    let models = []
    try {
      models = await llm.listModels(provider.id)
    } catch {
      models = []
    }
    for (const model of models) {
      const modalities = model.inputModalities ?? []
      if (modalities.indexOf('image') !== -1) return { provider: provider.id, model: model.id, name: model.name ?? model.id }
    }
  }
  return null
}

async function reviewFrames(ctx, framePaths, question, explicit) {
  const llm = ctx.get('llm')
  const attachments = ctx.get('attachments')
  const fs = ctx.get('fs')
  if (llm === undefined || attachments === undefined || fs === undefined) {
    return { ok: false, reason: 'llm/attachments/fs services are unavailable in this session' }
  }
  const route = explicit && explicit.provider && explicit.model ? { provider: explicit.provider, model: explicit.model } : await pickVisionRoute(llm)
  if (route === null) {
    return {
      ok: false,
      reason: 'no vision-capable model is configured (no model advertises image input)',
      providers: llm.listProviders().map((p) => p.id),
      hint: 'Frames were rendered to disk. Configure a vision model in Settings, or let a vision-capable agent read_image those paths.',
      frames: framePaths,
    }
  }
  const refs = []
  for (const framePath of framePaths) {
    const target = await fs.resolve(framePath)
    const bytes = await fs.readBytes(target, undefined, 24 << 20)
    const ref = await attachments.saveImage({ data: bytes, mediaType: 'image/png', name: framePath.split(/[\\/]/).pop() })
    refs.push(ref)
  }
  const content = [{ type: 'text', text: question ?? 'Review these frames from an HTML-rendered video: composition, text legibility, colour, and anything visibly broken. Concrete and terse.' }]
  for (const ref of refs) content.push({ type: 'image', attachment: ref })
  let text = ''
  let failure = null
  for await (const chunk of llm.stream({ provider: route.provider, model: route.model, messages: [{ role: 'user', content }], maxTokens: 1500 })) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'finish' && chunk.reason !== undefined && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
      failure = chunk.reason.failure ?? chunk.reason
    }
  }
  if (failure !== null) return { ok: false, reason: 'vision model call failed', failure: String(failure.code ?? failure.message ?? JSON.stringify(failure)), frames: framePaths }
  return { ok: true, model: route.provider + '/' + route.model, frames: framePaths, review: text.trim() }
}

module.exports = { state, runCli, cliJson, loadInfo, startRenderTask, reviewFrames }
