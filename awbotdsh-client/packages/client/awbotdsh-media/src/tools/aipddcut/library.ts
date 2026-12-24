import { randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, readdir, rename as renamePath, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { installSavedDraft } from './install.js'
import { rootDir } from './paths.js'
import { inside, numberOr, object, safeDraftName, type InstalledDraft, type JsonObject, type AIPDDCutProfile } from './types.js'

export interface DraftSummary {
  readonly id: string
  readonly name: string
  readonly dir: string
  readonly profile: AIPDDCutProfile
  readonly width: number
  readonly height: number
  readonly durationUs: number
  readonly trackCount: number
  readonly materialCount: number
  readonly cover: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly hasProject: boolean
  /** 草稿目录（含素材）的总字节数，供首页显示「1.2M」。 */
  readonly sizeBytes: number
  /** 体检发现的问题：空轨、越界片段、素材文件缺失等；空数组表示没有发现。 */
  readonly issues: string[]
}

export interface DraftActionInput {
  readonly action: 'rename' | 'duplicate' | 'delete' | 'install' | 'import' | 'reveal' | 'trash' | 'restore' | 'purge'
  readonly id?: string
  readonly name?: string
  readonly sourceDir?: string
  readonly editor?: 'auto' | 'jianying' | 'capcut'
  readonly overwrite?: boolean
}

export interface DraftActionResult {
  readonly ok: true
  readonly action: DraftActionInput['action']
  readonly draft?: DraftSummary
  readonly installed?: InstalledDraft
}

/** 最近删除里的一份草稿：原目录名、草稿名与移入时间。 */
export interface TrashedDraft {
  readonly id: string
  readonly name: string
  readonly deletedAt: string
}

const COVER_NAMES = ['draft_cover.jpg', 'draft_cover.png', 'cover.jpg', 'cover.png'] as const
const CONTENT_NAMES = ['draft_content.json', 'draft_info.json'] as const
const TRASH_DIR = '.trash'
const TRASH_INDEX = 'index.json'

export function draftsRoot(): string {
  return join(rootDir(), 'drafts')
}

function trashRoot(): string {
  return join(draftsRoot(), TRASH_DIR)
}

async function readTrashIndex(): Promise<TrashedDraft[]> {
  const raw = await readJson(join(trashRoot(), TRASH_INDEX))
  const rows = raw !== null && Array.isArray(raw.entries) ? raw.entries : []
  return rows.map((entry) => {
    const row = object(entry)
    const id = text(row.id)
    if (id === '') return null
    return { id, name: text(row.name) || id, deletedAt: text(row.deletedAt) }
  }).filter((row): row is TrashedDraft => row !== null)
}

async function writeTrashIndex(entries: TrashedDraft[]): Promise<void> {
  await mkdir(trashRoot(), { recursive: true })
  await writeFile(join(trashRoot(), TRASH_INDEX), JSON.stringify({ entries }, null, 2), 'utf8')
}

/** 最近删除列表：真实读取回收目录，索引里已不存在的条目顺手丢掉。 */
export async function listTrashedDrafts(): Promise<TrashedDraft[]> {
  const entries = await readTrashIndex()
  const alive: TrashedDraft[] = []
  for (const entry of entries) {
    if (existsSync(join(trashRoot(), safeId(entry.id)))) alive.push(entry)
  }
  if (alive.length !== entries.length) await writeTrashIndex(alive).catch(() => {})
  return alive.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
}

/** 软删除：把草稿目录移进 `drafts/.trash/` 并记下原始名称，可从最近删除恢复。 */
export async function trashDraft(id: string): Promise<{ ok: true; id: string }> {
  const safe = safeId(id)
  const dir = draftDirOf(safe)
  const summary = await summaryOf(dir, safe)
  if (summary === null) throw new Error('草稿不存在')
  await mkdir(trashRoot(), { recursive: true })
  const target = join(trashRoot(), safe)
  if (existsSync(target)) {
    // 同名回收项还在：先让回收目录里的旧项腾位置，否则 rename 会失败。
    const entries = (await readTrashIndex()).filter(entry => safeIdOrRaw(entry.id) !== safe)
    await writeTrashIndex(entries)
    await rm(target, { recursive: true, force: true })
  }
  const entries = (await readTrashIndex()).filter(entry => safeIdOrRaw(entry.id) !== safe)
  await renamePath(dir, target)
  entries.push({ id: safe, name: summary.name, deletedAt: new Date().toISOString() })
  await writeTrashIndex(entries)
  return { ok: true, id: safe }
}

/** 读取历史索引条目时容忍非法 id：返回 trim 后的原值供比较，避免一条坏记录让整个列表抛错。 */
function safeIdOrRaw(id: unknown): string {
  return typeof id === 'string' ? id.trim() : ''
}

/** 从最近删除恢复：移回 `drafts/` 原名目录。 */
export async function restoreDraft(id: string): Promise<DraftSummary> {
  const safe = safeId(id)
  const source = join(trashRoot(), safe)
  if (!existsSync(source)) throw new Error('最近删除里没有这份草稿')
  const target = join(draftsRoot(), safe)
  if (existsSync(target)) throw new Error(`草稿 ${safe} 已存在，无法恢复`)
  await renamePath(source, target)
  const entries = (await readTrashIndex()).filter(entry => safeIdOrRaw(entry.id) !== safe)
  await writeTrashIndex(entries)
  return inspectDraft(safe)
}

/** 彻底删除最近删除里的一份草稿，不可恢复。 */
export async function purgeDraft(id: string): Promise<{ ok: true; id: string }> {
  const safe = safeId(id)
  const dir = join(trashRoot(), safe)
  if (!existsSync(dir)) throw new Error('最近删除里没有这份草稿')
  await rm(dir, { recursive: true, force: true })
  const entries = (await readTrashIndex()).filter(entry => safeIdOrRaw(entry.id) !== safe)
  await writeTrashIndex(entries)
  return { ok: true, id: safe }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function safeId(id: string): string {
  const value = (id || '').trim()
  if (value === '' || value === '.' || value === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(value)) throw new Error('草稿标识无效')
  return value
}

function draftDirOf(id: string): string {
  const root = draftsRoot()
  const dir = join(root, safeId(id))
  if (!inside(root, dir)) throw new Error('草稿路径越界')
  return dir
}

async function readJson(path: string): Promise<JsonObject | null> {
  try {
    return object(JSON.parse(await readFile(path, 'utf8')))
  } catch {
    return null
  }
}

async function contentOf(dir: string): Promise<{ file: string; content: JsonObject } | null> {
  for (const name of CONTENT_NAMES) {
    const content = await readJson(join(dir, name))
    if (content !== null) return { file: name, content }
  }
  return null
}

function profileOf(file: string, content: JsonObject): AIPDDCutProfile {
  if (file === 'draft_content.json') return 'jianying_pro_10'
  const platform = object(content.platform)
  return platform.app_source === 'cc' ? 'capcut_legacy' : 'jianying_legacy'
}

/** 草稿体检：空轨、越界/零长片段、素材文件缺失。只读磁盘，最多报 20 条。 */
function draftIssues(content: JsonObject, durationUs: number): string[] {
  const issues: string[] = []
  const tracks = Array.isArray(content.tracks) ? content.tracks.map(object) : []
  tracks.forEach((track, index) => {
    const segments = Array.isArray(track.segments) ? track.segments.map(object) : []
    const name = text(track.name) || `轨道 ${index + 1}`
    if (segments.length === 0) issues.push(`${name} 是空轨`)
    for (const segment of segments) {
      const range = object(segment.target_timerange)
      const start = numberOr(range.start, 0)
      const duration = numberOr(range.duration, 0)
      if (duration <= 0) issues.push(`${name} 有零时长片段`)
      else if (durationUs > 0 && start + duration > durationUs + 1000) issues.push(`${name} 有片段超出草稿总时长`)
    }
  })
  const materials = object(content.materials)
  for (const key of ['videos', 'audios']) {
    const rows = Array.isArray(materials[key]) ? materials[key].map(object) : []
    for (const row of rows) {
      const path = text(row.path)
      if (path !== '' && !existsSync(path)) issues.push(`素材文件缺失：${path}`)
    }
  }
  return issues.slice(0, 20)
}

/** 目录总字节数（递归，只读元数据）；用于首页展示草稿大小。 */
async function directorySize(dir: string): Promise<number> {
  let total = 0
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) total += await directorySize(full)
    else {
      const info = await stat(full).catch(() => null)
      if (info !== null) total += info.size
    }
  }
  return total
}

