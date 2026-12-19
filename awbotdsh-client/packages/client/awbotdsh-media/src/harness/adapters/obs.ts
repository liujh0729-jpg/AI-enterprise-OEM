/**
 * OBS Studio 适配器（文档模型与纯操作）：场景集合是普通 JSON 文件
 * （Windows 上在 `%APPDATA%/obs-studio/basic/scenes/*.json`），因此场景、来源、
 * 滤镜与转场都能在 OBS 不运行时读写。
 *
 * 字段名沿用 OBS 自己保存的格式（`sources`、`scene_order`、`current_scene`、
 * `settings.items[].source_uuid` …）：一个场景就是一个 `id` 为 `scene`（分组为
 * `group`）的来源，场景成员是 `settings.items` 里列出它 uuid 的条目。未知字段
 * 原样保留，写回后 OBS 仍能正常打开。能力划分参考 CLI-Anything（Apache-2.0，
 * HKUDS）的 obs-studio harness，按真实场景集合格式用 TS 重写。
 *
 * 约定：修改类操作直接改传入的草稿文档并返回一句人读的描述；查询类操作返回
 * 结构化数组。找不到的对象抛 `HarnessError('not-found')`（错误里点名缺的是谁），
 * 空名字或重名抛 `invalid-input`。
 *
 * @module harness/adapters/obs
 */
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { HarnessError } from '../output.js'
import { finiteNumber, nonEmptyString } from '../validate.js'

/** 场景集合里的一项来源（场景、分组、采集设备、文本……都是来源）。 */
export interface Source {
  name: string
  uuid?: string
  /** 不带版本的来源类型，例如 `dshow_input`、`scene`、`group`。 */
  id: string
  /** 带版本的来源类型，例如 `text_ft2_source_v2`。 */
  versioned_id?: string
  settings: Record<string, unknown>
  filters?: Filter[]
  /** 音量倍数（1 = 0 dB）。 */
  volume?: number
  muted?: boolean
  /** 音画同步偏移（毫秒）。 */
  sync?: number
  visible?: boolean
  private_settings?: Record<string, unknown>
  [key: string]: unknown
}

/** 挂在来源上的滤镜（本身也是一个来源条目）。 */
export interface Filter {
  name: string
  id?: string
  versioned_id?: string
  enabled?: boolean
  settings?: Record<string, unknown>
  [key: string]: unknown
}

/** 场景项：场景 `settings.items` 里的一条，用 `source_uuid` 指向来源。 */
export interface SceneItem {
  name?: string
  source_uuid?: string
  visible?: boolean
  locked?: boolean
  id?: number
  [key: string]: unknown
}

/** 场景列表里的一行（`scene_order` 的元素）。 */
export interface SceneOrderItem {
  name: string
  [key: string]: unknown
}

/** 分组：在 `groups` 里登记的场景容器（成员同样在来源的 items 里）。 */
export interface Group {
  name: string
  uuid?: string
  scene_order?: SceneOrderItem[]
  [key: string]: unknown
}

/** 一份 OBS 场景集合文件。 */
export interface SceneCollection {
  name?: string
  current_scene?: string
  current_program_scene?: string
  current_transition?: string
  transition_duration?: number
  sources: Source[]
  groups?: Group[]
  scene_order?: SceneOrderItem[]
  modules?: Record<string, unknown>
  [key: string]: unknown
}

/** 场景列表的一行摘要。 */
export interface SceneSummary {
  name: string
  /** `scene` 或 `group`。 */
  kind: 'scene' | 'group'
  /** 是否是当前直播场景。 */
  current: boolean
  /** 该场景里的场景项数量。 */
  sourceCount: number
}

/** 场景成员的一行摘要。 */
export interface SourceSummary {
  name: string
  uuid: string
  /** 来源类型；指向的来源已不存在时为 `missing`。 */
  kind: string
  visible: boolean
  filterCount: number
  volume?: number
  muted?: boolean
}

