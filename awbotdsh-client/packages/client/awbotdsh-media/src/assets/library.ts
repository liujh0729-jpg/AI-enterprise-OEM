import { mkdir, readFile, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join, relative as pathRelative, resolve } from 'node:path'
import { projectDir, readJson, writeJson } from '../store.js'
import type { ProjectState } from '../types.js'

export type AssetKind = 'uploads' | 'references'

/**
 * 素材台账只登记用户素材：上传件与参考图。
 *
 * 生成产物（人物立绘、场景图、首帧、视频、音频、成片）由 `ArtifactStore`/`ArtifactGroup`
 * 管理（`docs/ARCHITECTURE.md` §3.1、§4.3），不写进本台账——否则删除/同步/外链会误伤产物。
 * 旧台账里这类行在读取时被丢弃并回写，属于一次性的兼容迁移。
 */
export const ASSET_LEDGER_KINDS = ['uploads', 'references'] as const

/** 是否为素材台账允许的种类。 */
export function isAssetLedgerKind(value: unknown): value is AssetKind {
  return typeof value === 'string' && (ASSET_LEDGER_KINDS as readonly string[]).includes(value)
}

/**
 * 对象存储通道的外链是 HMAC 预签名结果，URL 里带 AK、过期时间与临时安全令牌，
 * 属于短时凭据而不是稳定事实；台账只保存对象 key、通道与过期策略，读取时再签。
 * 平台数字资产外链（channel 为 `platform`）是稳定地址，不在该集合内。
 */
const PRESIGNED_CHANNELS = new Set(['aliyun', 'tencent', 'tos'])

export function isPresignedChannel(channel: unknown): boolean {
  return typeof channel === 'string' && PRESIGNED_CHANNELS.has(channel)
}

export interface AssetEntry {
  id: string
  name: string
  relative: string
  kind: AssetKind
  folderId: string | null
  createdAt: string
  /** 稳定外链（平台数字资产）；预签名通道不写这里，返回时按 key 现签。 */
  externalUrl?: string
  externalKey?: string
  externalChannel?: string
  /** 预签名 URL 的有效期策略（秒）；仅预签名通道记录。 */
  externalUrlTtl?: number
  /** 对象已上传但台账写回失败：待重试的标记，读取方不得把它当成有效外链。 */
  externalPending?: boolean
}

export interface AssetFolder {
  id: string
  name: string
  createdAt: string
}

export interface AssetLibrary {
  entries: AssetEntry[]
  folders: AssetFolder[]
}

function libraryDir(workspaceDir: string, projectId: string): string {
  return join(projectDir(workspaceDir, projectId), 'assets')
}

function libraryFile(workspaceDir: string, projectId: string): string {
  return join(libraryDir(workspaceDir, projectId), 'library.json')
}

/** 磁盘 JSON 可能携带任意结构，只保留读取路径需要的字段齐备的行。 */
function isAssetEntry(value: unknown): value is AssetEntry {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && typeof (value as Partial<AssetEntry>).relative === 'string'
    && isAssetLedgerKind((value as Partial<AssetEntry>).kind)
}

function isAssetFolder(value: unknown): value is AssetFolder {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && typeof (value as Partial<AssetFolder>).name === 'string'
}

/**
 * 旧台账把预签名 URL（含临时安全令牌）写进了 `externalUrl`；读取时一律丢弃，
 * 只保留 key/通道/过期策略，由调用方按需重新签名。
 *
 * pending 行无论通道如何都不保留 URL/过期策略：它只代表「对象已上传、台账未写回」，
 * 任何落盘的地址都不可信，重试时按 key 重新写回。
 */
function sanitizeEntry(value: AssetEntry): { entry: AssetEntry; migrated: boolean } {
  const presigned = isPresignedChannel(value.externalChannel)
  if (!presigned && value.externalPending !== true) {
    return { entry: value, migrated: false }
  }
  const { externalUrl: _discarded, externalUrlTtl: _ttl, ...rest } = value
  if (value.externalPending === true) {
    const migrated = value.externalUrl !== undefined || value.externalUrlTtl !== undefined
    return { entry: rest, migrated }
  }
  return { entry: rest, migrated: true }
}