async function summaryOf(dir: string, dirName: string): Promise<DraftSummary | null> {
  const loaded = await contentOf(dir)
  if (loaded === null) return null
  const { file, content } = loaded
  const meta = await readJson(join(dir, 'draft_meta_info.json')) ?? {}
  const canvas = object(content.canvas_config)
  const info = await stat(dir)
  const tracks = Array.isArray(content.tracks) ? content.tracks : []
  const materials = object(content.materials)
  const materialCount = Object.values(materials).reduce<number>((sum, value) => sum + (Array.isArray(value) ? value.length : 0), 0)
  const coverName = COVER_NAMES.find(name => existsSync(join(dir, name))) ?? ''
  const name = text(meta.draft_name) || text(content.name) || dirName
  const created = numberOr(content.create_time, 0)
  const durationUs = Math.max(0, numberOr(content.duration, 0))
  return {
    id: dirName,
    name,
    dir,
    profile: profileOf(file, content),
    width: numberOr(canvas.width, 1080),
    height: numberOr(canvas.height, 1920),
    durationUs,
    trackCount: tracks.length,
    materialCount,
    cover: coverName !== '' ? join(dir, coverName) : '',
    createdAt: new Date(created > 0 ? created / 1000 : info.birthtimeMs).toISOString(),
    updatedAt: info.mtime.toISOString(),
    hasProject: existsSync(join(dir, 'project.json')),
    sizeBytes: await directorySize(dir),
    issues: draftIssues(content, durationUs),
  }
}

