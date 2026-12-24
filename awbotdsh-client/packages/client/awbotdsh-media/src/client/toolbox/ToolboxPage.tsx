import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import {
  cancelTool,
  fetchModelCatalog,
  fetchProjectOptions,
  fetchToolCatalog,
  mediaUrlOf,
  submitTool,
  trackToolTasks,
  uploadToolFile,
  type CatalogNav,
  type ToolCatalog,
  type ToolField,
  type ToolModelCatalog,
  type ToolModelOption,
  type ToolTask,
  type ToolTaskTracking,
  type UploadedFile,
  type ProjectOption,
} from '../api/index.js'
import { isRecord } from '../http.js'
import type { CreationKey } from '../locales.js'
import {
  FOLLOW_MODEL_VALUE,
  TOOL_CATEGORIES,
  copyText,
  filterTools,
  normalizeText,
  pushRecentTool,
  readRecentTools,
  splitModelChoice,
  taskFailureText,
  toolAvailability,
  toolFacts,
  writeRecentTools,
  type RecentStorage,
  type ToolAvailability,
  type ToolCategory,
  type ToolSearchItem,
} from './catalog.js'
import styles from './toolbox.module.css'
import { DesktopAppsPage } from './DesktopAppsPage.js'
import type { AiAgentToggleInjected } from '../ai-agent-button.js'
import agentStyles from '../ai-agent.module.css'

/** Hidden workspace the host creates on first use; keep in sync with src/toolbox/spec.ts. */
import { TOOLS_WORKSPACE_ID } from './workspace.js'

/** Props the native toolbox page receives from the plugin workbench. */
export interface ToolboxPageProps {
  t: (key: CreationKey) => string
  locale: string
  initialProjectId: string
  category?: 'video' | 'image'
  onBack: () => void
  /** 「AI Agent」按钮注入：由宿主按页面 kind 提供，放在页头末尾。 */
  aiAgent?: AiAgentToggleInjected
}

/** JSON 字段可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function localized(value: { readonly zh: string; readonly en: string } | undefined, locale: string): string {
  if (value === undefined) return ''
  return locale.toLowerCase().startsWith('zh') ? value.zh : value.en
}


function acceptAttr(accept: ToolField['accept']): string {
  const map: Partial<Record<NonNullable<ToolField['accept']>, string>> = {
    image: 'image/*',
    video: 'video/*',
    audio: 'audio/*',
    'video-or-image': 'video/*,image/*',
    'audio-or-video': 'audio/*,video/*',
  }
  return (accept ? map[accept] : undefined) ?? ''
}

function collectMedia(value: unknown, output: string[], seen: Set<unknown>): void {
  if (output.length >= 24 || value === null || value === undefined) return
  if (typeof value === 'string') {
    if (/\.(mp4|mov|webm|mp3|wav|m4a|png|jpe?g|webp|gif|txt|html|json)(\?|$)/i.test(value) && !output.includes(value)) output.push(value)
    return
  }
  if (typeof value !== 'object') return
  if (seen.has(value)) return
  seen.add(value)
  if (Array.isArray(value)) {
    for (const item of value) collectMedia(item, output, seen)
    return
  }
  for (const item of Object.values(value as Record<string, unknown>)) collectMedia(item, output, seen)
}

/** Web Storage for the recent list; an unavailable or blocked storage must not break the page. */
function browserStorage(): RecentStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

/** Options of one picker kind, or an empty list while the catalog is loading. */
function fieldOptions(catalog: ToolModelCatalog | null, kind: ToolField['modelKind']): readonly ToolModelOption[] {
  if (catalog === null || kind === undefined) return []
  return catalog[kind]
}

/** Localized description of what a tool takes as input. */
function inputTag(fields: readonly ToolField[], t: (key: CreationKey) => string): string {
  const upload = fields.find(field => field.type === 'upload')
  if (upload === undefined) return t('toolbox.input.text')
  const labels: Partial<Record<NonNullable<ToolField['accept']>, string>> = {
    image: t('toolbox.input.image'),
    video: t('toolbox.input.video'),
    audio: t('toolbox.input.audio'),
    'video-or-image': t('toolbox.input.video-or-image'),
    'audio-or-video': t('toolbox.input.audio'),
  }
  return (upload.accept ? labels[upload.accept] : undefined) ?? t('toolbox.input.file')
}

/** Small tags on a tool card: input kind plus local environment requirements. */
function itemTags(item: ToolSearchItem, t: (key: CreationKey) => string): string[] {
  const tags = [item.input]
  for (const environment of item.environments) tags.push(t(`toolbox.env.${environment}`))
  return tags
}

function availabilityLabel(value: ToolAvailability, t: (key: CreationKey) => string): string {
  if (value === 'missing-executor') return t('toolbox.availability.missing-executor')
  return t('toolbox.availability.missing-model')
}

/** One tool in the browsing list: name, one-line use, tags and status before the user opens it. */
function ToolCard({ title, desc, tags, status, active, pick, onSelect, t }: {
  title: string
  desc: string
  tags: readonly string[]
  status: ToolAvailability
  active: boolean
  /** Key handed back to the stable `onSelect` callback: a tool kind or a menu entry id. */
  pick: string
  onSelect: (pick: string) => void
  t: (key: CreationKey) => string
}): ReactElement {
  return (
    <button
      type="button"
      className={`${styles.toolCard} ${active ? styles.toolCardActive : ''}`}
      aria-pressed={active}
      title={desc}
      onClick={() => { onSelect(pick) }}
    >
      <span className={styles.toolName}>{title}</span>
      <span className={styles.toolDesc}>{desc}</span>
      <span className={styles.toolTags}>
        {tags.map(tag => <span key={tag} className={styles.toolTag}>{tag}</span>)}
        {status !== 'ready' && <span className={`${styles.toolTag} ${styles.toolTagWarn}`}>{availabilityLabel(status, t)}</span>}
      </span>
    </button>
  )
}

