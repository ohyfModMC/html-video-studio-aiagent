// Media layer: ffprobe/ffmpeg wrappers for video + image inputs.
// Everything runs as a child process; nothing here touches the browser.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.avif', '.tif', '.tiff'])
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.flv', '.wmv', '.ts'])

export const isImagePath = (path) => IMAGE_EXT.has(extname(String(path)).toLowerCase())
export const isVideoPath = (path) => VIDEO_EXT.has(extname(String(path)).toLowerCase())

/** ffprobe sits next to ffmpeg in every common distribution. */
export function ffprobeFor(ffmpegPath) {
  if (!ffmpegPath) return null
  const candidate = join(dirname(ffmpegPath), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
  return existsSync(candidate) ? candidate : null
}

function run(bin, args, { timeoutMs = 15 * 60 * 1000 } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    proc.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    const timer = setTimeout(() => {
      try { proc.kill() } catch { /* ignore */ }
      rejectRun(new Error(`${basename(bin)} timed out after ${Math.round(timeoutMs / 1000)}s`))
    }, timeoutMs)
    proc.once('error', (error) => {
      clearTimeout(timer)
      rejectRun(error)
    })
    proc.once('exit', (code) => {
      clearTimeout(timer)
      resolveRun({ code, stdout, stderr })
    })
  })
}

async function runOrThrow(bin, args, options) {
  const result = await run(bin, args, options)
  if (result.code !== 0) {
    throw new Error(`${basename(bin)} exited ${result.code}: ${result.stderr.slice(-1200) || result.stdout.slice(-400)}`)
  }
  return result
}

const toPosix = (path) => String(path).replace(/\\/g, '/')
/** ffmpeg filter options need ':' escaped inside values (Windows drive letters). */
const filterPath = (path) => toPosix(path).replace(/:/g, '\\:')

/** ffprobe metadata for one input. */
export async function probeMedia(input, { ffmpeg }) {
  const abs = resolve(input)
  if (!existsSync(abs)) throw new Error(`input not found: ${abs}`)
  const ffprobe = ffprobeFor(ffmpeg)
  if (!ffprobe) throw new Error('ffprobe not found next to ffmpeg')
  const { stdout } = await runOrThrow(ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', abs,
  ])
  const data = JSON.parse(stdout)
  const video = (data.streams ?? []).find((stream) => stream.codec_type === 'video')
  const audio = (data.streams ?? []).find((stream) => stream.codec_type === 'audio')
  const parseRate = (value) => {
    if (typeof value !== 'string' || !value.includes('/')) return null
    const [num, den] = value.split('/').map(Number)
    return den ? Number((num / den).toFixed(4)) : null
  }
  return {
    ok: true,
    path: abs,
    kind: isImagePath(abs) ? 'image' : isVideoPath(abs) ? 'video' : 'unknown',
    sizeBytes: Number(data.format?.size ?? 0),
    duration: Number(data.format?.duration ?? video?.duration ?? 0),
    bitRate: Number(data.format?.bit_rate ?? 0),
    formatName: data.format?.format_name ?? null,
    video: video === undefined ? null : {
      codec: video.codec_name,
      width: video.width,
      height: video.height,
      fps: parseRate(video.r_frame_rate ?? video.avg_frame_rate),
      frames: video.nb_frames != null ? Number(video.nb_frames) : null,
      pixelFormat: video.pix_fmt,
    },
    audio: audio === undefined ? null : {
      codec: audio.codec_name,
      sampleRate: Number(audio.sample_rate ?? 0),
      channels: Number(audio.channels ?? 0),
      bitRate: Number(audio.bit_rate ?? 0),
    },
  }
}

function frameList(totalFrames, fps, duration) {
  const count = totalFrames ?? Math.max(1, Math.round(duration * fps))
  return count
}