export async function listDrafts(): Promise<DraftSummary[]> {
  const root = draftsRoot()
  await mkdir(root, { recursive: true })
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const drafts: DraftSummary[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const summary = await summaryOf(join(root, entry.name), entry.name).catch(() => null)
    if (summary !== null) drafts.push(summary)
  }
  return drafts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export async function inspectDraft(id: string): Promise<DraftSummary> {
  const dir = draftDirOf(id)
  const summary = await summaryOf(dir, safeId(id))
  if (summary === null) throw new Error('草稿不存在或缺少剪映草稿内容文件')
  return summary
}

export function draftCoverFile(id: string): string {
  const dir = draftDirOf(id)
  for (const name of COVER_NAMES) {
    const file = join(dir, name)
    if (existsSync(file)) return file
  }
  // 最近删除里的草稿仍保留缩略图：回收目录里找到也照常返回。
  const trashed = join(trashRoot(), safeId(id))
  for (const name of COVER_NAMES) {
    const file = join(trashed, name)
    if (existsSync(file)) return file
  }
  throw new Error('草稿没有封面')
}

async function rewriteDraftIdentity(dir: string, name: string, newId: boolean): Promise<void> {
  const metaPath = join(dir, 'draft_meta_info.json')
  const meta = await readJson(metaPath) ?? {}
  await writeFile(metaPath, JSON.stringify({
    ...meta,
    draft_name: name,
    draft_fold_path: dir,
    draft_root_path: draftsRoot(),
    ...(newId ? { draft_id: randomUUID() } : {}),
  }, null, 2), 'utf8')
  const loaded = await contentOf(dir)
  if (loaded === null) return
  const next = {
    ...loaded.content,
    name,
    ...(newId ? { id: randomUUID() } : {}),
  }
  const contentPath = join(dir, loaded.file)
  await writeFile(contentPath, JSON.stringify(next), 'utf8')
  for (const mirror of [`${loaded.file}.bak`, 'template-2.tmp']) {
    const mirrorPath = join(dir, mirror)
    if (existsSync(mirrorPath)) await writeFile(mirrorPath, JSON.stringify(next), 'utf8')
  }
}

export async function renameDraft(id: string, name: string): Promise<DraftSummary> {
  const dir = draftDirOf(id)
  const summary = await summaryOf(dir, safeId(id))
  if (summary === null) throw new Error('草稿不存在')
  const nextName = safeDraftName(name, summary.name)
  const target = join(draftsRoot(), nextName)
  if (resolve(target) !== resolve(dir)) {
    if (existsSync(target)) throw new Error(`草稿 ${nextName} 已存在`)
    await renamePath(dir, target)
  }
  await rewriteDraftIdentity(target, nextName, false)
  return inspectDraft(nextName)
}

export async function duplicateDraft(id: string, name?: string): Promise<DraftSummary> {
  const dir = draftDirOf(id)
  const summary = await summaryOf(dir, safeId(id))
  if (summary === null) throw new Error('草稿不存在')
  const baseName = safeDraftName(name, `${summary.name} 副本`)
  let nextName = baseName
  let index = 2
  while (existsSync(join(draftsRoot(), nextName))) {
    nextName = `${baseName} ${index}`
    index += 1
  }
  const target = join(draftsRoot(), nextName)
  await cp(dir, target, { recursive: true })
  await rewriteDraftIdentity(target, nextName, true)
  return inspectDraft(nextName)
}

export async function deleteDraft(id: string): Promise<{ ok: true; id: string }> {
  const dir = draftDirOf(id)
  if (!existsSync(dir)) throw new Error('草稿不存在')
  await rm(dir, { recursive: true, force: true })
  return { ok: true, id }
}

export async function installLibraryDraft(id: string, options: { editor?: 'auto' | 'jianying' | 'capcut' | undefined; overwrite?: boolean | undefined } = {}): Promise<InstalledDraft> {
  const summary = await inspectDraft(id)
  return installSavedDraft(summary.dir, {
    editor: options.editor ?? 'auto',
    overwrite: options.overwrite === true,
    profile: summary.profile,
  })
}

export async function importDraft(sourceDir: string, name?: string): Promise<DraftSummary> {
  const source = (sourceDir || '').trim()
  if (source === '' || !isAbsolute(source)) throw new Error('导入源必须是非空的绝对路径')
  const info = await stat(source).catch(() => null)
  if (info === null || !info.isDirectory()) throw new Error('导入源目录不存在')
  const loaded = await contentOf(source)
  if (loaded === null) throw new Error('导入源不是剪映/CapCut 草稿目录：缺少 draft_content.json 或 draft_info.json')
  const fallback = source.split(/[\\/]/).filter(Boolean).pop() || '导入草稿'
  const nextName = safeDraftName(name, fallback)
  const target = join(draftsRoot(), nextName)
  if (existsSync(target)) throw new Error(`草稿 ${nextName} 已存在`)
  if (resolve(source) === resolve(draftsRoot()) || inside(source, target)) throw new Error('导入源不能是草稿库本身或其上级目录')
  await mkdir(draftsRoot(), { recursive: true })
  await cp(source, target, { recursive: true })
  await rewriteDraftIdentity(target, nextName, false)
  return inspectDraft(nextName)
}

export async function runDraftAction(input: DraftActionInput): Promise<DraftActionResult> {
  switch (input.action) {
    case 'rename':
      return { ok: true, action: 'rename', draft: await renameDraft(input.id ?? '', input.name ?? '') }
    case 'duplicate':
      return { ok: true, action: 'duplicate', draft: await duplicateDraft(input.id ?? '', input.name) }
    case 'delete': {
      await deleteDraft(input.id ?? '')
      return { ok: true, action: 'delete' }
    }
    case 'install':
      return {
        ok: true,
        action: 'install',
        installed: await installLibraryDraft(input.id ?? '', { editor: input.editor, overwrite: input.overwrite }),
      }
    case 'import':
      return { ok: true, action: 'import', draft: await importDraft(input.sourceDir ?? '', input.name) }
    case 'reveal':
      return { ok: true, action: 'reveal', draft: await inspectDraft(input.id ?? '') }
    case 'trash': {
      await trashDraft(input.id ?? '')
      return { ok: true, action: 'trash' }
    }
    case 'restore':
      return { ok: true, action: 'restore', draft: await restoreDraft(input.id ?? '') }
    case 'purge': {
      await purgeDraft(input.id ?? '')
      return { ok: true, action: 'purge' }
    }
    default:
      throw new Error('不支持的草稿操作')
  }
}