/** 添加来源的参数。 */
export interface AddSourceInput {
  /** 来源类型，例如 `dshow_input`、`text_ft2_source_v2`。 */
  readonly kind: string
  /** 来源名；缺省用类型名。 */
  readonly name?: string
  /** 初始设置（合并进空设置）。 */
  readonly settings?: Record<string, unknown>
}

/** 添加滤镜的参数。 */
export interface AddFilterInput {
  /** 滤镜类型，例如 `color_filter_v2`、`chroma_key_filter_v2`。 */
  readonly kind: string
  /** 滤镜名；缺省用类型名。 */
  readonly name?: string
  readonly settings?: Record<string, unknown>
}

/** 场景/分组类型判断。 */
function isSceneKind (source: Source): boolean {
  return source.id === 'scene' || source.id === 'group'
}

/** 有界的可用项提示：最多 8 个名字，每个 40 字。 */
function availableHint (names: readonly string[], label: string): string {
  if (names.length === 0) return `当前没有可用的 ${label} / no ${label} available`
  const shown = names.slice(0, 8).map(name => (name.length > 40 ? `${name.slice(0, 40)}…` : name))
  const more = names.length > shown.length ? `（还有 ${String(names.length - shown.length)} 个）` : ''
  return `可用 ${label}：${shown.join('、')}${more} / available ${label}s`
}

/** not-found 错误，点名缺失的对象。 */
function notFound (label: string, name: string, names: readonly string[]): never {
  throw new HarnessError('not-found', `没有${label}「${name}」 / ${label} not found`, { hint: availableHint(names, label) })
}

/** invalid-input 错误。 */
function invalid (message: string, hint?: string): never {
  throw new HarnessError('invalid-input', message, hint === undefined ? {} : { hint })
}

/** 布尔参数：接受布尔或常见字符串写法。 */
function booleanValue (value: unknown, field: string): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (['true', '1', 'yes', 'on'].includes(text)) return true
    if (['false', '0', 'no', 'off'].includes(text)) return false
  }
  return invalid(`${field}: 必须是布尔值，收到 ${JSON.stringify(value)} / expected a boolean`)
}

/** 普通 JSON 对象（非数组、非 null）。 */
function isPlainObject (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 设置对象（缺失或损坏时补一个空对象）。 */
function ensureSettings (owner: { settings?: Record<string, unknown> }): Record<string, unknown> {
  if (!isPlainObject(owner.settings)) owner.settings = {}
  return owner.settings
}

/** 深合并设置：对象逐层合并，数组与标量整体替换；未知键原样保留。 */
function mergeSettings (base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    const current = result[key]
    result[key] = isPlainObject(current) && isPlainObject(value) ? mergeSettings(current, value) : value
  }
  return result
}

/** 场景的 items 数组（缺失时补上）。 */
function sceneItems (scene: Source): SceneItem[] {
  const settings = ensureSettings(scene)
  if (!Array.isArray(settings.items)) settings.items = []
  return settings.items as SceneItem[]
}

/** 场景项的下一个 id。 */
function nextItemId (scene: Source): number {
  const items = sceneItems(scene)
  const max = items.reduce((acc, item) => (typeof item.id === 'number' && item.id > acc ? item.id : acc), 0)
  const settings = ensureSettings(scene)
  const counter = typeof settings.id_counter === 'number' ? settings.id_counter : 0
  const next = Math.max(max + 1, counter)
  settings.id_counter = next + 1
  return next
}

/** 来源的滤镜数组（缺失时补上）。 */
function sourceFilters (source: Source): Filter[] {
  if (!Array.isArray(source.filters)) source.filters = []
  return source.filters
}

/** 场景项是否指向该来源（优先 uuid，其次名字）。 */
function itemMatches (item: SceneItem, source: Source): boolean {
  if (item.source_uuid !== undefined && source.uuid !== undefined) return item.source_uuid === source.uuid
  return item.name === source.name
}

