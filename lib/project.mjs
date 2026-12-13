// Project loading, validation, and frame planning.
import { existsSync } from 'node:fs'
import { readFile, stat, mkdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const DEFAULT_PROJECT = {
  width: 1280,
  height: 720,
  fps: 30,
  capture: 'jpeg',
  quality: 95,
  audio: null,
  render: {},
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export async function loadProject(projectPath, overrides = {}) {
  const abs = resolve(projectPath)
  if (!existsSync(abs)) throw new Error(`project not found: ${abs}`)
  const raw = JSON.parse(await readFile(abs, 'utf8'))
  const baseDir = dirname(abs)
  return normalizeProject(raw, baseDir, { projectPath: abs, ...overrides })
}

export function normalizeProject(raw, baseDir, extra = {}) {
  const width = toInt(raw.width ?? initial(raw).width, DEFAULT_PROJECT.width, 16, 7680)
  const height = toInt(raw.height ?? initial(raw).height, DEFAULT_PROJECT.height, 16, 4320)
  const fps = toInt(raw.fps ?? initial(raw).fps, DEFAULT_PROJECT.fps, 1, 120)
  const sceneList = Array.isArray(raw.scenes) ? raw.scenes : []
  if (sceneList.length === 0) throw new Error('project.scenes must contain at least one scene')

  const scenes = sceneList.map((scene, index) => {
    const duration = Number(scene.duration ?? scene.seconds ?? 3)
    if (!(duration > 0)) throw new Error(`scene ${index + 1}: duration must be > 0`)
    const source = scene.html ?? scene.file ?? scene.path ?? scene.inline
    if (typeof source !== 'string' || source.length === 0) {
      throw new Error(`scene ${index + 1}: provide "html" (file path) or "inline" (HTML string)`)
    }
    const isInline = scene.inline !== undefined
    const filePath = isInline ? null : resolve(baseDir, source)
    if (!isInline && !existsSync(filePath)) throw new Error(`scene ${index + 1}: html file not found: ${filePath}`)
    return {
      index,
      id: scene.id ?? `scene-${index + 1}`,
      name: scene.name ?? scene.id ?? `Scene ${index + 1}`,
      duration,
      filePath,
      inline: isInline ? source : null,
      // optional per-scene variables handed to the page before seeking
      vars: scene.vars && typeof scene.vars === 'object' ? scene.vars : null,
    }
  })

  const totalDuration = scenes.reduce((sum, s) => sum + s.duration, 0)
  const render = raw.render ?? {}
  const audioRaw = raw.audio ?? null
  const audio = normalizeAudio(audioRaw, baseDir, totalDuration, extra)

  return {
    projectPath: extra.projectPath ?? null,
    baseDir,
    name: raw.name ?? deriveName(extra.projectPath) ?? 'video',
    width,
    height,
    fps,
    capture: String(raw.capture ?? render.capture ?? DEFAULT_PROJECT.capture),
    quality: toInt(raw.quality ?? render.quality, DEFAULT_PROJECT.quality, 30, 100),
    scenes,
    totalDuration,
    totalFrames: Math.max(1, Math.round(totalDuration * fps)),
    audio,
    render: {
      preset: render.preset ?? 'ultrafast',
      crf: toInt(render.crf, 18, 0, 51),
      codec: render.codec ?? 'libx264',
      workers: render.workers ?? null,
      out: render.out ?? raw.out ?? null,
      motionBlur: render.motionBlur === true,
      subtitle: render.subtitle ?? null,
    },
    vars: raw.vars && typeof raw.vars === 'object' ? raw.vars : null,
  }
}

function initial(raw) {
  return raw
}

function deriveName(projectPath) {
  if (!projectPath) return null
  return projectPath.replace(/\\/g, '/').split('/').slice(-2, -1)[0] ?? null
}

function normalizeAudio(audioRaw, baseDir, totalDuration, extra) {
  if (!audioRaw || audioRaw.enabled === false) return null
  const code = typeof audioRaw.code === 'string' && audioRaw.code.trim().length > 0 ? audioRaw.code : null
  const body = typeof audioRaw.body === 'string' && audioRaw.body.trim().length > 0 ? audioRaw.body : null
  const files = (audioRaw.files ?? []).map((file, index) => {
    const source = typeof file === 'string' ? { path: file } : file
    const path = resolve(baseDir, source.path)
    if (!existsSync(path)) throw new Error(`audio.files[${index}] not found: ${path}`)
    return {
      path,
      start: Number(source.start ?? 0),
      gain: Number(source.gain ?? 1),
      loop: source.loop === true,
      label: source.label ?? `file-${index + 1}`,
    }
  })
  if (!code && !body && files.length === 0) return null
  return {
    code,
    body,
    files,
    sampleRate: toInt(audioRaw.sampleRate, 44100, 8000, 192000),
    seed: toInt(audioRaw.seed, 1337, 1, 2147483647),
    duration: Number(audioRaw.duration ?? totalDuration),
    gain: Number(audioRaw.gain ?? 1),
    normalize: audioRaw.normalize !== false,
    keepWav: audioRaw.keepWav === true || extra.keepWav === true,
  }
}

function toInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** Build the per-frame plan: scene + local time in ms. */
export function planFrames(project) {
  const plan = []
  let frameIndex = 0
  project.scenes.forEach((scene, sceneIndex) => {
    const frames = Math.max(1, Math.round(scene.duration * project.fps))
    for (let i = 0; i < frames; i++) {
      const ms = (i / project.fps) * 1000
      plan.push({ frameIndex: frameIndex++, sceneIndex, sceneId: scene.id, localIndex: i, localFrames: frames, ms, seconds: ms / 1000 })
    }
  })
  return plan
}

/** Materialize inline scenes into the project's .render directory as files. */
export async function materializeScenes(project) {
  const renderDir = join(project.baseDir, '.render')
  await mkdir(renderDir, { recursive: true })
  const urls = []
  for (const scene of project.scenes) {
    let filePath = scene.filePath
    if (!filePath) {
      filePath = join(renderDir, `${scene.id}.html`)
      await writeFile(filePath, scene.inline, 'utf8')
      scene.filePath = filePath
    }
    urls.push(pathToFileURL(filePath).href)
  }
  return urls
}

export async function fileSize(path) {
  try {
    const info = await stat(path)
    return info.size
  } catch {
    return 0
  }
}

export function ffmpegAvailable(explicit) {
  const candidates = [explicit, process.env.DSH_FFMPEG_PATH, 'D:\\ffmpeg\\bin\\ffmpeg.exe', '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg']
    .filter(Boolean)
  const found = candidates.find((p) => existsSync(p))
  if (found) return found
  const fromPath = onPath('ffmpeg')
  return fromPath
}

/** Look a bare command up on PATH (no shell needed). */
function onPath(command) {
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : ['']
  for (const dir of String(process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')) {
    if (dir.length === 0) continue
    for (const ext of exts) {
      const candidate = join(dir, command + (process.platform === 'win32' ? ext.toLowerCase() : ''))
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

export function chromeAvailable(explicit) {
  const candidates = [explicit, process.env.DSH_CHROME_PATH, process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean)
  const found = candidates.find((p) => existsSync(p))
  if (found) return found
  return onPath('chrome') ?? onPath('chromium') ?? onPath('msedge')
}

/** The studio root this very file lives in — works from any install location. */
export function studioRoot() {
  return resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
}

export { esc, isAbsolute }
