// Render orchestrator: HTML scenes -> frames -> H.264 -> muxed MP4.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { cpus } from 'node:os'
import { Browser } from './cdp.mjs'
import { chromeAvailable, ffmpegAvailable, materializeScenes, planFrames } from './project.mjs'

const HARNESS_URL = new URL('../assets/scene-harness.js', import.meta.url)
const KIT_URL = new URL('../assets/audio-kit.js', import.meta.url)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const DEBUG = process.env.DSH_STUDIO_DEBUG === '1'
const dbg = (...args) => { if (DEBUG) console.error('[studio]', ...args) }

export function defaultWorkers() {
  const logical = cpus().length || 4
  return Math.max(1, Math.min(3, Math.floor(logical / 2)))
}

export function safeName(name) {
  return String(name || 'video').replace(/[^\w.\-]+/g, '-').replace(/^-+|-+$/g, '') || 'video'
}

async function loadAsset(url) {
  return readFile(url, 'utf8')
}

function withTimeout(promise, ms, label) {
  let timer
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    }),
  ])
}

/**
 * Headless capture needs one async tick on the page after a seek, otherwise
 * `Page.captureScreenshot` can wait forever for a compositor frame that a
 * paused (fully static) page never produces.
 */
async function pump(page, ms = 16) {
  await page.evaluate(`new Promise((r) => setTimeout(r, ${ms}))`, { awaitPromise: true, timeout: 10000 }).catch(() => {})
}

async function capture(page, { format, quality }, attempts = 3, recover = null) {
  let lastError = null
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await withTimeout(page.screenshot({ format, quality }), 15000, 'frame capture')
    } catch (error) {
      lastError = error
      if (recover !== null) {
        try {
          await recover()
        } catch {
          /* recovery is best effort */
        }
      }
      await pump(page, 40 + attempt * 60)
    }
  }
  throw lastError ?? new Error('frame capture failed')
}

/**
 * A one-worker render normally only needs a single browser. If its very first
 * frames never arrive (headless compositor wedge), relaunch the whole render
 * once with a tiny frame plan: a fresh browser plus a new ffmpeg pipe.
 */
function shouldRetry(error, state, plan) {
  const message = String(error?.message ?? error)
  const captureOrPipe = /capture timed out|ffmpeg exited|no frames were rendered|Exited before/i.test(message)
  return captureOrPipe && state.delivered === 0 && plan.length > 0
}

/** Ordered, back-pressured writer feeding ffmpeg stdin. */
class FrameWriter {
  constructor(stream, { highWater = 6, onWritten, dead } = {}) {
    this.stream = stream
    this.next = 0
    this.buffer = new Map()
    this.highWater = highWater
    this.onWritten = onWritten
    this.drainPromise = null
    this.dead = dead ?? Promise.resolve()
    this.failure = null
    this.dead.then(() => { this.failure ??= new Error('ffmpeg exited before all frames were written') })
  }

  async put(index, buffer) {
    if (this.failure) throw this.failure
    this.buffer.set(index, buffer)
    await this.settle()
  }

  async settle() {
    for (;;) {
      if (this.failure) throw this.failure
      while (this.buffer.has(this.next)) {
        const buf = this.buffer.get(this.next)
        this.buffer.delete(this.next)
        const ok = this.stream.write(buf)
        this.next++
        this.onWritten?.(this.next)
        if (!ok) await this.waitDrain()
      }
      if (this.buffer.size <= this.highWater) return
      await sleep(2)
    }
  }

  waitDrain() {
    this.drainPromise ??= new Promise((resolveDrain) => {
      this.stream.once('drain', () => {
        this.drainPromise = null
        resolveDrain()
      })
    })
    return Promise.race([this.drainPromise, this.dead])
  }

  async end() {
    if (this.buffer.size > 0) throw new Error(`frame writer ended with ${this.buffer.size} undelivered frames`)
    await withTimeout(
      new Promise((resolveEnd) => this.stream.end(resolveEnd)),
      15000,
      'ffmpeg stdin close',
    ).catch(() => {})
  }
}

