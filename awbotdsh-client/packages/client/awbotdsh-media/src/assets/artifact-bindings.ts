/**
 * 产物绑定：Beat / 角色 / 场景 对候选组与主选的引用。
 *
 * 规则（docs/ARCHITECTURE.md §3.1、§4.3）：
 * - 绑定只保存 `groupId` / `primaryArtifactId`，绝不保存文件路径；
 * - 旧 `frameFile` / `videoFile` / `audioFile`（以及角色/场景的路径字段）继续作为
 *   主产物路径镜像：读旧项目直接可用，写入新绑定后同步镜像；
 * - 产物文件不可删除：单个产物只能解除绑定或移出候选组，其他版本不受影响；
 * - 删除项目由 `purgeProjectArtifacts` 调用 `ArtifactStore.purge()` 清理整个产物目录。
 */
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Artifact, ArtifactGroup, ArtifactSlot, Binding } from '../contract/artifact.js'
import { parseId, type ArtifactId } from '../contract/ids.js'
import { ArtifactLibrary } from '../library/artifact-library.js'
import { ArtifactStore } from '../library/artifact-store.js'
import { loadProject, projectDir, saveProject } from '../store.js'
import type { ArtifactBinding, Beat, BeatBindings } from '../types.js'

/** Beat 槽位；与契约 `ArtifactSlot` 的前三项一一对应。 */
export const BEAT_SLOTS = ['firstFrame', 'video', 'audio'] as const
export type BeatSlot = (typeof BEAT_SLOTS)[number]

/** 槽位 → 旧路径镜像字段。 */
export const BEAT_MIRROR_FIELD = {
  firstFrame: 'frameFile',
  video: 'videoFile',
  audio: 'audioFile',
} as const satisfies Readonly<Record<BeatSlot, 'frameFile' | 'videoFile' | 'audioFile'>>

/** 产物根目录名（与 `ArtifactStore` 布局一致，见 `src/library/artifact-store.ts`）。 */
const ARTIFACTS_DIR = 'artifacts'

/** 绑定键：Beat 用 `<beatId>:<slot>`，角色/场景用带前缀的名称键。 */
export function beatBindingKey(beatId: string, slot: BeatSlot): string {
  return `${beatId}:${slot}`
}

export function cardBindingKey(kind: 'character' | 'scene', name: string): string {
  return `${kind}:${name}:${kind === 'character' ? 'portrait' : 'image'}`
}

/** 从 Beat 读出经过清洗的槽位绑定；磁盘上的任意结构不进入读模型。 */
export function beatBindingsOf(beat: Beat): BeatBindings {
  const raw: unknown = beat.bindings
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const bindings: BeatBindings = {}
  for (const slot of BEAT_SLOTS) {
    const binding = sanitizeBinding((raw as Record<string, unknown>)[slot])
    if (binding !== undefined) bindings[slot] = binding
  }
  return bindings
}

function sanitizeBinding(value: unknown): ArtifactBinding | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const row = value as Record<string, unknown>
  const groupId = typeof row.groupId === 'string' ? row.groupId.trim() : ''
  if (!groupId) return undefined
  const primaryArtifactId = typeof row.primaryArtifactId === 'string' ? row.primaryArtifactId.trim() : ''
  return primaryArtifactId ? { groupId, primaryArtifactId } : { groupId }
}

/** 产物的项目内相对路径（`artifacts/files/<id>-v<n>.<ext>`）。 */
export function artifactRelative(artifact: Artifact): string {
  const file = artifact.file.replace(/\\/g, '/').replace(/^\/+/, '')
  const segments = file.split('/')
  if (!file || segments.some(segment => segment === '' || segment === '..' || segment === '.')) {
    throw new Error(`产物文件键不合法：${artifact.file}`)
  }
  return `${ARTIFACTS_DIR}/${file}`
}

/** 项目内相对路径 → 同源媒体地址；DTO 只输出这种地址，不输出绝对路径。 */
export function projectMediaUrl(projectId: string, relative: string): string {
  const encoded = relative.split('/').map(segment => encodeURIComponent(segment)).join('/')
  return `/drama-media/${encodeURIComponent(projectId)}/${encoded}`
}

