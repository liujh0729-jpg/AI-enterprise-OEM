/**
 * 创作域·AIPDDCut 剪辑草稿：只读列出草稿目录。
 * 草稿根：优先创作设置的 `aipddcutDir`，为空时 `$DSH_HOME/awbotdsh-aipddcut`。
 * 本模块只读，不创建目录、不写文件。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/aipddcut
 */
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { dshHome } from '../settings.ts'
import type { CreationSettings } from './settings.ts'
import type { CreationActionContext } from './actions.ts'

/** 草稿列表单项。 */
export interface AipddcutDraft {
  name: string
  path: string
  kind: 'file' | 'dir'
  bytes: number
  updatedAt: string
}

/** 草稿列表结果。 */
export interface AipddcutList {
  root: string
  exists: boolean
  drafts: AipddcutDraft[]
}

/** 最多列出的草稿条目数。 */
export const MAX_AIPDDCUT_DRAFTS = 200

/** 剪辑草稿根目录：设置值优先，空串回退 `$DSH_HOME/awbotdsh-aipddcut`。 */
export function aipddcutRoot(settings: Pick<CreationSettings, 'aipddcutDir'>): string {
  const configured = typeof settings.aipddcutDir === 'string' ? settings.aipddcutDir.trim() : ''
  return configured || join(dshHome(), 'awbotdsh-aipddcut')
}

/** 只读列出剪辑草稿目录的一级条目（按更新时间倒序，最多 200 条）；目录不存在时返回 exists: false。 */
export async function listAipddcutDrafts(settings: Pick<CreationSettings, 'aipddcutDir'>): Promise<AipddcutList> {
  const root = aipddcutRoot(settings)
  let rows
  try {
    rows = await readdir(root, { withFileTypes: true })
  } catch {
    return { root, exists: false, drafts: [] }
  }
  const drafts: AipddcutDraft[] = []
  for (const row of rows) {
    try {
      const info = await stat(join(root, row.name))
      drafts.push({
        name: row.name,
        path: join(root, row.name),
        kind: info.isDirectory() ? 'dir' : 'file',
        bytes: info.size,
        updatedAt: info.mtime.toISOString(),
      })
    } catch {
      // 单个条目读失败时跳过，不影响其余列表。
    }
  }
  drafts.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  return { root, exists: true, drafts: drafts.slice(0, MAX_AIPDDCUT_DRAFTS) }
}

/**
 * 分发 AIPDDCut 动作：GET `aipddcut/drafts`、GET `aipddcut/status`。
 * @returns 命中时返回结果；未命中返回 `undefined`。
 */
export async function creationAipddcutAction(ctx: CreationActionContext): Promise<unknown> {
  const { service, method, action } = ctx
  if (method !== 'GET') return undefined
  if (action === 'aipddcut/drafts') return listAipddcutDrafts(service.settings())
  if (action === 'aipddcut/status') {
    const result = await listAipddcutDrafts(service.settings())
    return { root: result.root, exists: result.exists, count: result.drafts.length }
  }
  return undefined
}
