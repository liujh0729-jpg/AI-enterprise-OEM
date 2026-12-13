import { readFile, writeFile, readdir, copyFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'

const SOURCE_EXT = new Set(['.js', '.mjs', '.json', '.sql', '.css', '.html', '.yml', '.md'])
const SKIP = new Set(['data', 'node_modules', '.git', 'backups', 'keys', 'logs', 'conflicts', '.source-hashes.json'])
export async function hashSource(root) {
  const result = {}
  async function walk(dir, prefix = '') {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (SKIP.has(entry.name)) continue
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), rel)
      else if (entry.isFile() && (SOURCE_EXT.has(path.extname(entry.name)) || entry.name === 'SKILL')) result[rel] = createHash('sha256').update(await readFile(path.join(dir, entry.name))).digest('hex')
    }
  }
  await walk(root); return result
}
export async function recordSource(root) {
  const hashes = await hashSource(root)
  await writeFile(path.join(root, '.source-hashes.json'), JSON.stringify(hashes, null, 2), { mode: 0o600 })
  return hashes
}
export async function sourceState(root) {
  const file = path.join(root, '.source-hashes.json')
  let baseline = {}
  try { baseline = JSON.parse(await readFile(file, 'utf8')) } catch { return { tracked: false, modified: false, files: [] } }
  const current = await hashSource(root), modified = []
  for (const [name, hash] of Object.entries(baseline)) if (current[name] !== hash) modified.push(name)
  return { tracked: true, modified: modified.length > 0, files: modified.sort() }
}
export async function installEditableSource(fromRoot, toRoot) {
  await mkdir(toRoot, { recursive: true })
  await copyTree(fromRoot, toRoot)
  await recordSource(toRoot)
}
export async function upgradeEditableSource(fromRoot, toRoot) {
  const state = await sourceState(toRoot)
  if (!state.tracked) { await installEditableSource(fromRoot, toRoot); return { updated: true, conflicts: [] } }
  const baseline = JSON.parse(await readFile(path.join(toRoot, '.source-hashes.json'), 'utf8'))
  const modified = new Set(state.files), incoming = await hashSource(fromRoot), conflicts = [], updated = []
  const nextBaseline = { ...baseline }
  for (const [name, hash] of Object.entries(incoming)) {
    if (name === '.source-hashes.json') continue
    const target = path.join(toRoot, name)
    let old = null
    try { old = createHash('sha256').update(await readFile(target)).digest('hex') } catch {}
    if (old === hash) { nextBaseline[name] = hash; continue }
    if (!modified.has(name)) { await mkdir(path.dirname(target), { recursive: true }); await copyFile(path.join(fromRoot, name), target); updated.push(name); nextBaseline[name] = hash }
    else if (baseline[name] !== hash) {
      const backup = path.join(toRoot, 'conflicts', `${name}.user-${Date.now()}`)
      await mkdir(path.dirname(backup), { recursive: true })
      await copyFile(target, backup); conflicts.push(name)
    }
  }
  await writeFile(path.join(toRoot, '.source-hashes.json'), JSON.stringify(nextBaseline, null, 2), { mode: 0o600 })
  return { updated: updated.length > 0, files: updated, conflicts, preservedModified: modified.size }
}
async function copyTree(from, to) {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (SKIP.has(entry.name) || entry.name === '.source-hashes.json') continue
    if (entry.isDirectory()) await copyTree(path.join(from, entry.name), path.join(to, entry.name))
    else if (entry.isFile()) { await mkdir(path.dirname(path.join(to, entry.name)), { recursive: true }); await copyFile(path.join(from, entry.name), path.join(to, entry.name)) }
  }
}
