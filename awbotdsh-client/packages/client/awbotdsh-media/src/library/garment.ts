/**
 * 3D 服装设计的持久化：项目目录下的 `garment/<garmentId>.json`。
 *
 * 每个款式一份文档，原子写入（临时文件 + rename），与项目内其它 JSON 一致；
 * 产物（GLB/GLTF/OBJ/STL/快照/DXF/版型 JSON/预览视频）落在 `garment/<garmentId>/`。
 */
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { GarmentArtifact, GarmentDocument, GarmentSummary } from '../contract/garment.js'
import { normalizeGarmentDocument } from '../garment/normalize.js'
import { projectDir, writeJson } from '../store.js'

export { normalizeGarmentDocument }

/** 款式 id 只允许安全字符，避免路径片段。 */
const GARMENT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/

/** 款式 id 前缀：`garment_<body>`。 */
export function newGarmentId(seed?: string): string {
  const body = (seed ?? Date.now().toString(36)).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || Date.now().toString(36)
  return `garment_${body}`
}

export function garmentDir(workspaceDir: string, projectId: string): string {
  return join(projectDir(workspaceDir, projectId), 'garment')
}

/** 一个款式的产物目录（`garment/<garmentId>/`）。 */
export function garmentArtifactsDir(workspaceDir: string, projectId: string, garmentId: string): string {
  return join(garmentDir(workspaceDir, projectId), assertGarmentId(garmentId))
}

function assertGarmentId(id: string): string {
  const cleaned = id.trim().toLowerCase()
  if (!GARMENT_ID.test(cleaned)) throw new Error(`3D 服装设计 id 不合法：${id}`)
  return cleaned
}

function garmentFile(workspaceDir: string, projectId: string, garmentId: string): string {
  return join(garmentDir(workspaceDir, projectId), `${assertGarmentId(garmentId)}.json`)
}

/** 读取单个款式文档；文件不存在返回 undefined，内容损坏抛出带 id 的错误。 */
export async function loadGarment(workspaceDir: string, projectId: string, garmentId: string): Promise<GarmentDocument | undefined> {
  const file = garmentFile(workspaceDir, projectId, garmentId)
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
    throw new Error(`款式 ${garmentId} 的文档不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  const normalized = normalizeGarmentDocument(parsed, projectId)
  if (!normalized) throw new Error(`款式 ${garmentId} 的文档结构不可用`)
  return normalized
}

/** 列出项目下全部款式摘要；单个文件损坏只跳过并计入 broken。 */
export async function listGarments(workspaceDir: string, projectId: string): Promise<{ garments: GarmentSummary[]; broken: string[] }> {
  const dir = garmentDir(workspaceDir, projectId)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return { garments: [], broken: [] }
  }
  const garments: GarmentSummary[] = []
  const broken: string[] = []
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -'.json'.length)
    try {
      const document = await loadGarment(workspaceDir, projectId, id)
      if (document) {
        garments.push({
          id: document.id,
          title: document.title,
          updatedAt: document.updatedAt,
          artifactCount: document.artifacts.length,
          pieceCount: document.pieces.length,
        })
      }
    } catch {
      broken.push(id)
    }
  }
  return { garments, broken }
}

/** 原子写入款式文档；返回落盘后的文档（updatedAt 刷新）。 */
export async function saveGarment(workspaceDir: string, document: GarmentDocument): Promise<GarmentDocument> {
  const normalized = normalizeGarmentDocument(document)
  if (!normalized) throw new Error('款式文档结构不可用：需要 id 与 projectId')
  const next: GarmentDocument = { ...normalized, updatedAt: new Date().toISOString() }
  await mkdir(garmentDir(workspaceDir, next.projectId), { recursive: true })
  await writeJson(garmentFile(workspaceDir, next.projectId, next.id), next)
  return next
}

/** 删除款式文档与其产物目录；不存在时视为成功。 */
export async function removeGarment(workspaceDir: string, projectId: string, garmentId: string): Promise<void> {
  await rm(garmentFile(workspaceDir, projectId, garmentId), { force: true })
  await rm(garmentArtifactsDir(workspaceDir, projectId, garmentId), { recursive: true, force: true })
}

/** 给款式文档追加一个产物（去重：同 file 只保留最新一条）。 */
export async function appendGarmentArtifact(
  workspaceDir: string,
  projectId: string,
  garmentId: string,
  artifact: GarmentArtifact,
): Promise<GarmentDocument> {
  const document = await loadGarment(workspaceDir, projectId, garmentId)
  if (!document) throw new Error(`款式 ${garmentId} 不存在`)
  const artifacts = [artifact, ...document.artifacts.filter(item => item.file !== artifact.file)].slice(0, 100)
  return saveGarment(workspaceDir, { ...document, artifacts })
}