function ffmpegArgs(project, output) {
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'image2pipe',
    '-framerate', String(project.fps),
    '-i', 'pipe:0',
    '-an', '-sn', '-dn',
  ]
  const codec = project.render.codec || 'libx264'
  args.push('-c:v', codec)
  if (codec === 'libx264') {
    args.push('-preset', project.render.preset || 'ultrafast', '-crf', String(project.render.crf ?? 18), '-tune', 'animation')
  }
  args.push('-pix_fmt', 'yuv420p', '-r', String(project.fps), '-movflags', '+faststart', output)
  return args
}

/** Render the frame sequence into an mp4 (video only). */
async function renderFrames(project, urls, options) {
  const plan = planFrames(project)
  try {
    return await renderFramesOnce(project, urls, options, plan)
  } catch (error) {
    if (!shouldRetry(error, error.state ?? { delivered: 0 }, plan) || options.retried === true) throw error
    dbg('retrying render once after:', error.message)
    options.onProgress?.({ phase: 'retry', written: 0, total: plan.length, reason: String(error.message).slice(0, 200) })
    return await renderFramesOnce(project, urls, { ...options, retried: true }, plan)
  }
}

async function renderFramesOnce(project, urls, options, plan) {
  const workDir = join(project.baseDir, '.render')
  await mkdir(workDir, { recursive: true })
  const videoPath = join(workDir, `${safeName(project.name)}-video.mp4`)
  const workers = Math.max(1, Math.min(4, options.workers ?? project.render.workers ?? defaultWorkers()))
  const ffmpegBin = options.ffmpeg ?? ffmpegAvailable()
  if (!ffmpegBin) throw new Error('ffmpeg not found (set DSH_FFMPEG_PATH)')
  const harness = await loadAsset(HARNESS_URL)

  let stderr = ''
  const ffmpeg = spawn(ffmpegBin, ffmpegArgs(project, videoPath), {
    stdio: ['pipe', 'ignore', 'pipe'],
    windowsHide: true,
  })
  ffmpeg.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
  const ffmpegExit = new Promise((resolveExit) => {
    ffmpeg.once('exit', (code, signal) => resolveExit({ code, signal }))
    ffmpeg.once('error', (error) => resolveExit({ code: -1, error }))
  })
  ffmpegExit.then(({ code }) => dbg('ffmpeg exit', code))

  const startedAt = Date.now()
  const state = {
    claimed: 0,
    delivered: 0,
    failures: [],
    sceneErrors: new Set(),
    lastDeliveredAt: Date.now(),
    aborted: false,
    lastReport: 0,
  }
  const writer = new FrameWriter(ffmpeg.stdin, {
    highWater: Math.max(4, workers * 3),
    onWritten: (count) => {
      options.onProgress?.({ phase: 'video', written: count, total: plan.length })
    },
    dead: ffmpegExit,
  })

  const claim = () => (state.claimed < plan.length ? state.claimed++ : null)
  const report = () => {
    const now = Date.now()
    if (now - state.lastReport < 200) return
    state.lastReport = now
    const elapsed = Math.max(1, now - startedAt)
    const rate = (state.delivered / elapsed) * 1000
    options.onProgress?.({
      phase: 'video',
      written: state.delivered,
      total: plan.length,
      fps: Number(rate.toFixed(2)),
      etaMs: rate > 0 ? Math.round(((plan.length - state.delivered) / rate) * 1000) : null,
    })
  }

  const watchdog = setInterval(() => {
    if (Date.now() - state.lastDeliveredAt > 120000 && state.delivered < plan.length) {
      state.aborted = true
      state.failures.push(`watchdog: no frame delivered for 120s at ${state.delivered}/${plan.length}`)
      dbg('watchdog fired')
    }
  }, 5000)

  const browsers = []

  async function runWorker() {
    const browser = await Browser.launch({ exe: options.chrome, width: project.width, height: project.height, headless: true })
    browsers.push(browser)
    const page = await browser.newPage({ width: project.width, height: project.height })
    await page.addInitScript(harness)
    let loadedScene = -1
    let lastShot = null
    try {
      for (;;) {
        if (state.aborted || options.signal?.aborted) break
        const index = claim()
        if (index === null) break
        const frame = plan[index]
        if (loadedScene !== frame.sceneIndex) {
          dbg('worker loads scene', frame.sceneId)
          await page.navigate(urls[frame.sceneIndex])
          await page.waitForLoad({ timeout: 20000 })
          await withTimeout(page.evaluate(`(async () => {
            if (document.fonts && document.fonts.ready) { try { await document.fonts.ready } catch (e) {} }
            const images = Array.from(document.images || [])
            await Promise.all(images.map((img) => (img.complete ? null : new Promise((r) => { img.onload = r; img.onerror = r }))))
            const videos = Array.from(document.querySelectorAll('video'))
            await Promise.all(videos.map((video) => (video.readyState >= 2 ? null : new Promise((r) => {
              video.addEventListener('loadeddata', r, { once: true })
              video.addEventListener('error', r, { once: true })
              setTimeout(r, 5000)
            }))))
            return true
          })()`, { awaitPromise: true }), 25000, 'scene ready')
          await page.evaluate(`(() => {
            window.__sceneIndex = ${frame.sceneIndex};
            window.__sceneVars = ${JSON.stringify(project.scenes[frame.sceneIndex].vars ?? project.vars ?? null)};
            window.__sceneTotalFrames = ${frame.localFrames};
            return true;
          })()`)
          await withTimeout(
            page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))', { awaitPromise: true }),
            3000,
            'first paint',
          ).catch(() => pump(page, 32))
          loadedScene = frame.sceneIndex
        }
        await page.evaluate(`window.__avgSeek(${Math.round(frame.ms)}, ${(frame.ms / 1000).toFixed(4)})`)
        await withTimeout(
          page.evaluate('(typeof window.__avgFlush === "function" ? window.__avgFlush() : true)', { awaitPromise: true }),
          8000,
          'media flush',
        ).catch(() => {})
        await pump(page, 16)
        let recoverNudge = 0
        let shot
        try {
          shot = await capture(page, {
            format: project.capture === 'jpeg' ? 'jpeg' : 'png',
            quality: project.quality,
          }, 3, async () => {
          // A stuck compositor is recovered by reloading the scene and re-seeking.
          // Nudge the seek by a few milliseconds: the picture is unchanged at
          // 60 fps, but the compositor gets a different animation phase.
          recoverNudge += 1
          const seekMs = Math.round(frame.ms) + recoverNudge * 4
          await page.navigate(urls[frame.sceneIndex])
          await page.waitForLoad({ timeout: 20000 })
          await page.evaluate(`(() => {
            window.__sceneIndex = ${frame.sceneIndex};
            window.__sceneVars = ${JSON.stringify(project.scenes[frame.sceneIndex].vars ?? project.vars ?? null)};
            window.__sceneTotalFrames = ${frame.localFrames};
            return true;
          })()`)
            await pump(page, 80)
            await page.evaluate(`window.__avgSeek(${seekMs}, ${(seekMs / 1000).toFixed(4)})`)
          })
        } catch (error) {
          if (lastShot === null) throw error
          state.failures.push(`frame ${frame.frameIndex}: reused previous frame (${String(error.message ?? error)})`)
          shot = lastShot
        }
        lastShot = shot
        await writer.put(index, shot)
        state.delivered++
        state.lastDeliveredAt = Date.now()
        const pageError = await page.evaluate('window.__avgState && window.__avgState.error ? window.__avgState.error : null')
        if (pageError && !state.sceneErrors.has(frame.sceneIndex)) {
          state.sceneErrors.add(frame.sceneIndex)
          state.failures.push(`scene ${frame.sceneId}: ${pageError}`)
        }
        report()
      }
    } catch (error) {
      state.failures.push(String(error?.message ?? error))
      dbg('worker failed', error)
    } finally {
      await browser.close().catch(() => {})
    }
  }

  let caught = null
  try {
    const tasks = []
    for (let i = 0; i < workers; i++) tasks.push(runWorker())
    await Promise.all(tasks)
    if (state.delivered === 0 && plan.length > 0) {
      throw new Error(`no frames were rendered${state.failures.length ? `: ${state.failures.join('; ')}` : ''}`)
    }
    await writer.end()
    const exit = await withTimeout(ffmpegExit, 60000, 'ffmpeg exit')
    if (exit.code !== 0) throw new Error(`ffmpeg exited ${exit.code}\n${stderr.slice(-2000)}`)
  } catch (error) {
    caught = error
  } finally {
    clearInterval(watchdog)
    if (!ffmpeg.stdin.destroyed) {
      try { ffmpeg.stdin.destroy() } catch { /* ignore */ }
    }
    await Promise.all(browsers.map((b) => b.close().catch(() => {})))
  }
  if (caught) throw caught
  if (state.delivered < plan.length) {
    throw new Error(`render stalled: ${state.delivered}/${plan.length} frames written${state.failures.length ? `\n${state.failures.join('\n')}` : ''}`)
  }

  return {
    videoPath,
    frames: plan.length,
    workers,
    elapsedMs: Date.now() - startedAt,
    failures: state.failures,
    stderr: stderr.slice(-2000),
    plan,
  }
}