/** 按 uuid 或名字解析场景项指向的来源。 */
function resolveItem (doc: SceneCollection, item: SceneItem): Source | undefined {
  if (item.source_uuid !== undefined) {
    const byUuid = doc.sources.find(source => source.uuid === item.source_uuid)
    if (byUuid !== undefined) return byUuid
  }
  return item.name === undefined ? undefined : doc.sources.find(source => source.name === item.name)
}

/** 全局查找来源（来源名在集合内唯一）。 */
function findSource (doc: SceneCollection, name: string): Source {
  const source = doc.sources.find(item => item.name === name)
  if (source === undefined) notFound('来源', name, doc.sources.map(item => item.name))
  return source
}

/** 查找场景（或分组）。 */
function findScene (doc: SceneCollection, name: string): Source {
  const scene = doc.sources.find(item => item.name === name && isSceneKind(item))
  if (scene === undefined) notFound('场景', name, doc.sources.filter(isSceneKind).map(item => item.name))
  return scene
}

/** 场景列表（`scene_order` 缺失时按来源顺序派生）。 */
function ensureSceneOrder (doc: SceneCollection): SceneOrderItem[] {
  if (!Array.isArray(doc.scene_order)) {
    doc.scene_order = doc.sources.filter(isSceneKind).map(source => ({ name: source.name }))
  }
  return doc.scene_order
}

/** 当前场景名（`current_scene` 优先，其次 `current_program_scene`）。 */
function currentSceneName (doc: SceneCollection): string | undefined {
  return doc.current_scene ?? doc.current_program_scene
}

/**
 * 列出场景集合里的场景与分组（按 `scene_order` 顺序）。
 * @param doc - 场景集合文档。
 * @returns 每个场景的名字、类型、是否当前、成员数。
 */
export function listScenes (doc: SceneCollection): SceneSummary[] {
  const current = currentSceneName(doc)
  const order = Array.isArray(doc.scene_order) && doc.scene_order.length > 0
    ? doc.scene_order
    : doc.sources.filter(isSceneKind).map(source => ({ name: source.name }))
  const seen = new Set<string>()
  const result: SceneSummary[] = []
  for (const entry of order) {
    if (typeof entry?.name !== 'string' || seen.has(entry.name)) continue
    seen.add(entry.name)
    const source = doc.sources.find(item => item.name === entry.name)
    if (source === undefined) continue
    result.push({
      name: source.name,
      kind: source.id === 'group' ? 'group' : 'scene',
      current: source.name === current,
      sourceCount: sceneItems(source).length,
    })
  }
  return result
}

/**
 * 列出某个场景里的来源。
 * @param doc - 场景集合文档。
 * @param sceneName - 场景名。
 * @returns 每个场景项的摘要；来源已丢失时 `kind` 为 `missing`。
 */
export function listSources (doc: SceneCollection, sceneName: string): SourceSummary[] {
  const scene = findScene(doc, sceneName)
  return sceneItems(scene).map((item) => {
    const source = resolveItem(doc, item)
    if (source === undefined) {
      return {
        name: item.name ?? '(未知来源)',
        uuid: item.source_uuid ?? '',
        kind: 'missing',
        visible: item.visible !== false,
        filterCount: 0,
      }
    }
    return {
      name: source.name,
      uuid: source.uuid ?? item.source_uuid ?? '',
      kind: source.id,
      visible: item.visible !== false,
      filterCount: Array.isArray(source.filters) ? source.filters.length : 0,
      ...source.volume === undefined ? {} : { volume: source.volume },
      ...source.muted === undefined ? {} : { muted: source.muted },
    }
  })
}

/**
 * 新增一个场景（同时登记进 `scene_order`）。
 * @param doc - 场景集合文档。
 * @param name - 场景名，必须非空且不与现有来源重名。
 * @returns 一句描述。
 */
export function addScene (doc: SceneCollection, name: string): string {
  const sceneName = nonEmptyString(name, 'name')
  if (doc.sources.some(source => source.name === sceneName)) {
    invalid(`来源「${sceneName}」已存在 / source already exists`, '换个名字，或先删除同名来源 / pick another name')
  }
  const scene: Source = {
    name: sceneName,
    uuid: randomUUID(),
    id: 'scene',
    versioned_id: 'scene',
    settings: { items: [], id_counter: 0, custom_size: false },
  }
  doc.sources.push(scene)
  ensureSceneOrder(doc).push({ name: sceneName })
  return `已添加场景「${sceneName}」 / added scene`
}

