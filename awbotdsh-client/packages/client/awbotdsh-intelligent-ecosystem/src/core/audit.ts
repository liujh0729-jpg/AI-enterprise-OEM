/**
 * 统一的审计追加：JSON Lines、0600、超过上限先轮转，失败不阻断调用方。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/audit
 */
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { dirname } from 'node:path'

/** 审计文件轮转上限：超过后改名为 `.1`，旧 `.1` 直接被覆盖。 */
const MAX_AUDIT_BYTES = 2 * 1024 * 1024

/** 追加一行审计；`file` 省略时不做任何事。 */
export async function appendAudit(file: string | undefined, row: Record<string, unknown>): Promise<void> {
  if (!file) return
  await mkdir(dirname(file), { recursive: true })
  try {
    const info = await stat(file)
    if (info.size > MAX_AUDIT_BYTES) await rename(file, `${file}.1`).catch(() => undefined)
  } catch {
    // 文件不存在时直接追加。
  }
  await appendFile(file, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`, { mode: 0o600 })
}