/** Render the project audio program to a WAV buffer. */
export async function renderAudio(project, options = {}) {
  const audio = project.audio
  if (!audio || (!audio.code && !audio.body && audio.files.length === 0)) return null
  const chrome = options.chrome ?? chromeAvailable()
  if (!chrome) throw new Error('no Chromium browser found')
  const kit = await loadAsset(KIT_URL)
  const browser = await Browser.launch({ exe: chrome, width: 320, height: 180, headless: true })
  try {
    const page = await browser.newPage({ width: 320, height: 180 })
    await page.addInitScript(kit)
    await page.navigate('about:blank')
    const duration = audio.duration || project.totalDuration
    const sampleRate = audio.sampleRate
    const channels = 2
    if (!audio.code && !audio.body) return { wav: null, files: audio.files }
    const body = audio.body
      ? `(async (ctx, kit, info) => { ${audio.body}\n })`
      : `(${audio.code})`
    await withTimeout(
      page.evaluate(`(async () => {
        const duration = ${duration}
        const sampleRate = ${sampleRate}
        const ctx = new OfflineAudioContext(${channels}, Math.ceil(sampleRate * duration), sampleRate)
        const kit = window.__avgKit(ctx, { duration, seed: ${audio.seed}, width: ${project.width}, height: ${project.height} })
        const program = ${body}
        await program(ctx, kit, { duration, sampleRate, width: ${project.width}, height: ${project.height}, fps: ${project.fps} })
        const rendered = await ctx.startRendering()
        const length = rendered.length
        const chans = rendered.numberOfChannels
        const pcm = new Int16Array(length * chans)
        for (let c = 0; c < chans; c++) {
          const data = rendered.getChannelData(c)
          for (let i = 0; i < length; i++) {
            const v = Math.max(-1, Math.min(1, data[i]))
            pcm[i * chans + c] = v < 0 ? v * 32768 : v * 32767
          }
        }
        window.__avgPcm = { pcm, channels: chans, sampleRate, length }
        return { channels: chans, sampleRate, length }
      })()`, { awaitPromise: true, timeout: 600000 }),
      600000,
      'audio render',
    )
    const meta = await page.evaluate('({ channels: window.__avgPcm.channels, sampleRate: window.__avgPcm.sampleRate, length: window.__avgPcm.length })')
    const chunkSamples = 262144
    const totalSamples = meta.length * meta.channels
    const pieces = []
    for (let start = 0; start < totalSamples; start += chunkSamples) {
      const count = Math.min(chunkSamples, totalSamples - start)
      const b64 = await page.evaluate(`(() => {
        const pcm = window.__avgPcm.pcm
        const bytes = new Uint8Array(pcm.buffer, ${start} * 2, ${count} * 2)
        let s = ''
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
        return btoa(s)
      })()`)
      pieces.push(Buffer.from(b64, 'base64'))
    }
    const pcmBuffer = Buffer.concat(pieces)
    return { wav: encodeWav(pcmBuffer, meta.channels, meta.sampleRate), ...meta }
  } finally {
    await browser.close().catch(() => {})
  }
}