/**
 * 删除一个场景：同时清理 `scene_order`、其他场景里指向它的事项目与当前场景引用。
 * @param doc - 场景集合文档。
 * @param name - 场景名。
 * @param options - `force` 为 true 时允许删除当前场景；至少保留一个场景。
 * @returns 一句描述。
 */
export function removeScene (doc: SceneCollection, name: string, options: { readonly force?: boolean } = {}): string {
  const scene = findScene(doc, name)
  const order = ensureSceneOrder(doc)
  if (order.length <= 1) {
    invalid(`不能删除最后一个场景「${name}」 / cannot remove the last scene`, '先添加另一个场景 / add another scene first')
  }
  if (currentSceneName(doc) === name && options.force !== true) {
    invalid(`「${name}」是当前场景 / scene is current`, '先切换到别的场景，或用 force 强制删除 / switch first or pass force')
  }
  if (Array.isArray(doc.sources)) doc.sources.splice(doc.sources.indexOf(scene), 1)
  doc.scene_order = order.filter(entry => entry.name !== name)
  if (Array.isArray(doc.groups)) doc.groups = doc.groups.filter(group => group.name !== name)
  for (const owner of doc.sources) {
    if (!isSceneKind(owner)) continue
    const items = sceneItems(owner)
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index]
      if (item !== undefined && itemMatches(item, scene)) items.splice(index, 1)
    }
  }
  const first = doc.scene_order[0]
  if (currentSceneName(doc) === name && first !== undefined) {
    doc.current_scene = first.name
    doc.current_program_scene = first.name
  }
  return `已删除场景「${name}」 / removed scene`
}

/**
 * 重命名场景：同步 `scene_order`、其他场景里的事项目与当前场景字段。
 * @param doc - 场景集合文档。
 * @param from - 旧名。
 * @param to - 新名（不能与现有来源重名）。
 * @returns 一句描述。
 */
export function renameScene (doc: SceneCollection, from: string, to: string): string {
  const scene = findScene(doc, from)
  const target = nonEmptyString(to, 'to')
  if (target === from) return `场景「${from}」名字未变 / unchanged`
  if (doc.sources.some(source => source.name === target)) {
    invalid(`来源「${target}」已存在 / source already exists`, '换个名字 / pick another name')
  }
  // 先按旧名/旧 uuid 找事项目，再改名，否则名字回退匹配会失效。
  const matchesOld = (item: SceneItem): boolean =>
    scene.uuid !== undefined && item.source_uuid !== undefined
      ? item.source_uuid === scene.uuid
      : item.name === from
  for (const owner of doc.sources) {
    if (!isSceneKind(owner)) continue
    for (const item of sceneItems(owner)) {
      if (matchesOld(item)) item.name = target
    }
  }
  scene.name = target
  for (const entry of ensureSceneOrder(doc)) {
    if (entry.name === from) entry.name = target
  }
  for (const group of doc.groups ?? []) {
    if (group.name === from) group.name = target
    for (const entry of Array.isArray(group.scene_order) ? group.scene_order : []) {
      if (entry.name === from) entry.name = target
    }
  }
  if (doc.current_scene === from) doc.current_scene = target
  if (doc.current_program_scene === from) doc.current_program_scene = target
  return `场景「${from}」已重命名为「${target}」 / renamed scene`
}

/**
 * 往场景里添加一个来源（全局登记来源，并在场景 items 里加一条指向它的事项）。
 * @param doc - 场景集合文档。
 * @param sceneName - 目标场景名。
 * @param input - 类型、名字与初始设置。
 * @returns 一句描述。
 */