/** 台账文档：磁盘上只有这一份文件，`revision` 是它的乐观版本号。 */
interface LibraryDocument {
  revision: number
  entries: AssetEntry[]
  folders: AssetFolder[]
}

/** 文档里的乐观版本号；旧台账没有该字段时视为 0。 */
function readLedgerRevision(raw: unknown): number {
  const value = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>).revision
    : undefined
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

/** 台账内容指纹：判断一次事务是否真的改动了内容（没改就不写盘、不推版本）。 */
function documentFingerprint(entries: AssetEntry[], folders: AssetFolder[]): string {
  return JSON.stringify({ entries, folders })
}

/**
 * 读取台账并就地完成旧数据迁移。
 *
 * 返回的行已剔除生成产物与落盘的预签名 URL；`migrated` 为真时调用方必须回写，保证磁盘
 * 版本也被清理。文件缺失或无法解析时按空台账处理（与既有读取语义一致）。
 */
async function readDocument(
  workspaceDir: string,
  projectId: string,
): Promise<{ document: LibraryDocument; migrated: boolean }> {
  try {
    const raw: unknown = await readJson(libraryFile(workspaceDir, projectId))
    const fields = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
    const rows = Array.isArray(fields.entries) ? fields.entries : []
    const entries: AssetEntry[] = []
    let migrated = false
    for (const row of rows) {
      // 生成产物行（旧台账的 portraits/frames/videos…）不进入素材台账：丢弃并回写。
      if (!isAssetEntry(row)) {
        migrated = true
        continue
      }
      const cleaned = sanitizeEntry(row)
      if (cleaned.migrated) migrated = true
      entries.push(cleaned.entry)
    }
    const folders = Array.isArray(fields.folders) ? fields.folders.filter(isAssetFolder) : []
    return { document: { revision: readLedgerRevision(raw), entries, folders }, migrated }
  } catch {
    return { document: { revision: 0, entries: [], folders: [] }, migrated: false }
  }
}

/** 写入台账：沿用 store 的临时文件 + 原子替换，目录与权限语义不变。 */
async function writeDocument(workspaceDir: string, projectId: string, document: LibraryDocument): Promise<void> {
  await mkdir(libraryDir(workspaceDir, projectId), { recursive: true })
  await writeJson(libraryFile(workspaceDir, projectId), {
    revision: document.revision,
    entries: document.entries,
    folders: document.folders,
  })
}

/* ── 单文件写队列 + 乐观 revision ─────────────────────────── */

/**
 * 按台账文件串行化的写入队列：同一进程内的读改写不会交叉落盘，并发上传、绑定外链与同步
 * 因此不会互相覆盖丢条目。键取解析后的绝对路径，避免同一项目用两种写法各开一条队列。
 */
const ledgerQueues = new Map<string, Promise<void>>()

function serializeLedgerWrite<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = ledgerQueues.get(key) ?? Promise.resolve()
  const run = previous.then(work, work)
  const tail = run.then(() => undefined, () => undefined)
  ledgerQueues.set(key, tail)
  void tail.then(() => {
    if (ledgerQueues.get(key) === tail) ledgerQueues.delete(key)
  })
  return run
}

/** 一次读改写里被修改的台账草稿；`baseRevision` 是本次读到的磁盘版本号。 */
export interface LibraryDraft {
  entries: AssetEntry[]
  folders: AssetFolder[]
  readonly baseRevision: number
}

/**
 * 台账写入冲突：有限次重读重试仍拿不到干净版本号时抛出。调用方应提示重试或重新打开
 * 项目，而不是覆盖其他写者刚提交的内容。
 */
