/**
 * 最近调用记录：内存环形 + 落盘，让「哪一次扣了费」在设置面板里看得见。
 * 只记计量字段（接口、通道、条数、request_id、状态），不存返回正文与作者资料。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { statePath } from '../core/fs.ts'
import type { MediaCallRecord } from './types.ts'

/** 面板最多回看的条数。 */
const MAX_RECORDS = 20

function callFile(): string {
  return statePath('awbotdsh-media-api', 'calls.json')
}

/** 本机调用台账；进程内即时可读，重启后从落盘文件恢复。 */
export class CallLog {
  private records: MediaCallRecord[] = []
  private queue: Promise<void> = Promise.resolve()

  /** 从落盘文件恢复，坏数据按空台账处理。 */
  async load(): Promise<void> {
    try {
      const raw: unknown = JSON.parse(await readFile(callFile(), 'utf8'))
      const list = Array.isArray(raw) ? raw : []
      this.records = list.filter((row): row is MediaCallRecord => Boolean(row) && typeof row === 'object'
        && typeof (row as MediaCallRecord).at === 'string'
        && typeof (row as MediaCallRecord).tool === 'string').slice(0, MAX_RECORDS)
    } catch {
      this.records = []
    }
  }

  /** 追加一条记录（最新的在前）。 */
  push(record: MediaCallRecord): void {
    this.records = [record, ...this.records].slice(0, MAX_RECORDS)
    this.queue = this.queue.then(async () => {
      const file = callFile()
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, JSON.stringify(this.records, null, 2), { mode: 0o600 })
    }).catch(() => undefined)
  }

  /** 当前台账快照。 */
  list(): MediaCallRecord[] {
    return this.records.map(record => ({ ...record }))
  }

  /** 等待落盘收尾，供插件释放时调用。 */
  flushed(): Promise<void> {
    return this.queue
  }
}