export function addSource (doc: SceneCollection, sceneName: string, input: AddSourceInput): string {
  const scene = findScene(doc, sceneName)
  const kind = nonEmptyString(input.kind, 'kind')
  const name = nonEmptyString(input.name ?? kind, 'name')
  if (doc.sources.some(source => source.name === name)) {
    invalid(`来源「${name}」已存在 / source already exists`, '来源名在整个场景集合内唯一 / source names are unique per collection')
  }
  const uuid = randomUUID()
  const source: Source = {
    name,
    uuid,
    id: kind,
    versioned_id: kind,
    settings: { ...input.settings },
  }
  doc.sources.push(source)
  sceneItems(scene).push({ name, source_uuid: uuid, visible: true, locked: false, id: nextItemId(scene) })
  return `已把 ${kind}「${name}」加入场景「${sceneName}」 / added source`
}

/**
 * 从场景里移除一个来源；没有其他场景再引用它时一并删除来源条目。
 * @param doc - 场景集合文档。
 * @param sceneName - 场景名。
 * @param sourceName - 来源名。
 * @returns 一句描述。
 */
export function removeSource (doc: SceneCollection, sceneName: string, sourceName: string): string {
  const scene = findScene(doc, sceneName)
  const source = findSource(doc, sourceName)
  const items = sceneItems(scene)
  const index = items.findIndex(item => itemMatches(item, source))
  if (index < 0) {
    notFound('来源', sourceName, items.map(item => item.name ?? '').filter(name => name !== ''))
  }
  items.splice(index, 1)
  const stillUsed = doc.sources.some(owner => isSceneKind(owner) && sceneItems(owner).some(item => itemMatches(item, source)))
  if (!stillUsed) doc.sources.splice(doc.sources.indexOf(source), 1)
  return `已从场景「${sceneName}」移除来源「${sourceName}」${stillUsed ? '' : '（已无引用，来源条目一并删除）'} / removed source`
}

/**
 * 合并来源设置：对象逐层合并，其余值整体替换，其他字段原样保留。
 * @param doc - 场景集合文档。
 * @param sourceName - 来源名。
 * @param patch - 要写入的设置。
 * @returns 一句描述。
 */
export function setSourceSettings (doc: SceneCollection, sourceName: string, patch: Record<string, unknown>): string {
  const source = findSource(doc, sourceName)
  if (!isPlainObject(patch)) invalid('patch: 必须是对象 / patch must be an object')
  const settings = ensureSettings(source)
  source.settings = mergeSettings(settings, patch)
  const keys = Object.keys(patch)
  return `已更新来源「${sourceName}」的设置（${keys.join('、')}） / updated settings`
}

/**
 * 给来源添加滤镜。
 * @param doc - 场景集合文档。
 * @param sourceName - 来源名。
 * @param input - 滤镜类型、名字与设置。
 * @returns 一句描述。
 */
export function addFilter (doc: SceneCollection, sourceName: string, input: AddFilterInput): string {
  const source = findSource(doc, sourceName)
  const kind = nonEmptyString(input.kind, 'kind')
  const name = nonEmptyString(input.name ?? kind, 'name')
  const filters = sourceFilters(source)
  if (filters.some(filter => filter.name === name)) {
    invalid(`来源「${sourceName}」已有滤镜「${name}」 / filter already exists`, availableHint(filters.map(filter => filter.name), '滤镜'))
  }
  filters.push({ name, id: kind, versioned_id: kind, enabled: true, settings: { ...input.settings } })
  return `已给来源「${sourceName}」添加滤镜 ${kind}「${name}」 / added filter`
}

/**
 * 启用或停用一个滤镜。
 * @param doc - 场景集合文档。
 * @param sourceName - 来源名。
 * @param filterName - 滤镜名。
 * @param enabled - 是否启用。
 * @returns 一句描述。
 */
export function setFilterEnabled (doc: SceneCollection, sourceName: string, filterName: string, enabled: boolean): string {
  const source = findSource(doc, sourceName)
  const filters = sourceFilters(source)
  const filter = filters.find(item => item.name === filterName)
  if (filter === undefined) notFound('滤镜', filterName, filters.map(item => item.name))
  const flag = booleanValue(enabled, 'enabled')
  filter.enabled = flag
  return `滤镜「${filterName}」已${flag ? '启用' : '停用'} / filter ${flag ? 'enabled' : 'disabled'}`
}

