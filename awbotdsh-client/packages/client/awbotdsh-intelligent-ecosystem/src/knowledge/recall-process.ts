const backend = { file: process.argv[2], engine: process.argv[3] }
import { readFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { matchQuery } from './tokenize.js'
import path from 'node:path'
import { rewriteRules, validateAliases } from './query-rewrite.js'
import { recallConfidence } from './recall-query.js'
import type { Aliases } from './query-rewrite.js'
import type { Entry } from './types.js'
import { codeOf, flag, list, messageOf, num, record, strOf, text } from './narrow.js'

let native: import('node:sqlite').DatabaseSync | undefined
let fallback: import('sql.js').Database | undefined
let fallbackModified = -1
/** 索引行给不全 Entry 字段；recallConfidence 只读取 title、l0 与 questions，其余字段以中性值补齐。 */
function rowEntry(row: Record<string, unknown>): Entry {
  const questions = list(JSON.parse(strOf(row.questions) || '[]')).map(value => text(value))
  return { id: text(row.id), title: text(row.title), l0: text(row.l0), questions, type: 'note', tags: [], project: '',
    createdAt: '', updatedAt: '', sourceSession: '', sourceTitle: '', sourceSeqs: [], snapshotHash: '',
    generatedHash: '', archived: false, verification: '', body: '', file: '' }
}
async function query(request: Record<string, unknown>) {
  let aliases: Aliases = {}
  try { aliases = validateAliases(JSON.parse(await readFile(path.join(path.dirname(backend.file), 'aliases.json'), 'utf8'))) }
  catch (error) { if (codeOf(error) !== 'ENOENT') throw error }
  const queryText = text(request.query)
  const currentQuery = text(request.currentQuery) || queryText
  const project = text(request.project)
  const limit = num(request.limit)
  const rewritten = rewriteRules(queryText, aliases)
  const score = (row: Record<string, unknown>) => ({
    id: text(row.id), rank: num(row.rank), score: recallConfidence(currentQuery, rowEntry(row), aliases),
  })
  if (backend.engine === 'node:sqlite') {
    if (!native) {
      const { DatabaseSync } = await import('node:sqlite')
      native = new DatabaseSync(backend.file, { readOnly: true })
      native.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=15; PRAGMA cache_size=-4096;')
    }
    const terms = matchQuery(rewritten)
    if (!terms) return []
    const fields = flag(request.limited) ? '{title l0 questions}' : '{title l0 l1 questions tags}'
    const parameters: (string | number)[] = [fields + ':(' + terms + ')']
    let where = 'fts MATCH ? AND e.archived=0 AND e.invalid_at IS NULL'
    if (project) { where += ' AND e.project=?'; parameters.push(project) }
    parameters.push(limit)
    const statement = native.prepare('SELECT e.id,e.title,e.l0,e.questions,-bm25(fts,10,6,4,8,1,3) AS rank ' +
      `FROM fts JOIN entries e ON e.rowid=fts.rowid WHERE ${where} ORDER BY rank DESC LIMIT ?`)
    return statement.all(...parameters).map(score).sort((a, b) => b.score - a.score || b.rank - a.rank)
  }
  // Compatible WASM engine, still outside the host event loop. Never scans body.
  const modified = (await stat(backend.file)).mtimeMs
  if (!fallback || modified !== fallbackModified) {
    const { default: initSqlJs } = await import('sql.js')
    const SQL = await initSqlJs({ locateFile: () => fileURLToPath(new URL('./sql-wasm.wasm', import.meta.url)) })
    const data = await readFile(backend.file)
    fallback?.close()
    fallback = new SQL.Database(data)
    fallbackModified = modified
  }
  const terms = rewritten.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean).slice(0, 12)
  let where = 'archived=0 AND invalid_at IS NULL'
  const parameters: (string | number)[] = []
  if (project) { where += ' AND project=?'; parameters.push(project) }
  for (const term of terms) {
    where += " AND instr(lower(title||' '||l0||' '||questions||' '||tags),?)>0"
    parameters.push(term)
  }
  parameters.push(limit)
  const statement = fallback.prepare(`SELECT id,title,l0,questions FROM entries WHERE ${where} ORDER BY updated DESC LIMIT ?`)
  const rows: { id: string; rank: number; score: number }[] = []
  try {
    statement.bind(parameters)
    while (statement.step()) rows.push(score(record(statement.getAsObject())))
  } finally { statement.free() }
  return rows.sort((a, b) => b.score - a.score)
}
/** IPC 消息是宿主侧无类型 JSON，先在边界处收窄为记录，再执行查询并回发。 */
async function handle(message: unknown) {
  const request = record(message)
  try { process.send?.({ id: request.id, rows: await query(request), memory: process.memoryUsage() }) }
  catch (error) { process.send?.({ id: request.id, error: messageOf(error) }) }
}
process.on('message', (message: unknown) => { void handle(message) })

process.on('disconnect', () => process.exit(0))