/** 打开项目的产物库（写入口）；目录不存在时由 `ArtifactStore` 创建。 */
export function openArtifactLibrary(workspaceDir: string, projectId: string): Promise<ArtifactLibrary> {
  return ArtifactLibrary.open({ projectDir: projectDir(workspaceDir, projectId) })
}

/** 项目产物目录；不存在时返回 null，读取路径不创建目录。 */
async function artifactStoreOf(workspaceDir: string, projectId: string): Promise<ArtifactStore | null> {
  const root = join(projectDir(workspaceDir, projectId), ARTIFACTS_DIR)
  const info = await stat(root).catch(() => null)
  if (info?.isDirectory() !== true) return null
  return ArtifactStore.open(projectDir(workspaceDir, projectId))
}

/* ── 读模型：素材与产物分组 ─────────────────────────────── */

/** 一条产物行；只含项目内相对路径与同源 URL，不含本机绝对路径。 */
export interface ProjectArtifactRow {
  artifactId: string
  kind: string
  groupId?: string
  slot?: string
  /** 是否为所属候选组的主选。 */
  primary: boolean
  version: number
  mime: string
  bytes: number
  relative: string
  url: string
  width?: number
  height?: number
  durationMs?: number
  createdAt: string
}

export interface ProjectArtifactGroupRow {
  groupId: string
  slot: string
  artifactIds: string[]
  primaryArtifactId?: string
}

export interface ProjectArtifactBindingRow {
  key: string
  groupId: string
  primaryArtifactId?: string
  relative?: string
  url?: string
}

/** 产物分组：按槽位分组，未进组的产物单列；不与素材台账混 kind。 */
export interface ProjectArtifactsView {
  bySlot: Record<ArtifactSlot, ProjectArtifactRow[]>
  ungrouped: ProjectArtifactRow[]
  groups: ProjectArtifactGroupRow[]
  bindings: ProjectArtifactBindingRow[]
}

export function emptyArtifactsView(): ProjectArtifactsView {
  const bySlot: Record<ArtifactSlot, ProjectArtifactRow[]> = {
    firstFrame: [],
    video: [],
    audio: [],
    music: [],
    thumbnail: [],
    export: [],
  }
  return { bySlot, ungrouped: [], groups: [], bindings: [] }
}

function artifactRowOf(
  projectId: string,
  artifact: Artifact,
  group: ArtifactGroup | undefined,
): ProjectArtifactRow {
  const relative = artifactRelative(artifact)
  return {
    artifactId: artifact.artifactId,
    kind: artifact.kind,
    ...(group === undefined ? {} : { groupId: group.groupId, slot: group.slot }),
    primary: group?.primaryArtifactId === artifact.artifactId,
    version: artifact.version.version,
    mime: artifact.mime,
    bytes: artifact.bytes,
    ...(artifact.width === undefined ? {} : { width: artifact.width }),
    ...(artifact.height === undefined ? {} : { height: artifact.height }),
    ...(artifact.durationMs === undefined ? {} : { durationMs: artifact.durationMs }),
    relative,
    url: projectMediaUrl(projectId, relative),
    createdAt: artifact.createdAt,
  }
}

/** 读取项目产物分组；产物目录缺失时返回空视图，不创建目录。 */
export async function projectArtifacts(workspaceDir: string, projectId: string): Promise<ProjectArtifactsView> {
  const view = emptyArtifactsView()
  const store = await artifactStoreOf(workspaceDir, projectId)
  if (store === null) return view
  const [artifacts, groupViews, bindingViews] = await Promise.all([
    store.listArtifacts(),
    store.listGroups(),
    store.listBindings(),
  ])
  const groupOf = new Map<string, ArtifactGroup>()
  for (const item of groupViews) {
    view.groups.push({
      groupId: item.group.groupId,
      slot: item.group.slot,
      artifactIds: [...item.group.artifactIds],
      ...(item.group.primaryArtifactId === undefined ? {} : { primaryArtifactId: item.group.primaryArtifactId }),
    })
    // 组成员以候选组的 artifactIds 为准（事后 addToGroup 的产物记录可能没有 groupId）。
    for (const artifactId of item.group.artifactIds) groupOf.set(artifactId, item.group)
  }
  const artifactById = new Map(artifacts.map(artifact => [artifact.artifactId, artifact]))
  for (const artifact of artifacts) {
    const group = groupOf.get(artifact.artifactId)
    const row = artifactRowOf(projectId, artifact, group)
    if (group === undefined) view.ungrouped.push(row)
    else view.bySlot[group.slot].push(row)
  }
  for (const item of bindingViews) {
    const group = view.groups.find(row => row.groupId === item.binding.groupId)
    const primaryId = item.binding.primaryArtifactId ?? group?.primaryArtifactId
    const artifact = primaryId === undefined ? undefined : artifactById.get(primaryId as ArtifactId)
    const relative = artifact === undefined ? undefined : artifactRelative(artifact)
    view.bindings.push({
      key: item.key,
      groupId: item.binding.groupId,
      ...(primaryId === undefined ? {} : { primaryArtifactId: primaryId }),
      ...(relative === undefined ? {} : { relative, url: projectMediaUrl(projectId, relative) }),
    })
  }
  return view
}

