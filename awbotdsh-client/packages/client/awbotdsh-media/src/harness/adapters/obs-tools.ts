/**
 * OBS 场景集合的 agent 工具：列出场景集合、读取场景/来源、按一次调用执行一个修改操作。
 *
 * 文档模型与操作来自 {@link ./obs.ts}，文件读写走 {@link ../session.ts} 的
 * `HarnessSession`（原子保存、撤销栈），参数校验来自 {@link ../validate.ts}。
 * 每次工具调用都会重新打开文件，因此撤销栈不跨调用保留；所有路径都经
 * `insideRoot` 限制在场景集合目录内，失败时错误里点名集合/场景/来源。
 *
 * @module harness/adapters/obs-tools
 */
import { access, readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { HarnessError, boundedText } from '../output.js'
import { HarnessSession } from '../session.js'
import { finiteNumber, insideRoot, jsonObject, nonEmptyString, oneOf } from '../validate.js'
import {
  addFilter,
  addScene,
  addSource,
  defaultCollectionsDir,
  findSceneCollections,
  listScenes,
  listSources,
  removeScene,
  removeSource,
  renameScene,
  setCurrentScene,
  setFilterEnabled,
  setMuted,
  setSourceSettings,
  setSourceVisible,
  setVolume,
  type SceneCollection,
} from './obs.js'

/** `obs_edit` 支持的操作。 */
const OBS_ACTIONS = [
  'add-scene',
  'remove-scene',
  'rename-scene',
  'add-source',
  'remove-source',
  'set-settings',
  'add-filter',
  'set-filter-enabled',
  'set-visible',
  'set-volume',
  'set-muted',
  'set-current',
] as const

type ObsAction = typeof OBS_ACTIONS[number]

/** 一次编辑调用里可用的参数（都经工具 schema 校验，这里再按操作收窄）。 */
interface ObsEditArgs {
  readonly scene?: unknown
  readonly source?: unknown
  readonly filter?: unknown
  readonly settingsJson?: unknown
  readonly value?: unknown
  readonly force?: unknown
}

/** 最多扫描多少个 profile 目录去找当前场景集合。 */
const MAX_PROFILES = 20

/** 工具输出：一段有界文本。 */
const textOutput = {
  schema: { type: 'string' },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
} as const

/** 普通对象判断。 */
function isRecord (value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 是否是 OBS 场景集合（对象且带 sources 数组）。 */
function isCollection (value: unknown): value is SceneCollection {
  return isRecord(value) && Array.isArray(value.sources)
}

/** 非空文本参数。 */
function text (value: unknown, field: string): string {
  return nonEmptyString(value, field)
}

/** 布尔参数：接受布尔、0/1 与常见字符串写法。 */
function booleanOf (value: unknown, field: string): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number' && (value === 0 || value === 1)) return value === 1
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true
    if (['false', '0', 'no', 'off'].includes(normalized)) return false
  }
  throw new HarnessError('invalid-input', `${field}: 必须是布尔值，收到 ${JSON.stringify(value)} / expected a boolean`)
}

/** 给错误加上「哪个集合、哪个操作」的上下文，保留类别与建议。 */
function contextualize (context: string, task: () => string): string {
  try {
    return task()
  } catch (error) {
    if (error instanceof HarnessError) {
      throw new HarnessError(error.type, `${context}：${error.message}`, {
        ...error.hint === undefined ? {} : { hint: error.hint },
        retryable: error.retryable,
        cause: error,
      })
    }
    throw error
  }
}

/** 打开场景集合时的初始文档（文件不存在时不会被用到：先检查存在性）。 */
function emptyCollection (): SceneCollection {
  return { name: 'untitled', sources: [], scene_order: [] }
}

/**
 * 在集合目录内解析并打开一份场景集合文件。
 * @param collection - 文件名（可省略 `.json`）。
 * @param collectionsDir - 允许的根目录。
 * @returns 已打开、带形状校验的会话。
 */