/** Extract frames as PNG/JPEG files. Either a sampling fps or explicit times. */
export async function extractFrames(input, options = {}) {
  const ffmpeg = options.ffmpeg
  if (!ffmpeg) throw new Error('ffmpeg not found')
  const abs = resolve(input)
  const info = await probeMedia(abs, { ffmpeg })
  const outDir = resolve(options.out ?? join(dirname(abs), 'frames'))
  await mkdir(outDir, { recursive: true })
  const format = options.format === 'jpeg' || options.format === 'jpg' ? 'jpeg' : 'png'
  const ext = format === 'jpeg' ? 'jpg' : 'png'
  const width = Number(options.width) || null
  const times = Array.isArray(options.times) && options.times.length > 0 ? options.times.map(Number) : null
  const fps = Number(options.fps) > 0 ? Number(options.fps) : 2
  const scale = width ? `scale=${width}:-2` : null

  if (times) {
    const frames = []
    for (let index = 0; index < times.length; index++) {
      const time = Math.max(0, Math.min(info.duration - 0.001, times[index]))
      const out = join(outDir, `frame-${String(index + 1).padStart(4, '0')}.${ext}`)
      const vf = [scale, `select=eq(n\\,0)`].filter(Boolean).join(',')
      void vf
      const args = ['-y', '-hide_banner', '-loglevel', 'error', '-ss', time.toFixed(3), '-i', abs, '-frames:v', '1']
      if (scale) args.push('-vf', scale)
      if (format === 'jpeg') args.push('-q:v', String(Math.round(31 - (Number(options.quality) || 95) * 0.29)))
      args.push(out)
      await runOrThrow(ffmpeg, args)
      frames.push({ index: index + 1, time, path: out })
    }
    return { ok: true, kind: 'frames', input: abs, outDir, format, frames, count: frames.length }
  }

  const pattern = join(outDir, `frame-%04d.${ext}`)
  const filters = [`fps=${fps}`]
  if (scale) filters.push(scale)
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', abs, '-vf', filters.join(','), '-vsync', '0']
  if (format === 'jpeg') args.push('-q:v', String(Math.round(31 - (Number(options.quality) || 95) * 0.29)))
  args.push(pattern)
  await runOrThrow(ffmpeg, args)
  const files = (await readdir(outDir)).filter((name) => name.startsWith('frame-')).sort()
  const frames = files.map((name, index) => ({ index: index + 1, time: Number((index / fps).toFixed(3)), path: join(outDir, name) }))
  const expected = Math.max(1, frameList(null, fps, info.duration))
  return {
    ok: true,
    kind: 'frames',
    input: abs,
    outDir,
    format,
    fps,
    duration: info.duration,
    count: frames.length,
    expectedFrames: expected,
    frames: frames.slice(0, 200),
  }
}

/** Contact sheet: one image containing N sampled frames in a grid. */
export async function contactSheet(input, options = {}) {
  const ffmpeg = options.ffmpeg
  if (!ffmpeg) throw new Error('ffmpeg not found')
  const abs = resolve(input)
  const info = await probeMedia(abs, { ffmpeg })
  const fps = Number(options.fps) > 0 ? Number(options.fps) : 0.5
  const cols = Math.max(1, Math.min(8, Number(options.cols) || 4))
  const tileWidth = Number(options.width) || 320
  const out = resolve(options.out ?? join(dirname(abs), `sheet-${basename(abs, extname(abs))}.jpg`))
  await mkdir(dirname(out), { recursive: true })
  const rows = Math.max(1, Math.min(8, Number(options.rows) || 3))
  const perSheet = cols * rows
  const sampled = Math.max(1, Math.min(perSheet, Math.round(info.duration * fps) || perSheet))
  const vf = [`fps=${fps}`, `scale=${tileWidth}:-2`, `tile=${cols}x${rows}`]
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', abs, '-vf', vf.join(','), '-frames:v', '1', '-q:v', '3', out]
  await runOrThrow(ffmpeg, args)
  const size = (await stat(out)).size
  const frames = []
  for (let index = 0; index < sampled; index++) frames.push({ index: index + 1, time: Number((index / fps).toFixed(3)) })
  return {
    ok: true,
    kind: 'contact-sheet',
    input: abs,
    out,
    bytes: size,
    cols,
    rows,
    fps,
    duration: info.duration,
    frames,
    note: `each cell samples ${(1 / fps).toFixed(2)}s of the timeline, left-to-right then top-to-bottom`,
  }
}