/* ── 绑定写入 ───────────────────────────────────────────── */

function idTextOf(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw new Error(`请提供 ${label}`)
  return text
}

/** 绑定引用入参：只接受 `{groupId, primaryArtifactId?}`。 */
function bindingRefOf(value: unknown, label: string): ArtifactBinding {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} 必须是 {groupId, primaryArtifactId?} 对象`)
  }
  const row = value as Record<string, unknown>
  const groupId = idTextOf(row.groupId, `${label}.groupId`)
  const primary = row.primaryArtifactId
  if (primary === undefined || primary === null || primary === '') return { groupId }
  return { groupId, primaryArtifactId: idTextOf(primary, `${label}.primaryArtifactId`) }
}

/**
 * 校验一个绑定引用并解析主产物路径。
 *
 * 主选缺省时取候选组当前主选；解析结果显式固定 `primaryArtifactId`，避免组主选变化后静默漂移。
 */
async function resolveBinding(
  workspaceDir: string,
  projectId: string,
  ref: ArtifactBinding,
): Promise<{ binding: ArtifactBinding; relative: string }> {
  const store = await ArtifactStore.open(projectDir(workspaceDir, projectId))
  const view = await store.readGroup(parseId('artifactGroup', ref.groupId))
  if (view === undefined) throw new Error(`候选组不存在：${ref.groupId}`)
  const primaryId = ref.primaryArtifactId ?? view.group.primaryArtifactId
  if (primaryId === undefined) throw new Error(`候选组 ${ref.groupId} 尚未选择主选，无法绑定`)
  if (!view.group.artifactIds.includes(primaryId as ArtifactId)) {
    throw new Error(`主选 ${primaryId} 不在候选组 ${ref.groupId} 内`)
  }
  const artifact = await store.readArtifact(primaryId as ArtifactId)
  return {
    binding: { groupId: ref.groupId, primaryArtifactId: primaryId },
    relative: artifactRelative(artifact),
  }
}

export interface PreparedBeatBinding {
  slot: BeatSlot
  /** null 表示清除该槽位的绑定与路径镜像。 */
  binding: ArtifactBinding | null
  /** 主产物的项目内相对路径；清除时为 null。 */
  relative: string | null
}

/**
 * 校验一个 Beat 的绑定入参（只读，不落盘）。
 *
 * 未知槽位、候选组不存在、主选不在组内都在这里报错，批量写回据此整批拒绝。
 */
export async function prepareBeatBindings(input: {
  workspaceDir: string
  projectId: string
  bindings: unknown
}): Promise<PreparedBeatBinding[]> {
  if (input.bindings === null || typeof input.bindings !== 'object' || Array.isArray(input.bindings)) {
    throw new Error('bindings 必须是对象')
  }
  const raw = input.bindings as Record<string, unknown>
  for (const key of Object.keys(raw)) {
    if (!(BEAT_SLOTS as readonly string[]).includes(key)) {
      throw new Error(`不支持的绑定槽位：${key}（可用：${BEAT_SLOTS.join(' / ')}）`)
    }
  }
  const prepared: PreparedBeatBinding[] = []
  for (const slot of BEAT_SLOTS) {
    if (!(slot in raw)) continue
    const value = raw[slot]
    if (value === null) {
      prepared.push({ slot, binding: null, relative: null })
      continue
    }
    const resolved = await resolveBinding(input.workspaceDir, input.projectId, bindingRefOf(value, `bindings.${slot}`))
    prepared.push({ slot, binding: resolved.binding, relative: resolved.relative })
  }
  return prepared
}

/**
 * 写入绑定记录；全部成功后返回，失败时把本次已改写的键恢复原值。
 *
 * 绑定记录是 Beat/角色/场景 与候选组之间的权威引用，路径只在绑定对象上做镜像。
 */
export async function writeBeatBindings(input: {
  workspaceDir: string
  projectId: string
  beatId: string
  prepared: readonly PreparedBeatBinding[]
}): Promise<void> {
  if (input.prepared.length === 0) return
  if (!input.beatId.trim()) throw new Error('Beat 缺少稳定 id，无法写入绑定')
  const library = await openArtifactLibrary(input.workspaceDir, input.projectId)
  const touched: Array<{ key: string; prior: Binding | undefined }> = []
  try {
    for (const item of input.prepared) {
      const key = beatBindingKey(input.beatId, item.slot)
      const prior = await library.readBinding(key)
      if (item.binding === null) await library.unbind(key)
      else {
        await library.bind({
          key,
          groupId: parseId('artifactGroup', item.binding.groupId),
          ...(item.binding.primaryArtifactId === undefined
            ? {}
            : { primaryArtifactId: parseId('artifact', item.binding.primaryArtifactId) }),
        })
      }
      touched.push({ key, prior })
    }
  } catch (error) {
    for (const row of touched.reverse()) {
      if (row.prior === undefined) await library.unbind(row.key).catch(() => undefined)
      else {
        await library.bind({
          key: row.key,
          groupId: row.prior.groupId,
          ...(row.prior.primaryArtifactId === undefined ? {} : { primaryArtifactId: row.prior.primaryArtifactId }),
        }).catch(() => undefined)
      }
    }
    throw error
  }
}

/** 把已校验的绑定写进 Beat：新绑定覆盖槽位，清除项连同路径镜像一起删除。 */
export function applyBeatBindings(beat: Beat, prepared: readonly PreparedBeatBinding[]): void {
  if (prepared.length === 0) return
  const bindings: BeatBindings = { ...beatBindingsOf(beat) }
  for (const item of prepared) {
    const mirror = BEAT_MIRROR_FIELD[item.slot]
    if (item.binding === null) {
      Reflect.deleteProperty(bindings, item.slot)
      Reflect.deleteProperty(beat, mirror)
      continue
    }
    bindings[item.slot] = item.binding
    if (item.relative === null) Reflect.deleteProperty(beat, mirror)
    else beat[mirror] = item.relative
  }
  if (Object.keys(bindings).length === 0) delete beat.bindings
  else beat.bindings = bindings
}

/**
 * 角色定妆照 / 场景图的绑定写入：保存绑定并把主产物路径镜像到旧字段。
 * @param input.ref - `{groupId, primaryArtifactId?}`；`null` 表示清除绑定。
 */
export async function bindCardArtifact(input: {
  workspaceDir: string
  projectId: string
  kind: 'character' | 'scene'
  name: string
  ref: unknown
}): Promise<{ binding: ArtifactBinding | null; relative: string | null }> {
  const name = input.name.trim()
  if (!name) throw new Error('请提供角色或场景名称')
  const project = await loadProject(input.workspaceDir, input.projectId)
  const card = input.kind === 'character'
    ? project.characters.find(item => item.name === name)
    : project.scenes.find(item => item.name === name)
  if (card === undefined) throw new Error(`${input.kind === 'character' ? '角色' : '场景'}不存在：${name}`)
  const key = cardBindingKey(input.kind, name)
  const library = await openArtifactLibrary(input.workspaceDir, input.projectId)
  const character = input.kind === 'character' ? card as { portraitBinding?: ArtifactBinding; portraitFile?: string } : undefined
  const scene = input.kind === 'scene' ? card as { imageBinding?: ArtifactBinding; imageFile?: string } : undefined
  if (input.ref === null) {
    await library.unbind(key)
    if (character !== undefined) {
      delete character.portraitBinding
      delete character.portraitFile
    }
    if (scene !== undefined) {
      delete scene.imageBinding
      delete scene.imageFile
    }
    await saveProject(input.workspaceDir, project)
    return { binding: null, relative: null }
  }
  const resolved = await resolveBinding(input.workspaceDir, input.projectId, bindingRefOf(input.ref, 'ref'))
  await library.bind({
    key,
    groupId: parseId('artifactGroup', resolved.binding.groupId),
    ...(resolved.binding.primaryArtifactId === undefined
      ? {}
      : { primaryArtifactId: parseId('artifact', resolved.binding.primaryArtifactId) }),
  })
  if (character !== undefined) {
    character.portraitBinding = resolved.binding
    character.portraitFile = resolved.relative
  }
  if (scene !== undefined) {
    scene.imageBinding = resolved.binding
    scene.imageFile = resolved.relative
  }
  await saveProject(input.workspaceDir, project)
  return { binding: resolved.binding, relative: resolved.relative }
}

/* ── 删除与清理 ─────────────────────────────────────────── */

export interface RemoveArtifactFromGroupResult {
  groupId: string
  artifactId: string
  /** 组内剩余候选（保持原顺序）。 */
  remainingArtifactIds: string[]
  /** 移除主选后接任的新主选。 */
  newPrimaryArtifactId?: string
  /** 组内已无候选时整组记录被删除。 */
  groupRemoved: boolean
  /** 因组清空而解除的绑定键。 */
  unbound: string[]
}

/**
 * 把单个产物移出候选组：只改组成员与主选，绝不删除任何产物文件。
 *
 * 移出的是主选时由下一个候选接任；组内清空时解除全部绑定并删除组记录。
 */
export async function removeArtifactFromGroup(input: {
  workspaceDir: string
  projectId: string
  groupId: unknown
  artifactId: unknown
}): Promise<RemoveArtifactFromGroupResult> {
  const groupId = parseId('artifactGroup', idTextOf(input.groupId, 'groupId'))
  const artifactId = parseId('artifact', idTextOf(input.artifactId, 'artifactId'))
  const library = await openArtifactLibrary(input.workspaceDir, input.projectId)
  const current = await library.readGroup(groupId)
  if (current === undefined) throw new Error(`候选组不存在：${groupId}`)
  const group = current.group
  if (!group.artifactIds.includes(artifactId)) {
    throw new Error(`产物 ${artifactId} 不在候选组 ${groupId} 内`)
  }
  const remaining = group.artifactIds.filter(id => id !== artifactId)
  if (remaining.length === 0) {
    const unbound: string[] = []
    for (const item of await library.listBindings()) {
      if (item.binding.groupId !== groupId) continue
      await library.unbind(item.key)
      unbound.push(item.key)
    }
    await library.removeGroup(groupId)
    return { groupId, artifactId, remainingArtifactIds: [], groupRemoved: true, unbound }
  }
  const newPrimary = group.primaryArtifactId === undefined || group.primaryArtifactId === artifactId
    ? remaining[0]
    : group.primaryArtifactId
  const store = await ArtifactStore.open(projectDir(input.workspaceDir, input.projectId))
  await store.commitGroup({
    ...group,
    artifactIds: remaining,
    ...(newPrimary === undefined ? {} : { primaryArtifactId: newPrimary }),
  }, current.revision)
  // 显式固定了被移除主选的绑定改指新主选；未指定主选的绑定自然跟随组。
  for (const item of await library.listBindings()) {
    if (item.binding.groupId !== groupId || item.binding.primaryArtifactId !== artifactId) continue
    await library.bind({
      key: item.key,
      groupId,
      ...(newPrimary === undefined ? {} : { primaryArtifactId: newPrimary }),
    })
  }
  return {
    groupId,
    artifactId,
    remainingArtifactIds: [...remaining],
    ...(newPrimary === undefined ? {} : { newPrimaryArtifactId: newPrimary }),
    groupRemoved: false,
    unbound: [],
  }
}

/**
 * 删除项目时清理产物目录（`ArtifactStore.purge()` 是唯一的批量删除入口）。
 * 产物目录不存在时返回零计数，不创建目录。
 */
export async function purgeProjectArtifacts(
  workspaceDir: string,
  projectId: string,
): Promise<{ artifacts: number; groups: number; bindings: number }> {
  const store = await artifactStoreOf(workspaceDir, projectId)
  if (store === null) return { artifacts: 0, groups: 0, bindings: 0 }
  return store.purge()
}
