/**
 * 宿主票据服务的密钥持久化。
 *
 * HMAC 密钥只落在 `$DSH_HOME/awbotdsh-ecosystem/tickets/key`（0600），
 * 与节点私钥分离；文件缺失时生成 32 字节随机密钥。nonce 表仍是进程内实现，
 * 重启会失效一次性票据（安全侧偏保守）。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/tickets-host
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ecosystemRoot } from '../appcenter/config.ts'
import { createTicketService, type TicketService } from './tickets.ts'

const KEY_FILE = 'key'
const KEY_BYTES = 32

async function loadOrCreateKey(): Promise<string> {
  const file = join(ecosystemRoot(), 'tickets', KEY_FILE)
  try {
    const existing = (await readFile(file, 'utf8')).trim()
    if (/^[0-9a-f]{64}$/.test(existing)) return existing
  } catch {
    // 文件缺失或不可读时重建；下面的写入会覆盖损坏内容。
  }
  const key = randomBytes(KEY_BYTES).toString('hex')
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${key}\n`, { mode: 0o600 })
  return key
}

/** 建出插件级票据服务（进程内 nonce 表）。 */
export async function createHostTicketService(): Promise<TicketService> {
  return createTicketService({ key: await loadOrCreateKey() })
}