function parseMetadataFile(text, key) {
  const rows = []
  let time = null
  for (const line of text.split('\n')) {
    const frameLine = /pts_time:([\d.]+)/.exec(line)
    if (frameLine) {
      time = Number(frameLine[1])
      continue
    }
    const valueLine = new RegExp(`${key.replace(/\./g, '\\.')}=([-\\d.]+)`).exec(line)
    if (valueLine && time !== null) rows.push({ t: Number(time.toFixed(3)), value: Number(valueLine[1]) })
  }
  return rows
}

/** Technical frame-by-frame analysis: cuts, luma/saturation timeline, audio facts. */
export async function analyzeMedia(input, options = {}) {
  const ffmpeg = options.ffmpeg
  if (!ffmpeg) throw new Error('ffmpeg not found')
  const abs = resolve(input)
  const info = await probeMedia(abs, { ffmpeg })
  const sampleFps = Number(options.fps) > 0 ? Number(options.fps) : 2
  const sceneThreshold = Number(options.sceneThreshold) > 0 ? Number(options.sceneThreshold) : 0.3

  // `metadata=mode=print:file=-` writes to stdout: no temp-file path escaping needed.
  const statsRun = await runOrThrow(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error', '-nostats', '-i', abs,
    '-an', '-vf', `fps=${sampleFps},signalstats,metadata=mode=print:file=-`,
    '-f', 'null', '-',
  ])
  const sceneRun = await runOrThrow(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error', '-nostats', '-i', abs,
    '-an', '-vf', `select='gt(scene,${sceneThreshold})',metadata=mode=print:file=-`,
    '-f', 'null', '-',
  ])

  const statsText = statsRun.stdout
  const sceneText = sceneRun.stdout
  const luma = parseMetadataFile(statsText, 'lavfi.signalstats.YAVG')
    const saturation = parseMetadataFile(statsText, 'lavfi.signalstats.SATAVG')
    const sceneScores = parseMetadataFile(sceneText, 'lavfi.scene_score')

    const samples = luma.map((entry, index) => ({
      t: entry.t,
      luma: Number(entry.value.toFixed(2)),
      saturation: saturation[index] ? Number(saturation[index].value.toFixed(2)) : null,
    }))

    let motionSum = 0
    let motionMax = 0
    for (let index = 1; index < samples.length; index++) {
      const delta = Math.abs(samples[index].luma - samples[index - 1].luma)
      motionSum += delta
      motionMax = Math.max(motionMax, delta)
    }
    const motionAvg = samples.length > 1 ? motionSum / (samples.length - 1) : 0
    const brightest = samples.reduce((best, item) => (best === null || item.luma > best.luma ? item : best), null)
    const darkest = samples.reduce((best, item) => (best === null || item.luma < best.luma ? item : best), null)
    const avgLuma = samples.length > 0 ? samples.reduce((sum, item) => sum + item.luma, 0) / samples.length : 0

    const cuts = sceneScores
      .filter((entry) => entry.value >= sceneThreshold)
      .map((entry) => ({ t: entry.t, score: Number(entry.value.toFixed(3)) }))

    let silence = []
    let volume = null
    if (info.audio !== null) {
      const loud = await run(ffmpeg, ['-hide_banner', '-i', abs, '-af', 'volumedetect', '-f', 'null', '-'])
      const mean = /mean_volume:\s*(-?[\d.]+)\s*dB/.exec(loud.stderr)
      const max = /max_volume:\s*(-?[\d.]+)\s*dB/.exec(loud.stderr)
      volume = { meanDb: mean ? Number(mean[1]) : null, maxDb: max ? Number(max[1]) : null }
      const silent = await run(ffmpeg, ['-hide_banner', '-i', abs, '-af', 'silencedetect=n=-35dB:d=0.4', '-f', 'null', '-'])
      const starts = [...silent.stderr.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]))
      const ends = [...silent.stderr.matchAll(/silence_end:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]))
      silence = starts.map((start, index) => ({ start, end: ends[index] ?? null }))
    }

    return {
      ok: true,
      kind: 'analysis',
      input: abs,
      duration: info.duration,
      resolution: info.video ? `${info.video.width}x${info.video.height}` : null,
      sourceFps: info.video?.fps ?? null,
      sampleFps,
      sceneThreshold,
      samples,
      cuts,
      silence,
      volume,
      summary: {
        sampleCount: samples.length,
        avgLuma: Number(avgLuma.toFixed(2)),
        brightest: brightest === null ? null : { t: brightest.t, luma: brightest.luma },
        darkest: darkest === null ? null : { t: darkest.t, luma: darkest.luma },
        lumaDeltaAvg: Number(motionAvg.toFixed(2)),
        lumaDeltaMax: Number(motionMax.toFixed(2)),
        cutCount: cuts.length,
        silenceCount: silence.length,
        verdict: describe(avgLuma, motionAvg, cuts.length),
      },
    }
}