function TaskStatusLabel({ status, t }: { status: ToolTask['status']; t: (key: CreationKey) => string }): ReactElement {
  const key: CreationKey = status === 'running' ? 'toolbox.running' : status === 'queued' ? 'toolbox.queued' : status === 'done' ? 'toolbox.done' : status === 'cancelled' ? 'toolbox.cancelled' : 'toolbox.failed'
  return <span className={`${styles.status} ${styles[`status_${status}`] ?? ''}`}>{t(key)}</span>
}

function ResultView({ task, t, projectId }: { task: ToolTask; t: (key: CreationKey) => string; projectId: string }): ReactElement | null {
  if (task.result === undefined) return null
  const result = task.result
  const media: string[] = []
  collectMedia(result, media, new Set<unknown>())
  const sections = isRecord(result) && Array.isArray(result.sections) ? result.sections : []
  const titles = isRecord(result) && Array.isArray(result.titles) ? result.titles : []
  const script = isRecord(result) && typeof result.script === 'string' ? result.script : ''
  return (
    <div className={styles.result}>
      <div className={styles.resultTitle}>{t('toolbox.result')}</div>
      {titles.length > 0 && (
        <div className={styles.tags}>
          {titles.map((item, index) => {
            if (!isRecord(item) || typeof item.title !== 'string') return null
            return <span key={`${item.title}-${index}`} className={styles.tag}>{item.title}</span>
          })}
        </div>
      )}
      {sections.map((item, index) => {
        if (!isRecord(item) || typeof item.title !== 'string' || typeof item.body !== 'string') return null
        return (
          <details key={`${item.title}-${index}`} className={styles.section} open={index === 2}>
            <summary>{item.title}</summary>
            <pre>{item.body}</pre>
          </details>
        )
      })}
      {sections.length === 0 && script && <pre className={styles.pre}>{script}</pre>}
      {media.length > 0 && (
        <div className={styles.mediaGrid}>
          {media.map((src) => {
            const url = src.startsWith('/') || /^https?:/i.test(src) ? src : mediaUrlOf(projectId, { relative: src })
            if (/\.(mp4|webm|mov)(\?|$)/i.test(url)) return <video key={url} className={styles.media} src={url} controls />
            if (/\.(png|jpe?g|webp|gif)(\?|$)/i.test(url)) return <img key={url} className={styles.media} src={url} alt="" />
            if (/\.(mp3|wav|m4a)(\?|$)/i.test(url)) return <audio key={url} className={styles.media} src={url} controls />
            return <a key={url} className={styles.link} href={url} target="_blank" rel="noreferrer">{url.split('/').pop() || url}</a>
          })}
        </div>
      )}
      {sections.length === 0 && media.length === 0 && <pre className={styles.pre}>{JSON.stringify(result, null, 2)}</pre>}
    </div>
  )
}

/**
 * Native project tools page. It reads the executor catalog and model catalogs from
 * the plugin host, submits tasks, uploads media and follows task progress.
 */
