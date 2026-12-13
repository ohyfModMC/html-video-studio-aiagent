// Verify the plugin package in a realistic install layout:
// unpack the packed tarball into a temp "profile" dir, symlink the runtime
// dependencies that a DSH profile already provides, then import the entry and
// call apply() with a stub context to prove the tools register.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, symlinkSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const tarball = resolve(process.argv[2] ?? 'dsh-html-video-studio-0.1.0.tgz')
const profileModules = process.argv[3] ?? join(process.env.USERPROFILE ?? '', '.dsh', 'profiles', 'node_modules')
const DEPS = ['@deepseek-ai/dsh-tools', '@deepseek-ai/cordis', '@deepseek-ai/schemastery', '@deepseek-ai/cosmokit']

if (!existsSync(tarball)) {
  console.error(`tarball not found: ${tarball} — run "npm pack" in the package directory first`)
  process.exit(1)
}

const work = await mkdtemp(join(tmpdir(), 'hvs-install-'))
const installDir = join(work, 'node_modules', '@dsh', 'html-video-studio')
await mkdir(installDir, { recursive: true })

// Use the built-in tar executor (no shell) so this works on any platform.
const tar = spawnSync('tar', ['-xzf', tarball, '-C', installDir, '--strip-components', '1'], { encoding: 'utf8' })
if (tar.status !== 0) {
  console.error('tar failed:', tar.stderr || tar.stdout)
  process.exit(1)
}
console.log('installed into:', installDir)

// ---- 新增：断言客户端 bundle 格式 ----
const clientBundle = readFileSync(join(installDir, 'lib', 'client.js'), 'utf8')
const expectedPrefix = 'window.__ModuleLoader__.load({ id: "@dsh/html-video-studio", factory: (require) => {'
if (!clientBundle.startsWith(expectedPrefix)) {
  console.error('client.js is missing the __ModuleLoader__.load wrapper')
  console.error('actual prefix:', JSON.stringify(clientBundle.slice(0, 120)))
  process.exit(1)
}
if (/\bexport\s*\{/.test(clientBundle)) {
  console.error('client.js still contains ESM export statements')
  process.exit(1)
}
console.log('client bundle format ok')
// ---- 新增结束 ----

// A DSH profile already has these hoisted; replicate with directory junctions.
for (const dep of DEPS) {
  const source = join(profileModules, dep)
  if (!existsSync(source)) {
    console.error(`missing profile dependency: ${dep}`)
    process.exit(1)
  }
  const target = join(work, 'node_modules', dep)
  await mkdir(resolve(target, '..'), { recursive: true })
  try {
    symlinkSync(source, target, 'junction')
  } catch (error) {
    console.error(`could not link ${dep}: ${error.message}`)
    process.exit(1)
  }
}

const loaded = await import(pathToFileURL(join(installDir, 'plugins.mjs')).href)
const plugins = loaded.default
if (!Array.isArray(plugins) || plugins.length === 0) throw new Error('default export must be an array of plugins')
console.log('default export is array:', Array.isArray(plugins), '| count:', plugins.length)

const registered = []
let warned = null
const ctx = {
  tools: { register: (tool) => { registered.push(tool.name); return () => {} } },
  get: () => undefined,
  effect: () => () => {},
  logger: { warn: (message) => { warned = message } },
  timeout: async () => {},
}

for (const plugin of plugins) {
  console.log(`plugin: ${plugin.name} | inject: ${JSON.stringify(plugin.inject)}`)
  plugin.apply(ctx)
}

console.log('tools registered:', registered.length)
console.log(registered.join(', '))
if (warned !== null) console.log('warning:', warned)
if (registered.length !== 13) {
  console.error(`expected 13 tools, got ${registered.length}`)
  process.exit(1)
}

await rm(work, { recursive: true, force: true })
console.log('install verification ok')