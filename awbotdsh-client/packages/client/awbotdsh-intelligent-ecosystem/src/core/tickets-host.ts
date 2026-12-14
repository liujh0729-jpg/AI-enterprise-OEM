/**
 * 宿主票据服务的密钥与吊销状态持久化。
 *
 * HMAC 密钥与 epoch/nonce 只落在 `$DSH_HOME/awbotdsh-ecosystem/tickets/`：
 * `key` 0600，`state.json` 0600。重启后旧票据可继续校验，但已消费的 nonce
 * 与提升后的 epoch 仍然有效，避免“重启即重放”。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/tickets-host
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ecosystemRoot } from '../appcenter/config.ts'
import { createTicketService, type NonceStore, type TicketService } from './tickets.ts'

const KEY_FILE = 'key'
const STATE_FILE = 'state.json'
const KEY_BYTES = 32

async function loadOrCreateKey (): Promise<string> {
  const file = join(ecosystemRoot(), 'tickets', KEY_FILE)
  try {
    const existing = (await readFile(file, 'utf8')).trim()
    if (/^[0-9a-f]{64}$/.test(existing)) return existing
    throw new Error(`票据密钥格式不正确：${file}`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const key = randomBytes(KEY_BYTES).toString('hex')
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, `${key}\n`, { mode: 0o600 })
  return key
}

interface TicketStateFile {
  epoch: number
  nonces: Record<string, number>
}

/** nonce 与 epoch 共用一份小状态文件；写入采用同目录临时文件 + 改名。 */
class PersistentTicketState implements NonceStore {
  private state: TicketStateFile

  constructor (private readonly file: string) {
    try {
      const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
      const row = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
      const nonces: Record<string, number> = {}
      if (row.nonces && typeof row.nonces === 'object' && !Array.isArray(row.nonces)) {
        for (const [nonce, expires] of Object.entries(row.nonces as Record<string, unknown>)) {
          if (typeof expires === 'number' && Number.isFinite(expires)) nonces[nonce] = expires
        }
      }
      this.state = { epoch: Math.max(0, Math.floor(Number(row.epoch) || 0)), nonces }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
      this.state = { epoch: 0, nonces: {} }
    }
  }

  get epoch (): number {
    return this.state.epoch
  }

  setEpoch (epoch: number): void {
    this.state.epoch = epoch
    this.flush()
  }

  consume (nonce: string, expiresAt: number): boolean {
    this.prune(Math.floor(Date.now() / 1000))
    if (Object.prototype.hasOwnProperty.call(this.state.nonces, nonce)) return false
    this.state.nonces[nonce] = expiresAt
    this.flush()
    return true
  }

  prune (now: number): void {
    let changed = false
    for (const [nonce, expires] of Object.entries(this.state.nonces)) {
      if (expires <= now) {
        Reflect.deleteProperty(this.state.nonces, nonce)
        changed = true
      }
    }
    if (changed) this.flush()
  }

  private flush (): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const temp = `${this.file}.tmp`
    writeFileSync(temp, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 })
    renameSync(temp, this.file)
  }
}

/** 建出插件级票据服务（epoch/nonce 跨重启持久化）。 */
export async function createHostTicketService (): Promise<TicketService> {
  const state = new PersistentTicketState(join(ecosystemRoot(), 'tickets', STATE_FILE))
  return createTicketService({
    key: await loadOrCreateKey(),
    nonces: state,
    epoch: state.epoch,
    onEpochChange: (epoch) =>{  state.setEpoch(epoch) },
  })
}
