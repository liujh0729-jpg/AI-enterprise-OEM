/**
 * 「桌面软件」页：在工具箱页面区域内展示本机可被 Agent 操作的桌面软件，
 * 以及 OBS 场景集合的场景/来源浏览（只读为主，附带一个最小的安全编辑表单）。
 *
 * 数据来自宿主路由 `/api/drama/harness`（见 src/api/harness-routes.ts）：
 * `op=apps`、`op=obs-collections`、`op=obs-scenes`（GET）与 `op=obs-edit`（POST）。
 * 组件只收普通 props（locale 与返回回调），不接触 ctx。
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import { getJson, postJson } from '../http.js'
import { LEGACY_PREFIX } from '../api/index.js'
import styles from './DesktopAppsPage.module.css'

/** 桌面软件页的 props。 */
export interface DesktopAppsPageProps {
  /** 界面语言标签（`zh-*` 用中文，其余用英文）。 */
  locale: string
  /** 返回工具列表。 */
  onBack: () => void
}

/** 路由里的一个桌面软件条目。 */
interface DesktopApp {
  id: string
  title: string
  summary: string
  group: string
  available: boolean
  detail?: string
  reason?: string
  installHint: string
}

/** 场景集合文件清单里的一行。 */
interface CollectionEntry {
  file: string
  modifiedAt: string
}

/** 场景里的一个来源。 */
interface SourceView {
  name: string
  kind: string
  visible: boolean
  filters: string[]
  volume?: number
  muted?: boolean
}

/** 一个场景及其来源。 */
interface SceneView {
  name: string
  kind: 'scene' | 'group'
  current: boolean
  sources: SourceView[]
}

/** 一次编辑操作。 */
interface EditAction {
  action: 'set-visible' | 'set-muted'
  scene: string
  source: string
  value: boolean
}

/** ComfyUI 状态摘要。 */
interface ComfyStatus {
  available: boolean
  origin: string
  detail?: string
  running?: number
  pending?: number
  recent?: Array<{ promptId: string; files: number }>
}

const COPY = {
  zh: {
    title: '桌面软件',
    subtitle: '本机可被 Agent 操作的软件，以及 OBS 场景集合浏览。',
    back: '返回工具列表',
    refresh: '刷新',
    loading: '加载中…',
    apps: '桌面软件',
    available: '可用',
    unavailable: '不可用',
    install: '安装',
    obs: 'OBS 场景集合',
    obsDir: '目录',
    noCollections: '没有找到场景集合（OBS 可能未安装或未运行过）。',
    noScenes: '这份场景集合里没有场景。',
    scenes: '场景',
    current: '当前',
    group: '分组',
    sources: '来源',
    filters: '滤镜',
    visible: '可见',
    hidden: '隐藏',
    muted: '静音',
    volume: '音量',
    edit: '快速编辑',
    action: '操作',
    show: '显示',
    hide: '隐藏',
    mute: '静音',
    unmute: '取消静音',
    apply: '应用',
    saved: '已保存',
    savedNoChange: '内容未变化',
    modified: '修改于',
    newScene: '新建场景',
    newScenePlaceholder: '场景名',
    add: '添加',
    newSource: '新建来源',
    newSourcePlaceholder: '来源名',
    newSourceKind: '来源类型',
    addFilter: '添加滤镜',
    filterPlaceholder: '滤镜名',
    filterKind: '滤镜类型',
    toggleFilter: '启停',
    comfyui: 'ComfyUI',
    comfyRunning: '运行中',
    comfyStopped: '未运行',
    comfyQueue: '队列',
    comfyRunningCount: '运行',
    comfyPending: '等待',
    comfyRecent: '最近产物',
    comfyNoRecent: '没有最近产物',
    comfyHint: '启动本机 ComfyUI（默认 http://127.0.0.1:8188）后即可在这里查看状态；生成请用「音视频工具」里的工作台。',
  },
  en: {
    title: 'Desktop apps',
    subtitle: 'Apps on this machine the agent can operate, plus OBS scene collections.',
    back: 'Back to tools',
    refresh: 'Refresh',
    loading: 'Loading…',
    apps: 'Desktop apps',
    available: 'Available',
    unavailable: 'Unavailable',
    install: 'Install',
    obs: 'OBS scene collections',
    obsDir: 'Directory',
    noCollections: 'No scene collections found (OBS may be missing or never started).',
    noScenes: 'This collection has no scenes.',
    scenes: 'Scenes',
    current: 'Current',
    group: 'Group',
    sources: 'Sources',
    filters: 'Filters',
    visible: 'Visible',
    hidden: 'Hidden',
    muted: 'Muted',
    volume: 'Volume',
    edit: 'Quick edit',
    action: 'Action',
    show: 'Show',
    hide: 'Hide',
    mute: 'Mute',
    unmute: 'Unmute',
    apply: 'Apply',
    saved: 'Saved',
    savedNoChange: 'No change',
    modified: 'Modified',
    newScene: 'New scene',
    newScenePlaceholder: 'Scene name',
    add: 'Add',
    newSource: 'New source',
    newSourcePlaceholder: 'Source name',
    newSourceKind: 'Source type',
    addFilter: 'Add filter',
    filterPlaceholder: 'Filter name',
    filterKind: 'Filter type',
    toggleFilter: 'Toggle',
    comfyui: 'ComfyUI',
    comfyRunning: 'Running',
    comfyStopped: 'Not running',
    comfyQueue: 'Queue',
    comfyRunningCount: 'running',
    comfyPending: 'pending',
    comfyRecent: 'Recent outputs',
    comfyNoRecent: 'No recent outputs',
    comfyHint: 'Start ComfyUI on this machine (default http://127.0.0.1:8188) to see its status here; generate from the workspace under Audio & video tools.',
  },
} as const

