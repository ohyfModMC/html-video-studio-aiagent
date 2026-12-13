import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const pkg = join(root, 'packages', 'dsh-html-video-studio')

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

// 1. 同步 engine
run(process.execPath, [join(root, 'scripts', 'sync-engine.mjs')])

// 2. host 侧语法检查（走 Node ESM 加载，无需封装）
run(process.execPath, ['--check', join(pkg, 'lib', 'index.js')])
run(process.execPath, ['--check', join(pkg, 'plugins.mjs')])

// 3. 客户端 bundle：封装为 __ModuleLoader__.load 格式
const pkgJson = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
const BUNDLE_ID = pkgJson.name // "@dsh/html-video-studio"

await build({
  entryPoints: [join(pkg, 'lib', 'client.src.js')],
  outfile: join(pkg, 'lib', 'client.js'),
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  external: ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/*'],
  banner: {
    js: [
      `window.__ModuleLoader__.load({ id: ${JSON.stringify(BUNDLE_ID)}, factory: (require) => {`,
      'var module = { exports: {} };',
      'var exports = module.exports;',
    ].join('\n'),
  },
  footer: {
    js: 'return module.exports; } });',
  },
})

// 4. 断言产物格式正确
const output = readFileSync(join(pkg, 'lib', 'client.js'), 'utf8')
const expected = `window.__ModuleLoader__.load({ id: ${JSON.stringify(BUNDLE_ID)}, factory: (require) => {`
if (!output.startsWith(expected)) {
  console.error('client.js is missing the __ModuleLoader__.load wrapper')
  process.exit(1)
}
if (/\bexport\s*\{/.test(output)) {
  console.error('client.js still contains ESM export statements')
  process.exit(1)
}
console.log('client bundle verified')

// 5. 打包 dry-run 检查文件清单
run('npm', ['pack', '--dry-run'], pkg)