/**
 * 「我的任务」：本机任务与平台下发任务同表显示，带来源与状态。
 * 版式对齐自动化任务页（ui-schedule TaskManagerPage）：页头 + 新建、状态筛选带、
 * 搜索框、行式列表（glyph/标题/元信息行）与居中空白态；用户可以关掉未结束的任务。
 */
import { createElement as h, useMemo, useState, useEffect, type ChangeEvent } from 'react'
import clsx from 'clsx'
import {
  Button, Input, IconChecklistOutlineRegular, IconCloseOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './task-board.module.css'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LinkKey } from '../locales.ts'

/** 本面板的文案键类型：由注册处把绑定好的 t 传进来。 */
type TranslateLink = Translate<LinkKey>

/** 链路接口（/api/platform/link/*）返回的 JSON 对象；面板只读它用到的字段。 */
type LinkRecord = Record<string, unknown>

function recordOf(value: unknown): LinkRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as LinkRecord : {}
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

async function api(t: TranslateLink, action: string, payload: Record<string, unknown> = {}): Promise<LinkRecord> {
  const res = await fetch('/api/platform/link/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: action, ...payload }),
  })
  const data: unknown = await res.json().catch((): null => null)
  const fields = recordOf(data)
  if (!data || fields.error) throw new Error(textOf(fields.error) || t('tasks.requestFailed'))
  return fields
}

const STATUS: Record<string, { key: LinkKey; className?: string | undefined }> = {
  queued: { key: 'tasks.status.queued' },
  running: { key: 'tasks.status.running', className: css.statusRunning },
  paused: { key: 'tasks.status.paused' },
  done: { key: 'tasks.status.done', className: css.statusDone },
  failed: { key: 'tasks.status.failed', className: css.statusFailed },
  canceled: { key: 'tasks.status.canceled' },
}

const OPEN = ['queued', 'running']
const FINISHED = ['done', 'failed', 'canceled']
const FILTERS = [
  { id: 'open', key: 'tasks.filter.open' },
  { id: 'paused', key: 'tasks.filter.paused' },
  { id: 'ended', key: 'tasks.filter.ended' },
  { id: 'all', key: 'tasks.filter.all' },
] as const

type FilterId = (typeof FILTERS)[number]['id']

function matchesFilter(status: string, filter: FilterId): boolean {
  if (filter === 'all') return true
  if (filter === 'paused') return status === 'paused'
  if (filter === 'ended') return FINISHED.includes(status)
  return OPEN.includes(status)
}

/** 一行任务：标题为主行，来源/状态/时间为元信息行，未结束时右侧可关闭。 */
function TaskRow({ task, busy, onClose, t }: { task: LinkRecord; busy: boolean; onClose: (id: string) => void; t: TranslateLink }) {
  const known = STATUS[textOf(task.status)]
  const statusText = known === undefined ? textOf(task.status) || t('tasks.unknown') : t(known.key)
  const ended = FINISHED.includes(textOf(task.status))
  const source = textOf(task.sourceLabel) || (task.source === 'platform' ? t('tasks.source.platform') : t('tasks.source.local'))
  const stamp = textOf(task.updatedAt).slice(0, 16).replace('T', ' ')
  return h('li', null,
    h('div', { className: clsx(css.row, ended && css.endedRow) },
      h(IconChecklistOutlineRegular, { size: 16, className: css.rowGlyph }),
      h('span', { className: css.rowContent },
        h('span', { className: css.rowTitle }, textOf(task.title) || t('tasks.untitled')),
        h('span', { className: css.rowSummary },
          h('span', { className: css.metadata }, source),
          h('span', { className: clsx(css.metadata, known?.className) }, statusText),
          stamp ? h('span', { className: css.metadata }, stamp) : null,
          textOf(task.progress) ? h('span', { className: css.metadata }, textOf(task.progress).slice(0, 80)) : null,
          textOf(task.detail) ? h('span', { className: css.metadata }, textOf(task.detail).slice(0, 80)) : null)),
      ended ? null : h('button', {
        type: 'button', className: css.rowAction, disabled: busy,
        onClick: () => { onClose(textOf(task.id)) },
      }, t('tasks.close'))))
}

/** 面板形态参数。 */
export interface TaskBoardProps {
  /** 设置卡片渲染：去掉整页留白，其余版式一致。 */
  compact?: boolean
  /** 新建任务：跳转到新的 Agent 会话，任务经 awbotdsh_mytask 工具创建。 */
  onNewTask?: () => void
  /** 本命名空间的翻译函数。 */
  t: TranslateLink
}