function describe(avgLuma, motionAvg, cutCount) {
  const brightness = avgLuma < 60 ? 'dark' : avgLuma > 170 ? 'bright' : 'midtone'
  const movement = motionAvg < 1.5 ? 'near-static' : motionAvg > 8 ? 'high motion' : 'gentle motion'
  const structure = cutCount === 0 ? 'single continuous take' : `${cutCount} hard cut(s)`
  return `${brightness}, ${movement}, ${structure}`
}

function overlayChain(overlays, baseInfo) {
  const parts = []
  let lastLabel = '0:v'
  overlays.forEach((item, index) => {
    const label = `ov${index + 1}`
    const stage = []
    if (item.width) stage.push(`scale=${Math.round(item.width)}:-2`)
    else if (item.height) stage.push(`scale=-2:${Math.round(item.height)}`)
    if (item.opacity !== undefined && Number(item.opacity) < 1) stage.push(`format=rgba,colorchannelmixer=aa=${Number(item.opacity)}`)
    const chain = stage.length > 0 ? `[${index + 1}:v]${stage.join(',')}[${label}]` : `[${index + 1}:v]format=rgba[${label}]`
    parts.push(chain)
    const x = item.x === undefined ? 0 : (typeof item.x === 'string' ? item.x : Math.round(item.x))
    const y = item.y === undefined ? 0 : (typeof item.y === 'string' ? item.y : Math.round(item.y))
    const enable = item.start !== undefined || item.end !== undefined
      ? `:enable='between(t,${Number(item.start ?? 0)},${Number(item.end ?? baseInfo.duration)})'`
      : ''
    const outLabel = `v${index + 1}`
    parts.push(`[${lastLabel}][${label}]overlay=${x}:${y}:format=auto${enable}[${outLabel}]`)
    lastLabel = outLabel
  })
  return { filter: parts.join(';'), outLabel: lastLabel }
}

/**
 * Composite images onto a video (or a still image) with position, size, opacity and a time window.
 * overlays: [{ path, x, y, width, height, opacity, start, end }]
 */
