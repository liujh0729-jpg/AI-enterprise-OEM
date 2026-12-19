/**
 * 桌面软件 harness 应用服务：能力发现、OBS 场景集合的读写与编辑。
 *
 * 领域实现（发现、OBS 文档模型、加锁会话）都在 `src/harness/`；API 层只经这里
 * 调用，不直接触碰领域模块（ARCHITECTURE §2 的单向依赖）。
 *
 * @module app/harness-service
 */
import { stat } from 'node:fs/promises'
import { HarnessSession } from '../harness/session.js'
import { DESKTOP_APPS } from '../harness/apps.js'
import { discoverApps } from '../harness/discovery.js'
import {
  addFilter, addScene, addSource, defaultCollectionsDir, findSceneCollections, listScenes, listSources,
  removeScene, removeSource, renameScene, setCurrentScene, setFilterEnabled, setMuted,
  setSourceSettings, setSourceVisible, setVolume, type SceneCollection, type SourceSummary,
} from '../harness/adapters/obs.js'
import { finiteNumber, insideRoot, jsonObject, nonEmptyString, oneOf } from '../harness/validate.js'
import { HarnessError } from '../harness/output.js'

/** `obs-edit` 支持的操作（工具与路由共用的唯一枚举）。 */
export const OBS_EDIT_ACTIONS = [
  'add-scene', 'remove-scene', 'rename-scene', 'add-source', 'remove-source', 'set-settings',
  'add-filter', 'set-filter-enabled', 'set-visible', 'set-volume', 'set-muted', 'set-current',
] as const

/** 未知操作：属于参数错误，映射为 400。 */
export class UnknownOpError extends Error {
  constructor (message: string) {
    super(message)
    this.name = 'UnknownOpError'
  }
}

/**
 * 失败信封对应的 HTTP 状态码：API 层只做映射，不判断错误类别。
 * @param error - 捕获到的错误。
 */
export function httpStatusOf (error: unknown): number {
  if (error instanceof UnknownOpError) return 400
  if (error instanceof HarnessError) {
    if (error.type === 'invalid-input' || error.type === 'unsupported') return 400
    if (error.type === 'not-found' || error.type === 'app-missing' || error.type === 'app-not-running') return 404
    if (error.type === 'timeout') return 504
  }
  return 500
}

/**
 * 布尔参数：接受布尔、0/1 与常见字符串写法。
 * @param value - 原始值。
 * @param field - 字段名。
 */
export function flagOf (value: unknown, field: string): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number' && (value === 0 || value === 1)) return value === 1
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true
    if (['false', '0', 'no', 'off'].includes(normalized)) return false
  }
  throw new HarnessError('invalid-input', `${field}: 必须是布尔值，收到 ${JSON.stringify(value)}`)
}

/** API 层需要的参数收窄工具：一次导入，保持 api 层只依赖 app。 */
export const harnessParams = { finiteNumber, jsonObject, nonEmptyString, oneOf, flagOf } as const

/** 各列表的上限：响应有界。 */
const MAX_COLLECTIONS = 100
const MAX_SCENES = 60
const MAX_SOURCES = 120

/** 一次编辑的结果。 */
export interface ObsEditResult {
  readonly saved: true
  readonly description: string
}

/** 一个可被 Agent 操作的软件条目。 */
export interface DesktopAppRow {
  readonly id: string
  readonly title: string
  readonly summary: string
  readonly group: string
  readonly available: boolean
  readonly detail?: string
  readonly reason?: string
  readonly installHint: string
}

/** 一个场景集合文件。 */
export interface CollectionRow {
  readonly file: string
  readonly modifiedAt: string
}

/** 来源的展示信息。 */
export interface SourceRow {
  readonly name: string
  readonly filters: readonly string[]
  readonly visible: boolean
  readonly volume: number
  readonly muted: boolean
}

/** 场景及其来源。 */
export interface SceneRow {
  readonly name: string
  /** `scene` 或 `group`。 */
  readonly kind: 'scene' | 'group'
  /** 是否是当前直播场景。 */
  readonly current: boolean
  readonly sources: readonly SourceRow[]
}

/** obs_edit 支持的动作。 */
export type ObsEditAction =
  | 'add-scene' | 'remove-scene' | 'rename-scene' | 'add-source' | 'remove-source'
  | 'set-settings' | 'add-filter' | 'set-filter-enabled' | 'set-visible'
  | 'set-volume' | 'set-muted' | 'set-current'

/** 一次编辑的输入。 */
export interface ObsEditInput {
  readonly collection: string
  readonly action: ObsEditAction
  readonly scene?: string
  readonly source?: string
  readonly filter?: string
  readonly settings?: Record<string, unknown>
  readonly value?: unknown
  readonly force?: boolean
}

/** 场景集合文档的形状（HarnessSession 的校验）。 */
function validateCollection (value: unknown): SceneCollection {
  if (typeof value !== 'object' || value === null || !Array.isArray((value as SceneCollection).sources)) {
    throw new HarnessError('invalid-input', '场景集合文件里没有 sources 数组：这不是有效的 OBS 场景集合')
  }
  return value as SceneCollection
}