export class LibraryRevisionConflict extends Error {
  constructor(message: string, readonly expected: number, readonly actual: number) {
    super(message)
    this.name = 'LibraryRevisionConflict'
  }
}

/** 重试上限：持续有其他写者时宁可报可操作错误，也不无限等待或覆盖。 */
const LEDGER_WRITE_ATTEMPTS = 5

/**
 * 台账单文件事务：在写队列内「读 → 改 → 校验 revision → 写」。
 *
 * 写入前重读磁盘 revision：若其他进程在这期间提交过，就丢弃本次草稿、重读最新内容并重放
 * `mutate`（有限次），因此不会出现「基于旧版本覆盖别人刚写入的行」的丢条目。内容没有变化时
 * 不写盘、不推版本。`mutate` 只改草稿，且必须能安全重放——不要在里面调用本模块的其他写入口，
 * 它们会排在同一条队列后面等待。
 * @param workspaceDir - 项目工作区根目录。
 * @param projectId - 项目 id。
 * @param mutate - 就地修改草稿并返回结果；抛错则本次不落盘。
 * @returns `mutate` 的返回值。
 */
export async function transactLibrary<T>(
  workspaceDir: string,
  projectId: string,
  mutate: (draft: LibraryDraft) => T | Promise<T>,
): Promise<T> {
  const file = libraryFile(workspaceDir, projectId)
  return serializeLedgerWrite(resolve(file), async () => {
    for (let attempt = 1; ; attempt += 1) {
      const { document, migrated } = await readDocument(workspaceDir, projectId)
      const draft: LibraryDraft = {
        entries: document.entries,
        folders: document.folders,
        baseRevision: document.revision,
      }
      const before = documentFingerprint(draft.entries, draft.folders)
      const result = await mutate(draft)
      if (!migrated && documentFingerprint(draft.entries, draft.folders) === before) return result
      const onDisk = readLedgerRevision(await readJson<unknown>(file).catch(() => undefined))
      if (onDisk !== document.revision) {
        if (attempt >= LEDGER_WRITE_ATTEMPTS) {
          throw new LibraryRevisionConflict(
            `项目 ${projectId} 的素材台账在本次写入期间被其他进程修改（磁盘 revision ${String(onDisk)}，`
            + `本次基于 ${String(document.revision)}），已重试 ${String(attempt)} 次仍未成功；`
            + '请稍后重试，或重新打开项目后再操作',
            document.revision,
            onDisk,
          )
        }
        continue
      }
      await writeDocument(workspaceDir, projectId, {
        revision: document.revision + 1,
        entries: draft.entries,
        folders: draft.folders,
      })
      return result
    }
  })
}

export async function listLibrary(workspaceDir: string, projectId: string): Promise<AssetLibrary> {
  try {
    // 读取也走队列：旧台账的清理回写不会与并发写交叉，读到的内容与 revision 一致。
    return await transactLibrary(workspaceDir, projectId, draft => ({ entries: draft.entries, folders: draft.folders }))
  } catch {
    // 回写失败（只读目录、其他进程持续写入）不影响读取：返回本次读到的内容。
    const { document } = await readDocument(workspaceDir, projectId)
    return { entries: document.entries, folders: document.folders }
  }
}

export interface UpsertEntryInput {
  name: string
  relative: string
  kind: AssetKind
  folderId?: string | null
  externalUrl?: string
  externalKey?: string
  externalChannel?: string
  externalUrlTtl?: number
}

/** 写进条目的外链补丁：字段都可缺省，只覆盖给出的部分。 */
type ExternalPatch = {
  url?: string | undefined
  key?: string | undefined
  channel?: string | undefined
  ttl?: number | undefined
  pending?: boolean
}

