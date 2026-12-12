// Temp helper: print oxlint JSON diagnostics for given files (deleted at end of task).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'

const targets = process.argv.slice(2)
if (!targets.length) {
  console.error('usage: node .kb-diag.mjs <file ...>')
  process.exit(2)
}
const out = spawnSync(process.execPath, ['node_modules/oxlint/bin/oxlint', ...targets, '-f', 'json', '--threads=4'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
let data
try {
  data = JSON.parse(out.stdout)
} catch {
  console.log(out.stdout.slice(0, 4000))
  console.error(out.stderr.slice(0, 2000))
  process.exit(1)
}
const diags = data.diagnostics || []
const byFile = new Map()
for (const d of diags) {
  const f = d.filename || '?'
  if (!byFile.has(f)) byFile.set(f, [])
  byFile.get(f).push(d)
}
for (const [f, list] of byFile) {
  console.log('=== ' + f + ' (' + list.length + ') ===')
  const src = f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(/\r?\n/) : []
  list.sort((a, b) => ((a.labels[0]?.span?.line ?? 0) - (b.labels[0]?.span?.line ?? 0)) || ((a.labels[0]?.span?.column ?? 0) - (b.labels[0]?.span?.column ?? 0)))
  for (const d of list) {
    const ln = d.labels[0]?.span?.line ?? 0
    const col = d.labels[0]?.span?.column ?? 0
    console.log(`${ln}:${col} ${d.code} ${d.message}`)
  }
}
console.log('TOTAL ' + diags.length)
const counts = {}
for (const d of diags) counts[d.code] = (counts[d.code] || 0) + 1
console.log(Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + '=' + v).join(' '))
process.exitCode = diags.length ? 1 : 0