/** 16-bit PCM WAV container. */
export function encodeWav(pcm, channels, sampleRate) {
  const header = Buffer.alloc(44)
  const byteRate = sampleRate * channels * 2
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(byteRate, 28)
  header.writeUInt16LE(channels * 2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

async function mux(project, videoPath, wavPath, outPath, options) {
  const ffmpegBin = options.ffmpeg ?? ffmpegAvailable()
  const files = (project.audio?.files ?? []).filter((f) => existsSync(f.path))
  const inputs = ['-i', videoPath]
  const filters = []
  const labels = []
  let inputIndex = 1
  if (wavPath) {
    inputs.push('-i', wavPath)
    filters.push(`[${inputIndex}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a${inputIndex}]`)
    labels.push(`[a${inputIndex}]`)
    inputIndex++
  }
  for (const file of files) {
    inputs.push('-i', file.path)
    const label = `a${inputIndex}`
    const chain = [`[${inputIndex}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo`]
    if (file.loop) chain.push('aloop=loop=-1:size=2147483647')
    if (file.start > 0) chain.push(`adelay=${Math.round(file.start * 1000)}|${Math.round(file.start * 1000)}`)
    if (file.gain !== 1) chain.push(`volume=${file.gain}`)
    filters.push(`${chain.join(',')}[${label}]`)
    labels.push(`[${label}]`)
    inputIndex++
  }

  const args = ['-y', '-hide_banner', '-loglevel', 'error', ...inputs]
  if (labels.length === 1) {
    args.push('-filter_complex', filters.join(';'), '-map', '0:v:0', '-map', labels[0])
  } else if (labels.length > 1) {
    filters.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:normalize=0[aout]`)
    args.push('-filter_complex', filters.join(';'), '-map', '0:v:0', '-map', '[aout]')
  }
  args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2', '-shortest', '-movflags', '+faststart', outPath)

  const proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
  let stderr = ''
  proc.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
  const code = await new Promise((resolveExit) => proc.once('exit', resolveExit))
  if (code !== 0) throw new Error(`audio mux failed (${code})\n${stderr.slice(-2000)}`)
  return outPath
}

export async function renderProject(project, options = {}) {
  const startedAt = Date.now()
  const outPath = resolve(
    project.baseDir,
    options.out ?? project.render.out ?? join('out', `${safeName(project.name)}.mp4`),
  )
  await mkdir(dirname(outPath), { recursive: true })
  const urls = await materializeScenes(project)
  const workDir = join(project.baseDir, '.render')
  await mkdir(workDir, { recursive: true })

  const audioPromise = project.audio
    ? renderAudio(project, { chrome: options.chrome })
    : Promise.resolve(null)

  const frames = await renderFrames(project, urls, options)
  const audioResult = await audioPromise

  let audioPath = null
  if (audioResult?.wav) {
    audioPath = join(workDir, `${safeName(project.name)}-audio.wav`)
    await writeFile(audioPath, audioResult.wav)
  }
  options.onProgress?.({ phase: 'mux', written: frames.frames, total: frames.frames })
  let finalPath = frames.videoPath
  if (audioPath || (project.audio?.files?.length ?? 0) > 0) {
    finalPath = await mux(project, frames.videoPath, audioPath, outPath, options)
  } else {
    await copyFile(frames.videoPath, outPath)
    finalPath = outPath
  }

  const sizeBytes = (await stat(finalPath)).size
  const audioSeconds = audioResult?.wav ? (audioResult.wav.length - 44) / 2 / audioResult.channels / audioResult.sampleRate : null
  const result = {
    ok: true,
    out: finalPath,
    frames: frames.frames,
    workers: frames.workers,
    fps: project.fps,
    width: project.width,
    height: project.height,
    durationSec: project.totalDuration,
    sizeBytes,
    renderMs: Date.now() - startedAt,
    frameMs: Math.round(frames.elapsedMs / Math.max(1, frames.frames)),
    audio: audioResult?.wav
      ? { seconds: Number((audioSeconds ?? 0).toFixed(3)), sampleRate: audioResult.sampleRate, channels: audioResult.channels, path: audioPath }
      : null,
    warnings: frames.failures,
    log: frames.stderr,
  }
  await rm(frames.videoPath, { force: true }).catch(() => {})
  return result
}

/** Render exactly one frame to PNG. */
export async function renderStill(project, atSeconds, options = {}) {
  const urls = await materializeScenes(project)
  const harness = await loadAsset(HARNESS_URL)
  const chrome = options.chrome ?? chromeAvailable()
  if (!chrome) throw new Error('no Chromium browser found')
  const browser = await Browser.launch({ exe: chrome, width: project.width, height: project.height, headless: true })
  try {
    const page = await browser.newPage({ width: project.width, height: project.height })
    await page.addInitScript(harness)
    let elapsed = 0
    let target = project.scenes[project.scenes.length - 1]
    let localSeconds = Math.max(0, atSeconds - elapsed)
    for (const scene of project.scenes) {
      if (atSeconds < elapsed + scene.duration) {
        target = scene
        localSeconds = Math.max(0, atSeconds - elapsed)
        break
      }
      elapsed += scene.duration
      localSeconds = Math.max(0, atSeconds - elapsed)
    }
    await page.navigate(urls[target.index])
    await page.waitForLoad({ timeout: 20000 })
    await withTimeout(page.evaluate(`(async () => {
      if (document.fonts && document.fonts.ready) { try { await document.fonts.ready } catch (e) {} }
      const images = Array.from(document.images || [])
      await Promise.all(images.map((img) => (img.complete ? null : new Promise((r) => { img.onload = r; img.onerror = r }))))
      return true
    })()`, { awaitPromise: true }), 20000, 'scene ready')
    await withTimeout(
      page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))', { awaitPromise: true }),
      6000,
      'first paint',
    ).catch(() => {})
    await page.evaluate(`window.__avgSeek(${Math.round(localSeconds * 1000)}, ${localSeconds})`)
    await withTimeout(
      page.evaluate('(typeof window.__avgFlush === "function" ? window.__avgFlush() : true)', { awaitPromise: true }),
      8000,
      'media flush',
    ).catch(() => {})
    await pump(page, 16)
    const shot = await capture(page, { format: options.format === 'jpeg' ? 'jpeg' : 'png', quality: project.quality }, 3, async () => {
      await page.navigate(urls[target.index])
      await page.waitForLoad({ timeout: 20000 })
      await pump(page, 80)
      await page.evaluate(`window.__avgSeek(${Math.round(localSeconds * 1000)}, ${localSeconds})`)
    })
    const outPath = resolve(project.baseDir, options.out ?? join('out', `${safeName(project.name)}-${atSeconds.toFixed(2)}s.png`))
    await mkdir(dirname(outPath), { recursive: true })
    await writeFile(outPath, shot)
    return { out: outPath, bytes: shot.length, scene: target.id, atSeconds, size: [project.width, project.height] }
  } finally {
    await browser.close().catch(() => {})
  }
}

/**
 * Copy image files into a project's assets directory.
 * Returns project-root-relative paths plus a per-scene reference, because a scene
 * HTML file resolves `src` against its own directory (usually `scenes/` or `.render/`),
 * not against the project root.
 */
export async function importImages(project, imagePaths, options = {}) {
  const assetsDir = join(project.baseDir, 'assets')
  await mkdir(assetsDir, { recursive: true })
  const imported = []
  for (const source of imagePaths) {
    const abs = resolve(process.cwd(), source)
    if (!existsSync(abs)) throw new Error(`image not found: ${abs}`)
    const dest = join(assetsDir, options.as ?? basename(abs))
    await copyFile(abs, dest)
    const sceneRefs = project.scenes.map((scene) => {
      const sceneDir = dirname(scene.filePath ?? join(project.baseDir, '.render', `${scene.id}.html`))
      const ref = relative(sceneDir, dest).replace(/\\/g, '/')
      return { scene: scene.id, ref, snippet: `<img src="${ref}" alt="" />` }
    })
    imported.push({
      source: abs,
      path: dest,
      rel: `assets/${basename(dest)}`,
      sceneRefs,
      sceneSnippet: sceneRefs[0] ? sceneRefs[0].snippet : null,
    })
  }
  return imported
}
