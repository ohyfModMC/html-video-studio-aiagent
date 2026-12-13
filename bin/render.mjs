#!/usr/bin/env node
// html-video-studio CLI
//   node bin/render.mjs check
//   node bin/render.mjs state  <project.json>
//   node bin/render.mjs scenes <project.json>
//   node bin/render.mjs import <project.json> <image...> [--as name.png]
//   node bin/render.mjs render <project.json> [--out out.mp4] [--workers 2] [--no-audio] [--progress-json]
//   node bin/render.mjs frame  <project.json> --at 1.5 [--out frame.png]
//   node bin/render.mjs audio  <project.json> [--out audio.wav]
//   node bin/render.mjs probe|frames|sheet|analyze|overlay|image <media> ...
//   node bin/render.mjs clip   <video.mp4> [--fps 24] [--width 1280] [--start 0] [--duration 8]
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { loadProject, chromeAvailable, ffmpegAvailable } from '../lib/project.mjs'
import { renderProject, renderAudio, renderStill, importImages, safeName } from '../lib/render.mjs'
import { probeMedia, extractFrames, contactSheet, analyzeMedia, overlayMedia, processImage } from '../lib/media.mjs'
import { extractClipFrames, CLIP_PLAYER_SOURCE } from '../lib/clip.mjs'

const argv = process.argv.slice(2)
const command = argv[0] ?? 'check'
const progressJson = argv.includes('--progress-json')

function flag(name, fallback = undefined) {
  const index = argv.indexOf(`--${name}`)
  if (index === -1) return fallback
  const value = argv[index + 1]
  return value && !value.startsWith('--') ? value : true
}

function positionalList() {
  const out = []
  for (let i = 1; i < argv.length; i++) {
    const item = argv[i]
    if (item.startsWith('--')) {
      const next = argv[i + 1]
      if (next && !next.startsWith('--')) i++
      continue
    }
    out.push(item)
  }
  return out
}

function numberFlag(name, fallback) {
  const value = flag(name)
  return value === undefined || value === true ? fallback : Number(value)
}

function emitProgress(progress) {
  if (!progressJson) return
  if (progress.phase !== 'video') return
  const line = JSON.stringify({
    written: progress.written,
    total: progress.total,
    fps: progress.fps ?? null,
    etaMs: progress.etaMs ?? null,
  })
  process.stderr.write(`@@PROGRESS ${line}\n`)
}

function envReport() {
  const chrome = chromeAvailable(flag('chrome'))
  const ffmpeg = ffmpegAvailable(flag('ffmpeg'))
  return { ok: Boolean(chrome && ffmpeg), node: process.version, platform: process.platform, chrome, ffmpeg }
}