/** 文案表的形状：两种语言键一致，值都是普通字符串。 */
type Copy = { readonly [K in keyof typeof COPY.zh]: string }

/** 语言选择：zh 前缀走中文，其余英文。 */
function copyFor (locale: string): Copy {
  return locale.toLowerCase().startsWith('zh') ? COPY.zh : COPY.en
}

/** 同一前缀下的接口地址；不手写旧前缀字面量。 */
const HARNESS_PATH = `${LEGACY_PREFIX}/harness`

/** 带查询参数的 GET 地址。 */
function harnessUrl (op: string, params: Record<string, string> = {}): string {
  const search = new URLSearchParams({ op, ...params })
  return `${HARNESS_PATH}?${search.toString()}`
}

/** 文件名去掉 `.json` 后缀，作为显示名。 */
function baseName (file: string): string {
  return file.replace(/\.json$/i, '')
}

/** 列表加载状态：加载中、失败或数据。 */
interface Loaded<T> {
  data: T | null
  error: string
  busy: boolean
}

const EMPTY: Loaded<never> = { data: null, error: '', busy: true }

export function DesktopAppsPage({ locale, onBack }: DesktopAppsPageProps): ReactElement {
  const copy = copyFor(locale)
  const [apps, setApps] = useState<Loaded<DesktopApp[]>>(EMPTY)
  const [collections, setCollections] = useState<Loaded<{ dir: string; collections: CollectionEntry[] }>>(EMPTY)
  const [collection, setCollection] = useState('')
  const [scenes, setScenes] = useState<Loaded<SceneView[]>>({ data: null, error: '', busy: false })
  const [edit, setEdit] = useState<{ scene: string; source: string; action: EditAction['action']; value: boolean }>({ scene: '', source: '', action: 'set-visible', value: true })
  const [notice, setNotice] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [comfy, setComfy] = useState<Loaded<ComfyStatus>>(EMPTY)
  // 快速操作表单：新建场景 / 新建来源 / 加滤镜。
  const [sceneName, setSceneName] = useState('')
  const [sourceForm, setSourceForm] = useState({ scene: '', name: '', kind: 'ffmpeg_source' })
  const [filterForm, setFilterForm] = useState({ source: '', name: '', kind: 'color_filter_v2' })

  useEffect(() => {
    let cancelled = false
    setApps(current => ({ ...current, busy: true, error: '' }))
    getJson<{ apps: DesktopApp[] }>(harnessUrl('apps'))
      .then((body) => { if (!cancelled) setApps({ data: body.apps ?? [], error: '', busy: false }) })
      .catch((failure: unknown) => {
        if (!cancelled) setApps({ data: null, error: failure instanceof Error ? failure.message : String(failure), busy: false })
      })
    return () => { cancelled = true }
  }, [refreshKey])

  useEffect(() => {
    let cancelled = false
    setCollections(current => ({ ...current, busy: true, error: '' }))
    getJson<{ dir: string; collections: CollectionEntry[] }>(harnessUrl('obs-collections'))
      .then((body) => {
        if (cancelled) return
        const list = body.collections ?? []
        setCollections({ data: { dir: body.dir ?? '', collections: list }, error: '', busy: false })
        setCollection(current => current !== '' && list.some(entry => entry.file === current) ? current : (list[0]?.file ?? ''))
      })
      .catch((failure: unknown) => {
        if (!cancelled) setCollections({ data: null, error: failure instanceof Error ? failure.message : String(failure), busy: false })
      })
    return () => { cancelled = true }
  }, [refreshKey])

  const loadScenes = useCallback(async (file: string): Promise<void> => {
    if (file === '') { setScenes({ data: null, error: '', busy: false }); return }
    setScenes(current => ({ ...current, busy: true, error: '' }))
    try {
      const body = await getJson<{ scenes: SceneView[] }>(harnessUrl('obs-scenes', { collection: file }))
      setScenes({ data: body.scenes ?? [], error: '', busy: false })
    } catch (failure) {
      setScenes({ data: null, error: failure instanceof Error ? failure.message : String(failure), busy: false })
    }
  }, [])

  useEffect(() => { void loadScenes(collection) }, [collection, loadScenes, refreshKey])

  useEffect(() => {
    let cancelled = false
    setComfy(current => ({ ...current, busy: true, error: '' }))
    getJson<ComfyStatus>(harnessUrl('comfyui-status'))
      .then((body) => { if (!cancelled) setComfy({ data: body, error: '', busy: false }) })
      .catch((failure: unknown) => {
        if (!cancelled) setComfy({ data: null, error: failure instanceof Error ? failure.message : String(failure), busy: false })
      })
    return () => { cancelled = true }
  }, [refreshKey])

  /** 提交一个 OBS 编辑操作并刷新当前集合；所有快速操作都走这里。 */
  const submitEdit = async (payload: Record<string, unknown>): Promise<void> => {
    if (collection === '') return
    setNotice('')
    try {
      const result = await postJson<{ saved: boolean; description: string }>(HARNESS_PATH, { op: 'obs-edit', collection, ...payload })
      setNotice(`${result.saved ? copy.saved : copy.savedNoChange}：${result.description}`)
      await loadScenes(collection)
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : String(failure))
    }
  }

  const selectedScene = useMemo(() => scenes.data?.find(scene => scene.name === edit.scene) ?? null, [scenes.data, edit.scene])

  const apply = async (): Promise<void> => {
    if (collection === '' || edit.source === '') return
    setNotice('')
    try {
      const result = await postJson<{ saved: boolean; description: string }>(HARNESS_PATH, {
        op: 'obs-edit',
        collection,
        action: edit.action,
        ...edit.action === 'set-visible' ? {} : { scene: edit.scene },
        source: edit.source,
        value: edit.value,
      })
      setNotice(`${result.saved ? copy.saved : copy.savedNoChange}：${result.description}`)
      await loadScenes(collection)
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : String(failure))
    }
  }

  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <button type="button" className={styles.ghost} onClick={onBack}>← {copy.back}</button>
        <strong className={styles.title}>{copy.title}</strong>
        <span className={styles.subtitle}>{copy.subtitle}</span>
        <button type="button" className={styles.ghost} onClick={() => { setRefreshKey(value => value + 1) }}>{copy.refresh}</button>
      </header>

      <div className={styles.body}>
        <section className={styles.card}>
          <h2 className={styles.cardTitle}>{copy.apps}</h2>
          {apps.busy && <div className={styles.hint}>{copy.loading}</div>}
          {apps.error !== '' && <div className={styles.error} role="alert">{apps.error}</div>}
          {apps.data !== null && apps.data.length === 0 && <div className={styles.hint}>{copy.loading}</div>}
          {apps.data?.map(app => (
            <article key={app.id} className={styles.app}>
              <div className={styles.appHead}>
                <span className={styles.appTitle}>{app.title}</span>
                <span className={`${styles.badge} ${app.available ? styles.badgeOk : styles.badgeWarn}`}>
                  {app.available ? copy.available : copy.unavailable}
                </span>
                <span className={styles.tag}>{app.group}</span>
              </div>
              <p className={styles.desc}>{app.summary}</p>
              {app.available
                ? app.detail !== undefined && <div className={styles.hint}>{app.detail}</div>
                : (
                  <div className={styles.hint}>
                    {app.reason ?? ''}
                    {app.reason === undefined ? '' : ' · '}
                    {copy.install}：{app.installHint}
                  </div>
                  )}
            </article>
          ))}
        </section>

        <section className={styles.card}>
          <h2 className={styles.cardTitle}>{copy.obs}</h2>
          {collections.busy && <div className={styles.hint}>{copy.loading}</div>}
          {collections.error !== '' && <div className={styles.error} role="alert">{collections.error}</div>}
          {collections.data !== null && (
            <>
              <div className={styles.hint}>{copy.obsDir}：{collections.data.dir}</div>
              {collections.data.collections.length === 0
                ? <div className={styles.hint}>{copy.noCollections}</div>
                : (
                  <div className={styles.collections}>
                    {collections.data.collections.map(entry => (
                      <button
                        key={entry.file}
                        type="button"
                        className={`${styles.collection} ${entry.file === collection ? styles.collectionActive : ''}`}
                        aria-pressed={entry.file === collection}
                        title={`${copy.modified} ${entry.modifiedAt}`}
                        onClick={() => { setCollection(entry.file); setNotice('') }}
                      >
                        {baseName(entry.file)}
                      </button>
                    ))}
                  </div>
                  )}
            </>
          )}

          {scenes.busy && <div className={styles.hint}>{copy.loading}</div>}
          {scenes.error !== '' && <div className={styles.error} role="alert">{scenes.error}</div>}
          {scenes.data !== null && scenes.data.length === 0 && <div className={styles.hint}>{copy.noScenes}</div>}
          {scenes.data?.map(scene => (
            <details key={scene.name} className={styles.scene} open={scene.current}>
              <summary>
                <span className={styles.sceneName}>{scene.name}</span>
                <span className={styles.tag}>{scene.kind === 'group' ? copy.group : copy.scenes}</span>
                {scene.current && <span className={styles.tagActive}>{copy.current}</span>}
                <span className={styles.hint}>{scene.sources.length} {copy.sources}</span>
              </summary>
              {scene.sources.length === 0 && <div className={styles.hint}>—</div>}
              {scene.sources.map(source => (
                <div key={`${scene.name}/${source.name}`} className={styles.source}>
                  <button
                    type="button"
                    className={styles.sourceName}
                    aria-label={`${copy.edit}：${source.name}`}
                    onClick={() => { setEdit({ scene: scene.name, source: source.name, action: 'set-visible', value: !source.visible }) }}
                  >
                    {source.name}
                  </button>
                  <span className={styles.tag}>{source.kind}</span>
                  <span className={source.visible ? styles.tagOk : styles.tagWarn}>{source.visible ? copy.visible : copy.hidden}</span>
                  {source.volume !== undefined && <span className={styles.tag}>{copy.volume} {source.volume}</span>}
                  {source.muted === true && <span className={styles.tagWarn}>{copy.muted}</span>}
                  {source.filters.length > 0 && <span className={styles.tag}>{copy.filters}：{source.filters.join('、')}</span>}
                </div>
              ))}
            </details>
          ))}

          {edit.source !== '' && (
            <form className={styles.edit} onSubmit={(event) => { event.preventDefault(); void apply() }}>
              <div className={styles.editTitle}>{copy.edit}：{edit.source}{selectedScene === null ? '' : ` @ ${selectedScene.name}`}</div>
              <label className={styles.field}>
                <span>{copy.action}</span>
                <select
                  value={`${edit.action}:${edit.value ? 'on' : 'off'}`}
                  onChange={(event) => {
                    const [action, value] = event.target.value.split(':') as [EditAction['action'], string]
                    setEdit(current => ({ ...current, action, value: value === 'on' }))
                  }}
                >
                  <option value="set-visible:on">{copy.show}</option>
                  <option value="set-visible:off">{copy.hide}</option>
                  <option value="set-muted:on">{copy.mute}</option>
                  <option value="set-muted:off">{copy.unmute}</option>
                </select>
              </label>
              <button type="submit" className={styles.primary}>{copy.apply}</button>
            </form>
          )}
          {notice !== '' && <div className={styles.notice} role="status">{notice}</div>}

          {collection !== '' && (
            <div className={styles.edit} style={{ flexDirection: 'column', alignItems: 'stretch' }}>
              <div className={styles.editTitle}>{copy.newScene}</div>
              <form style={{ display: 'flex', gap: 6 }} onSubmit={(event) => {
                event.preventDefault()
                const name = sceneName.trim()
                if (name === '') return
                void submitEdit({ action: 'add-scene', scene: name }).then(() => { setSceneName('') })
              }}>
                <input className={styles.input} value={sceneName} placeholder={copy.newScenePlaceholder} onChange={(event) => { setSceneName(event.target.value) }} />
                <button type="submit" className={styles.primary} disabled={sceneName.trim() === ''}>{copy.add}</button>
              </form>
              <div className={styles.editTitle}>{copy.newSource}</div>
              <form style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} onSubmit={(event) => {
                event.preventDefault()
                if (sourceForm.scene === '' || sourceForm.name.trim() === '') return
                void submitEdit({ action: 'add-source', scene: sourceForm.scene, source: sourceForm.name.trim(), value: sourceForm.kind })
              }}>
                <select className={styles.input} value={sourceForm.scene} onChange={(event) => { setSourceForm(current => ({ ...current, scene: event.target.value })) }}>
                  <option value="">{copy.scenes}</option>
                  {(scenes.data ?? []).map(scene => <option key={scene.name} value={scene.name}>{scene.name}</option>)}
                </select>
                <input className={styles.input} value={sourceForm.name} placeholder={copy.newSourcePlaceholder} onChange={(event) => { setSourceForm(current => ({ ...current, name: event.target.value })) }} />
                <input className={styles.input} value={sourceForm.kind} placeholder={copy.newSourceKind} onChange={(event) => { setSourceForm(current => ({ ...current, kind: event.target.value })) }} />
                <button type="submit" className={styles.primary} disabled={sourceForm.scene === '' || sourceForm.name.trim() === ''}>{copy.add}</button>
              </form>
              <div className={styles.editTitle}>{copy.addFilter}</div>
              <form style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} onSubmit={(event) => {
                event.preventDefault()
                if (filterForm.source === '' || filterForm.name.trim() === '') return
                void submitEdit({ action: 'add-filter', source: filterForm.source, filter: filterForm.name.trim(), value: filterForm.kind })
              }}>
                <select className={styles.input} value={filterForm.source} onChange={(event) => { setFilterForm(current => ({ ...current, source: event.target.value })) }}>
                  <option value="">{copy.sources}</option>
                  {(scenes.data ?? []).flatMap(scene => scene.sources.map(source => source.name)).filter((name, index, list) => list.indexOf(name) === index).map(name => <option key={name} value={name}>{name}</option>)}
                </select>
                <input className={styles.input} value={filterForm.name} placeholder={copy.filterPlaceholder} onChange={(event) => { setFilterForm(current => ({ ...current, name: event.target.value })) }} />
                <input className={styles.input} value={filterForm.kind} placeholder={copy.filterKind} onChange={(event) => { setFilterForm(current => ({ ...current, kind: event.target.value })) }} />
                <button type="submit" className={styles.primary} disabled={filterForm.source === '' || filterForm.name.trim() === ''}>{copy.add}</button>
              </form>
            </div>
          )}
        </section>

        <section className={styles.card}>
          <h2 className={styles.cardTitle}>{copy.comfyui}</h2>
          {comfy.busy && <div className={styles.hint}>{copy.loading}</div>}
          {comfy.error !== '' && <div className={styles.error} role="alert">{comfy.error}</div>}
          {comfy.data !== null && (
            comfy.data.available
              ? (
                <>
                  <div className={styles.hint}>{comfy.data.origin}{comfy.data.detail === undefined ? '' : ` · ${comfy.data.detail}`}</div>
                  <div className={styles.hint}>{copy.comfyQueue}：{copy.comfyRunningCount} {comfy.data.running ?? 0} · {copy.comfyPending} {comfy.data.pending ?? 0}</div>
                  <div className={styles.hint}>{copy.comfyRecent}</div>
                  {(comfy.data.recent ?? []).length === 0
                    ? <div className={styles.hint}>{copy.comfyNoRecent}</div>
                    : (comfy.data.recent ?? []).map(item => <div key={item.promptId} className={styles.source}><span className={styles.sourceName}>{item.promptId.slice(0, 12)}</span><span className={styles.tag}>{item.files}</span></div>)}
                </>
                )
              : (
                <div className={styles.hint}>
                  <span className={`${styles.badge} ${styles.badgeWarn}`}>{copy.comfyStopped}</span> {comfy.data.origin} · {copy.comfyHint}
                </div>
                )
          )}
        </section>
      </div>
    </div>
  )
}
