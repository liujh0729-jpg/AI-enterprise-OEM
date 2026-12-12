/**
 * 电脑工作区列表：只用于手机选择「向主机发送指令」的目标工作区，不提供会话浏览。
 *
 * 只读口径：只经 `ctx.get` 读工作区登记表与会话查询服务，不建会话、不追加事件、不落盘；
 * 工作区只能按编号命中登记表；登记表为空时用最近会话目录合成，保证有对话就有可选目标。
 */
import { basename } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { strOf } from '../narrow.js'

/** 一个可选的电脑工作区。 */
export interface BrowserWorkspace {
  /** 工作区编号；没有登记表记录时就是目录本身。 */
  id: string
  /** 展示名称。 */
  title: string
  /** 工作区目录。 */
  path: string
}

export interface WorkspaceBrowserOptions {
  /** 宿主上下文：只经 `ctx.get` 读可选服务（workspaceRegistry / sessionQuery）。 */
  ctx: Context
}

/** 工作区登记表的一行。 */
interface WorkspaceRow {
  id: string
  title: string
  path: string
}

/** 会话记录的一行：只用得到目录。 */
interface SessionRow {
  cwd: string
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recordOf(value: unknown): JsonRecord {
  return isRecord(value) ? value : {}
}

function textOf(value: unknown): string {
  return strOf(value).trim()
}

/** 取记录里一个可调用成员并绑定接收者：服务方法读 `this`。 */
function methodOf(record: JsonRecord, name: string): ((...args: unknown[]) => unknown) | undefined {
  const value = record[name]
  return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(record) : undefined
}

/** 工作区登记表的一行；编号为空的行按没有处理。 */
function workspaceRowOf(raw: unknown): WorkspaceRow | null {
  const row = recordOf(raw)
  const id = textOf(row.id)
  if (!id) return null
  return { id, title: textOf(row.title), path: textOf(row.path) }
}

/**
 * 工作区列表的读取端。实例由插件的 apply 创建，无状态。
 */
export class WorkspaceBrowser {
  constructor(private readonly options: WorkspaceBrowserOptions) {}

  /**
   * 本机工作区列表：登记表为空（或服务不可用）时，用最近会话的 cwd 合成一份，
   * 让有对话但没有显式工作区记录的电脑也能选择下发目标。
   * @returns 编号、名称与目录。
   */
  async listWorkspaces(): Promise<BrowserWorkspace[]> {
    const registry: unknown = this.options.ctx.get('workspaceRegistry')
    const listed = isRecord(registry) ? methodOf(registry, 'list')?.() : undefined
    const rows = Array.isArray(listed)
      ? listed.map(workspaceRowOf).filter((row): row is WorkspaceRow => row !== null)
      : []
    if (rows.length) {
      return rows.map(row => ({ id: row.id, title: row.title || basename(row.path) || row.id, path: row.path }))
    }
    // 没有登记表记录：按会话目录去重，编号直接用目录（下发指令时也按它校验）。
    const seen = new Map<string, BrowserWorkspace>()
    for (const row of await this.sessionRecords().catch((): SessionRow[] => [])) {
      if (!row.cwd || seen.has(row.cwd)) continue
      seen.set(row.cwd, { id: row.cwd, title: basename(row.cwd) || row.cwd, path: row.cwd })
    }
    return [...seen.values()]
  }

  /** 本机会话记录；服务缺方法时按空表处理（只影响工作区兜底）。 */
  private async sessionRecords(): Promise<SessionRow[]> {
    const service: unknown = this.options.ctx.get('sessionQuery')
    if (!isRecord(service)) return []
    const listSessions = methodOf(service, 'listSessions')
    if (!listSessions) return []
    const rows: unknown = await listSessions()
    if (!Array.isArray(rows)) return []
    return rows
      .map((raw): SessionRow | null => {
        const header = recordOf(recordOf(raw).header)
        const cwd = textOf(header.cwd)
        return cwd ? { cwd } : null
      })
      .filter((row): row is SessionRow => row !== null)
  }
}