export function ToolboxPage({ t, locale, initialProjectId, category = 'video', onBack, aiAgent }: ToolboxPageProps): ReactElement {
  const [catalog, setCatalog] = useState<ToolCatalog | null>(null)
  const [models, setModels] = useState<ToolModelCatalog | null>(null)
  const [projects, setProjects] = useState<ProjectOption[]>([])
  const [projectId, setProjectId] = useState(initialProjectId)
  const [tasks, setTasks] = useState<ToolTask[]>([])
  const [activeKind, setActiveKind] = useState(category === 'image' ? 'image-generate' : 'oral-script')
  const [lastMemberByGroup, setLastMemberByGroup] = useState<Record<string, string>>({})
  const [values, setValues] = useState<Record<string, Record<string, unknown>>>({})
  const [uploading, setUploading] = useState<Record<string, boolean>>({})
  const [dragOver, setDragOver] = useState<Record<string, boolean>>({})
  /** 正在请求取消的任务 id：按钮立即禁用并显示“取消中…”，避免重复请求。 */
  const [cancelling, setCancelling] = useState<string[]>([])
  /** 批量上传进度：字段 → 已完成/总数。 */
  const [uploadProgress, setUploadProgress] = useState<Record<string, { done: number; total: number } | undefined>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [query, setQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<ToolCategory | 'all'>('all')
  const [recent, setRecent] = useState<string[]>(() => readRecentTools(browserStorage()))
  const [taskScope, setTaskScope] = useState<'current' | 'all'>('current')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [feedback, setFeedback] = useState<{ id: string; message: string } | null>(null)
  // 桌面软件页：在工具箱区域内替换工具列表，返回时回到原列表。
  const [desktopApps, setDesktopApps] = useState(false)
  const desktopAppsLabel = locale.toLowerCase().startsWith('zh') ? '桌面软件' : 'Desktop apps'
  /** 左侧工具导航容器：选中工具后恢复它的滚动位置。 */
  const navRef = useRef<HTMLElement | null>(null)

  const load = useCallback(async () => {
    setError('')
    try {
      const [catalogData, modelsData, list] = await Promise.all([
        fetchToolCatalog(),
        fetchModelCatalog(),
        fetchProjectOptions(),
      ])
      setCatalog(catalogData)
      setModels(modelsData)
      setProjects(list)
      setProjectId(current => current || initialProjectId || list[0]?.id || TOOLS_WORKSPACE_ID)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }, [initialProjectId])

  useEffect(() => { void load() }, [load, refreshKey])

  useEffect(() => {
    setActiveKind(category === 'image' ? 'image-generate' : 'oral-script')
  }, [category])

  // 任务跟踪：进行中的任务优先订阅任务事件（SSE），不可用时自动降级到原有的
  // 列表轮询；失败静默（不打断表单编辑），切换项目或卸载时停止并中止在途请求。
  const trackingRef = useRef<ToolTaskTracking | null>(null)
  useEffect(() => {
    if (!projectId) {
      setTasks([])
      return
    }
    const tracking = trackToolTasks(projectId, {
      onTasks: (next) => { setTasks([...next]) },
      onError: () => undefined,
    })
    trackingRef.current = tracking
    return () => {
      if (trackingRef.current === tracking) trackingRef.current = null
      tracking.stop()
    }
  }, [projectId])

  // 复制/重开的一次性反馈只显示一小段时间，卸载时清掉定时器。
  useEffect(() => {
    if (feedback === null) return
    const timer = setTimeout(() => { setFeedback(null) }, 1600)
    return () => { clearTimeout(timer) }
  }, [feedback])

  const tools = useMemo(() => (catalog?.tools ?? []).filter(tool =>
    category === 'image' ? tool.category === 'image' : tool.category !== 'image'), [catalog, category])
  const nav = (catalog?.nav ?? []).filter(entry => entry.type === 'tool'
    ? tools.some(tool => tool.kind === entry.kind)
    : entry.members.some(kind => tools.some(tool => tool.kind === kind)))
  const active = useMemo(() => tools.find(tool => tool.kind === activeKind) ?? tools[0], [tools, activeKind])
  const activeGroup = active?.group ? catalog?.groups[active.group] : undefined
  const groupMembers = active?.group
    ? tools.filter(tool => tool.group === active.group)
    : []

  /** 列表里每个工具的展示信息：分类、环境标签、可用状态与搜索文本。 */
  const searchItems = useMemo<ToolSearchItem[]>(() => tools.map((tool) => {
    const facts = toolFacts(tool.kind)
    const modelField = tool.fields.find(field => field.type === 'model' && field.required !== false)
    const modelCount = models === null || modelField?.modelKind === undefined
      ? null
      : fieldOptions(models, modelField.modelKind).length
    return {
      kind: tool.kind,
      title: t(tool.titleKey as CreationKey),
      desc: t(tool.descKey as CreationKey),
      keywords: t(`toolbox.kw.${tool.kind}` as CreationKey),
      categories: facts.categories,
      environments: facts.environments,
      input: inputTag(tool.fields, t),
      availability: toolAvailability({ available: tool.available, needsModel: modelField !== undefined, modelCount }),
    }
  }), [tools, models, t])
  const itemsByKind = useMemo(() => new Map(searchItems.map(item => [item.kind, item])), [searchItems])

  const filtering = normalizeText(query) !== '' || categoryFilter !== 'all'
  const results = useMemo(
    () => filterTools(searchItems, { query, category: categoryFilter, recent }),
    [searchItems, query, categoryFilter, recent],
  )
  const recentKinds = recent.filter(kind => itemsByKind.has(kind)).slice(0, 4)

  const effective = useCallback((field: ToolField): unknown => {
    const current = values[activeKind] ?? {}
    const stored = Object.hasOwn(current, field.key) ? current[field.key] : undefined
    if (field.type === 'model') {
      if (stored === undefined || stored === '' || stored === FOLLOW_MODEL_VALUE) return modelDefault(field)
      return stored
    }
    return stored === undefined ? field.defaultValue : stored
  }, [values, activeKind, models])

  const stageField = active?.fields.find(field => field.key === 'stage' && field.type === 'select')
  const stageOptions = stageField?.options ?? []
  const stageValue = stageField === undefined ? '' : asText(effective(stageField))
  const stageIndex = stageOptions.findIndex(option => option.value === stageValue)
  const stageTask = [...tasks]
    .filter(task => task.kind === activeKind && task.status === 'done' && isRecord(task.input) && asText(task.input.stage) === stageValue)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]

  // Carry the previous stage's editable output forward without overwriting user edits.
  useEffect(() => {
    if (!stageTask || !isRecord(stageTask.result)) return
    const result = stageTask.result
    const patch: Record<string, unknown> = {}
    if (typeof result.plan_json === 'string' && result.plan_json) patch.plan_json = result.plan_json
    if (typeof result.text === 'string' && result.text) patch.script = result.text
    if (Object.keys(patch).length === 0) return
    setValues((current) => {
      const existing = current[activeKind] ?? {}
      const changed = Object.keys(patch).some(key => existing[key] === undefined || existing[key] === '')
      return changed ? { ...current, [activeKind]: { ...patch, ...existing } } : current
    })
  }, [stageTask?.id, activeKind])

  const setField = (key: string, value: unknown): void => {
    setValues(current => ({
      ...current,
      [activeKind]: { ...(current[activeKind] ?? {}), [key]: value },
    }))
  }

  const visibleFields = useMemo(() => {
    if (active === undefined) return []
    return active.fields.filter((field) => {
      if (field.when === undefined) return true
      const value = effective(field)
      if (Object.hasOwn(field.when, 'equals')) return value === field.when.equals
      return Array.isArray(field.when.in) && field.when.in.includes(value)
    })
  }, [active, effective])

  /** Remember a kind so the next visit lists it under 最近使用. */
  const rememberTool = useCallback((kind: string) => {
    setRecent((current) => {
      const next = pushRecentTool(current, kind)
      writeRecentTools(browserStorage(), next)
      return next
    })
  }, [])

  const selectKind = useCallback((kind: string) => {
    // 记下点击前左侧列表的滚动位置：选中后列表内容可能重排（最近使用置顶），
    // 这里把位置恢复回去，用户只看到右侧刷新，左侧导航不跳。
    const scrolled = navRef.current?.scrollTop ?? 0
    setActiveKind(kind)
    rememberTool(kind)
    if (navRef.current !== null) {
      const nav = navRef.current
      requestAnimationFrame(() => { nav.scrollTop = scrolled })
    }
  }, [rememberTool])

  const pickNav = useCallback((entry: CatalogNav) => {
    const kind = entry.type === 'tool' ? entry.kind : (lastMemberByGroup[entry.id] ?? catalog?.groups[entry.id]?.defaultKind ?? entry.members[0])
    if (kind !== undefined) selectKind(kind)
  }, [lastMemberByGroup, catalog, selectKind])

  /** One stable handler for every card: a menu entry id resolves to its tool, anything else is a kind. */
  const navByKey = useMemo(
    () => new Map(nav.map(entry => [entry.type === 'tool' ? entry.kind : entry.id, entry] as const)),
    [nav],
  )
  const pickKey = useCallback((pick: string) => {
    const entry = navByKey.get(pick)
    if (entry === undefined) selectKind(pick)
    else pickNav(entry)
  }, [navByKey, pickNav, selectKind])

  const pickMember = (kind: string): void => {
    if (active?.group) setLastMemberByGroup(current => ({ ...current, [active.group as string]: kind }))
    selectKind(kind)
  }

  const flash = (id: string, message: string): void => {
    setFeedback({ id, message })
  }

  const copy = async (id: string, text: string): Promise<void> => {
    const copied = await copyText(text)
    flash(id, copied ? t('toolbox.copied') : t('toolbox.copyFailed'))
  }
  const upload = async (field: ToolField, files: FileList | readonly File[] | null): Promise<void> => {
    if (files === null || files.length === 0 || !projectId) return
    const batch = Array.from(files).slice(0, field.maxFiles ?? (field.multiple ? 60 : 1))
    setUploading(current => ({ ...current, [field.key]: true }))
    setError('')
    try {
      const uploaded: UploadedFile[] = []
      for (const [index, file] of batch.entries()) {
        // 批量上传逐个进行：进度写进占位文案，大文件时用户知道还在动。
        setUploadProgress(current => ({ ...current, [field.key]: { done: index, total: batch.length } }))
        uploaded.push(await uploadToolFile(projectId, file, file.name))
      }
      const previous = field.multiple && Array.isArray(effective(field)) ? effective(field) as UploadedFile[] : []
      setField(field.key, [...previous, ...uploaded])
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setUploading(current => ({ ...current, [field.key]: false }))
      setUploadProgress(current => ({ ...current, [field.key]: undefined }))
    }
  }

  const removeUpload = (field: ToolField, index: number): void => {
    const current = Array.isArray(effective(field)) ? effective(field) as UploadedFile[] : []
    setField(field.key, current.filter((_, position) => position !== index))
  }

  const reset = (): void => {
    setValues(current => ({ ...current, [activeKind]: {} }))
  }

  /** 提交/取消后立即同步一次任务列表；跟踪器仍是列表的唯一写入者。 */
  const refreshTasks = useCallback((): void => {
    trackingRef.current?.refresh()
  }, [])

  const submit = async (): Promise<void> => {
    if (active === undefined) return
    if (!projectId) {
      setError(t('toolbox.noProject'))
      return
    }
    for (const field of visibleFields) {
      if (field.type !== 'model' || field.required === false) continue
      const value = effective(field)
      if (typeof value !== 'string' || value === '') {
        setError(`${localized(field.label, locale)}：${t('toolbox.modelRequired')}`)
        return
      }
    }
    setBusy(true)
    setError('')
    try {
      const input: Record<string, unknown> = {}
      for (const field of active.fields) {
        const value = effective(field)
        if (value === undefined || value === null || value === '') continue
        if (Array.isArray(value) && value.length === 0) continue
        input[field.key] = value
      }
      await submitTool(projectId, active.kind, input)
      rememberTool(active.kind)
      refreshTasks()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  const cancel = async (id: string): Promise<void> => {
    if (cancelling.includes(id)) return
    setCancelling(current => [...current, id])
    try {
      await cancelTool(id)
      refreshTasks()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setCancelling(current => current.filter(item => item !== id))
    }
  }

  /** 重开：把历史任务的参数载入表单并切回对应工具，项目也跟随任务，避免素材路径错位。 */
  const reuseTask = (task: ToolTask): void => {
    if (!itemsByKind.has(task.kind)) return
    setActiveKind(task.kind)
    setValues(current => ({ ...current, [task.kind]: { ...task.input } }))
    if (task.projectId) setProjectId(task.projectId)
    rememberTool(task.kind)
    flash(task.id, t('toolbox.reused'))
  }

  const toggleResult = (id: string): void => {
    setCollapsed(current => ({ ...current, [id]: current[id] !== true }))
  }

  function optionsFor (kind: ToolField['modelKind']): readonly ToolModelOption[] {
    return fieldOptions(models, kind)
  }

  /**
   * 设置里的默认模型作为打开时的选择展示，不静默套用；
   * 没有配置（或配置的模型已下线）时返回空，让提交显式报“模型必填”，
   * 而不是替用户取目录首项。
   */
  function modelDefault (field: ToolField): string {
    if (field.modelKind === undefined || models === null) return ''
    const configured = models.defaults?.[field.modelKind]
    const options = optionsFor(field.modelKind)
    if (configured && (options.length === 0 || options.some(option => option.id === configured))) return configured
    return ''
  }

  const visibleTasks = taskScope === 'current' ? tasks.filter(task => task.kind === activeKind) : tasks
  // 同一工具已有进行中的任务时不再允许重复提交：重复提交只会产生重复产物与费用。
  const runningKind = tasks.some(task => (task.status === 'queued' || task.status === 'running') && task.kind === activeKind)
  const activeItem = active === undefined ? undefined : itemsByKind.get(active.kind)
  const activeAvailability = activeItem?.availability ?? 'ready'

  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <button type="button" className={styles.ghost} aria-label={t('toolbox.back')} onClick={onBack}>← {t('toolbox.back')}</button>
        <strong className={styles.title}>{t(category === 'image' ? 'toolbox.imageTitle' : 'toolbox.videoTitle')}</strong>
        <label className={styles.project}>
          <span>{t('toolbox.project')}</span>
          <select value={projectId} aria-label={t('toolbox.project')} onChange={(event) =>{  setProjectId(event.target.value) }}>
            <option value="">{t('toolbox.selectProject')}</option>
            {projectId === TOOLS_WORKSPACE_ID || projects.length === 0
              ? <option value={TOOLS_WORKSPACE_ID}>{t('toolbox.toolsWorkspace')}</option>
              : null}
            {projects.map(project => <option key={project.id} value={project.id}>{project.title} · {project.id}</option>)}
          </select>
        </label>
        <button type="button" className={styles.ghost} aria-label={t('toolbox.refresh')} onClick={() =>{  setRefreshKey(value => value + 1); refreshTasks() }}>{t('toolbox.refresh')}</button>
        <button
          type="button"
          className={desktopApps ? `${styles.ghost} ${styles.navActive}` : styles.ghost}
          aria-pressed={desktopApps}
          title={locale.toLowerCase().startsWith('zh') ? '查看可被 Agent 操作的桌面软件（ComfyUI、OBS 等）' : 'See the desktop apps an agent can operate (ComfyUI, OBS, …)'}
          onClick={() =>{  setDesktopApps(value => !value) }}
        >
          {desktopApps ? `← ${desktopAppsLabel}` : desktopAppsLabel}
        </button>
        {aiAgent === undefined ? null : <div className={agentStyles.headerSlot}>{aiAgent.aiAgentButton('media-tools')}</div>}
      </header>

      {error && <div className={styles.error} role="alert">{error}</div>}
      {models?.error && <div className={styles.warn}>{models.error}</div>}

      {desktopApps
        ? <DesktopAppsPage locale={locale} onBack={() =>{  setDesktopApps(false) }} />
        : (
          <div className={styles.body}>
            <nav ref={navRef} className={styles.nav} aria-label={t('toolbox.tools')}>
              <div className={styles.searchRow}>
                <input
                  type="search"
                  className={styles.search}
                  value={query}
                  placeholder={t('toolbox.searchPlaceholder')}
                  aria-label={t('toolbox.searchPlaceholder')}
                  onChange={(event) =>{  setQuery(event.target.value) }}
                />
                {query !== '' && (
                  <button type="button" className={styles.searchClear} aria-label={t('toolbox.searchClear')} onClick={() =>{  setQuery('') }}>×</button>
                )}
              </div>
              <div className={styles.chips} role="group" aria-label={t('toolbox.category')}>
                <button type="button" className={`${styles.chip} ${categoryFilter === 'all' ? styles.chipActive : ''}`} aria-pressed={categoryFilter === 'all'} onClick={() =>{  setCategoryFilter('all') }}>{t('toolbox.category.all')}</button>
                {TOOL_CATEGORIES.map(entry => (
                  <button
                    key={entry.id}
                    type="button"
                    className={`${styles.chip} ${categoryFilter === entry.id ? styles.chipActive : ''}`}
                    aria-pressed={categoryFilter === entry.id}
                    onClick={() =>{  setCategoryFilter(entry.id) }}
                  >
                    {t(entry.labelKey as CreationKey)}
                  </button>
                ))}
              </div>

              {catalog === null && (
                <div className={styles.skeletonList} role="status" aria-busy="true" aria-label={t('toolbox.loading')}>
                  {[0, 1, 2, 3, 4].map(index => <div key={index} className={styles.skeleton} />)}
                </div>
              )}

              {catalog !== null && filtering && (results.length === 0 ? (
                <div className={styles.emptyResult} role="status">
                  <p>{t('toolbox.noMatch')}{query.trim() !== '' ? `「${query.trim()}」` : ''}</p>
                  <p className={styles.emptyHint}>{t('toolbox.noMatchHint')}</p>
                  <button type="button" className={styles.chip} onClick={() => { setQuery(''); setCategoryFilter('all') }}>{t('toolbox.clearFilters')}</button>
                </div>
              ) : results.map(item => (
                <ToolCard
                  key={item.kind}
                  title={item.title}
                  desc={item.desc}
                  tags={itemTags(item, t)}
                  status={item.availability}
                  active={item.kind === activeKind}
                  pick={item.kind}
                  onSelect={pickKey}
                  t={t}
                />
              )))}

              {catalog !== null && !filtering && (
                <>
                  {recentKinds.length > 0 && (
                    <>
                      <div className={styles.groupLabel}>{t('toolbox.recent')}</div>
                      {recentKinds.map((kind) => {
                        const item = itemsByKind.get(kind)
                        if (item === undefined) return null
                        return (
                          <ToolCard
                            key={`recent-${kind}`}
                            title={item.title}
                            desc={item.desc}
                            tags={itemTags(item, t)}
                            status={item.availability}
                            active={kind === activeKind}
                            pick={kind}
                            onSelect={pickKey}
                            t={t}
                          />
                        )
                      })}
                    </>
                  )}
                  <div className={styles.groupLabel}>{t('toolbox.allTools')}</div>
                  {nav.map((entry) => {
                    const key = entry.type === 'tool' ? entry.kind : entry.id
                    const memberKind = entry.type === 'tool'
                      ? entry.kind
                      : (lastMemberByGroup[entry.id] ?? catalog.groups[entry.id]?.defaultKind ?? entry.members[0])
                    const item = memberKind === undefined ? undefined : itemsByKind.get(memberKind)
                    const group = entry.type === 'group' ? catalog.groups[entry.id] : undefined
                    const isActive = entry.type === 'tool' ? activeKind === entry.kind : active?.group === entry.id
                    return (
                      <ToolCard
                        key={key}
                        title={t(entry.titleKey as CreationKey)}
                        desc={entry.type === 'group'
                          ? (group === undefined ? '' : t(group.descKey as CreationKey))
                          : (item?.desc ?? '')}
                        tags={item === undefined ? [] : itemTags(item, t)}
                        status={item?.availability ?? 'ready'}
                        active={isActive}
                        pick={key}
                        onSelect={pickKey}
                        t={t}
                      />
                    )
                  })}
                </>
              )}
            </nav>

            <main className={styles.main}>
              {!projectId && <div className={styles.empty}>{t('toolbox.noProject')}</div>}
              {active === undefined && catalog === null && (
                <section className={styles.card} aria-busy="true" aria-label={t('toolbox.loading')}>
                  <div className={styles.skeletonWide} />
                </section>
              )}
              {active && (
                <section className={styles.card}>
                  <div className={styles.cardHead}>
                    <div>
                      <h2>{t(active.titleKey as CreationKey)}</h2>
                      <p>{t(active.descKey as CreationKey)}</p>
                    </div>
                    {activeAvailability !== 'ready' && <span className={styles.badge}>{availabilityLabel(activeAvailability, t)}</span>}
                  </div>
                  <div className={styles.cardTags}>
                    <span className={styles.tag}>{inputTag(active.fields, t)}</span>
                    {toolFacts(active.kind).environments.map(environment => (
                      <span key={environment} className={styles.tag}>{t(`toolbox.env.${environment}`)}</span>
                    ))}
                    {activeAvailability !== 'ready' && (
                      <span className={`${styles.tag} ${styles.tagWarn}`}>
                        {activeAvailability === 'missing-executor' ? t('toolbox.unavailable') : t('toolbox.noModels')}
                      </span>
                    )}
                  </div>

                  {stageOptions.length > 0 && (
                    <div className={styles.steps}>
                      {stageOptions.map((option, index) => (
                        <span
                          key={option.value}
                          className={`${styles.step} ${option.value === stageValue ? styles.stepActive : ''} ${index < stageIndex ? styles.stepDone : ''}`}
                        >
                          {index + 1}. {localized(option.label, locale)}
                        </span>
                      ))}
                    </div>
                  )}
                  {stageTask !== undefined && (
                    <div className={styles.stageHint}>
                      <span>{t('toolbox.stageCarried')}</span>
                      {stageIndex >= 0 && stageIndex < stageOptions.length - 1 && (
                        <button
                          type="button"
                          className={styles.stageNext}
                          onClick={() =>{  setField('stage', stageOptions[stageIndex + 1]?.value ?? '') }}
                        >
                          {t('toolbox.nextStage')}：{localized(stageOptions[stageIndex + 1]?.label, locale)}
                        </button>
                      )}
                    </div>
                  )}

                  {activeGroup && groupMembers.length > 1 && (
                    <div className={styles.members}>
                      <span>{t(activeGroup.typeLabelKey as CreationKey)}</span>
                      {groupMembers.map(member => (
                        <button
                          key={member.kind}
                          type="button"
                          className={`${styles.member} ${member.kind === active.kind ? styles.memberActive : ''}`}
                          aria-pressed={member.kind === active.kind}
                          onClick={() =>{  pickMember(member.kind) }}
                        >
                          {t(member.titleKey as CreationKey)}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className={styles.form}>
                    {visibleFields.map((field, index) => {
                      const section = field.section !== undefined && (index === 0 || visibleFields[index - 1]?.section?.zh !== field.section.zh)
                        ? <div key={`section-${field.key}`} className={styles.sectionTitle}>{localized(field.section, locale)}</div>
                        : null
                      const value = effective(field)
                      const label = (
                        <label className={styles.label} htmlFor={`toolbox-${field.key}`}>
                          {localized(field.label, locale)}
                          {field.hint && <span className={styles.hint}>{localized(field.hint, locale)}</span>}
                        </label>
                      )
                      let control: ReactElement
                      if (field.type === 'textarea') {
                        control = <textarea id={`toolbox-${field.key}`} rows={4} value={typeof value === 'string' ? value : ''} placeholder={localized(field.placeholder, locale)} onChange={(event) =>{  setField(field.key, event.target.value) }} />
                      } else if (field.type === 'select') {
                        control = (
                          <select id={`toolbox-${field.key}`} value={typeof value === 'string' ? value : ''} onChange={(event) =>{  setField(field.key, event.target.value) }}>
                            {field.options?.map(option => (
                              <option key={option.value} value={option.value}>{localized(option.label, locale)}</option>
                            ))}
                          </select>
                        )
                      } else if (field.type === 'switch') {
                        control = <input id={`toolbox-${field.key}`} type="checkbox" checked={value === true} onChange={(event) =>{  setField(field.key, event.target.checked) }} />
                      } else if (field.type === 'number') {
                        control = <input id={`toolbox-${field.key}`} type="number" min={field.min} max={field.max} step={field.step} value={typeof value === 'number' ? value : ''} onChange={(event) =>{  setField(field.key, event.target.value === '' ? undefined : Number(event.target.value)) }} />
                      } else if (field.type === 'model') {
                        const options = optionsFor(field.modelKind)
                        const fallback = modelDefault(field)
                        const stored = typeof value === 'string' && value !== '' ? value : ''
                        const selected = stored === '' ? FOLLOW_MODEL_VALUE : stored
                        const resolved = selected === FOLLOW_MODEL_VALUE ? fallback : selected
                        const merged = resolved !== '' && !options.some(option => option.id === resolved)
                          ? [{ id: resolved, name: resolved }, ...options]
                          : options
                        const chosen = options.find(option => option.id === resolved) ?? { id: resolved, name: resolved }
                        const { channel } = splitModelChoice(chosen)
                        const source = selected === FOLLOW_MODEL_VALUE ? t('toolbox.modelFromSettings') : t('toolbox.modelSelected')
                        const hint = options.length === 0
                          ? t('toolbox.noModels')
                          : `${source} · ${t('toolbox.modelChannel')}: ${channel || t('toolbox.modelChannelUnknown')}`
                        control = (
                          <>
                            <select id={`toolbox-${field.key}`} value={selected} onChange={(event) =>{  setField(field.key, event.target.value) }}>
                              <option value={FOLLOW_MODEL_VALUE}>{t('toolbox.modelFollow')}</option>
                              {merged.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                            </select>
                            <span className={styles.modelHint}>{hint}</span>
                          </>
                        )
                      } else if (field.type === 'upload') {
                        const files = Array.isArray(value) ? value as UploadedFile[] : []
                        const accept = acceptAttr(field.accept)
                        // 拖入的文件按扩展名/类型过滤：不接受的文件直接忽略，并说明原因。
                        const onDrop = (event: React.DragEvent): void => {
                          event.preventDefault()
                          setDragOver(current => ({ ...current, [field.key]: false }))
                          const dropped = Array.from(event.dataTransfer.files)
                          const accepted = dropped.filter(file => accept === '' || accept.split(',').some(rule => {
                            const trimmed = rule.trim()
                            return trimmed.endsWith('/*') ? file.type.startsWith(trimmed.slice(0, -1)) : file.type === trimmed
                          }))
                          if (accepted.length === 0 && dropped.length > 0) {
                            setError(t('toolbox.dropRejected'))
                            return
                          }
                          void upload(field, accepted)
                        }
                        control = (
                          <div
                            className={`${styles.upload} ${dragOver[field.key] ? styles.dragOver : ''}`}
                            onDragOver={(event) => { event.preventDefault(); setDragOver(current => current[field.key] ? current : { ...current, [field.key]: true }) }}
                            onDragLeave={() => { setDragOver(current => ({ ...current, [field.key]: false })) }}
                            onDrop={onDrop}
                          >
                            <label className={styles.uploadButton}>
                              {uploading[field.key]
                                ? (uploadProgress[field.key] === undefined ? t('toolbox.uploading') : `${t('toolbox.uploading')} ${uploadProgress[field.key]?.done ?? 0}/${uploadProgress[field.key]?.total ?? 0}`)
                                : t('toolbox.chooseFile')}
                              <input type="file" accept={accept} multiple={field.multiple} aria-label={localized(field.label, locale)} onChange={(event) => { void upload(field, event.target.files); event.target.value = '' }} />
                            </label>
                            <span className={styles.dropHint}>{t('toolbox.dropHint')}</span>
                            <div className={styles.files}>
                              {files.map((file, fileIndex) => (
                                <span key={`${file.relative}-${fileIndex}`} className={styles.file}>
                                  <a href={file.url} target="_blank" rel="noreferrer">{file.name || file.relative}</a>
                                  <button type="button" aria-label={`${t('toolbox.remove')} ${file.name || file.relative}`} onClick={() =>{  removeUpload(field, fileIndex) }}>{t('toolbox.remove')}</button>
                                </span>
                              ))}
                            </div>
                          </div>
                        )
                      } else if (field.type === 'box') {
                        control = <input id={`toolbox-${field.key}`} type="text" value={typeof value === 'string' ? value : ''} placeholder="x,y,width,height (0-1)" onChange={(event) =>{  setField(field.key, event.target.value) }} />
                      } else {
                        control = <input id={`toolbox-${field.key}`} type="text" value={typeof value === 'string' ? value : ''} placeholder={localized(field.placeholder, locale)} onChange={(event) =>{  setField(field.key, event.target.value) }} />
                      }
                      return (
                        <div key={field.key} className={styles.field}>
                          {section}
                          {label}
                          {control}
                        </div>
                      )
                    })}
                  </div>

                  <div className={styles.actions}>
                    <button type="button" className={styles.primary} disabled={busy || runningKind || !active.available || !projectId} title={runningKind ? t('toolbox.submitRunning') : undefined} onClick={() => { void submit() }}>
                      {busy ? '…' : runningKind ? t('toolbox.submitRunning') : t('toolbox.submit')}
                    </button>
                    <button type="button" className={styles.ghost} onClick={reset}>{t('toolbox.reset')}</button>
                  </div>
                </section>
              )}

              <section className={styles.card}>
                <div className={styles.cardHead}>
                  <h2>{t('toolbox.tasks')}</h2>
                  <div className={styles.chips} role="group" aria-label={t('toolbox.taskScope')}>
                    <button
                      type="button"
                      className={`${styles.chip} ${taskScope === 'current' ? styles.chipActive : ''}`}
                      aria-pressed={taskScope === 'current'}
                      onClick={() =>{  setTaskScope('current') }}
                    >
                      {t('toolbox.taskScope.current')}
                    </button>
                    <button
                      type="button"
                      className={`${styles.chip} ${taskScope === 'all' ? styles.chipActive : ''}`}
                      aria-pressed={taskScope === 'all'}
                      onClick={() =>{  setTaskScope('all') }}
                    >
                      {t('toolbox.taskScope.all')} ({tasks.length})
                    </button>
                  </div>
                </div>
                {visibleTasks.length === 0 && <div className={styles.empty}>{t('toolbox.noTasks')}</div>}
                {visibleTasks.map((task) => {
                  const total = Math.max(1, task.progress.total)
                  const percent = Math.min(100, Math.round(task.progress.done * 100 / total))
                  const title = itemsByKind.get(task.kind)?.title ?? task.kind
                  const reason = taskFailureText(task)
                  const open = collapsed[task.id] !== true
                  const running = task.status === 'running' || task.status === 'queued'
                  return (
                    <article key={task.id} className={styles.task}>
                      <div className={styles.taskHead}>
                        <TaskStatusLabel status={task.status} t={t} />
                        {taskScope === 'all' && <span className={styles.taskTool}>{title}</span>}
                        <span className={styles.taskMeta}>{new Date(task.createdAt).toLocaleString()} · {task.progress.label}</span>
                        <div className={styles.taskActions}>
                          <button
                            type="button"
                            className={styles.ghost}
                            disabled={!itemsByKind.has(task.kind)}
                            aria-label={`${t('toolbox.reuse')}：${title}`}
                            onClick={() =>{  reuseTask(task) }}
                          >
                            {t('toolbox.reuse')}
                          </button>
                          <button
                            type="button"
                            className={styles.ghost}
                            aria-label={`${t('toolbox.copyParams')}：${title}`}
                            onClick={() => { void copy(task.id, JSON.stringify(task.input, null, 2)) }}
                          >
                            {t('toolbox.copyParams')}
                          </button>
                          {running && (
                            <button type="button" className={styles.ghost} disabled={cancelling.includes(task.id)} aria-busy={cancelling.includes(task.id)} aria-label={`${t('toolbox.cancel')}：${title}`} onClick={() => { void cancel(task.id) }}>{cancelling.includes(task.id) ? t('toolbox.cancelling') : t('toolbox.cancel')}</button>
                          )}
                          {task.result !== undefined && (
                            <button type="button" className={styles.ghost} aria-expanded={open} onClick={() =>{  toggleResult(task.id) }}>
                              {open ? t('toolbox.hideResult') : t('toolbox.viewResult')}
                            </button>
                          )}
                        </div>
                      </div>
                      <div className={styles.progress}><span style={{ width: `${percent}%` }} /></div>
                      {feedback !== null && feedback.id === task.id && <div className={styles.feedback} role="status">{feedback.message}</div>}
                      {reason !== '' && (
                        <div className={styles.taskError}>
                          <span className={styles.taskErrorText}>{reason}</span>
                          <button type="button" className={styles.ghost} aria-label={`${t('toolbox.copyError')}：${title}`} onClick={() => { void copy(`${task.id}-error`, reason) }}>{t('toolbox.copyError')}</button>
                        </div>
                      )}
                      {feedback !== null && feedback.id === `${task.id}-error` && <div className={styles.feedback} role="status">{feedback.message}</div>}
                      {open && <ResultView task={task} t={t} projectId={projectId} />}
                    </article>
                  )
                })}
              </section>
            </main>
          </div>
        )}
    </div>
  )
}




