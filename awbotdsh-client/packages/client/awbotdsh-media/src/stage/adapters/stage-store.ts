/**
 * Stage 持久化：项目目录下的 `stage/<stageId>.json`。
 *
 * 每个导演台一份文档，原子写入（临时文件 + rename），与项目内其它 JSON 一致；
 * 读取时经 `normalizeStageDocument` 修复旧数据，损坏的文档按 id 报告而不是拖垮整个列表。
 */

import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { StageDocument } from '../../contract/stage.ts'
import { normalizeStageDocument } from '../../stage/domain/normalize.ts'
import { projectDir, writeJson } from '../../store.js'

/** 导演台 id 只允许安全字符，避免路径片段。 */
const STAGE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/

function stageDir(workspaceDir: string, projectId: string): string {
  return join(projectDir(workspaceDir, projectId), 'stage')
}

function assertStageId(id: string): string {
  const cleaned = id.trim().toLowerCase()
  if (!STAGE_ID.test(cleaned)) throw new Error(`导演台 id 不合法：${id}`)
  return cleaned
}

function stageFile(workspaceDir: string, projectId: string, stageId: string): string {
  return join(stageDir(workspaceDir, projectId), `${assertStageId(stageId)}.json`)
}

/** 读取单个导演台；文件不存在返回 undefined，内容损坏抛出带 id 的错误。 */
export async function loadStage(workspaceDir: string, projectId: string, stageId: string): Promise<StageDocument | undefined> {
  const file = stageFile(workspaceDir, projectId, stageId)
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`导演台 ${stageId} 的文档不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  const document = normalizeStageDocument(parsed)
  if (!document) throw new Error(`导演台 ${stageId} 的文档结构不可用`)
  return document
}

/** 列出项目下全部导演台索引；单个文件损坏只跳过并计数。 */
export async function listStages(
  workspaceDir: string,
  projectId: string,
): Promise<{ entries: Array<{ id: string; title: string; updatedAt: string; shotCount: number }>; broken: string[] }> {
  const dir = stageDir(workspaceDir, projectId)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return { entries: [], broken: [] }
  }
  const entries: Array<{ id: string; title: string; updatedAt: string; shotCount: number }> = []
  const broken: string[] = []
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -'.json'.length)
    try {
      const document = await loadStage(workspaceDir, projectId, id)
      if (document) {
        entries.push({ id: document.id, title: document.title, updatedAt: document.updatedAt, shotCount: document.shots.length })
      }
    } catch {
      broken.push(id)
    }
  }
  return { entries, broken }
}

/** 原子写入导演台文档；返回落盘后的文档（updatedAt 刷新）。 */
export async function saveStage(workspaceDir: string, document: StageDocument): Promise<StageDocument> {
  const next: StageDocument = { ...document, updatedAt: new Date().toISOString() }
  await mkdir(stageDir(workspaceDir, document.projectId), { recursive: true })
  await writeJson(stageFile(workspaceDir, document.projectId, document.id), next)
  return next
}

/** 删除导演台文件；不存在时视为成功。 */
export async function removeStage(workspaceDir: string, projectId: string, stageId: string): Promise<void> {
  await rm(stageFile(workspaceDir, projectId, stageId), { force: true })
}