export async function overlayMedia(base, overlays, options = {}) {
  const ffmpeg = options.ffmpeg
  if (!ffmpeg) throw new Error('ffmpeg not found')
  if (!Array.isArray(overlays) || overlays.length === 0) throw new Error('overlay needs at least one image')
  for (const item of overlays) {
    const path = resolve(item.path)
    if (!existsSync(path)) throw new Error(`overlay image not found: ${path}`)
  }
  const baseAbs = resolve(base)
  const baseInfo = await probeMedia(baseAbs, { ffmpeg })
  const baseIsImage = isImagePath(baseAbs)
  const out = resolve(options.out ?? join(dirname(baseAbs), `${basename(baseAbs, extname(baseAbs))}-overlay.mp4`))
  await mkdir(dirname(out), { recursive: true })
  const duration = Number(options.duration) || (baseInfo.duration > 0 ? baseInfo.duration : 3)
  const fps = Number(options.fps) || baseInfo.video?.fps || 30

  const args = ['-y', '-hide_banner', '-loglevel', 'error']
  if (baseIsImage) args.push('-loop', '1', '-framerate', String(fps), '-t', String(duration))
  args.push('-i', baseAbs)
  for (const item of overlays) args.push('-i', resolve(item.path))

  const normalized = overlays.map((item) => ({ ...item, path: resolve(item.path) }))
  const { filter, outLabel } = overlayChain(normalized, { duration })
  args.push('-filter_complex', filter, '-map', `[${outLabel}]`)
  if (!baseIsImage && baseInfo.audio !== null && options.keepAudio !== false) args.push('-map', '0:a:0', '-c:a', 'aac', '-b:a', '160k')
  args.push('-c:v', 'libx264', '-preset', options.preset ?? 'veryfast', '-crf', String(options.crf ?? 18), '-pix_fmt', 'yuv420p', '-movflags', '+faststart')
  if (baseIsImage) args.push('-t', String(duration), '-r', String(fps))
  args.push(out)
  await runOrThrow(ffmpeg, args)
  const size = (await stat(out)).size
  return {
    ok: true,
    kind: 'overlay',
    base: baseAbs,
    baseKind: baseIsImage ? 'image' : 'video',
    out,
    bytes: size,
    duration,
    overlays: normalized.map((item) => ({ path: item.path, x: item.x ?? 0, y: item.y ?? 0, width: item.width ?? null, opacity: item.opacity ?? 1, start: item.start ?? 0, end: item.end ?? duration })),
  }
}

/** Resize / crop / rotate / convert one image. */
export async function processImage(input, options = {}) {
  const ffmpeg = options.ffmpeg
  if (!ffmpeg) throw new Error('ffmpeg not found')
  const abs = resolve(input)
  if (!existsSync(abs)) throw new Error(`image not found: ${abs}`)
  const info = await probeMedia(abs, { ffmpeg })
  const format = (options.format ?? extname(abs).replace('.', '') ?? 'png').toLowerCase().replace('jpg', 'jpeg')
  const out = resolve(options.out ?? join(dirname(abs), `${basename(abs, extname(abs))}-edited.${format === 'jpeg' ? 'jpg' : format}`))
  await mkdir(dirname(out), { recursive: true })

  const filters = []
  const width = Number(options.width) || null
  const height = Number(options.height) || null
  if (options.crop) {
    const [cw, ch] = String(options.crop).split(':').map(Number)
    if (cw > 0 && ch > 0) filters.push(`crop=${cw}:${ch}`)
  }
  if (width && height) filters.push(`scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`)
  else if (width) filters.push(`scale=${width}:-2`)
  else if (height) filters.push(`scale=-2:${height}`)
  if (Number(options.rotate)) {
    const deg = ((Number(options.rotate) % 360) + 360) % 360
    if (deg === 90) filters.push('transpose=1')
    else if (deg === 180) filters.push('hflip,vflip')
    else if (deg === 270) filters.push('transpose=2')
    else if (deg !== 0) filters.push(`rotate=${(deg * Math.PI / 180).toFixed(6)}:fillcolor=black@0`)
  }

  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', abs]
  if (filters.length > 0) args.push('-vf', filters.join(','))
  if (format === 'jpeg') args.push('-q:v', String(Math.round(31 - (Number(options.quality) || 92) * 0.29)))
  if (format === 'webp') args.push('-quality', String(Math.round(Number(options.quality) || 90)))
  args.push(out)
  await runOrThrow(ffmpeg, args)
  const after = await probeMedia(out, { ffmpeg })
  return {
    ok: true,
    kind: 'image',
    input: abs,
    out,
    bytes: (await stat(out)).size,
    before: info.video ? { width: info.video.width, height: info.video.height } : null,
    after: after.video ? { width: after.video.width, height: after.video.height } : null,
    filters,
  }
}

export { run as runFfmpeg, runOrThrow as runFfmpegOrThrow }
export { isAbsolute }
