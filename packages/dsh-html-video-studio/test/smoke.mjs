/**
 * Smoke test: the packaged engine must render a 3-second clip end to end.
 *
 * Runs `node engine/bin/render.mjs check` and then a tiny render, asserting the
 * expected MP4 appears. Used by CI and by `pnpm test` inside the package.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pkg = dirname(here)
const cli = join(pkg, 'engine', 'bin', 'render.mjs')
const project = join(pkg, 'engine', 'examples', 'avg-demo', 'tiny.json')
const expected = join(pkg, 'engine', 'examples', 'avg-demo', 'out', 'tiny.mp4')

if (!existsSync(cli)) {
  console.error('engine missing — run: node scripts/sync-engine.mjs')
  process.exit(1)
}

const node = process.execPath
const check = spawnSync(node, [cli, 'check'], { encoding: 'utf8' })
process.stdout.write(check.stdout ?? '')
process.stderr.write(check.stderr ?? '')
if (check.status !== 0 || !/"ok":\s*true/.test(check.stdout ?? '')) {
  console.error('environment check failed — install Chrome/Edge and ffmpeg, or set DSH_CHROME_PATH / DSH_FFMPEG_PATH')
  process.exit(1)
}

rmSync(expected, { force: true })
const render = spawnSync(node, [cli, 'render', project, '--workers', '1'], { encoding: 'utf8' })
process.stdout.write(render.stdout ?? '')
process.stderr.write(render.stderr ?? '')
if (render.status !== 0 || !existsSync(expected)) {
  console.error('render failed')
  process.exit(1)
}
console.log(`smoke ok: ${expected}`)
