/**
 * Realtime-style overlay clip player.
 *
 * Two ways to put footage into an HTML scene:
 *
 *   1. Deterministic (default for {@link renderProject}): the scene seeks a
 *      paused <video> itself through `window.__avgSeekVideo(...)`, and the
 *      renderer awaits `window.__avgFlush()` before capturing. Exact, slower.
 *   2. Streaming (this module): for big or long clips, pre-extract the frames
 *      the scene needs once, then play them back with
 *      `window.__avgPlayClip(name)` / `window.__avgClipFrame(name, t)` inside any
 *      element that accepts `background-image`. No per-frame video decoding.
 *
 * Usage:
 *   await createClipFrames('/path/to/clip.mp4', { fps: 24, width: 1280, outDir, ffmpeg })
 *   // returns { dir, count, fps, urlPrefix }
 *   // then in the scene:  kit.playClip('clip.mp4', t)   /   __avgSetClipFrame(...)
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ffmpegAvailable } from './project.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function run(bin, args, timeoutMs = 15 * 60 * 1000) {
  return new Promise((resolveRun, rejectRun) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stderr = ''
    proc.stdout.on('data', () => {})
    proc.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    const timer = setTimeout(() => {
      try { proc.kill() } catch { /* ignore */ }
      rejectRun(new Error(`ffmpeg timed out after ${Math.round(timeoutMs / 1000)}s`))
    }, timeoutMs)
    proc.once('error', (error) => {
      clearTimeout(timer)
      rejectRun(error)
    })
    proc.once('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolveRun(stderr)
      else rejectRun(new Error(`ffmpeg exited ${code}: ${stderr.slice(-800)}`))
    })
  })
}

/**
 * Extract a playable frame sequence for a clip.
 *
 * @param {string} input - video path.
 * @param {object} [options]
 * @param {number} [options.fps] - frames per second to keep (default 24).
 * @param {number} [options.width] - output width in px (height follows aspect).
 * @param {string} [options.outDir] - directory for the frames.
 * @param {number} [options.start] - start offset seconds.
 * @param {number} [options.duration] - how many seconds to take.
 * @param {string} [options.ffmpeg] - ffmpeg executable.
 * @param {string} [options.format] - `jpg` (default) or `png`.
 * @returns {Promise<{ dir: string, count: number, fps: number, width: number|null, urlPrefix: string, pattern: string }>}
 */
export async function extractClipFrames(input, options = {}) {
  const ffmpeg = options.ffmpeg ?? ffmpegAvailable()
  if (ffmpeg === null) throw new Error('ffmpeg not found (set DSH_FFMPEG_PATH or put it on PATH)')
  const abs = resolve(input)
  if (!existsSync(abs)) throw new Error(`clip not found: ${abs}`)
  const fps = Number(options.fps) > 0 ? Number(options.fps) : 24
  const format = options.format === 'png' ? 'png' : 'jpg'
  const width = Number(options.width) > 0 ? Math.round(Number(options.width)) : null
  const outDir = resolve(options.outDir ?? join(process.cwd(), '.render', 'clips', safeClipName(abs)))
  await mkdir(outDir, { recursive: true })

  const filters = [`fps=${fps}`]
  if (width !== null) filters.push(`scale=${width}:-2`)
  const pattern = join(outDir, `f-%05d.${format}`)
  const args = ['-y', '-hide_banner', '-loglevel', 'error']
  if (Number(options.start) > 0) args.push('-ss', String(Number(options.start)))
  args.push('-i', abs)
  if (Number(options.duration) > 0) args.push('-t', String(Number(options.duration)))
  args.push('-an', '-vf', filters.join(','), '-q:v', '3', '-start_number', '0', pattern)
  await run(ffmpeg, args)

  const files = (await readdir(outDir)).filter((name) => name.startsWith('f-') && name.endsWith(`.${format}`)).sort()
  const urlPrefix = pathToFileURL(outDir).href + '/f-'
  // Number of digits ffmpeg used for %05d.
  const digits = files.length > 0 ? files[0].replace(/^f-/, '').replace(`.${format}`, '').length : 5
  return {
    dir: outDir,
    count: files.length,
    fps,
    width,
    format,
    urlPrefix,
    pad: digits,
    pattern: `f-%0${digits}d.${format}`,
    firstUrl: files.length > 0 ? `${urlPrefix}${String(0).padStart(digits, '0')}.${format}` : null,
  }
}

function safeClipName(input) {
  return String(input).replace(/[\\/]+/g, '_').replace(/[^\w.\-]+/g, '-').replace(/-+/g, '-').slice(-80)
}

/**
 * Frame URL for time `t` seconds of a streamed clip.
 * @param {{ urlPrefix: string, pad: number, format: string, fps: number, count: number }} clip
 * @param {number} t
 * @returns {string|null} the frame URL, or null when past the end.
 */
export function clipFrameUrl(clip, t) {
  if (clip === null || clip === undefined) return null
  const index = Math.floor(Math.max(0, Number(t) || 0) * clip.fps)
  if (index >= clip.count) return null
  return `${clip.urlPrefix}${String(index).padStart(clip.pad, '0')}.${clip.format}`
}

/** Small helper so a scene can play a streamed clip with one call. */
export const CLIP_PLAYER_SOURCE = `
window.__avgClips = window.__avgClips || {};
window.__avgRegisterClip = function (name, clip) { window.__avgClips[name] = clip; return true };
window.__avgClipFrame = function (name, seconds) {
  var clip = window.__avgClips[name];
  if (!clip) return null;
  var index = Math.floor(Math.max(0, Number(seconds) || 0) * clip.fps);
  if (index >= clip.count) return null;
  var pad = String(index); while (pad.length < clip.pad) pad = '0' + pad;
  return clip.urlPrefix + pad + '.' + clip.format;
};
window.__avgPlayClip = function (name, seconds) {
  var url = window.__avgClipFrame(name, seconds);
  var node = document.getElementById('__avg_clip_' + name);
  if (!node) {
    node = document.createElement('div');
    node.id = '__avg_clip_' + name;
    node.style.cssText = 'position:absolute;inset:0;background-size:cover;background-position:center';
    (document.querySelector('.stage') || document.body).appendChild(node);
  }
  if (url) node.style.backgroundImage = 'url("' + url + '")';
  return url;
};
`

export { sleep }
