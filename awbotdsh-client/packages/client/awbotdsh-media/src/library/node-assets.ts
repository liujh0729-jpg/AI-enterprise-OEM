import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { join, resolve, sep } from 'node:path'
import { safeUploadName, saveUploadStream } from '../assets/files.js'
import { loadProject, projectDir, readJson, writeJson } from '../store.js'
import type { NodeAssetEntry } from '../types.js'

/**
 * 通用节点产物存储：`node-assets/<nodeId>/<安全文件名>`，沿用资产上传的清洗与大小限制。
 *
 * 每个节点目录带一份 `index.json` 记录原始展示名；文件本体由 `saveUploadStream` 写成
 * `<uuid><ext>`，读取时按记录解析项目内相对路径。没有第二套存储层。
 */
const NODE_ID = /^[a-z][a-z0-9-]{1,39}$/
const NODE_FILE = /^node-assets\/[a-z][a-z0-9-]{1,39}\/[A-Za-z0-9._-]+$/
const INDEX_FILE = 'index.json'
const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024
const MAX_ENTRIES = 500

/** 节点 id 只允许小写字母开头的短横线标识，杜绝路径片段。 */
export function sanitizeNodeId(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!NODE_ID.test(value)) throw new Error('节点 id 不合法：需以小写字母开头，只含小写字母、数字与连字符')
  return value
}

function nodeAssetDir(workspaceDir: string, projectId: string, nodeId: string): string {
  return join(projectDir(workspaceDir, projectId), 'node-assets', nodeId)
}

function relativeDir(nodeId: string): string {
  return `node-assets/${nodeId}`
}

/** 磁盘 JSON 可能损坏：只保留字段齐备、路径落在本节点目录下的行。 */
function isEntry(value: unknown, nodeId: string): value is NodeAssetEntry {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Partial<NodeAssetEntry>
  return typeof entry.id === 'string'
    && typeof entry.name === 'string'
    && typeof entry.file === 'string'
    && typeof entry.bytes === 'number'
    && typeof entry.createdAt === 'string'
    && !entry.file.includes('..')
    && entry.file.startsWith(`${relativeDir(nodeId)}/`)
    && NODE_FILE.test(entry.file)
}

async function readIndex(workspaceDir: string, projectId: string, nodeId: string): Promise<NodeAssetEntry[]> {
  try {
    const raw: unknown = await readJson(join(nodeAssetDir(workspaceDir, projectId, nodeId), INDEX_FILE))
    if (!Array.isArray(raw)) return []
    return raw.filter(value => isEntry(value, nodeId))
  } catch {
    return []
  }
}

async function writeIndex(
  workspaceDir: string,
  projectId: string,
  nodeId: string,
  entries: NodeAssetEntry[],
): Promise<void> {
  await writeJson(join(nodeAssetDir(workspaceDir, projectId, nodeId), INDEX_FILE), entries)
}

/** 某个节点的产物列表；新上传在前。 */
export async function listNodeAssets(workspaceDir: string, projectId: string, nodeIdRaw: unknown): Promise<NodeAssetEntry[]> {
  await loadProject(workspaceDir, projectId)
  const nodeId = sanitizeNodeId(nodeIdRaw)
  const entries = await readIndex(workspaceDir, projectId, nodeId)
  return entries.sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

/** 上传一个节点产物：请求体是原始文件内容，文件名由 `x-file-name` 给出。 */
export async function uploadNodeAsset(
  req: IncomingMessage,
  workspaceDir: string,
  projectId: string,
  nodeIdRaw: unknown,
  rawName: string,
): Promise<NodeAssetEntry> {
  await loadProject(workspaceDir, projectId)
  const nodeId = sanitizeNodeId(nodeIdRaw)
  const saved = await saveUploadStream(
    req,
    nodeAssetDir(workspaceDir, projectId, nodeId),
    relativeDir(nodeId),
    rawName,
    MAX_UPLOAD_BYTES,
  )
  const entry: NodeAssetEntry = {
    id: randomUUID(),
    name: safeUploadName(rawName || 'upload').name,
    file: saved.relative,
    bytes: saved.bytes,
    createdAt: new Date().toISOString(),
  }
  const entries = await readIndex(workspaceDir, projectId, nodeId)
  await writeIndex(workspaceDir, projectId, nodeId, [entry, ...entries].slice(0, MAX_ENTRIES))
  return entry
}

/** 删除一条节点产物记录与文件；路径越出节点目录或记录不存在都拒绝。 */
export async function removeNodeAsset(
  workspaceDir: string,
  projectId: string,
  nodeIdRaw: unknown,
  assetId: unknown,
): Promise<{ removed: NodeAssetEntry }> {
  await loadProject(workspaceDir, projectId)
  const nodeId = sanitizeNodeId(nodeIdRaw)
  const id = typeof assetId === 'string' ? assetId.trim() : ''
  if (!id) throw new Error('请提供要删除的节点产物 id')
  const entries = await readIndex(workspaceDir, projectId, nodeId)
  const target = entries.find(entry => entry.id === id)
  if (!target) throw new Error('节点产物不存在或已删除')
  const dir = nodeAssetDir(workspaceDir, projectId, nodeId)
  const abs = resolve(projectDir(workspaceDir, projectId), target.file)
  if (!abs.startsWith(dir + sep)) throw new Error('节点产物路径越界，已拒绝删除')
  await rm(abs, { force: true })
  await writeIndex(workspaceDir, projectId, nodeId, entries.filter(entry => entry.id !== id))
  return { removed: target }
}