async function openCollection (collection: string, collectionsDir: string): Promise<HarnessSession<SceneCollection>> {
  const name = nonEmptyString(collection, 'collection', { maxLength: 240 })
  const file = name.toLowerCase().endsWith('.json') ? name : `${name}.json`
  const path = insideRoot(file, collectionsDir, 'collection')
  try {
    await access(path)
  } catch {
    throw new HarnessError('not-found', `找不到场景集合「${name}」 / collection not found`, {
      hint: `可用的场景集合在 ${collectionsDir} / collections live in that directory`,
    })
  }
  return await HarnessSession.open(path, emptyCollection(), {
    validate (value) {
      if (!isCollection(value)) {
        throw new HarnessError('invalid-input', `「${name}」不是 OBS 场景集合（缺少 sources 数组）/ not an OBS scene collection`)
      }
      return value
    },
  })
}

/** 读取 INI 文件里某个键的值（读不到时 undefined）。 */
async function readIniValue (path: string, key: string): Promise<string | undefined> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return undefined
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([^=;#\[\]]+?)\s*=\s*(.*)$/.exec(line)
    if (match === null) continue
    if (match[1]?.trim().toLowerCase() !== key.toLowerCase()) continue
    const value = match[2]?.trim() ?? ''
    if (value !== '') return value
  }
  return undefined
}

/**
 * 当前场景集合名：global.ini 的 SceneCollection，或某个 profile 的 basic.ini。
 * @param collectionsDir - 场景集合目录（其父目录是 OBS 的 `basic`）。
 * @returns 集合名；找不到时为 undefined（工具里显示为未知）。
 */
async function currentCollectionName (collectionsDir: string): Promise<string | undefined> {
  const basic = dirname(collectionsDir)
  for (const candidate of [join(basic, 'global.ini'), join(dirname(basic), 'global.ini')]) {
    const name = await readIniValue(candidate, 'SceneCollection')
    if (name !== undefined) return name
  }
  try {
    const entries = await readdir(join(basic, 'profiles'), { withFileTypes: true })
    for (const entry of entries.slice(0, MAX_PROFILES)) {
      if (!entry.isDirectory()) continue
      const name = await readIniValue(join(basic, 'profiles', entry.name, 'basic.ini'), 'SceneCollection')
      if (name !== undefined) return name
    }
  } catch {
    // 没有 profiles 目录：当前集合未知。
  }
  return undefined
}

/** 场景列表与每个场景的来源（有界文本）。 */
function formatScenes (doc: SceneCollection): string {
  const scenes = listScenes(doc)
  if (scenes.length === 0) return '场景集合里没有场景 / no scenes'
  const lines: string[] = []
  for (const scene of scenes) {
    lines.push(`- ${scene.name}（${scene.kind === 'group' ? '分组' : '场景'}${scene.current ? '，当前' : ''}，${String(scene.sourceCount)} 个来源）`)
    for (const source of listSources(doc, scene.name)) {
      lines.push(`    · ${source.name} [${source.kind}]${source.visible ? '' : '（隐藏）'}${source.volume === undefined ? '' : ` 音量=${String(source.volume)}`}${source.muted === true ? ' 静音' : ''}${source.filterCount > 0 ? ` 滤镜=${String(source.filterCount)}` : ''}`)
    }
  }
  return boundedText(lines.join('\n'))
}

/** 单个场景的来源详情：可见性、音量、静音与滤镜名（有界文本）。 */
function formatScene (doc: SceneCollection, sceneName: string): string {
  const lines = [`场景「${sceneName}」的来源：`]
  for (const source of listSources(doc, sceneName)) {
    const filters = doc.sources.find(item => item.name === source.name)?.filters ?? []
    const filterText = filters.map(filter => `${filter.name}${filter.enabled === false ? '（停用）' : ''}`).join('、')
    lines.push(`- ${source.name} [${source.kind}] uuid=${source.uuid} ${source.visible ? '可见' : '隐藏'}`
      + `${source.volume === undefined ? '' : ` 音量=${String(source.volume)}`}`
      + `${source.muted === undefined ? '' : source.muted ? ' 静音' : ' 未静音'}`
      + `${filterText === '' ? '' : ` 滤镜：${filterText}`}`)
  }
  return boundedText(lines.join('\n'))
}