/** 只把稳定事实写进台账：预签名通道丢弃 URL，保留 key/通道/过期策略。 */
function applyExternal(
  entry: AssetEntry,
  external: ExternalPatch,
): void {
  if (external.channel) entry.externalChannel = external.channel
  if (external.key) entry.externalKey = external.key
  if (external.pending === true) {
    // 待重试：保留 key 供重试，但绝不保留任何 URL。
    entry.externalPending = true
    delete entry.externalUrl
    delete entry.externalUrlTtl
    return
  }
  delete entry.externalPending
  if (isPresignedChannel(entry.externalChannel)) {
    delete entry.externalUrl
    if (external.ttl !== undefined) entry.externalUrlTtl = external.ttl
    return
  }
  if (external.url) entry.externalUrl = external.url
  delete entry.externalUrlTtl
}

export async function upsertEntry(
  workspaceDir: string,
  projectId: string,
  input: UpsertEntryInput,
): Promise<AssetEntry> {
  if (!isAssetLedgerKind(input.kind)) {
    throw new Error(`素材台账只登记用户素材（${ASSET_LEDGER_KINDS.join(' / ')}）；生成产物请走 ArtifactStore：${String(input.kind)}`)
  }
  return transactLibrary(workspaceDir, projectId, (draft) => {
    const existing = draft.entries.find(entry => entry.relative === input.relative)
    const entry: AssetEntry = {
      id: existing?.id || randomUUID(),
      name: input.name || existing?.name || input.relative,
      relative: input.relative,
      kind: input.kind,
      folderId: input.folderId === undefined ? existing?.folderId ?? null : input.folderId,
      createdAt: existing?.createdAt || new Date().toISOString(),
    }
    applyExternal(entry, {
      ...(input.externalUrl ?? existing?.externalUrl ? { url: input.externalUrl ?? existing?.externalUrl } : {}),
      ...(input.externalKey ?? existing?.externalKey ? { key: input.externalKey ?? existing?.externalKey } : {}),
      ...(input.externalChannel ?? existing?.externalChannel ? { channel: input.externalChannel ?? existing?.externalChannel } : {}),
      ...(input.externalUrlTtl ?? existing?.externalUrlTtl ? { ttl: input.externalUrlTtl ?? existing?.externalUrlTtl } : {}),
    })
    draft.entries = [entry, ...draft.entries.filter(item => item.relative !== input.relative)]
    return entry
  })
}

export interface ExternalAttachment {
  /** 对象 key；平台数字资产通道为资产 id。 */
  key: string
  channel: string
  /** 稳定地址，仅非预签名通道使用。 */
  url?: string
  /** 预签名 URL 的有效期策略（秒）。 */
  ttl?: number
  /** 对象已上传但台账未写回：标为待重试，不保留 URL。 */
  pending?: boolean
}

/**
 * 写回外链稳定事实。预签名通道（aliyun/tencent/tos）绝不落 URL 与临时令牌，
 * 只存 key、通道与过期策略；读取时由 `createAssetUrlSigner` 重新签名。
 */
export async function attachExternal(
  workspaceDir: string,
  projectId: string,
  relative: string,
  external: ExternalAttachment,
): Promise<AssetEntry | null> {
  return transactLibrary(workspaceDir, projectId, (draft) => {
    const entry = draft.entries.find(item => item.relative === relative)
    if (!entry) return null
    applyExternal(entry, external)
    return entry
  })
}

/** 台账独占的目录：只有这里的文件由台账登记、也由台账负责清理。 */
const LEDGER_OWNED_DIRS = ['assets/uploads/', 'references/']
/** 仍可能引用素材相对路径的项目文档：命中任意一个就视为共享文件，绝不删除。 */
const PROJECT_REFERENCE_DOCS = ['project.json', 'canvas.json', 'node-configs.json', 'configs.json']

export interface RemoveEntryOptions {
  /**
   * 是否顺带清理该条目独占的文件。默认清理；`false` 用于回滚等只撤台账行的场景，
   * 由调用方自己决定文件去留。共享文件（其他行或项目文档仍引用）永远不删。
   */
  deleteFile?: boolean
}