/** 来源摘要 → 展示行。 */
function sourceRowOf (source: SourceSummary): SourceRow {
  return {
    name: source.name,
    filters: source.filterCount > 0 ? [`${String(source.filterCount)} 个滤镜`] : [],
    visible: source.visible,
    volume: source.volume ?? 1,
    muted: source.muted === true,
  }
}

export class HarnessService {
  private readonly collectionsDir: string | undefined

  constructor (options: { readonly collectionsDir?: string } = {}) {
    this.collectionsDir = options.collectionsDir
  }

  /** OBS 场景集合目录（可注入，便于测试）。 */
  obsDir (): string {
    return this.collectionsDir ?? defaultCollectionsDir()
  }

  /** 这台电脑上可被 Agent 操作的软件及其可用性。 */
  async apps (): Promise<DesktopAppRow[]> {
    const probes = await discoverApps(DESKTOP_APPS)
    const byId = new Map(probes.map(probe => [probe.id, probe]))
    return DESKTOP_APPS.map((app) => {
      const probe = byId.get(app.id)
      return {
        id: app.id, title: app.title, summary: app.summary, group: app.group,
        available: probe?.available === true,
        ...probe?.detail === undefined ? {} : { detail: probe.detail },
        ...probe?.reason === undefined ? {} : { reason: probe.reason },
        installHint: app.installHint,
      }
    })
  }

  /** 目录下的 OBS 场景集合文件。 */
  async obsCollections (): Promise<{ dir: string; collections: CollectionRow[] }> {
    const dir = this.obsDir()
    const files = (await findSceneCollections([dir])).slice(0, MAX_COLLECTIONS)
    const collections: CollectionRow[] = []
    for (const path of files) {
      const info = await stat(path).catch(() => null)
      collections.push({
        file: path.replace(/\\/g, '/').split('/').pop() ?? path,
        modifiedAt: info === null ? '' : info.mtime.toISOString(),
      })
    }
    return { dir, collections }
  }

  /** 打开一个场景集合：路径只在集合目录内解析，不存在时是 not-found 而不是空文档。 */
  private async open (collection: string): Promise<HarnessSession<SceneCollection>> {
    const name = collection.toLowerCase().endsWith('.json') ? collection : `${collection}.json`
    const path = insideRoot(name, this.obsDir(), 'collection')
    try {
      await stat(path)
    } catch {
      throw new HarnessError('not-found', `找不到场景集合「${name}」`, { hint: `场景集合放在 ${this.obsDir()}` })
    }
    return await HarnessSession.open(path, { name, sources: [], scene_order: [] }, { validate: validateCollection })
  }

  /** 读取场景及其来源；给出 scene 时只返回该场景。 */
  async obsScenes (collection: string, scene?: string): Promise<{ scenes: SceneRow[] }> {
    const session = await this.open(collection)
    const doc = session.current
    const scenes = listScenes(doc).filter(entry => scene === undefined || entry.name === scene).slice(0, MAX_SCENES)
    if (scene !== undefined && scenes.length === 0) throw new HarnessError('not-found', `没有场景「${scene}」`)
    return {
      scenes: scenes.map(entry => ({
        name: entry.name,
        kind: entry.kind,
        current: entry.current,
        sources: listSources(doc, entry.name).slice(0, MAX_SOURCES).map(sourceRowOf),
      })),
    }
  }

  /** 执行一次编辑并保存；领域操作就地修改文档并返回一句描述。 */
  async obsEdit (input: ObsEditInput): Promise<ObsEditResult> {
    const session = await this.open(input.collection)
    const settings = input.settings ?? {}
    const value = input.value
    const scene = input.scene ?? ''
    const source = input.source ?? ''
    const { after } = session.edit((doc): void => {
      switch (input.action) {
        case 'add-scene': addScene(doc, scene); return
        case 'remove-scene': removeScene(doc, scene, { force: input.force === true }); return
        case 'rename-scene': renameScene(doc, scene, String(value ?? '')); return
        case 'add-source': addSource(doc, scene, { kind: String(settings.kind ?? 'ffmpeg_source'), name: source, settings }); return
        case 'remove-source': removeSource(doc, scene, source); return
        case 'set-settings': setSourceSettings(doc, source, settings); return
        case 'add-filter': addFilter(doc, source, { kind: String(settings.kind ?? 'gain_filter'), name: input.filter ?? '', settings }); return
        case 'set-filter-enabled': setFilterEnabled(doc, source, input.filter ?? '', value !== false); return
        case 'set-visible': setSourceVisible(doc, source, value !== false); return
        case 'set-volume': setVolume(doc, source, Number(value)); return
        case 'set-muted': setMuted(doc, source, value === true); return
        case 'set-current': setCurrentScene(doc, scene); return
        default: throw new HarnessError('unsupported', `未知操作 ${String(input.action as unknown)}`)
      }
    })
    void after
    await session.save()
    return { saved: true, description: `${input.action} 已保存到 ${input.collection}` }
  }
}