/** 对打开的文档执行恰好一个操作，返回一句描述。 */
function applyAction (doc: SceneCollection, action: ObsAction, args: ObsEditArgs): string {
  switch (action) {
    case 'add-scene':
      return addScene(doc, text(args.scene, 'scene'))
    case 'remove-scene':
      return removeScene(doc, text(args.scene, 'scene'), { force: args.force === undefined ? false : booleanOf(args.force, 'force') })
    case 'rename-scene':
      return renameScene(doc, text(args.scene, 'scene'), text(args.value ?? args.source, 'value'))
    case 'add-source':
      return addSource(doc, text(args.scene, 'scene'), {
        kind: text(args.value, 'value'),
        name: text(args.source, 'source'),
        settings: jsonObject(args.settingsJson, 'settingsJson'),
      })
    case 'remove-source':
      return removeSource(doc, text(args.scene, 'scene'), text(args.source, 'source'))
    case 'set-settings':
      return setSourceSettings(doc, text(args.source, 'source'), jsonObject(args.settingsJson, 'settingsJson'))
    case 'add-filter':
      return addFilter(doc, text(args.source, 'source'), {
        kind: text(args.value, 'value'),
        name: text(args.filter, 'filter'),
        settings: jsonObject(args.settingsJson, 'settingsJson'),
      })
    case 'set-filter-enabled':
      return setFilterEnabled(doc, text(args.source, 'source'), text(args.filter, 'filter'), booleanOf(args.value, 'value'))
    case 'set-visible':
      return setSourceVisible(doc, text(args.source, 'source'), booleanOf(args.value, 'value'))
    case 'set-volume':
      return setVolume(doc, text(args.source, 'source'), finiteNumber(args.value, 'value', { min: 0, max: 20 }))
    case 'set-muted':
      return setMuted(doc, text(args.source, 'source'), booleanOf(args.value, 'value'))
    case 'set-current':
      return setCurrentScene(doc, text(args.scene, 'scene'))
    default:
      throw new HarnessError('invalid-input', `未知操作 ${String(action)} / unknown action`)
  }
}

/**
 * 构造 OBS 场景集合工具。
 * @param deps - `collectionsDir` 返回场景集合目录（测试注入临时目录；缺省用 OBS 默认目录）。
 * @returns `obs_collections`、`obs_scenes`、`obs_edit` 三个工具定义。
 */