/**
 * 显示或隐藏来源：更新来源自身与所有场景项里的 `visible`。
 * @param doc - 场景集合文档。
 * @param sourceName - 来源名。
 * @param visible - 是否可见。
 * @returns 一句描述。
 */
export function setSourceVisible (doc: SceneCollection, sourceName: string, visible: boolean): string {
  const source = findSource(doc, sourceName)
  const flag = booleanValue(visible, 'visible')
  source.visible = flag
  let updated = 0
  for (const owner of doc.sources) {
    if (!isSceneKind(owner)) continue
    for (const item of sceneItems(owner)) {
      if (!itemMatches(item, source)) continue
      item.visible = flag
      updated += 1
    }
  }
  return `来源「${sourceName}」已设为${flag ? '可见' : '隐藏'}（更新 ${String(updated)} 个场景项） / visibility updated`
}

/**
 * 设置来源音量（倍数，1 = 0 dB）。
 * @param doc - 场景集合文档。
 * @param sourceName - 来源名。
 * @param volume - 0 到 20 之间的有限数值。
 * @returns 一句描述。
 */
export function setVolume (doc: SceneCollection, sourceName: string, volume: number): string {
  const source = findSource(doc, sourceName)
  source.volume = finiteNumber(volume, 'volume', { min: 0, max: 20 })
  return `来源「${sourceName}」音量已设为 ${String(source.volume)} / volume set`
}

/**
 * 静音或取消静音。
 * @param doc - 场景集合文档。
 * @param sourceName - 来源名。
 * @param muted - 是否静音。
 * @returns 一句描述。
 */
export function setMuted (doc: SceneCollection, sourceName: string, muted: boolean): string {
  const source = findSource(doc, sourceName)
  const flag = booleanValue(muted, 'muted')
  source.muted = flag
  return `来源「${sourceName}」已${flag ? '静音' : '取消静音'} / ${flag ? 'muted' : 'unmuted'}`
}

/**
 * 切换当前场景（同时更新 `current_scene` 与 `current_program_scene`）。
 * @param doc - 场景集合文档。
 * @param name - 场景名。
 * @returns 一句描述。
 */
export function setCurrentScene (doc: SceneCollection, name: string): string {
  const scene = findScene(doc, name)
  doc.current_scene = scene.name
  doc.current_program_scene = scene.name
  return `当前场景已切换到「${scene.name}」 / current scene set`
}

/**
 * 在若干目录里查找 OBS 场景集合文件：`*.json` 且解析后带有 `sources` 数组。
 * 读不到或不是场景集合的文件被跳过，不报错。
 * @param dirs - 要扫描的目录。
 * @returns 场景集合文件的绝对路径（去重、排序）。
 */
export async function findSceneCollections (dirs: readonly string[]): Promise<string[]> {
  const found = new Set<string>()
  for (const dir of dirs) {
    let entries: string[]
    try {
      entries = await readdir(dir)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith('.json')) continue
      const path = join(dir, entry)
      try {
        const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
        if (isPlainObject(parsed) && Array.isArray(parsed.sources)) found.add(path)
      } catch {
        // 坏 JSON 或读不了：不是场景集合，跳过。
      }
    }
  }
  return [...found].sort()
}

/**
 * OBS 默认的场景集合目录：Windows 为 `%APPDATA%/obs-studio/basic/scenes`，
 * 其他平台为 `~/.config/obs-studio/basic/scenes`。
 */
export function defaultCollectionsDir (): string {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA?.trim() ?? ''
    const root = appData === '' ? join(homedir(), 'AppData', 'Roaming') : appData
    return join(root, 'obs-studio', 'basic', 'scenes')
  }
  return join(homedir(), '.config', 'obs-studio', 'basic', 'scenes')
}
