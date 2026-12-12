/**
 * Build pipeline for the publishable plugin package.
 *
 *   1. `scripts/sync-engine.mjs`  — copy the engine (bin/lib/assets/examples)
 *      into `packages/dsh-html-video-studio/engine/`.
 *   2. syntax-check both halves (no bundler: DSH loads plain ESM, and the client
 *      half is a plain module served as-is).
 *   3. `npm pack` dry-run so the published file list can be inspected.
 *
 * Usage:  node scripts/build.mjs     (or: pnpm build in the package)
 */
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const pkg = join(root, 'packages', 'dsh-html-video-studio')

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

run(process.execPath, [join(root, 'scripts', 'sync-engine.mjs')])
run(process.execPath, ['--check', join(pkg, 'lib', 'index.js')])
run(process.execPath, ['--check', join(pkg, 'lib', 'client.js')])
run(process.execPath, ['--check', join(pkg, 'plugins.mjs')])
run('npm', ['pack', '--dry-run'], pkg)
