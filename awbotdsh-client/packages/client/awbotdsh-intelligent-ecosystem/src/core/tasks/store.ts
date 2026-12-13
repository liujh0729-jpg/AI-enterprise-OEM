/**
 * 任务桥映射的本地持久化（设计 §8.1 `tasks/`）：一个 JSON 文件，原子写入并保持 0600。
 * 文件位置由主线注入，本模块不认识任何数据目录约定。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/tasks/store
 */
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** 任务桥映射的本地持久化：一个 JSON 文件，原子写入并保持 0600。 */
export class TaskBridgeFileStore {
  constructor(private readonly file: string) {}

  async load(): Promise<Map<string, string>> {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8')) as { tasks?: unknown }
      const entries = new Map<string, string>()
      const tasks: unknown = raw.tasks
      if (tasks && typeof tasks === 'object' && !Array.isArray(tasks)) {
        for (const [key, value] of Object.entries(tasks as Record<string, unknown>)) {
          if (typeof value === 'string' && value) entries.set(key, value)
        }
      }
      return entries
    } catch {
      return new Map()
    }
  }

  async save(entries: Map<string, string>): Promise<void> {
    const directory = path.dirname(this.file)
    await mkdir(directory, { recursive: true })
    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify({ version: 1, tasks: Object.fromEntries(entries) }, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
      await chmod(temporary, 0o600)
      await rename(temporary, this.file)
    } finally {
      await unlink(temporary).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      })
    }
  }
}
