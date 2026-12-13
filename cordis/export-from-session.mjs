// Decode a multi-frame zstd session log and pull the deployed plugin source out of it.
// Node's zstd helpers stop after the first frame, so frames are split on the zstd magic.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import zlib from 'node:zlib'

const logPath = process.env.DSH_SESSION_JSONL
if (!logPath) throw new Error('DSH_SESSION_JSONL is not set')
const raw = readFileSync(logPath)
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

const starts = []
for (let i = 0; i + 4 <= raw.length; i++) {
  if (raw[i] === 0x28 && raw[i + 1] === 0xb5 && raw[i + 2] === 0x2f && raw[i + 3] === 0xfd) starts.push(i)
}
console.log('candidate frames:', starts.length)

let text = ''
let decoded = 0
let failed = 0
for (let index = 0; index < starts.length; index++) {
  const from = starts[index]
  const to = index + 1 < starts.length ? starts[index + 1] : raw.length
  try {
    text += zlib.zstdDecompressSync(raw.subarray(from, to)).toString('utf8')
    decoded++
  } catch {
    failed++
  }
}
console.log('frames decoded:', decoded, 'skipped:', failed, 'chars:', text.length, 'has STUDIO_DIR:', text.includes('STUDIO_DIR'))

const payloads = []
function walk(value, depth = 0) {
  if (depth > 40 || value === null) return
  if (typeof value === 'string') {
    if (value.length > 2000 && value.includes('"host"') && value.includes('"client"')) {
      try {
        walk(JSON.parse(value), depth + 1)
      } catch {
        /* not JSON */
      }
    }
    return
  }
  if (typeof value !== 'object') return
  if (typeof value.host === 'string' && typeof value.client === 'string' && value.host.length > 1000) {
    payloads.push({ host: value.host, client: value.client })
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) walk(item, depth + 1)
    return
  }
  for (const key of Object.keys(value)) walk(value[key], depth + 1)
}
let records = 0
for (const line of text.split('\n')) {
  if (line.trim().length === 0) continue
  let record
  try {
    record = JSON.parse(line)
  } catch {
    continue
  }
  records++
  walk(record)
}
console.log('records:', records, 'plugin payloads:', payloads.length)

const unique = []
for (const payload of payloads) {
  if (!unique.some((item) => item.host === payload.host && item.client === payload.client)) unique.push(payload)
}
console.log('unique payload versions:', unique.length, unique.map((p) => p.host.length + '/' + p.client.length).join(' '))

if (unique.length === 0) throw new Error('no plugin payload found')
const last = unique[unique.length - 1]
const outDir = 'G:\\Deepseek\\html-video-studio\\cordis'
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'plugin.host.js'), last.host, 'utf8')
writeFileSync(join(outDir, 'plugin.client.js'), last.client, 'utf8')

const vm = await import('node:vm')
new vm.Script(`(function(){\n${last.host}\n})`)
new vm.Script(`(function(){\n${last.client}\n})`)
console.log('compiled OK; host', last.host.length, 'client', last.client.length)
