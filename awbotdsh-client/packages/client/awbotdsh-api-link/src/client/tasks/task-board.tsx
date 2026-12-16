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

/** 两个分组页签：个人任务（自建 / 平台同步给我）与系统任务（Agent 与插件执行）。 */
const GROUPS = [
  { id: 'personal', key: 'tasks.group.personal' },
  { id: 'system', key: 'tasks.group.system' },
] as const

type GroupId = (typeof GROUPS)[number]['id']

/** 旧记录可能没有 group：按来源回退，与任务板读盘口径一致。 */
function groupOf(task: LinkRecord): GroupId {
  const group = textOf(task.group)
  if (group === 'personal' || group === 'system') return group
  const source = textOf(task.source)
  return source === 'platform' || source === 'system' ? 'system' : 'personal'
}

function matchesFilter(status: string, filter: FilterId): boolean {
  if (filter === 'all') return true
  if (filter === 'paused') return status === 'paused'
  if (filter === 'ended') return FINISHED.includes(status)
  return OPEN.includes(status)
}

/** 一行任务：标题为主行，来源/状态/时间为元信息行，未结束时右侧可办结或关闭。 */
function TaskRow({ task, busy, onSettle, onClose, t }: {
  task: LinkRecord
  busy: boolean
  onSettle: (id: string, status: 'done' | 'failed') => void
  onClose: (id: string) => void
  t: TranslateLink
}) {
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
      ended ? null : h('span', { className: css.rowActions },
        h('button', {
          type: 'button', className: css.rowAction, disabled: busy,
          onClick: () => { onSettle(textOf(task.id), 'done') },
        }, t('tasks.markDone')),
        h('button', {
          type: 'button', className: css.rowAction, disabled: busy,
          onClick: () => { onSettle(textOf(task.id), 'failed') },
        }, t('tasks.markFailed')),
        h('button', {
          type: 'button', className: css.rowAction, disabled: busy,
          onClick: () => { onClose(textOf(task.id)) },
        }, t('tasks.close')))))
}

/** 面板形态参数。 */
export interface TaskBoardProps {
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
  const onNewTask = props.onNewTask
  const [tasks, setTasks] = useState<LinkRecord[]>([])
  const [group, setGroup] = useState<GroupId>('personal')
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

  const settle = async (id: string, status: 'done' | 'failed'): Promise<void> => {
    setBusy(id)
    setError('')
    try {
      await api(t, 'tasks/settle', { id, status })
      await load()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : textOf(reason))
    } finally {
      setBusy('')
    }
  }

  const grouped = useMemo(() => tasks.filter(task => groupOf(task) === group), [tasks, group])
  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return grouped.filter(task => matchesFilter(textOf(task.status), filter))
      .filter(task => !needle || textOf(task.title).toLowerCase().includes(needle))
  }, [grouped, filter, search])
  const endedCount = useMemo(() => grouped.filter(task => FINISHED.includes(textOf(task.status))).length, [grouped])
  const groupOpen = useMemo(() => {
    const counts: Record<GroupId, number> = { personal: 0, system: 0 }
    for (const task of tasks) {
      if (!FINISHED.includes(textOf(task.status))) counts[groupOf(task)] += 1
    }
    return counts
  }, [tasks])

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
    h('div', { className: css.filterTabs, role: 'tablist', 'aria-label': t('tasks.groupLabel') },
      GROUPS.map(tab => h('button', {
        key: tab.id, type: 'button', role: 'tab',
        className: clsx(css.filterTab, group === tab.id && css.filterTabActive),
        'aria-selected': group === tab.id,
        onClick: () => { setGroup(tab.id) },
      }, groupOpen[tab.id] > 0 ? `${t(tab.key)}（${groupOpen[tab.id]}）` : t(tab.key)))),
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
      rows.map(task => h(TaskRow, { key: textOf(task.id), task, busy: !!busy, onSettle: (id: string, status: 'done' | 'failed') => void settle(id, status), onClose: (id: string) => void close(id), t }))))

  return h('section', { className: css.page, 'aria-label': t('tasks.title') },
    h('div', { className: css.listPane },
      h('div', { className: css.pageScroll },
        h('div', { className: css.pageContent },
          heading, filterTabs, searchTools, errorNotice, list))))
}
