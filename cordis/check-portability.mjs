// Audit: what does the engine actually depend on? (used to answer "can other tools run it?")
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const roots = ['bin', 'lib']
const files = []
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path)
    else if (path.endsWith('.mjs') || path.endsWith('.js')) files.push(path)
  }
}
for (const root of roots) if (existsSync(root)) walk(root)

const bare = new Set()
let dshCoupling = 0
for (const file of files) {
  const source = readFileSync(file, 'utf8')
  for (const match of source.matchAll(/from ['"]([^'"]+)['"]/g)) {
    const spec = match[1]
    if (spec.startsWith('.') || spec.startsWith('node:')) continue
    bare.add(spec)
  }
  dshCoupling += (source.match(/\b(cordis|harness|ctx\.get|__DSH_)/g) ?? []).length
}

console.log('engine files:', files.join(', '))
console.log('bare (npm) imports:', bare.size === 0 ? '(none — zero dependencies)' : [...bare].join(', '))
console.log('DSH-specific references in engine:', dshCoupling)
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
console.log('package.json dependencies:', JSON.stringify(pkg.dependencies ?? null))
console.log('package.json devDependencies:', JSON.stringify(pkg.devDependencies ?? null))
