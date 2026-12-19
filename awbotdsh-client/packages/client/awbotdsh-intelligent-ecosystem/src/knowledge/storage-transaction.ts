import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { MarkdownRepo } from './markdown-repo.js'
import { atomic } from './store.js'
import { record, text } from './narrow.js'

export async function transactionalFiles(repo: MarkdownRepo, changes: Record<string, string | null>, reason: string) {
  const before: Record<string, string | null> = {}
  for (const file of Object.keys(changes)) {
    try { before[file] = await fs.readFile(repo.local(file), 'utf8') }
    catch (error) { if (text(record(error).code) !== 'ENOENT') throw error; before[file] = null }
  }
  const backup = `.awbotdsh-kb/backups/${Date.now()}-${randomUUID()}.json`
  await atomic(repo.local(backup), JSON.stringify({ reason, before, after: changes }, null, 2))
  const changed: string[] = []
  try {
    for (const [file, content] of Object.entries(changes)) {
      if (content === null) await fs.rm(repo.local(file), { force: true })
      else await atomic(repo.local(file), content)
      changed.push(file)
    }
  } catch (error) {
    // 回滚必须尽力完成：单个文件恢复失败不能让其余文件停留在半写状态，也不能掩盖原始错误。
    const failures: string[] = []
    for (const file of changed.reverse()) {
      try {
        if (before[file] === null) await fs.rm(repo.local(file), { force: true })
        else await atomic(repo.local(file), before[file])
      } catch (restoreError) { failures.push(`${file}：${text(record(restoreError).message)}`) }
    }
    if (failures.length) throw new Error(`写入失败且回滚未完成（原错误：${text(record(error).message)}）：${failures.join('；')}`)
    throw error
  }
  return backup
}