async function main() {
  if (command === 'check') {
    console.log(JSON.stringify(envReport(), null, 2))
    return
  }

  const projectPath = positionalList()[0]
  if (!projectPath && command !== 'check') throw new Error(`usage: ${command} <project.json>`)

  if (command === 'state') {
    const project = await loadProject(projectPath)
    console.log(JSON.stringify({
      ok: true,
      env: envReport(),
      project: {
        name: project.name,
        path: project.projectPath,
        baseDir: project.baseDir,
        width: project.width,
        height: project.height,
        fps: project.fps,
        capture: project.capture,
        totalDuration: Number(project.totalDuration.toFixed(3)),
        totalFrames: project.totalFrames,
        hasAudio: Boolean(project.audio),
        audioFiles: project.audio?.files?.map((f) => f.label ?? f.path) ?? [],
        out: project.render.out ?? `out/${safeName(project.name)}.mp4`,
        scenes: project.scenes.map((s) => ({ id: s.id, name: s.name, duration: s.duration, file: s.filePath })),
      },
    }))
    return
  }

  if (command === 'scenes') {
    const project = await loadProject(projectPath)
    const { readFile } = await import('node:fs/promises')
    const scenes = []
    for (const scene of project.scenes) {
      const html = scene.filePath ? await readFile(scene.filePath, 'utf8') : scene.inline
      scenes.push({ id: scene.id, name: scene.name, duration: scene.duration, html })
    }
    const harness = await readFile(new URL('../assets/scene-harness.js', import.meta.url), 'utf8')
    console.log(JSON.stringify({ ok: true, width: project.width, height: project.height, fps: project.fps, harness, scenes }))
    return
  }

  if (command === 'import') {
    const project = await loadProject(projectPath)
    const images = positionalList().slice(1)
    if (images.length === 0) throw new Error('import needs at least one image path')
    const imported = await importImages(project, images, { as: typeof flag('as') === 'string' ? flag('as') : undefined })
    console.log(JSON.stringify({
      ok: true,
      imported,
      snippet: imported.map((item) => item.sceneSnippet ?? `<img src="${item.rel}" alt="" />`).join('\n'),
      hint: 'A scene HTML resolves src against its own directory, so use the sceneSnippet path (e.g. ../assets/x.png), not the project-root "rel".',
    }, null, 2))
    return
  }

  if (command === 'render') {
    const project = await loadProject(projectPath)
    if (flag('no-audio')) project.audio = null
    if (numberFlag('width')) project.width = numberFlag('width')
    if (numberFlag('height')) project.height = numberFlag('height')
    let lastDecile = -1
    const result = await renderProject(project, {
      out: flag('out'),
      workers: numberFlag('workers'),
      chrome: flag('chrome'),
      ffmpeg: flag('ffmpeg'),
      onProgress: (progress) => {
        emitProgress(progress)
        if (progress.phase !== 'video' || !progress.total) return
        const pct = (progress.written / progress.total) * 100
        const decile = Math.floor(pct / 10)
        if (process.stdout.isTTY) {
          process.stdout.write(`\rframe ${progress.written}/${progress.total} (${pct.toFixed(1)}%)` + (progress.fps ? ` ${progress.fps}f/s` : '') + '      ')
        } else if (decile !== lastDecile) {
          lastDecile = decile
          console.error(`frame ${progress.written}/${progress.total} (${pct.toFixed(1)}%)` + (progress.fps ? ` ${progress.fps}f/s` : ''))
        }
      },
    })
    if (process.stdout.isTTY) process.stdout.write('\n')
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (command === 'frame') {
    const project = await loadProject(projectPath)
    const at = Number(flag('at', 0))
    const result = await renderStill(project, at, { out: flag('out'), chrome: flag('chrome') })
    console.log(JSON.stringify({ ok: true, ...result }, null, 2))
    return
  }

  if (command === 'audio') {
    const project = await loadProject(projectPath)
    const result = await renderAudio(project, { chrome: flag('chrome') })
    if (!result?.wav) {
      console.log(JSON.stringify({ ok: false, reason: 'project has no audio program' }, null, 2))
      return
    }
    const outPath = resolve(project.baseDir, flag('out') ?? `out/audio.wav`)
    await mkdir(dirname(outPath), { recursive: true })
    await writeFile(outPath, result.wav)
    console.log(JSON.stringify({ ok: true, out: outPath, bytes: result.wav.length, seconds: (result.wav.length - 44) / 2 / result.channels / result.sampleRate }, null, 2))
    return
  }

  /* ---------- media: existing video / image inputs ---------- */

  const ffmpegBin = ffmpegAvailable(flag('ffmpeg'))

  if (command === 'probe') {
    console.log(JSON.stringify(await probeMedia(projectPath, { ffmpeg: ffmpegBin }), null, 2))
    return
  }

  if (command === 'frames') {
    const timesFlag = typeof flag('times') === 'string' ? flag('times').split(',').map(Number).filter((n) => Number.isFinite(n)) : null
    const result = await extractFrames(projectPath, {
      ffmpeg: ffmpegBin,
      out: typeof flag('out') === 'string' ? resolve(flag('out')) : undefined,
      fps: numberFlag('fps'),
      times: timesFlag,
      width: numberFlag('width'),
      format: flag('format'),
      quality: numberFlag('quality'),
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (command === 'sheet') {
    const result = await contactSheet(projectPath, {
      ffmpeg: ffmpegBin,
      out: typeof flag('out') === 'string' ? resolve(flag('out')) : undefined,
      fps: numberFlag('fps'),
      cols: numberFlag('cols'),
      rows: numberFlag('rows'),
      width: numberFlag('width'),
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (command === 'analyze') {
    const result = await analyzeMedia(projectPath, {
      ffmpeg: ffmpegBin,
      fps: numberFlag('fps'),
      sceneThreshold: numberFlag('scene-threshold'),
    })
    if (typeof flag('out') === 'string') {
      const outPath = resolve(flag('out'))
      await mkdir(dirname(outPath), { recursive: true })
      await writeFile(outPath, JSON.stringify(result, null, 2))
    }
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (command === 'overlay') {
    const specFlag = flag('spec')
    let overlays = []
    if (typeof specFlag === 'string') {
      const raw = specFlag.trim().startsWith('{') || specFlag.trim().startsWith('[')
        ? specFlag
        : await (await import('node:fs/promises')).readFile(resolve(specFlag), 'utf8')
      const parsed = JSON.parse(raw)
      overlays = Array.isArray(parsed) ? parsed : (parsed.overlays ?? [])
    } else if (typeof flag('image') === 'string') {
      overlays = [{
        path: flag('image'),
        x: numberFlag('x', 0),
        y: numberFlag('y', 0),
        width: numberFlag('width'),
        height: numberFlag('height'),
        opacity: numberFlag('opacity'),
        start: numberFlag('start'),
        end: numberFlag('end'),
      }]
    }
    if (overlays.length === 0) throw new Error('overlay needs --spec <file|json> or --image <path>')
    const result = await overlayMedia(projectPath, overlays, {
      ffmpeg: ffmpegBin,
      out: typeof flag('out') === 'string' ? resolve(flag('out')) : undefined,
      duration: numberFlag('duration'),
      fps: numberFlag('fps'),
      crf: numberFlag('crf'),
      keepAudio: flag('no-audio') ? false : true,
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (command === 'image') {
    const result = await processImage(projectPath, {
      ffmpeg: ffmpegBin,
      out: typeof flag('out') === 'string' ? resolve(flag('out')) : undefined,
      width: numberFlag('width'),
      height: numberFlag('height'),
      crop: flag('crop'),
      rotate: numberFlag('rotate'),
      format: typeof flag('format') === 'string' ? flag('format') : undefined,
      quality: numberFlag('quality'),
    })
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (command === 'clip') {
    const frames = await extractClipFrames(projectPath, {
      ffmpeg: ffmpegBin,
      fps: numberFlag('fps'),
      width: numberFlag('width'),
      start: numberFlag('start'),
      duration: numberFlag('duration'),
      out: typeof flag('out') === 'string' ? resolve(flag('out')) : undefined,
    })
    console.log(JSON.stringify({ ok: true, kind: 'clip', input: resolve(projectPath), ...frames, player: CLIP_PLAYER_SOURCE }, null, 2))
    return
  }

  throw new Error(`unknown command: ${command}`)
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
  process.exit(1)
})
