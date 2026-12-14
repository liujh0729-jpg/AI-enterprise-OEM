/**
 * 本地知识检索的对外读取面：其它插件通过宿主服务 `awbotdshKnowledge` 取用，不直接读知识库文件。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/knowledge/kb-lookup
 */

/** 检索需要的条目字段；`archived` 的条目不参与命中。 */
export interface LookupEntry {
  title?: string | undefined
  body?: string | undefined
  archived?: boolean | undefined
}

/**
 * 把命中查询词的条目压成可以塞进提示词的文本。
 * @param rows - 知识库条目（标题与正文）。
 * @param query - 查询串，按空白分词，任一词命中即算命中。
 * @param limit - 最多返回多少条，至少 1。
 * @returns 每条“标题 + 正文前 600 字”以空行相连；没有命中或查询为空时返回空串。
 */
export function knowledgeExcerpt(rows: Iterable<LookupEntry>, query: string, limit = 6): string {
  const words = query.toLowerCase().split(/\s+/u).filter(word => word !== '')
  if (words.length === 0) return ''
  const max = Math.max(1, limit)
  const hits: string[] = []
  for (const row of rows) {
    if (row.archived === true) continue
    const haystack = `${row.title ?? ''}\n${row.body ?? ''}`.toLowerCase()
    if (!words.some(word => haystack.includes(word))) continue
    hits.push(`${(row.title ?? '').trim()}\n${(row.body ?? '').trim().slice(0, 600)}`)
    if (hits.length >= max) break
  }
  return hits.join('\n\n')
}
