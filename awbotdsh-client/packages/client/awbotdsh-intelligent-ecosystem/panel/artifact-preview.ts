// 产物工作台与统一预览器：聚合并预览本插件生成的 Word / Excel / PPT / PDF / 思维导图 / 流程图 /
// 原型 / 演示画布 / 多维表格 / 备忘录 / 图片，支持多文档 tab、搜索筛选、历史、重命名删除、
// 图片查看与标注、OCR，以及把产物添加到对话。
// 独立脚本，由 app 命名空间安装；接口走 /api/intelligent-work/daily/*
import type { PanelKit } from './types/kit.ts'

if (!(window as any).AwbotdshInsightArtifactPreview) (function () {
  'use strict'

  /** localStorage：产物 tab 池按会话隔离，最多保留 20 个。 */
  var TABS_KEY_PREFIX = 'awbotdsh.art.tabs.'
  var MAX_TABS = 20

  interface ArtifactTab {
    key: string
    kind: string
    rawId: string
    title: string
  }

  interface ArtifactPreviewState {
    loading: boolean
    error: string
    items: any[] | null
    counts: Record<string, number>
    total: number
    kind: string
    query: string
    /** 当前预览的产物 key：`kind:rawId`。 */
    selected: string
    tabs: ArtifactTab[]
    activeTab: string
    detail: any
    detailLoading: boolean
    detailError: string
    historyOpen: boolean
    history: any[]
    historyLoading: boolean
    ocrBusy: boolean
    ocrText: string
    ocrError: string
    editingImage: boolean
    editTool: string
    editColor: string
    editWidth: number
    /** 图片查看器状态：缩放、旋转、翻转、平移。 */
    zoom: number
    rotate: number
    flip: boolean
    tx: number
    ty: number
    fullscreen: boolean
    busy: boolean
    sessionId: string
    searchTimer: any
    /** 进行中的列表请求：并发调用复用同一个 Promise，避免重绘触发重复请求。 */
    listPending: Promise<void> | null
    /** 进行中列表请求的参数摘要：筛选条件变了要等在途请求结束后按新条件再取一次。 */
    listPendingKey: string
  }

  var S: ArtifactPreviewState = {
    loading: false,
    error: '',
    // null 表示尚未加载：首次进入工作台页时自动取数一次。
    items: null,
    counts: {},
    total: 0,
    kind: 'all',
    query: '',
    selected: '',
    tabs: [],
    activeTab: '',
    detail: null,
    detailLoading: false,
    detailError: '',
    historyOpen: false,
    history: [],
    historyLoading: false,
    ocrBusy: false,
    ocrText: '',
    ocrError: '',
    editingImage: false,
    editTool: 'pen',
    editColor: '#e11d48',
    editWidth: 3,
    zoom: 1,
    rotate: 0,
    flip: false,
    tx: 0,
    ty: 0,
    fullscreen: false,
    busy: false,
    sessionId: '',
    searchTimer: null,
    listPending: null as Promise<void> | null,
    listPendingKey: '',
  }

  /** 已知类型集合：展示名称走字典 `art.kind.<kind>`，未知类型原样显示。 */
  var KIND_KEYS: Record<string, string> = {
    word: 'art.kind.word', excel: 'art.kind.excel', ppt: 'art.kind.ppt', pdf: 'art.kind.pdf',
    mindmap: 'art.kind.mindmap', flowchart: 'art.kind.flowchart', prototype: 'art.kind.prototype',
    presentation: 'art.kind.presentation', table: 'art.kind.table', memo: 'art.kind.memo',
    image: 'art.kind.image', code: 'art.kind.code', creation: 'art.kind.creation',
  }

  function formatBytes (value: any): string {
    var bytes = Number(value) || 0
    if (bytes <= 0) return ''
    if (bytes < 1024) return bytes + ' B'
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
    return (bytes / 1024 / 1024).toFixed(1) + ' MB'
  }

  function parseKey (key: string): { kind: string; rawId: string } {
    var cut = key.indexOf(':')
    if (cut < 0) return { kind: '', rawId: key }
    return { kind: key.slice(0, cut), rawId: key.slice(cut + 1) }
  }

  function makeKey (kind: string, rawId: any): string {
    return String(kind || '') + ':' + String(rawId === undefined || rawId === null ? '' : rawId)
  }

  function errorText (error: any): string {
    return error && error.message ? String(error.message) : String(error)
  }

  function install (kit: PanelKit) {
    var h = kit.h
    var t = kit.t
    var toast = kit.toast
    var confirmDialog = kit.confirmDialog
    var showModal = kit.showModal

    /** 类型展示名：已知类型走字典 `art.kind.<kind>`，未知类型原样显示。 */
    function kindLabel (kind: string): string {
      var key = KIND_KEYS[kind]
      if (key) return t(key)
      return kind || t('art.kind.other')
    }

    function root (): HTMLElement | null {
      return document.getElementById('app')
    }

    /** 只在本页已渲染时重绘，避免在别的工具页上把用户拉回来。 */
    function refreshIfVisible (): void {
      if (document.querySelector('.art-page')) kit.render()
    }

    /** 当前会话 id：由宿主 agent-context 广播（用于导出到会话工作区）。 */
    function currentSessionId (): string {
      return S.sessionId || ''
    }

    function atomically (fn: () => Promise<any>, done?: (value: any) => void): Promise<any> {
      S.busy = true
      refreshIfVisible()
      return fn().then(function (value) {
        if (done) done(value)
        return value
      }).catch(function (error) {
        S.error = errorText(error)
        toast(errorText(error), 'error')
        throw error
      }).finally(function () {
        S.busy = false
        refreshIfVisible()
      })
    }

    // 图片查看器与标注编辑器是独立脚本（panel/artifact-image.ts）；脚本缺失时给出可行动提示。
    var imageTools = (window as any).AwbotdshInsightArtifactImage
      ? (window as any).AwbotdshInsightArtifactImage.install(kit, {
        state: S,
        refresh: refreshIfVisible,
        itemList: itemList,
        loadArtifacts: loadArtifacts,
        openArtifact: openArtifact,
        atomically: atomically,
      })
      : null

    /* ------------------------------------------------------------ tab 池 */

    function storageKey (): string {
      return TABS_KEY_PREFIX + (currentSessionId() || 'local')
    }

    function parseStoredTabs (raw: string | null): { tabs: ArtifactTab[]; activeTab: string } {
      if (!raw) return { tabs: [], activeTab: '' }
      try {
        var parsed = JSON.parse(raw)
        var tabs = parsed && Array.isArray(parsed.tabs)
          ? parsed.tabs.filter(function (item: any) { return item && typeof item.key === 'string' && item.kind && item.rawId !== undefined }).slice(0, MAX_TABS)
          : []
        var activeTab = parsed && typeof parsed.activeTab === 'string' && tabs.some(function (tab: any) { return tab.key === parsed.activeTab })
          ? parsed.activeTab
          : ''
        return { tabs: tabs, activeTab: activeTab }
      } catch (error) {
        return { tabs: [], activeTab: '' }
      }
    }

    function loadTabs (): void {
      try {
        var current = parseStoredTabs(window.localStorage.getItem(storageKey()))
        // 宿主会话 id 刚到达时：如果当前会话没有历史页签、而会话到达前已在本地页签里打开过产物，
        // 把这批页签迁到当前会话并清掉本地键，避免刚打开的产物被切换会话清空。
        if (current.tabs.length === 0 && currentSessionId()) {
          var local = parseStoredTabs(window.localStorage.getItem(TABS_KEY_PREFIX + 'local'))
          if (local.tabs.length) {
            current = local
            window.localStorage.setItem(storageKey(), JSON.stringify(local))
            window.localStorage.removeItem(TABS_KEY_PREFIX + 'local')
          }
        }
        S.tabs = current.tabs
        S.activeTab = current.activeTab
      } catch (error) {
        S.tabs = []
        S.activeTab = ''
      }
    }

    function persistTabs (): void {
      try {
        window.localStorage.setItem(storageKey(), JSON.stringify({ tabs: S.tabs.slice(0, MAX_TABS), activeTab: S.activeTab }))
      } catch (error) { /* 隐私模式或配额不足时静默。 */ }
    }

    // 首次渲染前先恢复上次会话的页签（无会话 id 时是 local 池；会话 id 到达后 loadTabs 会迁移）。
    loadTabs()
    if (S.activeTab) {
      S.selected = S.activeTab
      void loadDetail(S.activeTab)
    }

    function itemList (): any[] {
      return Array.isArray(S.items) ? S.items : []
    }

    function tabTitleOf (key: string): string {
      var found = itemList().find(function (item) { return item.id === key })
      if (found) return String(found.title || key)
      var detail = S.detail && S.detail.id === key ? S.detail : null
      if (detail) return String(detail.title || key)
      var tab = S.tabs.find(function (item) { return item.key === key })
      return tab && tab.title ? tab.title : key
    }

    /** 打开一个产物：按 `kind:rawId` 去重，已存在只激活；更新 tab 标题并持久化。 */
    function openArtifact (kind: string, rawId: any, options?: { reveal?: boolean }): void {
      var k = String(kind || '').trim()
      var id = rawId === undefined || rawId === null ? '' : String(rawId)
      if (!k || id === '') return
      var key = makeKey(k, id)
      var item = itemList().find(function (entry) { return entry.id === key })
      var existing = S.tabs.find(function (tab) { return tab.key === key })
      if (!existing) {
        S.tabs.push({ key: key, kind: k, rawId: id, title: item ? String(item.title || '') : '' })
        if (S.tabs.length > MAX_TABS) S.tabs = S.tabs.slice(S.tabs.length - MAX_TABS)
      } else if (item && item.title) {
        existing.title = String(item.title)
      }
      S.activeTab = key
      S.selected = key
      S.detail = item || null
      S.detailError = ''
      S.historyOpen = false
      S.history = []
      S.ocrText = ''
      S.ocrError = ''
      S.editingImage = false
      if (imageTools) imageTools.resetTransform()
      persistTabs()
      loadDetail(key)
      if (options && options.reveal) kit.render()
      else refreshIfVisible()
    }

    function closeTab (key: string): void {
      var index = S.tabs.findIndex(function (tab) { return tab.key === key })
      if (index < 0) return
      S.tabs.splice(index, 1)
      if (S.activeTab === key) {
        var next = S.tabs[Math.min(index, S.tabs.length - 1)]
        S.activeTab = next ? next.key : ''
        S.selected = S.activeTab
        if (next) loadDetail(next.key)
        else { S.detail = null; S.detailError = '' }
      }
      S.editingImage = false
      persistTabs()
      refreshIfVisible()
    }

    /* ------------------------------------------------------------ 数据加载 */

    function loadArtifacts (options?: { keepSelection?: boolean }): Promise<void> {
      var keep = options && options.keepSelection === true
      var params: Record<string, unknown> = { limit: 500 }
      if (S.kind && S.kind !== 'all') params.kind = S.kind
      if (S.query && S.query.trim()) params.q = S.query.trim()
      var key = JSON.stringify(params)
      // 并发去重：页面渲染会在 items 为 null 时自动触发加载，而加载本身会触发重绘，
      // 不去重会在请求返回前反复发请求；失败后 S.items 仍为 null，也靠这里避免无限重试。
      if (S.listPending) {
        // 参数没变直接复用；参数变了（用户改了筛选 / 搜索）等当前请求结束后再按新条件取一次。
        if (S.listPendingKey === key) return S.listPending
        return S.listPending.then(function () { return loadArtifacts(options) })
      }
      S.loading = true
      S.error = ''
      S.listPendingKey = key
      var pending = kit.apiGet('daily/artifacts/list', params).then(function (result: any) {
        var items: any[] = Array.isArray(result && result.items) ? result.items : []
        S.items = items
        S.counts = result && result.counts && typeof result.counts === 'object' ? result.counts : {}
        S.total = Number(result && result.total) || items.length
        S.loading = false
        // 列表刷新后同步 tab 标题（重命名后 tab 也跟着变）。
        S.tabs.forEach(function (tab) {
          var item = itemList().find(function (entry: any) { return entry.id === tab.key })
          if (item && item.title) tab.title = String(item.title)
        })
        if (S.activeTab) persistTabs()
      }).catch(function (error) {
        S.loading = false
        S.error = errorText(error)
      }).finally(function () {
        S.listPending = null
        S.listPendingKey = ''
        refreshIfVisible()
      })
      S.listPending = pending
      if (!keep) refreshIfVisible()
      return pending
    }

    function loadDetail (key: string): Promise<void> {
      var parsed = parseKey(key)
      if (!parsed.kind || !parsed.rawId) return Promise.resolve()
      S.detailLoading = true
      S.detailError = ''
      if (S.selected === key) refreshIfVisible()
      return kit.apiGet('daily/artifacts/get', { kind: parsed.kind, id: parsed.rawId }).then(function (result: any) {
        if (S.selected !== key) return
        S.detailLoading = false
        S.detail = result || null
        if (!result) S.detailError = t('art.notFound')
        else if (result.title) {
          var tab = S.tabs.find(function (item) { return item.key === key })
          if (tab) { tab.title = String(result.title); persistTabs() }
        }
        refreshIfVisible()
      }).catch(function (error) {
        if (S.selected !== key) return
        S.detailLoading = false
        S.detailError = errorText(error)
        refreshIfVisible()
      })
    }

    function loadHistory (key: string): Promise<void> {
      var parsed = parseKey(key)
      S.historyOpen = true
      S.historyLoading = true
      S.history = []
      refreshIfVisible()
      return kit.apiGet('daily/artifacts/history', { kind: parsed.kind, id: parsed.rawId }).then(function (rows: any) {
        S.history = Array.isArray(rows) ? rows : []
        S.historyLoading = false
        refreshIfVisible()
      }).catch(function (error) {
        S.historyLoading = false
        S.history = []
        toast(errorText(error), 'error')
        refreshIfVisible()
      })
    }

    /* ------------------------------------------------------------ 宿主消息 */

    function postToHost (payload: Record<string, unknown>): boolean {
      try {
        if (!window.parent || window.parent === window) return false
        window.parent.postMessage(payload, window.location.origin)
        return true
      } catch (error) {
        return false
      }
    }

    function onHostMessage (event: MessageEvent): void {
      if (event.origin !== window.location.origin) return
      var data = event.data
      if (!data || typeof data !== 'object') return
      if (data.type === 'awbotdsh-intelligent-work:agent-context') {
        var nextSession = typeof data.sessionId === 'string' ? data.sessionId : ''
        if (nextSession !== S.sessionId) {
          S.sessionId = nextSession
          loadTabs()
          if (S.tabs.length) {
            S.selected = S.activeTab || S.tabs[0].key
            loadDetail(S.selected)
          }
          refreshIfVisible()
        }
      }
      if (data.type === 'awbotdsh-intelligent-work:open-artifact' && typeof data.kind === 'string') {
        openArtifact(data.kind, data.id, { reveal: true })
      }
    }

    window.addEventListener('message', onHostMessage)

    /** 全屏时按 Esc 退出全屏。 */
    function onKeyDown (event: KeyboardEvent): void {
      if (event.key !== 'Escape' || !S.fullscreen) return
      S.fullscreen = false
      refreshIfVisible()
    }

    window.addEventListener('keydown', onKeyDown)

    /* ------------------------------------------------------------ 产物操作 */

    function selectedSummary (): any {
      if (S.detail && S.detail.id === S.selected) return S.detail
      return itemList().find(function (item) { return item.id === S.selected }) || null
    }

    function openInEditor (item: any): void {
      if (!item) return
      var dailyViews = (window as any).__awbotdshDailyViews
      if (dailyViews && typeof dailyViews.openDocument === 'function') {
        dailyViews.openDocument(item.kind, item.rawId)
        return
      }
      // 退路：通过宿主消息让日常工作页打开。
      postToHost({ type: 'awbotdsh-intelligent-work:open-document-in-side', what: item.kind, id: item.rawId })
    }

    function openInRightPreview (item: any): void {
      if (!item) return
      if (!currentSessionId()) { toast(t('art.needSession'), 'error'); return }
      if (!item.downloadUrl && !['word', 'excel', 'ppt', 'pdf', 'mindmap', 'flowchart', 'prototype', 'image'].includes(item.kind)) {
        toast(t('art.previewUnsupported'), 'error')
        return
      }
      atomically(function () {
        return kit.api('daily/export-to-workspace', { sessionId: currentSessionId(), what: item.kind, id: item.rawId })
      }).then(function (result: any) {
        if (result && typeof result.path === 'string' && result.path) {
          postToHost({ type: 'awbotdsh-intelligent-work:open-preview', path: result.path, sessionId: currentSessionId() })
          toast(t('art.previewOpened'), 'ok')
        }
      }).catch(function () { /* atomically 已报错。 */ })
    }

    function addToChat (item: any, text?: string): void {
      if (!item) return
      var sent = postToHost({
        type: 'awbotdsh-intelligent-work:add-artifact-to-chat',
        kind: item.kind,
        id: item.rawId,
        title: item.title || '',
        ...(text ? { text: String(text) } : {}),
      })
      if (sent) toast(t('art.addedToChat'), 'ok')
      else toast(t('art.noHost'), 'error')
    }

    function renamePrompt (item: any): void {
      if (!item) return
      var input = h('input', { type: 'text', class: 'grow-input', value: item.title || '', 'aria-label': t('art.nameLabel') })
      var modal = showModal(t('art.rename'), h('div', { class: 'art-modal-form' }, input), [
        {
          label: t('common.save'), kind: 'primary', onClick: function (close: () => void) {
            var next = String((input as HTMLInputElement).value || '').trim()
            if (!next) { toast(t('art.nameRequired'), 'error'); return }
            close()
            atomically(function () {
              return kit.api('daily/artifacts/rename', { kind: item.kind, id: item.rawId, title: next })
            }).then(function () {
              return loadArtifacts({ keepSelection: true })
            }).then(function () {
              if (S.selected === item.id) loadDetail(item.id)
            }).catch(function () { /* 已报错。 */ })
          },
        },
      ])
      void modal
    }

    function removeArtifact (item: any): void {
      if (!item) return
      void confirmDialog(t('art.deleteConfirm', { title: item.title || '' }), { confirmLabel: t('common.delete') }).then(function (ok) {
        if (!ok) return
        return atomically(function () {
          return kit.api('daily/artifacts/remove', { kind: item.kind, id: item.rawId })
        }).then(function () {
          var tab = S.tabs.find(function (entry) { return entry.key === item.id })
          if (tab) closeTab(item.id)
          else if (S.selected === item.id) {
            S.selected = ''
            S.detail = null
            S.detailError = ''
            S.historyOpen = false
            S.history = []
          }
          return loadArtifacts({ keepSelection: true })
        }).catch(function () { /* 已报错。 */ })
      })
    }

    function revertHistory (key: string, entry: any): void {
      var parsed = parseKey(key)
      void confirmDialog(t('art.revertConfirm', { label: entry.label || '' }), { confirmLabel: t('art.revert') }).then(function (ok) {
        if (!ok) return
        return atomically(function () {
          return kit.api('daily/artifacts/revert', { kind: parsed.kind, id: parsed.rawId, versionId: entry.id })
        }).then(function () {
          toast(t('art.reverted'), 'ok')
          return loadDetail(key)
        }).then(function () {
          return loadHistory(key)
        }).catch(function () { /* 已报错。 */ })
      })
    }

    function runOcr (item: any): void {
      if (!item || item.kind !== 'image') return
      S.ocrBusy = true
      S.ocrError = ''
      S.ocrText = ''
      refreshIfVisible()
      kit.apiGet('daily/image/ocr', { id: item.rawId }).then(function (result: any) {
        S.ocrBusy = false
        S.ocrText = result && typeof result.text === 'string' ? result.text : ''
        if (!S.ocrText) S.ocrText = ''
        refreshIfVisible()
      }).catch(function (error) {
        S.ocrBusy = false
        S.ocrError = errorText(error)
        refreshIfVisible()
      })
    }

    /** 图片下载 / 保存为工作区 / 复制路径。 */
    function copyPath (item: any): void {
      var url = item && item.downloadUrl ? String(item.downloadUrl) : ''
      if (!url) return
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(window.location.origin + url).then(function () { toast(t('art.pathCopied'), 'ok') }).catch(function () { toast(t('art.copyFailed'), 'error') })
          return
        }
      } catch (error) { /* 无剪贴板时回退。 */ }
      toast(window.location.origin + url, 'ok')
    }

    /* ------------------------------------------------------------ 渲染：列表 */

    function kindOptions (): any[] {
      var kinds = ['all'].concat(Object.keys(S.counts || {})).filter(function (kind, index, list) {
        return kind === 'all' || list.indexOf(kind) === index
      })
      // 固定顺序：常用类型在前，未知类型追加在后面。
      var order = ['all', 'word', 'excel', 'ppt', 'pdf', 'mindmap', 'flowchart', 'prototype', 'presentation', 'table', 'memo', 'image', 'creation']
      kinds.sort(function (a, b) {
        var ia = order.indexOf(a), ib = order.indexOf(b)
        return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
      })
      return kinds.map(function (kind) {
        var label = kind === 'all' ? t('art.kind.all') : kindLabel(kind)
        var count = kind === 'all' ? Object.keys(S.counts || {}).reduce(function (sum, key) { return sum + (Number(S.counts[key]) || 0) }, 0) : Number(S.counts[kind]) || 0
        return h('option', { value: kind, selected: S.kind === kind }, label + ' (' + count + ')')
      })
    }

    function listItem (item: any): any {
      var active = S.selected === item.id
      var openTab = S.tabs.some(function (tab) { return tab.key === item.id })
      return h('article', {
        class: 'art-item' + (active ? ' active' : '') + (openTab ? ' in-tab' : ''),
        'data-kind': item.kind,
        'data-id': item.id,
      },
      h('div', { class: 'art-item-head' },
        h('span', { class: 'art-badge art-badge-' + item.kind }, kindLabel(item.kind)),
        h('strong', { class: 'art-item-title', title: item.title || '' }, item.title || t('art.untitled')),
        h('span', { class: 'art-item-time muted' }, kit.formatTime(item.updatedAt))),
      h('div', { class: 'art-item-sub muted' }, item.subtitle || ''),
      h('div', { class: 'art-item-actions' },
        h('button', {
          class: 'btn small primary', type: 'button',
          onclick: function (event: any) { event.stopPropagation(); openArtifact(item.kind, item.rawId) },
        }, t('art.open')),
        item.editable !== false
          ? h('button', {
            class: 'btn small', type: 'button',
            onclick: function (event: any) { event.stopPropagation(); openInEditor(item) },
          }, t('art.edit'))
          : null,
        h('button', {
          class: 'btn small', type: 'button',
          onclick: function (event: any) { event.stopPropagation(); addToChat(item) },
        }, t('art.addToChat')),
        item.kind !== 'memo'
          ? h('button', {
            class: 'btn small ghost', type: 'button', 'aria-label': t('art.rename'),
            onclick: function (event: any) { event.stopPropagation(); renamePrompt(item) },
          }, t('art.rename'))
          : null,
        h('button', {
          class: 'btn small ghost danger', type: 'button', 'aria-label': t('common.delete'),
          onclick: function (event: any) { event.stopPropagation(); removeArtifact(item) },
        }, t('common.delete'))),
      h('button', {
        class: 'art-item-hit', type: 'button', 'aria-label': t('art.open') + ' ' + (item.title || ''),
        onclick: function () { openArtifact(item.kind, item.rawId) },
      }))
    }

    function listPanel (): any {
      return h('aside', { class: 'art-list-panel panel' },
        h('div', { class: 'art-list-toolbar' },
          h('input', {
            type: 'search', id: 'art-search', class: 'grow-input', placeholder: t('art.searchPlaceholder'),
            'aria-label': t('art.searchPlaceholder'), value: S.query,
            oninput: function (event: any) {
              S.query = String(event.target.value || '')
              if (S.searchTimer) clearTimeout(S.searchTimer)
              S.searchTimer = setTimeout(function () { void loadArtifacts({ keepSelection: true }) }, 250)
            },
          }),
          h('select', {
            id: 'art-kind-filter', 'aria-label': t('art.kindFilter'),
            onchange: function (event: any) { S.kind = String(event.target.value || 'all'); void loadArtifacts({ keepSelection: true }) },
          }, kindOptions()),
          h('button', { class: 'btn small', type: 'button', onclick: function () { if (imageTools) imageTools.resetTransform(); void loadArtifacts({ keepSelection: true }) } }, '⟳ ' + t('common.refresh'))),
        h('div', { class: 'art-list-meta muted' }, t('art.total', { count: S.total })),
        S.error
          ? h('div', { class: 'notice error has-actions', role: 'alert' },
            h('div', { class: 'notice-text' }, S.error),
            h('div', { class: 'notice-actions' },
              h('button', { class: 'btn small', type: 'button', onclick: function () { void loadArtifacts({ keepSelection: true }) } }, t('common.retry'))))
          : null,
        S.loading && !itemList().length
          ? h('div', { class: 'art-empty muted' }, t('common.loading'))
          : (itemList().length
            ? h('div', { class: 'art-list' }, itemList().map(listItem))
            : (S.error
              ? null
              : h('div', { class: 'art-empty' }, h('p', { class: 'muted' }, S.query ? t('art.noMatch') : t('art.empty')),
                h('p', { class: 'muted' }, t('art.emptyDesc'))))))
    }

    /* ------------------------------------------------------------ 渲染：预览 */

    /** 预览工具栏：刷新、在编辑器中打开、右栏预览、下载/复制路径、对话、历史、重命名、删除、图片标注与 OCR。 */
    function previewToolbar (item: any): any {
      if (!item) return null
      var actions: any[] = []
      actions.push(h('button', {
        class: 'btn small', type: 'button',
        onclick: function () { loadDetail(S.selected) },
      }, t('art.refresh')))
      if (item.editable !== false) {
        actions.push(h('button', {
          class: 'btn small primary', type: 'button',
          onclick: function () { openInEditor(item) },
        }, t('art.openInEditor')))
      }
      if (item.kind !== 'image') {
        actions.push(h('button', {
          class: 'btn small', type: 'button',
          onclick: function () { openInRightPreview(item) },
        }, t('art.previewInRight')))
      }
      if (item.downloadUrl) {
        actions.push(h('button', {
          class: 'btn small', type: 'button',
          onclick: function () {
            var link = document.createElement('a')
            link.href = String(item.downloadUrl)
            link.download = String(item.title || '')
            document.body.appendChild(link)
            link.click()
            link.remove()
          },
        }, t('art.download')))
        actions.push(h('button', {
          class: 'btn small', type: 'button',
          onclick: function () { copyPath(item) },
        }, t('art.copyPath')))
      }
      actions.push(h('button', {
        class: 'btn small', type: 'button',
        onclick: function () { addToChat(item) },
      }, t('art.addToChat')))
      actions.push(h('button', {
        class: 'btn small', type: 'button',
        onclick: function () {
          if (S.historyOpen) { S.historyOpen = false; refreshIfVisible() } else void loadHistory(item.id)
        },
      }, t('art.history')))
      if (item.kind !== 'memo') {
        actions.push(h('button', {
          class: 'btn small ghost', type: 'button',
          onclick: function () { renamePrompt(item) },
        }, t('art.rename')))
      }
      actions.push(h('button', {
        class: 'btn small ghost danger', type: 'button',
        onclick: function () { removeArtifact(item) },
      }, t('common.delete')))
      if (item.kind === 'image') {
        actions.push(h('button', {
          class: 'btn small' + (S.editingImage ? ' primary' : ''), type: 'button',
          onclick: function () {
            S.editingImage = !S.editingImage
            if (S.editingImage && imageTools) imageTools.resetTransform()
            refreshIfVisible()
          },
        }, S.editingImage ? t('art.imageEditStop') : t('art.imageEdit')))
        actions.push(h('button', {
          class: 'btn small', type: 'button', disabled: S.ocrBusy,
          onclick: function () { runOcr(item) },
        }, S.ocrBusy ? t('common.loading') : t('art.ocr')))
      }
      return h('div', { class: 'art-preview-actions' }, actions)
    }

    /** 预览主体：按产物类型选择查看器 / 编辑器 / 摘要。 */
    function previewBody (item: any): any {
      if (!item) return h('div', { class: 'art-preview-empty' }, h('p', null, t('art.pick')), h('p', { class: 'muted' }, t('art.pickDesc')))
      if (item.kind === 'image') {
        if (!imageTools) return h('div', { class: 'notice error', role: 'alert' }, t('art.imageScriptMissing'))
        if (S.editingImage) return imageTools.editor(item)
        return imageTools.viewer(item)
      }
      if (item.kind === 'pdf') {
        return h('div', { class: 'art-pdf' },
          h('iframe', { class: 'art-frame', src: item.previewUrl || item.downloadUrl, title: item.title || 'PDF' }),
          h('div', { class: 'art-pdf-actions' },
            h('button', { class: 'btn small', type: 'button', onclick: function () { openInEditor(item) } }, t('art.openPdfToolbox'))))
      }
      if (item.kind === 'prototype' && item.previewUrl) {
        return h('iframe', { class: 'art-frame', sandbox: 'allow-scripts', src: item.previewUrl, title: item.title || 'prototype' })
      }
      if (item.thumbnailUrl) {
        return h('div', { class: 'art-thumb-wrap' }, h('img', { class: 'art-thumb', src: item.thumbnailUrl, alt: item.title || '' }))
      }
      // 需要从后端取文本摘要的类型：markdown/text/code/memo/table 等。
      if (item.kind === 'memo' || item.kind === 'table' || item.kind === 'word' || item.kind === 'excel' || item.kind === 'ppt' || item.kind === 'presentation') {
        return h('div', { class: 'art-summary-card' },
          h('h3', null, item.title || t('art.untitled')),
          h('p', { class: 'muted' }, item.subtitle || ''),
          h('dl', { class: 'art-meta' },
            h('dt', null, t('art.kindLabel')), h('dd', null, kindLabel(item.kind)),
            h('dt', null, t('art.updatedAt')), h('dd', null, kit.formatTime(item.updatedAt)),
            item.size ? h('dt', null, t('art.sizeLabel')) : null,
            item.size ? h('dd', null, formatBytes(item.size)) : null),
          h('div', { class: 'art-summary-actions' },
            h('button', { class: 'btn primary', type: 'button', onclick: function () { openInEditor(item) } }, t('art.openInEditor')),
            item.kind !== 'image' ? h('button', { class: 'btn', type: 'button', onclick: function () { openInRightPreview(item) } }, t('art.previewInRight')) : null))
      }
      return h('div', { class: 'art-summary-card' },
        h('h3', null, item.title || t('art.untitled')),
        h('p', { class: 'muted' }, item.subtitle || ''),
        h('dl', { class: 'art-meta' },
          h('dt', null, t('art.kindLabel')), h('dd', null, kindLabel(item.kind)),
          h('dt', null, t('art.updatedAt')), h('dd', null, kit.formatTime(item.updatedAt)),
          item.size ? h('dt', null, t('art.sizeLabel')) : null,
          item.size ? h('dd', null, formatBytes(item.size)) : null),
        h('div', { class: 'art-summary-actions' },
          h('button', { class: 'btn primary', type: 'button', onclick: function () { openInEditor(item) } }, t('art.openInEditor'))))
    }

    function historyPanel (item: any): any {
      if (!S.historyOpen) return null
      return h('div', { class: 'art-history-panel panel' },
        h('div', { class: 'art-history-head' },
          h('strong', null, t('art.historyTitle')),
          h('button', { class: 'btn small ghost', type: 'button', onclick: function () { S.historyOpen = false; refreshIfVisible() } }, '×')),
        S.historyLoading
          ? h('div', { class: 'muted' }, t('common.loading'))
          : (S.history.length
            ? h('div', { class: 'art-history-list' }, S.history.map(function (entry: any) {
              return h('div', { class: 'art-history-row' },
                h('span', { class: 'art-history-label' }, entry.label || entry.id),
                h('span', { class: 'muted' }, entry.at ? kit.formatTime(entry.at) : ''),
                entry.canRevert
                  ? h('button', { class: 'btn small', type: 'button', onclick: function () { revertHistory(item.id, entry) } }, t('art.revert'))
                  : h('span', { class: 'muted' }, t('art.historyNotRevertable')))
            }))
            : h('div', { class: 'muted' }, t('art.historyEmpty'))))
    }

    function ocrPanel (item: any): any {
      if (item.kind !== 'image' || (!S.ocrBusy && !S.ocrText && !S.ocrError)) return null
      return h('div', { class: 'art-ocr-panel panel' },
        h('div', { class: 'art-ocr-head' },
          h('strong', null, t('art.ocrTitle')),
          S.ocrText ? h('button', { class: 'btn small', type: 'button', onclick: function () { addToChat(item, S.ocrText) } }, t('art.insertTextToChat')) : null,
          S.ocrText ? h('button', { class: 'btn small ghost', type: 'button', onclick: function () { S.ocrText = ''; S.ocrError = ''; refreshIfVisible() } }, '×') : null),
        S.ocrBusy
          ? h('div', { class: 'muted' }, t('common.loading'))
          : S.ocrError
            ? h('div', { class: 'notice error', role: 'alert' }, S.ocrError)
            : h('pre', { class: 'art-ocr-text' }, S.ocrText))
    }

    function tabStrip (): any {
      if (!S.tabs.length) return null
      return h('div', { class: 'art-tabs', role: 'tablist' },
        S.tabs.map(function (tab: ArtifactTab) {
          var active = tab.key === S.activeTab
          return h('div', { class: 'art-tab' + (active ? ' active' : ''), role: 'tab', 'aria-selected': active ? 'true' : 'false' },
            h('button', {
              class: 'art-tab-label', type: 'button', title: tabTitleOf(tab.key),
              onclick: function () { openArtifact(tab.kind, tab.rawId) },
            }, (kindLabel(tab.kind) + ' · ' + (tabTitleOf(tab.key) || tab.key))),
            h('button', {
              class: 'art-tab-close', type: 'button', 'aria-label': t('common.close'),
              onclick: function () { closeTab(tab.key) },
            }, '×'))
        }),
        h('button', { class: 'btn small ghost art-tabs-clear', type: 'button', onclick: function () { closeAllTabs() } }, t('art.closeAll')))
    }

    function closeAllTabs (): void {
      S.tabs = []
      S.activeTab = ''
      S.selected = ''
      S.detail = null
      S.editingImage = false
      persistTabs()
      refreshIfVisible()
    }

    function previewPanel (): any {
      var item = selectedSummary()
      if (S.detailLoading && !item) {
        return h('section', { class: 'art-preview-panel panel' }, tabStrip(), h('div', { class: 'art-preview-empty muted' }, t('common.loading')))
      }
      if (!item) {
        return h('section', { class: 'art-preview-panel panel' }, tabStrip(), previewBody(null))
      }
      return h('section', { class: 'art-preview-panel panel' },
        tabStrip(),
        h('div', { class: 'art-preview-head' },
          h('div', { class: 'art-preview-title' },
            h('span', { class: 'art-badge art-badge-' + item.kind }, kindLabel(item.kind)),
            h('strong', null, item.title || t('art.untitled'))),
          h('button', {
            class: 'btn small ghost', type: 'button', 'aria-label': S.fullscreen ? t('art.exitFullscreen') : t('art.fullscreen'),
            onclick: function () { S.fullscreen = !S.fullscreen; refreshIfVisible() },
          }, S.fullscreen ? '⤡' : '⤢')),
        previewToolbar(item),
        S.detailError ? h('div', { class: 'notice error', role: 'alert' }, S.detailError) : null,
        previewBody(item),
        ocrPanel(item),
        historyPanel(item))
    }

    /* ------------------------------------------------------------ 页面入口 */

    function page (): any {
      if (S.items === null && !S.loading && !S.error && !S.listPending) void loadArtifacts()
      return h('div', { class: 'page art-page' + (S.fullscreen ? ' art-page-fullscreen' : '') },
        h('section', { class: 'hero' },
          h('h2', null, t('art.title')),
          h('p', null, t('art.desc')),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, t('art.total', { count: S.total })),
            Object.keys(S.counts || {}).map(function (kind: string) {
              return h('span', { class: 'pill' }, kindLabel(kind) + ' ' + (Number(S.counts[kind]) || 0))
            }))),
        h('div', { class: 'art-layout' }, listPanel(), previewPanel()))
    }

    return {
      page: page,
      openArtifact: openArtifact,
      loadArtifacts: loadArtifacts,
      state: function () { return S },
      isActive: function () { return Boolean(document.querySelector('.art-page')) },
      dispose: function () {
        if (S.searchTimer) clearTimeout(S.searchTimer)
        window.removeEventListener('message', onHostMessage)
        window.removeEventListener('keydown', onKeyDown)
      },
    }
  }

  ;(window as any).AwbotdshInsightArtifactPreview = { install: install }
})()
