/**
 * 旧配置命名空间的一次性搬迁。
 *
 * 合并后只有一个配置命名空间 `awbotdsh-api-link`。原先散在
 * `awbotdsh-mcp`（path / consent）与 `media-api`（billing / enabled / showCost）里的
 * 用户改动必须跟着走，否则升级后 MCP 端点会悄悄变回 /mcp、付费通道会悄悄变回默认值。
 *
 * 为什么读档案原文而不是 config-editor.entries()：entries() 只枚举**已加载**的 fiber，
 * 旧插件一旦退役就不在其中，读不到它留在磁盘上的配置。
 * 搬迁以标记文件为幂等锁：搬过一次就不再覆盖用户之后的新改动。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseDocument } from 'yaml'

/** 被搬迁的旧命名空间与其中我们认识的配置键。 */
const LEGACY_SOURCES: ReadonlyArray<{ id: string; keys: readonly string[] }> = [
  { id: 'awbotdsh-mcp', keys: ['path', 'consent'] },
  { id: 'media-api', keys: ['billing', 'enabled', 'showCost'] },
]

/** 搬迁结果，只用于日志与测试断言。 */
export type MigrationReport = {
  /** 是否因为已搬过而跳过。 */
  skipped: boolean
  /** 实际搬到的配置键。 */
  moved: string[]
  /** 档案里出现过的旧命名空间 id。 */
  found: string[]
  /** 实际写入的值：装配时要用它覆盖 volatile 引用，见 overlayConfig。 */
  values: Record<string, unknown>
}

function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function markerFile(): string {
  return join(dshHome(), 'awbotdsh-api-link', 'config-migrated.json')
}

/**
 * 从 profile 档案里取出旧条目的配置值。
 * @param document - cordis.yml 原文。
 * @returns 合并后的补丁与出现过的旧 id。
 */
export function readLegacyConfig(document: string): { patch: Record<string, unknown>; found: string[] } {
  const patch: Record<string, unknown> = {}
  const found: string[] = []
  const parsed = parseDocument(document, { merge: true, strict: false }).toJS() as
    { plugins?: Array<{ id?: string; name?: string; config?: Record<string, unknown> } | null | undefined> } | undefined
  const entries = Array.isArray(parsed?.plugins) ? parsed.plugins : []
  for (const source of LEGACY_SOURCES) {
    const entry = entries.find(row => row?.id === source.id || row?.name === `@aipdd/dsh-${source.id}`)
    if (entry === null || entry === undefined) continue
    found.push(source.id)
    for (const key of source.keys) {
      const value = entry.config?.[key]
      if (value !== undefined && patch[key] === undefined) patch[key] = value
    }
  }
  return { patch, found }
}

/**
 * 执行搬迁。
 * @param options - 注入的读写依赖，测试里可以整体替换。
 * @returns 搬迁报告。
 */
export async function migrateLegacyConfig(options: {
  /** 读 profile 档案原文。 */
  readDocument: () => Promise<string>
  /** 写新命名空间的配置。 */
  replace: (patch: Record<string, unknown>) => Promise<void>
  /** 标记文件路径覆盖（测试用）。 */
  marker?: string
}): Promise<MigrationReport> {
  const marker = options.marker ?? markerFile()
  try {
    await readFile(marker, 'utf8')
    return { skipped: true, moved: [], found: [], values: {} }
  } catch {
    // 标记不存在＝尚未搬过，继续
  }
  const document = await options.readDocument()
  const { patch, found } = readLegacyConfig(document)
  const moved = Object.keys(patch)
  if (moved.length) await options.replace(patch)
  await mkdir(dirname(marker), { recursive: true })
  await writeFile(marker, JSON.stringify({ movedAt: new Date().toISOString(), found, moved }, null, 2), { mode: 0o600 })
  return { skipped: false, moved, found, values: patch }
}