/**
 * 删除一条素材台账条目。
 *
 * 只按 id 删除本次要删的行；随后尽力清理它独占的文件——落在台账目录内、没有其他台账行
 * 引用、项目文档（project/canvas/节点配置）也没提到它，且解析后仍在项目目录内。任一条件
 * 不满足就只删行、保留文件，避免误删共享素材。
 */
export async function removeEntry(
  workspaceDir: string,
  projectId: string,
  id: string,
  options: RemoveEntryOptions = {},
): Promise<boolean> {
  const removed = await transactLibrary(workspaceDir, projectId, (draft) => {
    const index = draft.entries.findIndex(entry => entry.id === id)
    if (index < 0) return null
    const [row] = draft.entries.splice(index, 1)
    return row ?? null
  })
  if (!removed) return false
  if (options.deleteFile !== false) await removeOwnedFile(workspaceDir, projectId, removed.relative)
  return true
}

/** 删除条目独占的文件；任一共享判定命中即保留。删除是尽力而为，失败不影响已提交的删行。 */
async function removeOwnedFile(workspaceDir: string, projectId: string, relative: string): Promise<void> {
  const target = relative.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!LEDGER_OWNED_DIRS.some(dir => target.startsWith(dir))) return
  const { document } = await readDocument(workspaceDir, projectId)
  if (document.entries.some(entry => entry.relative.replace(/\\/g, '/').replace(/^\/+/, '') === target)) return
  if (await projectReferencesFile(workspaceDir, projectId, target)) return
  const root = projectDir(workspaceDir, projectId)
  const file = resolve(root, target)
  const inside = pathRelative(root, file)
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) return
  await unlink(file).catch(() => undefined)
}

/** 项目文档里是否还引用该相对路径。原文匹配即可：误判只会多留一个文件，不会误删。 */
async function projectReferencesFile(workspaceDir: string, projectId: string, relative: string): Promise<boolean> {
  const dir = projectDir(workspaceDir, projectId)
  for (const name of PROJECT_REFERENCE_DOCS) {
    try {
      if ((await readFile(join(dir, name), 'utf8')).includes(relative)) return true
    } catch {
      // 文档不存在或不可读：没有这条引用。
    }
  }
  return false
}

export async function createFolder(workspaceDir: string, projectId: string, name: string): Promise<AssetFolder> {
  const clean = name.trim().slice(0, 80)
  if (!clean) throw new Error('请填写文件夹名称')
  return transactLibrary(workspaceDir, projectId, (draft) => {
    if (draft.folders.some(folder => folder.name === clean)) throw new Error('同名文件夹已存在')
    const folder: AssetFolder = { id: randomUUID(), name: clean, createdAt: new Date().toISOString() }
    draft.folders.push(folder)
    return folder
  })
}

export async function deleteFolder(workspaceDir: string, projectId: string, id: string): Promise<{ removed: number }> {
  return transactLibrary(workspaceDir, projectId, (draft) => {
    if (!draft.folders.some(folder => folder.id === id)) throw new Error('文件夹不存在')
    draft.folders = draft.folders.filter(folder => folder.id !== id)
    const affected = draft.entries.filter(entry => entry.folderId === id).length
    draft.entries = draft.entries.map(entry => entry.folderId === id ? { ...entry, folderId: null } : entry)
    return { removed: affected }
  })
}

/**
 * 素材台账只保留用户素材：人物立绘、场景图、首帧、视频、音频、成片都不再登记。
 *
 * 旧版本会把主线产物写进本台账；本函数因此保留为兼容入口，只做一次清理并返回台账，
 * 生成产物统一由 `ArtifactStore`/`ArtifactGroup`（`src/library/`）提供。
 * @param workspaceDir - 项目工作区根目录。
 * @param project - 项目文档；只用于取项目 id。
 */
export async function syncMainline(workspaceDir: string, project: ProjectState): Promise<AssetLibrary> {
  // listLibrary 读取时已丢弃生成产物行并在需要时回写；这里保证落盘版本也已清理。
  return listLibrary(workspaceDir, project.id)
}