/**
 * 我的任务面板。
 * @param props - 形态参数与文案函数。
 * @returns 面板内容。
 */
export function TaskBoardPanel(props: TaskBoardProps) {
  const { t } = props
  const compact = props.compact === true
  const onNewTask = props.onNewTask
  const [tasks, setTasks] = useState<LinkRecord[]>([])
  const [filter, setFilter] = useState<FilterId>('open')
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')

  const load = async (): Promise<void> => {
    try {
      const data = await api(t, 'tasks')
      setTasks(Array.isArray(data.list) ? data.list.map(entry => recordOf(entry)) : [])
      setError('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : textOf(reason))
    }
  }
  useEffect(() => {
    void load()
    const timer = setInterval(() => { void load() }, 5000)
    return () => { clearInterval(timer) }
  }, [])

  const close = async (id: string): Promise<void> => {
    setBusy(id)
    setError('')
    try {
      await api(t, 'tasks/cancel', { id })
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : textOf(reason))
    } finally {
      setBusy('')
    }
  }

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return tasks.filter(task => matchesFilter(textOf(task.status), filter))
      .filter(task => !needle || textOf(task.title).toLowerCase().includes(needle))
  }, [tasks, filter, search])
  const endedCount = useMemo(() => tasks.filter(task => FINISHED.includes(textOf(task.status))).length, [tasks])

  const emptyTitle = search.trim() !== '' ? t('tasks.empty.search')
    : filter === 'ended' ? t('tasks.empty.ended')
      : filter === 'paused' ? t('tasks.empty.paused')
        : filter === 'open' ? t('tasks.empty.open') : t('tasks.empty.all')

  const heading = h('div', { className: css.pageHeading },
    h('h1', null, t('tasks.title')),
    h('div', { className: css.creationActions },
      onNewTask === undefined ? null : h(Button, {
        variant: 'primary', size: 'sm', className: css.headerAction, icon: h(IconPlusOutlineRegular, { size: 13 }),
        onClick: () => { onNewTask() },
      }, t('tasks.new'))))
  const filterTabs = h('div', { className: css.filters },
    h('div', { className: css.filterTabs, role: 'group', 'aria-label': t('tasks.filterLabel') },
      FILTERS.map(tab => h('button', {
        key: tab.id, type: 'button',
        className: clsx(css.filterTab, filter === tab.id && css.filterTabActive),
        'aria-pressed': filter === tab.id,
        onClick: () => { setFilter(tab.id) },
      }, t(tab.key)))))
  const searchField = h(Input, {
    type: 'search', icon: h(IconSearchOutlineRegular, null), 'aria-label': t('tasks.searchLabel'),
    placeholder: t('tasks.searchPlaceholder'), value: search,
    onChange: (event: ChangeEvent<HTMLInputElement>) => { setSearch(event.target.value) },
  })
  const searchClear = search === '' ? null : h(Button, {
    size: 'sm', className: css.searchClear, 'aria-label': t('tasks.clearSearch'),
    onClick: () => { setSearch('') },
  }, h(IconCloseOutlineRegular, null))
  const searchTools = h('div', { className: css.searchTools },
    h('div', { className: css.searchField }, searchField, searchClear),
    endedCount > 0 && filter !== 'ended' ? h('span', { className: css.metadata }, t('tasks.endedCount', { count: endedCount })) : null)
  const errorNotice = error === '' ? null : h('div', { className: clsx(css.notice, css.noticeError), role: 'alert' }, h('p', null, error))
  const emptyState = rows.length === 0 ? h('div', { className: css.empty, role: 'status' },
    h(IconChecklistOutlineRegular, { size: 24, className: css.emptyGlyph }),
    h('h2', null, emptyTitle)) : null
  const list = h('div', { className: css.list },
    emptyState,
    h('ul', { className: css.listRows, 'aria-label': t('tasks.listLabel') },
      rows.map(task => h(TaskRow, { key: textOf(task.id), task, busy: !!busy, onClose: (id: string) => void close(id), t }))))

  return h('section', { className: compact ? css.compact : css.page, 'aria-label': t('tasks.title') },
    h('div', { className: css.listPane },
      h('div', { className: css.pageScroll },
        h('div', { className: css.pageContent },
          heading, filterTabs, searchTools, errorNotice, list))))
}

/** 设置卡片形态：与应用设置里其它卡片一致的紧凑呈现。 */
export function TaskBoardCard({ t, onNewTask }: { t: TranslateLink; onNewTask?: (() => void) | undefined }): ReturnType<typeof h> {
  return TaskBoardPanel({ compact: true, t, ...(onNewTask === undefined ? {} : { onNewTask }) })
}
