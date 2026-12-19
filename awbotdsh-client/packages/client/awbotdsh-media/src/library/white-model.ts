import { constants } from 'node:fs'
import { copyFile, mkdir, realpath, stat, statfs, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { loadProject, projectDir, saveProject } from '../store.js'
import type { ProjectState, WhiteModelAsset } from '../types.js'

/**
 * 白模 / Previz 服务端基础能力：只负责把本机视频复制进项目、列出与删除记录。
 * 不做 3D 渲染、不调用 Blender/ffmpeg；产出文件由面板通过 `/drama-media/<projectId>/<file>` 预览。
 */

/** 项目内白模目录（相对项目根）。 */
const WHITE_MODEL_DIR = 'white-model'

/** 白模视频大小上限：2GB。 */
const MAX_BYTES = 2 * 1024 * 1024 * 1024

const EXT_ALLOW = new Set(['.mp4', '.mov', '.webm', '.mkv'])

/** 入参是 JSON 字段，可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** 文件名主体：去掉扩展名与不安全字符，保证放进项目目录后各平台都能用。 */
function safeStem(raw: string): string {
  const value = raw
    .trim()
    .replace(/\.[^.]+$/, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 60)
  return value || WHITE_MODEL_DIR
}

export function whiteModelDir(workspaceDir: string, projectId: string): string {
  return join(projectDir(workspaceDir, projectId), WHITE_MODEL_DIR)
}

function assetsOf(project: ProjectState): WhiteModelAsset[] {
  project.whiteModels = Array.isArray(project.whiteModels) ? project.whiteModels : []
  return project.whiteModels
}

/** 列表只读项目记录；记录中的文件是否存在由面板通过预览地址自行判断。 */
export async function whiteModelList(workspaceDir: string, projectId: string): Promise<WhiteModelAsset[]> {
  const project = await loadProject(workspaceDir, projectId)
  return assetsOf(project).map(entry => ({ ...entry }))
}

/** 同一源路径重复导入时返回已有记录：项目内文件仍在才算有效。 */
async function findImported(workspaceDir: string, project: ProjectState, sourcePath: string): Promise<WhiteModelAsset | null> {
  const wanted = resolve(sourcePath)
  for (const entry of assetsOf(project)) {
    if (!entry.sourcePath || resolve(entry.sourcePath) !== wanted) continue
    const root = projectDir(workspaceDir, project.id)
    const file = join(root, entry.file)
    const within = relative(resolve(root), resolve(file))
    if (within === '' || within.startsWith('..') || isAbsolute(within)) continue
    const info = await stat(file).catch(() => null)
    if (info?.isFile()) return entry
  }
  return null
}

/** 剩余空间检查：平台不支持 statfs 时跳过，不阻断导入。 */
async function ensureFreeSpace(dir: string, bytes: number): Promise<void> {
  let free = 0
  try {
    const info = await statfs(dir)
    free = info.bavail * info.bsize
  } catch {
    free = 0
  }
  if (Number.isFinite(free) && free > 0 && free < bytes) {
    throw new Error(`磁盘剩余空间不足：需要 ${Math.ceil(bytes / 1024 / 1024)}MB，请清理后再导入`)
  }
}

/** 目标文件名唯一：随机后缀 + COPYFILE_EXCL，绝不覆盖已有副本。 */
async function copyIntoProject(source: string, dir: string, stem: string, ext: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const stored = `${stem}-${randomUUID().slice(0, 8)}${ext}`
    try {
      await copyFile(source, join(dir, stored), constants.COPYFILE_EXCL)
      return stored
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  throw new Error('白模副本命名冲突，请重试')
}

export interface WhiteModelImportInput {
  path?: unknown
  name?: unknown
  note?: unknown
}

export interface WhiteModelImportResult {
  asset: WhiteModelAsset
  /** true 表示同一本机路径已导入过，本次未复制新文件。 */
  duplicated: boolean
}

/**
 * 导入本机白模视频：只接受绝对路径，复制（不移动）到项目 `white-model/` 并写入项目记录。
 * @param workspaceDir - 项目工作区根目录。
 * @param projectId - 项目 id。
 * @param input - 请求体：path（必填，本机绝对路径）/ name / note。
 */
export async function whiteModelImport(
  workspaceDir: string,
  projectId: string,
  input: WhiteModelImportInput,
): Promise<WhiteModelImportResult> {
  const raw = asText(input.path).trim()
  if (!raw) throw new Error('请填写白模视频的本机绝对路径')
  if (!isAbsolute(raw)) throw new Error(`白模视频需要本机绝对路径：${raw}`)
  const source = resolve(raw)
  const info = await stat(source).catch(() => null)
  if (!info?.isFile()) throw new Error(`白模视频不存在或不是文件：${source}`)
  const ext = extname(source).toLowerCase()
  if (!EXT_ALLOW.has(ext)) {
    throw new Error(`不支持的视频格式${ext || '（无扩展名）'}：只支持 ${[...EXT_ALLOW].map(item => item.slice(1)).join(' / ')}`)
  }
  if (info.size === 0) throw new Error(`白模视频为空文件：${source}`)
  if (info.size > MAX_BYTES) {
    throw new Error(`白模视频超过 2GB（${Math.ceil(info.size / 1024 / 1024 / 1024)}GB），请先压缩或拆分`)
  }

  const project = await loadProject(workspaceDir, projectId)
  const existing = await findImported(workspaceDir, project, source)
  if (existing) return { asset: { ...existing }, duplicated: true }

  const dir = whiteModelDir(workspaceDir, project.id)
  await ensureFreeSpace(projectDir(workspaceDir, project.id), info.size)
  const stem = safeStem(asText(input.name).trim() || basename(source, extname(source)))
  const stored = await copyIntoProject(source, dir, stem, ext)

  const note = asText(input.note).trim().slice(0, 500)
  const asset: WhiteModelAsset = {
    id: randomUUID(),
    name: asText(input.name).trim().slice(0, 80) || basename(source, extname(source)),
    file: `${WHITE_MODEL_DIR}/${stored}`.replace(/\\/g, '/'),
    createdAt: new Date().toISOString(),
    sourcePath: source,
    ...(note ? { note } : {}),
  }
  assetsOf(project).push(asset)
  await saveProject(workspaceDir, project)
  return { asset: { ...asset }, duplicated: false }
}

/**
 * 把项目内已有的视频登记为白模素材（导演台导出的产物走这里）。
 *
 * 与导入不同：文件已在项目目录中，只做存在性与格式校验，不复制。
 * @returns 新记录；同一文件已登记时返回原记录且 `duplicated` 为 true。
 */
export async function whiteModelRegisterLocal(
  workspaceDir: string,
  projectId: string,
  input: { file: string; name?: string; note?: string },
): Promise<WhiteModelImportResult> {
  const relative = asText(input.file).replace(/\\/g, '/').replace(/^\/+/, '')
  if (!relative) throw new Error('请提供项目内视频的相对路径')
  const project = await loadProject(workspaceDir, projectId)
  const root = projectDir(workspaceDir, project.id)
  const target = resolve(root, relative)
  if (!target.startsWith(resolve(root) + sep)) throw new Error(`路径越界：${relative}`)
  const info = await stat(target).catch(() => null)
  if (!info?.isFile()) throw new Error(`项目内视频不存在：${relative}`)
  const ext = extname(target).toLowerCase()
  if (!EXT_ALLOW.has(ext)) throw new Error(`不支持的视频格式${ext || '（无扩展名）'}`)
  const existing = assetsOf(project).find(entry => entry.file === relative)
  if (existing) return { asset: { ...existing }, duplicated: true }
  const asset: WhiteModelAsset = {
    id: randomUUID(),
    name: asText(input.name).trim().slice(0, 80) || basename(target, ext),
    file: relative,
    createdAt: new Date().toISOString(),
    ...(asText(input.note).trim() ? { note: asText(input.note).trim().slice(0, 500) } : {}),
  }
  assetsOf(project).push(asset)
  await saveProject(workspaceDir, project)
  return { asset: { ...asset }, duplicated: false }
}

/**
 * 删除白模记录与项目内副本；只删除解析后仍位于项目目录内的文件。
 * 记录存在但副本已缺失时仍删除记录（幂等收尾）。
 * @param workspaceDir - 项目工作区根目录。
 * @param projectId - 项目 id。
 * @param id - 白模资产 id。
 */
export async function whiteModelRemove(workspaceDir: string, projectId: string, id: string): Promise<WhiteModelAsset> {
  const assetId = id.trim()
  if (!assetId) throw new Error('请提供要删除的白模 id')
  const project = await loadProject(workspaceDir, projectId)
  const list = assetsOf(project)
  const index = list.findIndex(entry => entry.id === assetId)
  const asset = index >= 0 ? list[index] : undefined
  if (!asset) throw new Error(`白模 ${assetId} 不存在，可能已被删除`)

  const root = await realpath(projectDir(workspaceDir, project.id)).catch(() => '')
  if (!root) throw new Error(`项目 ${project.id} 目录不存在`)
  const target = await realpath(resolve(root, asset.file)).catch(() => '')
  if (target && target !== root && !target.startsWith(root + sep)) {
    throw new Error(`白模文件路径越界，拒绝删除：${asset.file}`)
  }
  if (target && target !== root) {
    const info = await stat(target).catch(() => null)
    if (info?.isFile()) await rm(target, { force: true })
  }

  list.splice(index, 1)
  await saveProject(workspaceDir, project)
  return { ...asset }
}