export function obsTools (deps: { collectionsDir?: () => string }): ToolDefinition[] {
  const collectionsDir = (): string => deps.collectionsDir?.() ?? defaultCollectionsDir()

  return [
    defineTool({
      name: 'obs_collections',
      description: '列出本机 OBS 的场景集合文件（名字、路径、修改时间），并在能从 global.ini / profile 的 basic.ini 读到当前场景集合时标出它是哪个。只读，不修改任何文件。'
        + ' List the OBS scene collection files on this machine (name, path, modified time) and mark the current one when global.ini or a profile basic.ini names it. Read-only.',
      parameters: {},
      output: textOutput,
      async execute () {
        const dir = collectionsDir()
        const files = await findSceneCollections([dir])
        const current = await currentCollectionName(dir)
        const lines = [`场景集合目录：${dir}`]
        if (files.length === 0) {
          lines.push('没有找到场景集合（目录可能不存在）/ no scene collections found')
        } else {
          for (const path of files) {
            const info = await stat(path)
            const name = path.split(/[\\/]/).pop() ?? path
            const isCurrent = current !== undefined && (current === name || current === name.replace(/\.json$/i, ''))
            lines.push(`- ${name}${isCurrent ? ' [当前]' : ''}  修改于 ${info.mtime.toISOString()}  ${path}`)
          }
        }
        lines.push(current === undefined ? '当前场景集合：未知 / current: unknown' : `当前场景集合：${current} / current: ${current}`)
        return boundedText(lines.join('\n'))
      },
    }),
    defineTool({
      name: 'obs_scenes',
      description: '读取一份 OBS 场景集合（collection 是目录内的文件名，可省略 .json）。不给 scene 时列出所有场景及每个场景的来源；给 scene 时只列该场景的来源，含滤镜名、可见性、音量与静音状态。只读。'
        + ' Read one OBS scene collection (collection is a file name inside the collections directory). Without scene it lists every scene with its sources; with scene it lists that scene\'s sources including filter names, visibility, volume and mute. Read-only.',
      parameters: {
        collection: { type: 'string', required: true, description: '场景集合文件名，例如 直播.json / collection file name' },
        scene: { type: 'string', description: '只看这个场景（可选）/ only this scene' },
      },
      output: textOutput,
      async execute (args) {
        const directory = collectionsDir()
        const collection = nonEmptyString(args.collection, 'collection', { maxLength: 240 })
        const session = await openCollection(collection, directory)
        const doc = session.current
        const path = session.state().path ?? collection
        if (args.scene === undefined) {
          return contextualize(`场景集合「${collection}」（${path}）`, () => `场景集合「${collection}」（${path}）：\n${formatScenes(doc)}`)
        }
        const scene = nonEmptyString(args.scene, 'scene', { maxLength: 240 })
        return contextualize(`场景集合「${collection}」（${path}）`, () => formatScene(doc, scene))
      },
    }),
    defineTool({
      name: 'obs_edit',
      description: '对一份 OBS 场景集合执行恰好一个修改并保存。action 取值：'
        + 'add-scene / remove-scene / rename-scene / add-source / remove-source / set-settings / add-filter / set-filter-enabled / set-visible / set-volume / set-muted / set-current。'
        + '参数约定：scene 场景名；source 来源名；filter 滤镜名；value 依操作而定（add-source/add-filter 是类型，rename-scene 是新名字，set-visible/set-muted/set-filter-enabled 是布尔，set-volume 是 0-20 的倍数）；settingsJson 是 JSON 对象或 JSON 字符串；force 允许删除当前场景。'
        + ' Apply exactly one edit to an OBS scene collection and save it. Parameter roles: scene = scene name, source = source name, filter = filter name, value depends on the action (source/filter kind for add-*, new name for rename-scene, boolean for set-visible/set-muted/set-filter-enabled, 0-20 multiplier for set-volume), settingsJson = JSON object or JSON string, force allows removing the current scene.',
      parameters: {
        collection: { type: 'string', required: true, description: '场景集合文件名 / collection file name' },
        action: { type: 'string', enum: OBS_ACTIONS, required: true, description: '要执行的操作 / operation to apply' },
        scene: { type: 'string', description: '场景名 / scene name' },
        source: { type: 'string', description: '来源名 / source name' },
        filter: { type: 'string', description: '滤镜名 / filter name' },
        settingsJson: { type: 'json', description: '设置对象（JSON 对象或 JSON 字符串）/ settings object' },
        value: { type: 'json', description: '依操作而定的值（类型、新名字、布尔或音量倍数）/ action-dependent value' },
        force: { type: 'boolean', description: 'remove-scene 时允许删除当前场景 / allow removing the current scene' },
      },
      output: textOutput,
      async execute (args) {
        const collection = nonEmptyString(args.collection, 'collection', { maxLength: 240 })
        const action = oneOf(args.action, OBS_ACTIONS, 'action')
        const session = await openCollection(collection, collectionsDir())
        const path = session.state().path ?? collection
        let description = ''
        const edit = contextualize(`场景集合「${collection}」的 ${action}`, () => {
          const result = session.edit((doc) => {
            description = applyAction(doc, action, args)
          })
          return result.changed ? description : `${description}（内容未变化）/ unchanged`
        })
        const saved = await session.save()
        return [
          edit,
          saved
            ? `已保存到 ${path}；撤销请在本次会话内连续调用时使用（每次调用都会重新打开文件，撤销栈不跨调用保留） / saved; undo only within one session, not across calls`
            : `内容未变化，未写盘 / nothing saved (${path})`,
        ].join('\n')
      },
    }),
  ]
}
