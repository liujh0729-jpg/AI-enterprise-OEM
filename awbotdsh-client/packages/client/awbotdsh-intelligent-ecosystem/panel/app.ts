(function () {
  'use strict'

  var LOCALES = (window as any).InsightLocales || { zh: {}, en: {} }
  // 日常工作是左侧独立菜单，工作台即落地页；多维表格是它下面的一张卡片，不单独占菜单。
  var IS_DAILY = window.location.pathname === '/intelligent-work/daily'
  // 深链：右栏三栏用 ?view=<页面> 直达；aiSurface=side 表示页面已经在 AI Agent 右栏里，不再显示页内按钮。
  var QUERY_VIEW = (function () {
    try { return new URLSearchParams(window.location.search).get('view') || '' } catch (error) { return '' }
  })()
  var AI_SURFACE_SIDE = (function () {
    try { return new URLSearchParams(window.location.search).get('aiSurface') === 'side' } catch (error) { return false }
  })()
  // 右栏三栏内的页面宽度通常只有 500-600px：给根元素打标，窄屏样式据此收紧内边距与栅格。
  if (AI_SURFACE_SIDE && document.documentElement) document.documentElement.classList.add('in-ai-side')
  // 这些工具 id 由 daily-views.js 接管。
  var DAILY_TOOLS = ['daily', 'tender', 'bid', 'meeting', 'ppt', 'tables', 'code', 'mindmap', 'prototype']
  // 资产分析：五种分析类型共用一个入口（资产研究 / 组合与策略 / 信贷组合 / 信用建模 / 链上资产），由 asset-views.js 接管（无状态确定性计算，不落库）。
  var ASSET_TOOLS = ['asset']
  var app = document.getElementById('app') as HTMLElement

  var S: any = {
    locale: 'zh',
    hostTheme: 'dark',
    appearance: 'follow',
    view: IS_DAILY ? 'tool' : 'home',
    tool: IS_DAILY ? 'daily' : '',
    scope: 'hotspot',
    tab: { hotspot: 'board', trend: 'board', intel: 'feed', prospect: 'mine' },
    days: { hotspot: 7, trend: 30 },
    // 数据采集页内的子视图：insight-content / insight-product 与 hub 视图 key
    // （feed / collect / collection-brief / monitor / comments / danmaku / settings）。
    collectTab: 'insight-content',
    settingsSection: 'general',
    reportModel: null,
    // 顶栏统一搜索：查询、类型过滤、最近搜索、结果、问答答案与忙碌标记。
    quickSearch: { open: false, query: '', kinds: [], recent: [], busy: false, result: null, answer: null, summary: null, error: '' },
    state: null,
    loading: true,
    busy: false,
    error: '',
    items: null,
    itemQuery: '',
    itemSource: '',
    dailyAccount: null,
    dailySection: 'bid-suite',
    dailySettings: false,
    analyses: { fde: null, consulting: null },
    corpusStatus: null,
    intelStatus: null,
    prospect: {
      state: null,
      dataset: '',
      filters: {},
      scene: '',
      limit: 100,
      mining: false,
      error: '',
      results: null,
      saving: false,
      busyId: 0,
    },
    intel: {
      feed: null,
      digest: null,
      creators: null,
      favorites: [],
      loading: false,
      error: '',
      q: '',
      tag: '',
      sort: 'smart',
      platform: '',
      days: '',
      minLikes: '',
      favoritesOnly: false,
      creatorPage: 1,
      creatorSort: 'quality',
    },
    // 时尚趋势分析的 7 个 AI 研判页签：输入、最近一次结果与运行状态，切走再回来仍保留。
    trendAi: {
      research: { topic: '', notes: '', markdown: '', busy: false, error: '', degraded: false, reason: '', sources: [] },
      vision: { description: '', imageUrl: '', productId: '', targetId: '', markdown: '', busy: false, error: '', degraded: false, reason: '', dimensions: null, searchPhrases: [] },
      brand: { brand: '', shop: '', brandUrl: '', markdown: '', busy: false, error: '', degraded: false, reason: '', stats: null },
      reportAnalysis: { text: '', markdown: '', busy: false, error: '', category: '', dimensions: [] },
      reportCompare: { text: '', markdown: '', busy: false, error: '', shared: null, productOnly: null, reportOnly: null },
      derive: { productId: '', mode: 'color', referenceText: '', note: '', markdown: '', busy: false, error: '', degraded: false, reason: '', prompt: '', images: [] },
      display: { theme: '', categories: '', markdown: '', busy: false, error: '', degraded: false, reason: '', prompt: '', images: [] },
    },
  }

  var TABS = {
    // 热点分析的数据采集统一由「数据采集 → 内容采集」承载：这里只保留分析类页签。
    hotspot: [
      ['board', 'tab.board'],
      ['list', 'tab.list'],
      ['report', 'tab.report'],
    ],
    // 时尚趋势分析的采集统一由「数据采集 → 商品采集」承载：这里只保留分析类页签。
    // 顺序固定：趋势看板（只读已采数据）→ AI 研判（用户主动发起）→ AI 快报。
    trend: [
      ['board', 'tab.board'],
      ['elements', 'tab.elements'],
      ['colors', 'tab.colors'],
      ['commercial', 'tab.commercial'],
      ['quadrant', 'tab.quadrant'],
      ['categories', 'tab.categories'],
      ['attributes', 'tab.attributes'],
      ['cross', 'tab.cross'],
      ['priceTrend', 'tab.priceTrend'],
      ['hotWords', 'tab.hotWords'],
      ['competitors', 'tab.competitors'],
      ['ranking', 'tab.ranking'],
      ['research', 'tab.research'],
      ['vision', 'tab.vision'],
      ['brand', 'tab.brand'],
      ['reportAnalysis', 'tab.reportAnalysis'],
      ['reportCompare', 'tab.reportCompare'],
      ['derive', 'tab.derive'],
      ['display', 'tab.display'],
      ['report', 'tab.report'],
    ],
    intel: [
      ['feed', 'tab.intelFeed'],
      ['digest', 'tab.intelDigest'],
      ['creators', 'tab.intelCreators'],
    ],
    prospect: [
      ['mine', 'prospect.tabMine'],
      ['pool', 'prospect.tabPool'],
    ],
  }

  /** 插件外观：follow 跟随客户端，或由本插件设置强制浅/深。 */
  function applyTheme () {
    var effective = S.appearance === 'light' || S.appearance === 'dark'
      ? S.appearance
      : (S.hostTheme === 'light' ? 'light' : 'dark')
    document.documentElement.dataset.theme = effective
  }

  function t (key: string, vars?: Record<string, unknown>): string {
    var dict = LOCALES[S.locale] || {}
    var fallback = LOCALES.zh || {}
    var value = dict[key] || fallback[key] || key
    if (vars) {
      Object.keys(vars).forEach(function (name) {
        value = value.split('{' + name + '}').join(String(vars[name]))
      })
    }
    return value
  }

  function h (tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]): any {
    var node: any = document.createElement(tag)
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key]
        if (value === undefined || value === null || value === false) return
        if (key === 'class') node.className = value
        else if (key === 'text') node.textContent = String(value)
        else if (key === 'value') node.value = value
        else if (key === 'checked') node.checked = Boolean(value)
        else if (key === 'disabled') node.disabled = Boolean(value)
        else if (key === 'selected') node.selected = Boolean(value)
        else if (key.indexOf('on') === 0 && typeof value === 'function') node.addEventListener(key.slice(2), value)
        else node.setAttribute(key, String(value))
      })
    }
    for (var i = 2; i < arguments.length; i += 1) append(node, arguments[i])
    return node
  }

  function append (node: any, child: any): void {
    if (child === null || child === undefined || child === false) return
    if (Array.isArray(child)) {
      child.forEach(function (item) { append(node, item) })
      return
    }
    if (child instanceof Node) node.appendChild(child)
    else node.appendChild(document.createTextNode(String(child)))
  }

  function clear (node) { node.replaceChildren() }

  function svgEl (tag: string, attrs?: Record<string, unknown> | null, text?: string | number) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag)
    Object.keys(attrs || {}).forEach(function (key) { node.setAttribute(key, String((attrs as Record<string, unknown>)[key])) })
    if (text !== undefined) node.textContent = String(text)
    return node
  }

  function badge (text: any, tone?: any) { return h('span', { class: 'badge ' + (tone || 'gray') }, text) }

  /** 表单字段：label 用 for 绑定控件 id，避免点标签无反应。 */
  function fieldLabel (label: any, id: string, required?: boolean) {
    return h('label', { for: id }, label, required ? ' *' : null)
  }

  function labeledField (label: any, id: string, control: any, opts?: any) {
    var options = opts || {}
    return h('div', { class: 'field' + (options.full ? ' full' : '') },
      fieldLabel(label, id, options.required),
      control,
      options.hint ? h('div', { class: 'hint' }, options.hint) : null)
  }

  /** 统一空态：标题 + 说明 + 操作，页面级与结果级共用一套结构。 */
  function emptyState (title: any, opts?: any) {
    var options = opts || {}
    return h('div', { class: 'empty-state' },
      title ? h('h3', null, title) : null,
      options.desc ? h('p', { class: 'muted' }, options.desc) : null,
      (options.actions && options.actions.length) ? h('div', { class: 'actions' }, options.actions) : null)
  }

  /** 提示条：支持关闭与重试，错误态带 alert 语义。 */
  function noticeBox (message: any, opts?: any) {
    var options = opts || {}
    var retry = options.onRetry
    var close = options.onClose
    return h('div', {
      class: 'notice ' + (options.kind || '') + ((retry || close) ? ' has-actions' : ''),
      role: options.kind === 'error' ? 'alert' : 'status',
    },
    h('div', { class: 'notice-text' }, message),
    (retry || close)
      ? h('div', { class: 'notice-actions' },
        retry ? h('button', { class: 'btn small', onclick: retry }, options.retryLabel || t('common.retry')) : null,
        close ? h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: close }, '×') : null)
      : null)
  }

  function apiError (data: any, status: any): Error {
    var error: any = new Error((data && data.error) || ('HTTP ' + status))
    if (data && data.code) error.code = data.code
    if (data && data.guidance) error.guidance = data.guidance
    return error
  }

  function api (action: string, body?: unknown): Promise<any> {
    var options = body === undefined
      ? {}
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    return fetch('/api/intelligent-work/' + action, options).then(function (response) {
      return response.json().catch(function () { return null }).then(function (data) {
        if (!response.ok) throw apiError(data, response.status)
        return data
      })
    })
  }

  function apiGet (action: string, params?: Record<string, unknown>): Promise<any> {
    var search = new URLSearchParams()
    Object.keys(params || {}).forEach(function (key) {
      var value = (params as Record<string, unknown>)[key]
      if (value !== undefined && value !== null && value !== '') search.set(key, String(value))
    })
    var query = search.toString()
    return fetch('/api/intelligent-work/' + action + (query ? '?' + query : '')).then(function (response) {
      return response.json().catch(function () { return null }).then(function (data) {
        if (!response.ok) throw apiError(data, response.status)
        return data
      })
    })
  }

  function toast (message: any, kind?: any) {
    var root = document.getElementById('toast-root') as HTMLElement
    var item = h('div', { class: 'toast ' + (kind || '') }, message)
    root.appendChild(item)
    setTimeout(function () { item.remove() }, 4600)
  }

  function reportError (error) {
    // 服务端给了 guidance 时一并显示：错误提示要能告诉用户下一步做什么。
    var message = error instanceof Error ? error.message : String(error)
    var guidance = error && (error as any).guidance
    toast(t('common.error') + ': ' + message + (guidance ? ' ' + guidance : ''), 'error')
  }

  var FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'

  /** Tab 焦点循环：模态框打开时焦点不落到背后的页面上。 */
  function trapFocus (event: any, container: HTMLElement) {
    if (event.key !== 'Tab') return
    var nodes: HTMLElement[] = Array.prototype.slice.call(container.querySelectorAll(FOCUSABLE))
    if (!nodes.length) return
    var first = nodes[0]
    var last = nodes[nodes.length - 1]
    var active = document.activeElement
    if (event.shiftKey && (active === first || nodes.indexOf(active as HTMLElement) < 0)) {
      event.preventDefault()
      last.focus()
      return
    }
    if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  var activeModalClose: (() => void) | null = null
  function showModal (title: any, body: any, actions?: any, wide?: any, options?: any) {
    var root = document.getElementById('modal-root') as HTMLElement
    var previous = document.activeElement as HTMLElement | null
    var titleId = 'modal-title-' + Date.now()
    // 新弹窗顶替旧弹窗时先走旧弹窗的关闭回调，避免确认框的 Promise 永远悬空。
    if (activeModalClose) {
      var previousClose = activeModalClose
      activeModalClose = null
      previousClose()
    }
    clear(root)
    var closed = false
    var onClose = options && typeof options.onClose === 'function' ? options.onClose : null
    var close = function () {
      if (closed) return
      closed = true
      if (activeModalClose === close) activeModalClose = null
      clear(root)
      if (onClose) onClose()
      if (previous && typeof previous.focus === 'function') previous.focus()
    }
    var actionNodes = (actions || []).map(function (action) {
      return h('button', {
        class: 'btn ' + (action.kind || ''),
        disabled: action.disabled,
        onclick: function () {
          if (action.onClick) action.onClick(close)
          else close()
        },
      }, action.label)
    })
    var modal = h('div', {
      class: 'modal' + (wide ? ' wide' : ''),
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': titleId,
      tabindex: '-1',
    },
    h('div', { class: 'modal-head' },
      h('h3', { id: titleId }, title),
      h('button', { class: 'btn small ghost modal-close', 'aria-label': t('common.close'), onclick: close }, '×')),
    body,
    h('div', { class: 'modal-actions' }, actionNodes.length ? actionNodes : h('button', { class: 'btn', onclick: close }, t('common.close'))))
    var backdrop = h('div', {
      class: 'modal-backdrop',
      onclick: function (event) { if (event.target === event.currentTarget) close() },
      onkeydown: function (event) {
        if (event.key === 'Escape') { event.preventDefault(); close(); return }
        trapFocus(event, modal)
      },
    }, modal)
    root.appendChild(backdrop)
    var focusable = modal.querySelector(FOCUSABLE) as HTMLElement | null
    ;(focusable || modal).focus()
    activeModalClose = close
    return { close: close }
  }

  /**
   * 统一样式确认框：复用 showModal 的遮罩 / Esc / 焦点恢复。
   * 危险动作确认键默认用危险色；用户点 ×、遮罩或 Esc 视为取消。
   */
  function confirmDialog (message: any, options?: any): Promise<boolean> {
    var opts = options || {}
    return new Promise(function (resolve) {
      var settled = false
      var finish = function (value: boolean) {
        if (settled) return
        settled = true
        resolve(value)
      }
      showModal(opts.title || t('common.confirm'), h('div', { class: 'confirm-body' }, message), [
        { label: opts.cancelLabel || t('common.cancel'), kind: 'ghost', onClick: function (close) { finish(false); close() } },
        { label: opts.confirmLabel || t('common.confirm'), kind: opts.danger === false ? 'primary' : 'danger', onClick: function (close) { finish(true); close() } },
      ], false, { onClose: function () { finish(false) } })
    })
  }

  function formatTime (value: any) {
    if (!value) return t('common.none')
    var time = Date.parse(value)
    return Number.isFinite(time) ? new Date(time).toLocaleString() : String(value)
  }

  function safeHref (value) {
    return /^https?:\/\//i.test(value || '') ? value : '#'
  }

  function platformLabel (key) {
    var labels = (S.state && S.state.meta && S.state.meta.platforms) || {}
    return labels[key] || key || t('common.none')
  }

  function kindLabel (key) {
    var labels = (S.state && S.state.meta && S.state.meta.kindLabels) || {}
    return labels[key] || key
  }

  function pageObjectLabel (key) {
    var labels = (S.state && S.state.meta && S.state.meta.pageObjectLabels) || {}
    return labels[key] || key
  }

  function purposeLabel (key) {
    var list = (S.state && S.state.meta && S.state.meta.purposes) || []
    var found = list.filter(function (item) { return item.key === key })[0]
    return found ? found.label : key
  }

  function modeLabel (mode) {
    var key = mode === 'auto' ? 'mode.auto' : mode === 'import' ? 'mode.import' : 'mode.manual'
    return t(key)
  }

  function statusBadge (status) {
    return status === 'active' ? badge(t('common.enabled'), 'green') : badge(t('common.paused'), 'orange')
  }

  function runBadge (status) {
    var tone = status === 'SUCCESS' ? 'green' : status === 'PARTIAL' ? 'orange' : status === 'FAILED' ? 'red' : status === 'SKIPPED' ? 'gray' : 'sky'
    return badge(status || t('common.none'), tone)
  }

  /** 热点阶段：/api/.../state 的 meta.stages 下发 [{key,label}]，按 key 与 label 双向匹配；配色按英文 key 走。 */
  var STAGE_TONES: Record<string, string> = { emerging: 'sky', rising: 'green', peak: 'orange', declining: 'red' }

  function stageMeta (stage) {
    var list = (S.state && S.state.meta && S.state.meta.stages) || []
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].key === stage || list[i].label === stage) return list[i]
    }
    return null
  }

  function stageKey (stage) { var found = stageMeta(stage); return found ? found.key : '' }

  function stageLabel (stage) {
    var found = stageMeta(stage)
    if (!found) return stage
    var key = 'stage.' + found.key
    var translated = t(key)
    return translated === key ? found.label : translated
  }

  function stageTone (stage) {
    var key = stageKey(stage)
    return (key && STAGE_TONES[key]) || 'gray'
  }

  /** 情报平台：值是后端约定的中文平台名，展示文案走 i18n。 */
  var INTEL_PLATFORM_KEYS: Record<string, string> = { '抖音': 'platform.douyin', '小红书': 'platform.xiaohongshu', '快手': 'platform.kuaishou', 'TikTok': 'platform.tiktok' }

  function platformLabelFor (value) { return INTEL_PLATFORM_KEYS[value] ? t(INTEL_PLATFORM_KEYS[value]) : value }

  function intelPlatformOptions (current) {
    return Object.keys(INTEL_PLATFORM_KEYS).map(function (value) {
      return intelOption(value, platformLabelFor(value), current)
    })
  }

  function barList (rows: any, labelOf: any, valueOf: any, maxValue?: any, formatValue?: any) {
    if (!rows.length) return h('div', { class: 'muted' }, t('common.none'))
    var max = maxValue || Math.max.apply(null, rows.map(valueOf).concat([1]))
    return h('div', null, rows.map(function (row) {
      return h('div', { class: 'bar-row' },
        h('span', { class: 'muted' }, labelOf(row)),
        h('div', { class: 'bar' }, h('span', { style: 'width:' + Math.max(2, Math.round((valueOf(row) / max) * 100)) + '%' })),
        h('span', { class: 'muted' }, formatValue ? formatValue(row) : String(valueOf(row))))
    }))
  }

  function statCard (label: any, value: any, hint?: any) {
    return h('div', { class: 'stat' },
      h('div', { class: 'label' }, label),
      h('div', { class: 'value' }, String(value)),
      hint ? h('div', { class: 'hint' }, hint) : null)
  }

  function table (columns: any, rows: any, emptyText?: any) {
    if (!rows.length) return h('div', { class: 'table-wrap' }, h('div', { class: 'empty' }, emptyText || t('common.none')))
    return h('div', { class: 'table-wrap' },
      h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, columns.map(function (column) { return h('th', null, column.title) }))),
        h('tbody', null, rows.map(function (row) {
          return h('tr', { class: row.__rowClass || '' }, columns.map(function (column) {
            var content = column.render ? column.render(row) : row[column.key]
            return h('td', { class: column.class || '' }, content === undefined || content === null || content === '' ? t('common.none') : content)
          }))
        }))))
  }

  function hero (title: any, desc: any, pills: any, actions?: any) {
    return h('section', { class: 'hero' },
      h('h2', null, title),
      h('p', null, desc),
      h('div', { class: 'meta' }, (pills || []).map(function (pill) { return h('span', { class: 'pill' }, pill) })),
      actions ? h('div', { class: 'toolbar mt-16' }, actions) : null)
  }

  function header () {
    // 智慧工作是应用级聚合，智慧分析只是其中一个分区：设置页标题固定为「智慧工作设置」，不与分区名混用。
    var heading = IS_DAILY ? t('nav.daily') : S.tool === 'settings' ? t('insight.settingsTitle') : t('title')
    var subheading = IS_DAILY ? t('daily.desc') : t('subtitle')
    var back = null
    if (IS_DAILY) {
      if (S.dailySettings) {
        back = h('button', { class: 'btn small', onclick: function () { S.dailySettings = false; render() } }, '← ' + t('home.back'))
      } else if (S.view === 'tool' && dailyViews && !dailyViews.atHome()) {
        back = h('button', { class: 'btn small', onclick: backToHome }, '← ' + t('home.back'))
      }
    } else if (S.view === 'tool') {
      back = h('button', { class: 'btn small', onclick: backToHome }, '← ' + t('home.back'))
    }
    return h('div', { class: 'topbar' },
      h('div', { class: 'brand' },
        h('div', { class: 'logo', 'aria-hidden': 'true' }, 'AI'),
        h('div', null, h('h1', null, heading), h('p', null, subheading))),
      h('div', { class: 'topnav' },
        // 右上角按钮统一顺序：全局搜索、AI Agent、返回工具、设置。
        h('button', {
          class: 'btn small', title: t('search.openHint'),
          onclick: function () { S.quickSearch.open = true; render() },
        }, '⌕ ' + t('search.open')),
        aiAgentButton(),
        back,
        IS_DAILY
          ? h('button', {
            class: 'btn small' + (S.dailySettings ? ' primary' : ''),
            'aria-current': S.dailySettings ? 'page' : undefined,
            onclick: function () {
              S.dailySettings = !S.dailySettings
              if (S.dailySettings) S.dailySection = S.dailySection || 'bid-suite'
              render()
            },
          }, t('nav.settings'))
          : h('button', {
            class: 'btn small' + (S.tool === 'settings' ? ' primary' : ''),
            'aria-current': S.tool === 'settings' ? 'page' : undefined,
            onclick: function () { openTool('settings') },
          }, t('nav.settings'))))
  }

  /** 当前页面的 AI Agent 右栏目标：只有具体功能页才有，分类页/设置页没有。 */
  function aiSurfaceTarget (): { kind: string; title: string } | null {
    if (AI_SURFACE_SIDE) return null
    if (IS_DAILY) {
      if (S.dailySettings) return { kind: 'daily-settings', title: t('daily.settingsTitle') }
      if (!dailyViews || dailyViews.atHome()) return null
      var page = dailyViews.currentPage ? dailyViews.currentPage() : ''
      var map: Record<string, any> = {
        artifacts: ['daily-artifacts', 'daily.artifactsTitle'],
        creation: ['daily-creation', 'daily.creationTitle'],
        word: ['daily-word', 'daily.wordTitle'], 'word-project': ['daily-word', 'daily.wordTitle'],
        ppt: ['daily-ppt', 'daily.pptTitle'], 'ppt-project': ['daily-ppt', 'daily.pptTitle'],
        excel: ['daily-excel', 'daily.excelTitle'], 'excel-project': ['daily-excel', 'daily.excelTitle'],
        tables: ['daily-tables', 'daily.tableTitle'],
        code: ['daily-code', 'daily.codeTitle'],
        prototype: ['daily-prototype', 'daily.protoTitle'],
        mindmap: ['daily-mindmap', 'daily.mindmapTitle'], 'mindmap-editor': ['daily-mindmap', 'daily.mindmapTitle'],
        flowchart: ['daily-flowchart', 'daily.flowchartTitle'], 'flowchart-editor': ['daily-flowchart', 'daily.flowchartTitle'],
        meeting: ['daily-meeting', 'daily.meetingCardTitle'],
        'bid-suite': ['daily-bid', 'daily.bidSuiteTitle'], 'bid-project': ['daily-bid', 'daily.bidSuiteTitle'],
        research: ['daily-research', 'daily.researchTitle'], 'research-project': ['daily-research', 'daily.researchTitle'],
      }
      var entry = map[page]
      return entry ? { kind: entry[0], title: t(entry[1]) } : null
    }
    if (S.view !== 'tool' || !S.tool) return null
    if (S.tool === 'settings') return { kind: 'insight-settings', title: t('insight.settingsTitle') }
    var insightMap: Record<string, any> = {
      hotspot: ['insight-hotspot', 'nav.hotspot'],
      trend: ['insight-trend', 'nav.trend'],
      intel: ['insight-intel', 'nav.intel'],
      fde: ['insight-fde', 'nav.fde'],
      consulting: ['insight-consulting', 'nav.consulting'],
      prospect: ['insight-prospect', 'nav.prospect'],
      asset: ['insight-asset', 'nav.assetAnalysis'],
    }
    var found = insightMap[S.tool]
    return found ? { kind: found[0], title: t(found[1]) } : null
  }

  function aiAgentButton () {
    var target = aiSurfaceTarget()
    if (!target) return null
    var kind: string = target.kind
    var title: string = target.title
    return h('button', {
      class: 'btn small ai-agent-btn',
      'data-ai-surface-toggle': kind,
      title: title,
      onclick: function () {
        try {
          window.parent.postMessage({ type: 'awbotdsh-ai-surface:open', kind: kind, title: title }, window.location.origin)
        } catch (error) { /* 独立打开面板时没有宿主。 */ }
      },
    }, '✦ AI Agent')
  }

  /**
   * 把提示词交给宿主的三栏 AI Agent：宿主打开当前功能页的 AI 处理面（左对话 / 右功能页），
   * 并把提示词写进对话输入框；有文档时同时把该文档打开到右栏。
   * 本身已经在右栏 AI 处理面里（aiSurface=side）或没有父窗口时返回 false，调用方退回页内 AI 侧栏。
   * @returns 是否成功投递给宿主。
   */
  function askAiAgent (input: { kind: string; title?: string; prompt: string; what?: string; id?: number }): boolean {
    if (AI_SURFACE_SIDE) return false
    try {
      if (!window.parent || window.parent === window) return false
      window.parent.postMessage({
        type: 'awbotdsh-intelligent-work:ask-ai',
        kind: String(input.kind || ''),
        title: String(input.title || ''),
        prompt: String(input.prompt || ''),
        what: input.what ? String(input.what) : '',
        id: Number(input.id) || 0,
      }, window.location.origin)
      return true
    } catch (error) {
      return false
    }
  }

  /**
   * 带选区/指令的 AI 编辑：宿主打开当前功能页的 AI 处理面，并把指令与选中内容预填进对话输入框。
   * 本身已经在右栏 AI 处理面里（aiSurface=side）或没有父窗口时返回 false，调用方退回页内 AI 侧栏。
   * @returns 是否成功投递给宿主。
   */
  function askAiAgentEdit (input: import('./types/kit.ts').AiAgentEditInput): boolean {
    if (AI_SURFACE_SIDE) return false
    try {
      if (!window.parent || window.parent === window) return false
      window.parent.postMessage({
        type: 'awbotdsh-intelligent-work:ask-ai-edit',
        kind: String(input.kind || ''),
        title: String(input.title || ''),
        what: input.what ? String(input.what) : '',
        id: input.id === undefined ? 0 : input.id,
        instruction: String(input.instruction || ''),
        selection: String(input.selection || ''),
      }, window.location.origin)
      return true
    } catch (error) {
      return false
    }
  }

  /** 全局搜索：跨 Word / Excel / PPT / PDF 检索，并可让宿主模型基于命中片段回答。 */
  function quickSearchPage () {
    var Q = S.quickSearch
    var SEARCH_KINDS = ['word', 'excel', 'ppt', 'pdf']
    var kindParam = function (): Record<string, string> {
      return Q.kinds && Q.kinds.length ? { kinds: Q.kinds.join(',') } : {}
    }
    /** 记一次最近搜索：去重、最多 8 条，只存在面板状态里。 */
    var remember = function (): void {
      var query = String(Q.query || '').trim()
      if (!query) return
      Q.recent = [query].concat((Q.recent || []).filter(function (item: string) { return item !== query })).slice(0, 8)
    }
    var runSearch = function (): void {
      if (Q.busy) return
      Q.busy = true
      Q.error = ''
      Q.answer = null
      remember()
      render()
      apiGet('daily/office/search', Object.assign({ q: Q.query, limit: 30 }, kindParam())).then(function (result) {
        Q.result = result
      }).catch(function (error) {
        Q.error = error && error.message ? error.message : String(error)
      }).then(function () {
        Q.busy = false
        render()
        var input: any = document.getElementById('quick-search-input')
        if (input) input.focus()
      })
    }
    var askAi = function (): void {
      if (Q.busy) return
      Q.busy = true
      Q.error = ''
      remember()
      render()
      apiGet('daily/office/ask', Object.assign({ q: Q.query, limit: 12 }, kindParam())).then(function (result) {
        Q.answer = result
      }).catch(function (error) {
        Q.error = error && error.message ? error.message : String(error)
      }).then(function () {
        Q.busy = false
        render()
        var input: any = document.getElementById('quick-search-input')
        if (input) input.focus()
      })
    }
    var crossSummary = function (): void {
      if (Q.busy) return
      Q.busy = true
      Q.error = ''
      Q.answer = null
      Q.summary = null
      remember()
      render()
      api('daily/office/cross-summary', Object.assign({ query: Q.query, maxDocs: 5 }, Q.kinds && Q.kinds.length ? { kinds: Q.kinds } : {})).then(function (result) {
        Q.summary = result
      }).catch(function (error) {
        Q.error = error && error.message ? error.message : String(error)
      }).then(function () {
        Q.busy = false
        render()
      })
    }
    var openHit = function (hit: any): void {
      Q.open = false
      // 搜索结果直接交给日常工作域的 openDocument：word/excel/ppt/pdf 并不是独立的工具页，
      // 走 openTool 会落不到对应页面，所以这里固定切到 daily 工具再由它分发。
      S.view = 'tool'
      S.tool = 'daily'
      if (dailyViews && dailyViews.openDocument) dailyViews.openDocument(hit.kind, hit.id)
      else if (dailyViews) dailyViews.go('home')
    }
    /** 命中摘要里把查询词包成 mark，避免长片段里找不到重点。 */
    var highlight = function (value: any): any {
      var text = String(value || '')
      var query = String(Q.query || '').trim()
      if (!query) return text
      var terms = query.split(/\s+/).filter(Boolean).map(function (term: string) { return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') })
      if (!terms.length) return text
      var pattern = new RegExp('(' + terms.join('|') + ')', 'gi')
      var parts = text.split(pattern)
      return parts.map(function (part: string, index: number) {
        return index % 2 === 1 ? h('mark', null, part) : part
      })
    }
    var result = Q.result
    var answer = Q.answer
    var summary = Q.summary
    return h('div', { class: 'page' },
      h('div', { class: 'panel quick-search' },
        h('div', { class: 'toolbar' },
          h('h2', null, t('search.title')),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { S.quickSearch = { open: false, query: '', kinds: [], recent: [], busy: false, result: null, answer: null, summary: null, error: '' }; render() } }, t('common.close'))),
        h('div', { class: 'toolbar' },
          h('input', {
            id: 'quick-search-input', class: 'input-field', type: 'search', value: Q.query,
            placeholder: t('search.placeholder'), 'aria-label': t('search.title'),
            oninput: function (event: any) { Q.query = event.target.value },
            onkeydown: function (event: any) { if (event.key === 'Enter') runSearch() },
          }),
          h('button', { class: 'btn primary', disabled: Q.busy || !Q.query.trim(), onclick: runSearch }, Q.busy ? t('common.loading') : t('search.run')),
          h('button', { class: 'btn', disabled: Q.busy || !Q.query.trim(), onclick: askAi }, t('search.ask')),
          h('button', { class: 'btn', disabled: Q.busy || !Q.query.trim(), onclick: crossSummary }, t('search.crossSummary'))),
        h('div', { class: 'toolbar' },
          h('span', { class: 'muted' }, t('search.kinds')),
          SEARCH_KINDS.map(function (kind: string) {
            var active = (Q.kinds || []).indexOf(kind) >= 0
            return h('button', {
              class: 'chip' + (active ? ' active' : ''),
              onclick: function () {
                Q.kinds = active ? Q.kinds.filter(function (item: string) { return item !== kind }) : (Q.kinds || []).concat(kind)
                render()
              },
            }, t('search.kind.' + kind))
          }),
          (Q.kinds || []).length
            ? h('button', { class: 'btn small ghost', onclick: function () { Q.kinds = []; render() } }, t('search.kindsClear'))
            : null),
        !Q.query.trim() && (Q.recent || []).length
          ? h('div', { class: 'toolbar' },
            h('span', { class: 'muted' }, t('search.recent')),
            Q.recent.map(function (item: string) {
              return h('button', { class: 'chip', onclick: function () { Q.query = item; runSearch() } }, item)
            }))
          : null,
        Q.error ? h('div', { class: 'notice error' }, Q.error) : null,
        answer
          ? h('div', { class: 'panel' },
            h('h3', null, t('search.answer')),
            h('div', null, String(answer.answer || '')),
            (answer.citations || []).length
              ? h('div', { class: 'stack' }, (answer.citations || []).map(function (item: any) {
                return h('button', {
                  class: 'office-change-row', type: 'button',
                  onclick: function () { openHit({ kind: item.kind, id: item.id }) },
                },
                h('span', { class: 'office-change-ref' }, '[' + item.ref + '] ' + item.kind + ' #' + item.id + ' · ' + (item.location || '')),
                h('span', { class: 'office-change-diff' }, String(item.title || '')))
              }))
              : null)
          : null,
        summary
          ? h('div', { class: 'panel' },
            h('h3', null, t('search.summaryTitle', { total: summary.matched || 0 })),
            h('p', null, String(summary.overall || '')),
            h('div', { class: 'stack' }, (summary.documents || []).map(function (item: any) {
              return h('div', { class: 'office-change-row' },
                h('span', { class: 'office-change-ref' }, item.kind + ' #' + item.id),
                h('span', { class: 'office-change-diff' }, String(item.title || '') + '：' + String(item.summary || '')))
            })))
          : null,
        result
          ? h('div', null,
            h('div', { class: 'muted' }, t('search.found', { total: result.total || 0, scanned: result.scanned || 0 })),
            result.items && result.items.length
              ? h('div', { class: 'stack' }, result.items.map(function (hit: any) {
                return h('button', { class: 'office-change-row', type: 'button', onclick: function () { openHit(hit) } },
                  h('span', { class: 'office-change-ref' }, hit.kind + ' #' + hit.id + ' · ' + (hit.location || '')),
                  h('span', { class: 'office-change-diff' }, (hit.title || '') + '：', highlight(hit.snippet || '')))
              }))
              : h('div', { class: 'muted' }, t('search.none')))
          : h('div', { class: 'muted' }, t('search.hint'))))
  }

  function openTool (tool) {
    S.view = 'tool'
    S.tool = tool
    if (dailyViews && DAILY_TOOLS.indexOf(tool) >= 0) {
      S.dailySettings = false
      dailyViews.go(tool === 'daily' ? 'home' : tool)
      return
    }
    if ((tool === 'fde' || tool === 'consulting') && analysisViews) {
      // 表单字段与模型目录来自 state.meta.analysis，历史记录单独取：取完再绘一次，列表不空。
      if (!S.state || !S.state.meta || !S.state.meta.analysis) loadState(false)
      else {
        render()
        void loadAnalyses(tool).then(function () { if (S.tool === tool) render() })
      }
      return
    }
    if (assetViews && ASSET_TOOLS.indexOf(tool) >= 0) {
      assetViews.go(tool)
      return
    }
    if (tool === 'settings') {
      // 设置页读洞察状态（模型目录/外观）；先切回热点范围，避免读到别的范围的状态。
      S.scope = 'hotspot'
      S.error = ''
      if (S.state) render()
      else loadState(false)
      return
    }
    if (tool === 'collect') {
      // 数据采集页由 collect-views.ts 渲染，不依赖洞察状态接口。
      render()
      return
    }
    if (S.scope !== tool) {
      S.scope = tool
      S.items = null
      S.error = ''
    }
    loadState(false)
  }

  function backToHome () {
    // 日常工作菜单只在自己的工作台与工具页之间来回，不回智慧工作首页。
    if (IS_DAILY) {
      // 从日常设置返回时先关设置页，再回工作台入口。
      S.dailySettings = false
      S.tool = 'daily'
      S.dailySection = 'bid-suite'
      if (dailyViews) dailyViews.go('home')
      render()
      return
    }
    S.view = 'home'
    S.tool = ''
    // 日常工作内部的二级页（标书项目、表详情）返回时先回到它自己的工作台。
    if (dailyViews && dailyViews.back && dailyViews.back()) return
    render()
  }

  /* ------------------------------------------------------ 智慧工作设置 */

  /** 左侧目录＝智慧工作下属的卡片（按首页同款分组），右侧＝该卡片自己的设置。 */
  function insightSettingsPage () {
    if (S.loading || !S.state) {
      return h('div', { class: 'page' }, h('div', { class: 'panel' }, S.error ? panelError() : t('common.loading')))
    }
    var settings = S.state.settings || {}
    var meta = S.state.meta || {}
    var catalog = S.state.modelCatalog || { providers: [], defaultSelection: null }
    var groups = insightToolGroups()
    var section = S.settingsSection || 'general'
    var cards = groups.flatMap(function (group) { return group.cards })
    if (section !== 'general' && !cards.some(function (card) { return card.id === section })) section = 'general'
    var navItem = function (key, label) {
      return h('button', {
        class: 'settings-nav-item' + (section === key ? ' active' : ''),
        'aria-current': section === key ? 'page' : undefined,
        onclick: function () {
          if (S.settingsSection === key) return
          S.settingsSection = key
          render()
        },
      }, label)
    }
    var nav = h('aside', { class: 'settings-nav' },
      h('div', { class: 'settings-nav-title' }, t('settings.catalog')),
      navItem('general', t('settings.general')),
      groups.map(function (group) {
        return h('div', { class: 'settings-nav-group' },
          h('div', { class: 'settings-nav-label' }, group.title),
          group.cards.map(function (card) { return navItem(card.id, card.title) }))
      }))
    var body = section === 'general'
      ? h('div', { class: 'settings-masonry' }, appearancePanel(settings), modelPanel(settings, catalog), collectionPanel(settings, meta), dataPanel(meta), agentPanel())
      : sectionPanel(section, cards, settings, meta)
    return h('div', { class: 'page' },
      h('div', { class: 'settings-layout' }, nav, h('div', { class: 'settings-body' }, body)))
  }

  function appearancePanel (settings) {
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.appearance')),
      h('div', { class: 'form-grid' },
        labeledField(t('settings.appearance'), 'set-appearance',
          h('select', { id: 'set-appearance', onchange: function (event) {
            S.appearance = event.target.value
            applyTheme()
          } }, ['follow', 'light', 'dark'].map(function (value) {
            return h('option', { value: value, selected: (settings.appearance || 'follow') === value }, t('appearance.' + value))
          })),
          { hint: t('settings.appearanceHint') })))
  }

  function modelPanel (settings, catalog) {
    var providers = catalog.providers || []
    var selection = settings.parserSelection || catalog.defaultSelection || { provider: '', model: '' }
    var selected = providers.filter(function (provider) { return provider.id === selection.provider })[0]
    var models = selected ? selected.models : []
    // 默认模型排在最前并预选：当前选择就是默认时，第一项即默认模型；用户仍可下拉改选。
    var orderedProviders = selection.provider
      ? providers.slice().sort(function (a, b) { return (b.id === selection.provider ? 1 : 0) - (a.id === selection.provider ? 1 : 0) })
      : providers
    var orderedModels = selection.model
      ? models.slice().sort(function (a, b) { return (b.id === selection.model ? 1 : 0) - (a.id === selection.model ? 1 : 0) })
      : models
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.model')),
      noticeBox(t('settings.modelHint')),
      providers.length ? null : noticeBox(t('settings.noModels'), { kind: 'warn' }),
      h('div', { class: 'form-grid' },
        labeledField(t('settings.provider'), 'set-provider',
          h('select', { id: 'set-provider', onchange: function (event) {
            var provider = providers.filter(function (item) { return item.id === event.target.value })[0]
            var modelSelect: any = document.getElementById('set-model')
            if (!modelSelect) return
            clear(modelSelect)
            modelSelect.appendChild(h('option', { value: '' }, t('common.none')))
            ;(provider ? provider.models : []).forEach(function (model) {
              modelSelect.appendChild(h('option', { value: model.id }, model.name))
            })
          } }, h('option', { value: '' }, t('common.none')), orderedProviders.map(function (provider) {
            return h('option', { value: provider.id, selected: provider.id === selection.provider }, provider.name)
          }))),
        labeledField(t('settings.modelName'), 'set-model',
          h('select', { id: 'set-model' }, h('option', { value: '' }, t('common.none')), orderedModels.map(function (model) {
            return h('option', { value: model.id, selected: model.id === selection.model }, model.badge ? model.name + ' · ' + model.badge.text : model.name)
          }))),
        h('div', { class: 'form-actions' },
          settings.parserSelection
            ? h('button', { class: 'btn ghost', onclick: function () {
              api('settings', { parserSelection: null }).then(function () { return loadState(true) }).catch(reportError)
            } }, t('settings.modelFollow'))
            : null,
          h('button', { class: 'btn primary', onclick: saveSettings }, t('common.save')))))
  }

  function collectionPanel (settings, meta) {
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.collection')),
      h('div', { class: 'form-grid' },
        labeledField(t('settings.collectionEnabled'), 'set-collection',
          h('div', { class: 'check' }, h('input', { id: 'set-collection', type: 'checkbox', checked: settings.collectionEnabled !== false }))),
        labeledField(t('settings.autoCollect'), 'set-auto',
          h('div', { class: 'check' }, h('input', { id: 'set-auto', type: 'checkbox', checked: settings.autoCollectEnabled !== false }))),
        labeledField(t('settings.maxItems'), 'set-max',
          h('input', { id: 'set-max', type: 'number', min: '1', max: String((meta.limits && meta.limits.maxItemsPerRunLimit) || 50), value: String(settings.maxItemsPerRun || 10) })),
        labeledField(t('settings.mediaApi'), 'set-media',
          h('div', { class: 'check' }, h('input', { id: 'set-media', type: 'checkbox', checked: settings.mediaApiEnabled === true })),
          { full: true }),
        h('div', { class: 'notice full' }, t('settings.mediaApiHint')),
        h('div', { class: 'form-actions' }, h('button', { class: 'btn primary', onclick: saveSettings }, t('common.save')))))
  }

  function dataPanel (meta) {
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.dataDir')),
      h('div', { class: 'kv' },
        h('div', { class: 'k' }, t('settings.dataDir')), h('div', { class: 'v' }, meta.dataDir || t('common.none')),
        h('div', { class: 'k' }, 'store.json'), h('div', { class: 'v' }, meta.storeFile || t('common.none'))))
  }

  function agentPanel () {
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.agent')),
      h('div', { class: 'notice' }, t('settings.agentHint')),
      h('div', null, badge('awbotdsh-intelligent-work', 'sky')))
  }

  /** 单个卡片的分区：采集类给采集设置，模型类给模型设置，其余只说明无需设置。 */
  function sectionPanel (section, cards, settings, meta) {
    var card = cards.filter(function (item) { return item.id === section })[0] || { title: section, desc: '', id: section }
    if (section === 'hotspot' || section === 'trend' || section === 'intel') {
      // 采集已统一到「数据采集」：这里只指向数据采集页，不再单独配置采集参数。
      return h('div', { class: 'settings-masonry' }, sectionHead(card),
        h('div', { class: 'panel' },
          h('p', { class: 'muted' }, t('settings.collectionMoved')),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn primary', onclick: function () { openCollect('insight-content') } }, t('collect.goCollect')))))
    }
    if (section === 'collect') {
      return h('div', { class: 'settings-masonry' }, sectionHead(card),
        h('div', { class: 'panel' },
          h('p', { class: 'muted' }, t('settings.collectionMoved')),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn primary', onclick: function () { openCollect('settings') } }, t('collect.goCollect')))))
    }
    if (section === 'fde' || section === 'consulting') return h('div', { class: 'settings-masonry' }, sectionHead(card), modelPanel(settings, S.state.modelCatalog || { providers: [], defaultSelection: null }))
    return h('div', { class: 'panel' }, h('p', { class: 'muted' }, t('settings.toolNoSettings')))
  }

  function sectionHead (card) {
    return h('div', { class: 'panel' },
      h('h3', null, card.title),
      h('p', { class: 'muted' }, card.desc),
      card.id ? h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openTool(card.id) } }, t('home.open'))) : null)
  }

  /** 设置按卡片分区呈现：只提交当前分区实际存在的控件，未渲染的项保持原值。 */
  function saveSettings (event) {
    // 保存按钮带耗时请求：进行中禁用并标 aria-busy，避免重复提交。
    var button = event && event.currentTarget
    if (button && button.disabled) return
    if (button) {
      button.disabled = true
      button.setAttribute('aria-busy', 'true')
    }
    var provider = (document.getElementById('set-provider') as any)
    var model = (document.getElementById('set-model') as any)
    var appearance = document.getElementById('set-appearance') as any
    var payload: any = { appearance: appearance ? appearance.value : S.appearance }
    if (provider && model && provider.value && model.value) payload.parserSelection = { provider: provider.value, model: model.value }
    var collection = document.getElementById('set-collection') as any
    if (collection) payload.collectionEnabled = collection.checked
    var autoCollect = document.getElementById('set-auto') as any
    if (autoCollect) payload.autoCollectEnabled = autoCollect.checked
    var maxItems = document.getElementById('set-max') as any
    if (maxItems) payload.maxItemsPerRun = Number(maxItems.value) || 10
    var media = document.getElementById('set-media') as any
    if (media) payload.mediaApiEnabled = media.checked
    api('settings', payload).then(function () {
      toast(t('msg.saved'), 'ok')
      return loadState(true)
    }).catch(reportError).finally(function () {
      // 重绘后按钮已是新节点：按原按钮恢复不会留下禁用态。
      if (button && button.isConnected) {
        button.disabled = false
        button.removeAttribute('aria-busy')
      }
    })
  }

  /* ------------------------------------------------------ 日常工作设置 */

  var DAILY_SETTING_SECTIONS = function () {
    var sections = [
      { id: 'bid-suite', title: t('daily.bidSuiteTitle') },
      { id: 'creation', title: t('daily.creationTitle') },
      { id: 'ppt', title: t('daily.pptTitle') },
      { id: 'tables', title: t('daily.tableTitle') },
      { id: 'code', title: t('daily.codeTitle') },
      { id: 'mail', title: t('daily.mailCardTitle') },
    ]
    // 会议脚本未加载时不出现会议分区，避免目录里点开空白页。
    if ((window as any).AwbotdshInsightMeetingViews) sections.push({ id: 'meeting', title: t('meeting.title') })
    return sections
  }

  /** 日常工作设置：左侧是日常工具，右侧是该工具自己的设置。 */
  function dailySettingsPage () {
    var sections = DAILY_SETTING_SECTIONS()
    if (!sections.some(function (item) { return item.id === S.dailySection })) S.dailySection = 'bid-suite'
    var nav = h('aside', { class: 'settings-nav' },
      h('div', { class: 'settings-nav-title' }, t('settings.catalog')),
      sections.map(function (item) {
        return h('button', {
          class: 'settings-nav-item' + (item.id === S.dailySection ? ' active' : ''),
          'aria-current': item.id === S.dailySection ? 'page' : undefined,
          onclick: function () {
            if (S.dailySection === item.id) return
            S.dailySection = item.id
            render()
          },
        }, item.title)
      }))
    return h('div', { class: 'page' },
      h('div', { class: 'settings-layout' }, nav,
        h('div', { class: 'settings-body' }, dailySectionPage())))
  }

  function dailySectionPage () {
    // 创作设置由日常工作面板渲染（表单字段与创作域 CreationSettings 一一对应）。
    if (dailyViews && dailyViews.creation && typeof dailyViews.creation.reset === 'function' && S.dailySection !== 'creation') {
      // 切出「创作」分区时清掉停留在旧项目详情的状态，下次进来回到项目列表。
      dailyViews.creation.reset()
    }
    if (S.dailySection === 'creation') {
      if (dailyViews && dailyViews.creation && typeof dailyViews.creation.settingsPage === 'function') {
        if (!dailyViews.creation.loaded || !dailyViews.creation.loaded()) {
          // 加载中或上次加载失败时不重复发起请求（失败时由页面内的重试按钮触发）。
          var creationState = typeof dailyViews.creation.state === 'function' ? dailyViews.creation.state() : null
          if (!creationState || (!creationState.loading && !creationState.error)) void dailyViews.creation.load()
        }
        return h('div', { class: 'panel-embed' }, dailyViews.creation.settingsPage())
      }
      return h('div', { class: 'panel' }, h('h3', null, t('daily.creationTitle')), h('div', { class: 'muted' }, t('daily.creationNextHint')))
    }
    if (S.dailySection === 'bid-suite') {
      void loadDailySources()
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.sourcesTitle')),
        h('div', { class: 'muted' }, t('daily.sourcesHint')),
        h('div', { id: 'daily-settings-sources' }, t('common.loading')))
    }
    var titles: any = {
      ppt: t('daily.pptTitle'),
      tables: t('daily.tableTitle'),
      meeting: t('meeting.title'),
      code: t('daily.codeTitle'),
      mail: t('daily.mailCardTitle'),
    }
    return h('div', { class: 'panel' },
      h('h3', null, titles[S.dailySection] || ''),
      h('div', { class: 'muted' }, t('daily.noSettings')))
  }

  /** 数据源列表：勾选默认启用的招标数据源，也在此新增 / 删除自定义源。 */
  function loadDailySources () {
    apiGet('daily/state').then(function (state) {
      var sources = (state && state.sources) || []
      var enabled = (state && state.enabledSources) || []
      if (state && state.account) S.dailyAccount = state.account
      var box = document.getElementById('daily-settings-sources')
      if (!box) return
      var container = box
      clear(container)
      if (!sources.length) {
        container.appendChild(h('div', { class: 'empty' }, t('daily.noSources')))
        return
      }
      var picked = enabled.slice()
      sources.forEach(function (source) {
        var checkId = 'daily-src-' + String(source.key).replace(/[^a-zA-Z0-9_-]/g, '_')
        var check = h('input', {
          type: 'checkbox',
          id: checkId,
          checked: picked.indexOf(source.key) >= 0,
          onchange: function (event) {
            if (event.target.checked) { if (picked.indexOf(source.key) < 0) picked.push(source.key) }
            else picked = picked.filter(function (key) { return key !== source.key })
          },
        })
        container.appendChild(h('div', { class: 'row-between' },
          h('label', { class: 'check-row', for: checkId },
            check,
            h('span', null, source.name + (source.builtin ? '' : ' · ' + t('daily.custom'))),
            source.note ? h('span', { class: 'muted' }, source.note) : null),
          !source.builtin
            ? h('button', {
              class: 'btn small danger',
              onclick: async function () {
                if (!(await confirmDialog(t('daily.removeSourceConfirm', { name: source.name }), { confirmLabel: t('common.delete') }))) return
                api('tender/source/remove', { key: source.key }).then(loadDailySources).catch(reportError)
              },
            }, t('common.delete'))
            : null))
      })
      var nameInput = h('input', { type: 'text', placeholder: t('daily.customName'), id: 'daily-source-name', 'aria-label': t('daily.customName'), required: 'required' })
      var urlInput = h('input', { type: 'text', placeholder: 'https://', id: 'daily-source-url', 'aria-label': t('daily.sourceUrl'), required: 'required' })
      container.appendChild(h('div', { class: 'toolbar mt-12' },
        nameInput,
        urlInput,
        h('button', {
          class: 'btn',
          onclick: function () {
            var name = nameInput.value.trim()
            var url = urlInput.value.trim()
            // 缺字段时聚焦并交给浏览器原生校验提示，而不是静默什么都不做。
            if (!name || !url) {
              var missing = name ? urlInput : nameInput
              missing.setAttribute('aria-invalid', 'true')
              missing.focus()
              if (typeof missing.reportValidity === 'function') missing.reportValidity()
              return
            }
            nameInput.removeAttribute('aria-invalid')
            urlInput.removeAttribute('aria-invalid')
            api('tender/source/save', { name: name, url: url }).then(function () {
              toast(t('msg.saved'), 'ok')
              return loadDailySources()
            }).catch(reportError)
          },
        }, t('daily.addSource')),
        h('button', {
          class: 'btn primary',
          onclick: function () {
            api('tender/source/enabled', { keys: picked }).then(function () {
              toast(t('msg.saved'), 'ok')
            }).catch(reportError)
          },
        }, t('daily.saveSources'))))
    }).catch(reportError)
  }

  /* ------------------------------------------------------ 电商情报（INTEL） */

  function intelNum (value) {
    if (value === null || value === undefined) return t('common.none')
    var num = Number(value)
    if (!Number.isFinite(num)) return t('common.none')
    if (num >= 10000) return (num / 10000).toFixed(1) + t('common.wan')
    return num.toLocaleString()
  }

  function intelFavorited (kind, id) {
    var list = S.intel.favorites || []
    return list.some(function (item) { return item.kind === kind && item.id === String(id) })
  }

  function intelToggleFavorite (kind, id) {
    var next = !intelFavorited(kind, id)
    api('intel/favorite', { kind: kind, id: String(id), favorite: next }).then(function (favorites) {
      S.intel.favorites = favorites || []
      S.intel.feed = null
      S.intel.creators = null
      render()
    }).catch(reportError)
  }

  function intelEmpty () {
    var shared = !!(S.corpusStatus && S.corpusStatus.enabled)
    return h('div', { class: 'panel' },
      h('h3', null, t('intel.emptyTitle')),
      h('div', { class: 'notice warn' }, t('intel.emptyHint')),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: goIntelCollect }, t('intel.goCollect')),
        shared ? h('button', { class: 'btn', disabled: S.busy, onclick: function () { void syncIntelCorpus() } }, t('intel.syncShared')) : null))
  }

  function goIntelCollect () {
    openCollect('insight-content')
  }

  function goIntelImport () {
    openCollect('insight-content')
  }

  function syncIntelCorpus () {
    if (S.busy) return
    S.busy = true
    S.error = ''
    render()
    api('corpus/sync', { scope: 'hotspot' }).then(function (result) {
      S.busy = false
      toast(result.message, 'ok')
      S.intel.feed = null
      S.intel.digest = null
      S.intel.creators = null
      void loadState(true)
    }).catch(function (error) {
      S.busy = false
      S.error = t('error.load', { message: error instanceof Error ? error.message : String(error) })
      render()
    })
  }

  function ensureIntelTab (tab) {
    if (tab === 'feed' && !S.intel.feed) return loadIntelFeed()
    if (tab === 'digest' && !S.intel.digest) return loadIntelDigest()
    if (tab === 'creators' && !S.intel.creators) return loadIntelCreators()
    return Promise.resolve()
  }

  function intelBegin () {
    S.intel.loading = true
    S.intel.error = ''
    render()
  }

  function intelFail (error) {
    S.intel.loading = false
    var message = error instanceof Error ? error.message : String(error)
    S.intel.error = error && error.guidance ? message + ' ' + error.guidance : message
    render()
  }

  function loadIntelFeed () {
    if (S.intel.loading) return Promise.resolve()
    intelBegin()
    return apiGet('intel/feed', {
      q: S.intel.q,
      sort: S.intel.sort,
      platform: S.intel.platform,
      tag: S.intel.tag,
      days: S.intel.days,
      minLikes: S.intel.minLikes,
      favoritesOnly: S.intel.favoritesOnly ? '1' : '',
      limit: 50,
    }).then(function (data) { S.intel.feed = data; S.intel.loading = false; render() })
      .catch(intelFail)
  }

  function loadIntelDigest () {
    if (S.intel.loading) return Promise.resolve()
    intelBegin()
    return apiGet('intel/digest')
      .then(function (data) { S.intel.digest = data; S.intel.loading = false; render() })
      .catch(intelFail)
  }

  function loadIntelCreators () {
    if (S.intel.loading) return Promise.resolve()
    intelBegin()
    return apiGet('intel/creators', {
      q: S.intel.q,
      platform: S.intel.platform,
      sort: S.intel.creatorSort,
      favoritesOnly: S.intel.favoritesOnly ? '1' : '',
      page: S.intel.creatorPage,
      pageSize: 20,
    }).then(function (data) { S.intel.creators = data; S.intel.loading = false; render() })
      .catch(intelFail)
  }

  function intelTab () {
    if (S.intel.loading) return h('div', { class: 'panel' }, t('common.loading'))
    if (S.intel.error) {
      return h('div', { class: 'panel' },
        noticeBox(S.intel.error, {
          kind: 'error',
          onRetry: function () { void ensureIntelTab(S.tab.intel) },
          onClose: function () { S.intel.error = ''; render() },
        }))
    }
    var status = S.intelStatus || {}
    if (!status.contents) return intelEmpty()
    if (S.tab.intel === 'digest') return intelDigestTab()
    if (S.tab.intel === 'creators') return intelCreatorsTab()
    return intelFeedTab()
  }

  function intelOption (value, label, current) {
    return h('option', { value: value, selected: current === value }, label)
  }

  function intelFeedToolbar () {
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          id: 'intel-q',
          value: S.intel.q,
          placeholder: t('intel.searchPlaceholder'),
          'aria-label': t('intel.searchPlaceholder'),
          onchange: function (event) { S.intel.q = event.target.value },
        }),
        h('input', {
          type: 'search',
          id: 'intel-tag',
          value: S.intel.tag,
          placeholder: t('intel.tagPlaceholder'),
          'aria-label': t('intel.tagPlaceholder'),
          onchange: function (event) { S.intel.tag = event.target.value },
        }),
        h('select', { id: 'intel-sort', 'aria-label': t('intel.sortLabel'), onchange: function (event) { S.intel.sort = event.target.value } },
          intelOption('smart', t('intel.sortSmart'), S.intel.sort),
          intelOption('heat', t('intel.sortHeat'), S.intel.sort),
          intelOption('published', t('intel.sortPublished'), S.intel.sort),
          intelOption('recent', t('intel.sortRecent'), S.intel.sort)),
        h('select', { id: 'intel-platform', 'aria-label': t('intel.platformLabel'), onchange: function (event) { S.intel.platform = event.target.value } },
          intelOption('', t('intel.allPlatforms'), S.intel.platform),
          intelPlatformOptions(S.intel.platform)),
        h('select', { id: 'intel-days', 'aria-label': t('intel.daysLabel'), onchange: function (event) { S.intel.days = event.target.value } },
          intelOption('', t('intel.anyTime'), S.intel.days),
          intelOption('1', t('intel.day1'), S.intel.days),
          intelOption('7', t('intel.day7'), S.intel.days),
          intelOption('30', t('intel.day30'), S.intel.days)),
        h('select', { id: 'intel-likes', 'aria-label': t('intel.likesLabel'), onchange: function (event) { S.intel.minLikes = event.target.value } },
          intelOption('', t('intel.anyLikes'), S.intel.minLikes),
          intelOption('1000', t('intel.likes1k'), S.intel.minLikes),
          intelOption('10000', t('intel.likes10k'), S.intel.minLikes),
          intelOption('100000', t('intel.likes100k'), S.intel.minLikes)),
        h('label', { class: 'check-row', for: 'intel-favorites' },
          h('input', { id: 'intel-favorites', type: 'checkbox', checked: S.intel.favoritesOnly, onchange: function (event) { S.intel.favoritesOnly = event.target.checked } }),
          h('span', null, t('intel.favoritesOnly'))),
        h('button', { class: 'btn primary', onclick: function () { S.intel.feed = null; void loadIntelFeed() } }, t('intel.query'))),
      h('div', { class: 'muted' }, t('intel.feedHint')),
      h('div', { class: 'tabs' }, (function () {
        var sources = ((S.intelStatus && S.intelStatus.sources) || []).map(function (item) {
          return h('span', { class: 'pill' }, item.name + ' · ' + item.count)
        })
        sources.unshift(h('span', { class: 'muted' }, t('intel.sources')))
        return sources
      })()))
  }

  function intelInteraction (row) {
    return t('intel.likeCommentShare', {
      likes: intelNum(row.likes),
      comments: intelNum(row.comments),
      shares: intelNum(row.shares),
    })
  }

  function intelContentColumns () {
    return [
      { title: t('intel.colTitle'), render: function (row) { return h('a', { href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title || t('common.none')) } },
      { title: t('intel.colIndustry'), render: function (row) { return (row.tags || []).slice(0, 2).join(t('common.listSep')) || (row.keywords || []).slice(0, 2).join(t('common.listSep')) } },
      { title: t('intel.colPlatform'), key: 'platform' },
      { title: t('intel.colAuthor'), key: 'author' },
      { title: t('intel.colInteraction'), render: intelInteraction },
      { title: t('intel.colScore'), render: function (row) { return String(row.score) } },
      { title: t('intel.colPublished'), render: function (row) { return formatTime(row.publishedAt) } },
      { title: t('intel.colCollected'), render: function (row) { return formatTime(row.collectedAt) } },
    ]
  }

  function intelFeedTab () {
    var result = S.intel.feed
    var items = (result && result.items) || []
    var columns = intelContentColumns()
    columns.push({
      title: t('common.actions'),
      render: function (row) {
        var on = intelFavorited('content', row.id)
        return h('button', {
          class: 'btn small' + (on ? ' primary' : ''),
          onclick: function () { intelToggleFavorite('content', row.id) },
        }, on ? t('intel.favorited') : t('intel.favorite'))
      },
    })
    return h('div', null,
      intelFeedToolbar(),
      result ? h('div', { class: 'muted' }, t('intel.totalLine', { total: result.total || 0 })) : null,
      h('div', { class: 'panel' }, table(columns, items, t('intel.empty'))))
  }

  function intelDigestTab () {
    var digest = S.intel.digest
    if (!digest) return h('div', { class: 'panel' }, t('common.loading'))
    var summary = digest.summary || []
    return h('div', null,
      h('div', { class: 'panel' },
        h('h3', null, t('intel.digest')),
        h('p', { class: 'muted' }, [digest.date || '', digest.fallback ? t('intel.fallback') : ''].filter(Boolean).join(' · ')),
        h('ul', null, summary.map(function (line) { return h('li', null, line) }))),
      h('div', { class: 'panel' },
        h('h3', null, t('intel.digestTop')),
        table(intelContentColumns(), digest.topContents || [], t('intel.empty'))),
      h('div', { class: 'panel' },
        h('h3', null, t('intel.distribution')),
        (digest.platforms || []).length ? h('div', { class: 'tabs' }, digest.platforms.map(function (item) { return h('span', { class: 'pill' }, item.platform + ' · ' + item.count) })) : null,
        (digest.tags || []).length ? h('div', { class: 'tabs' }, digest.tags.map(function (item) { return h('span', { class: 'pill' }, '#' + item.tag + ' · ' + item.count) })) : null),
      h('div', { class: 'panel' },
        h('h3', null, t('intel.topCreators')),
        table([
          { title: t('intel.creator'), key: 'author' },
          { title: t('intel.colPlatform'), key: 'platform' },
          { title: t('intel.works'), render: function (row) { return row.contentCount + ' / ' + row.highCount } },
          { title: t('intel.maxLikes'), render: function (row) { return intelNum(row.maxLikes) } },
        ], digest.topCreators || [], t('intel.empty'))),
      digest.note ? h('div', { class: 'muted' }, digest.note) : null)
  }

  function intelCreatorsTab () {
    var result = S.intel.creators
    var items = (result && result.items) || []
    var columns = [
      { title: t('intel.creator'), render: function (row) { return row.sampleUrl ? h('a', { href: safeHref(row.sampleUrl), target: '_blank', rel: 'noreferrer' }, row.author || t('common.none')) : (row.author || t('common.none')) } },
      { title: t('intel.colPlatform'), key: 'platform' },
      { title: t('intel.colIndustry'), render: function (row) { return (row.tags || []).join(t('common.listSep')) } },
      { title: t('intel.contentCount'), render: function (row) { return intelNum(row.contentCount) } },
      { title: t('intel.highCount'), render: function (row) { return intelNum(row.highCount) } },
      { title: t('intel.maxLikes'), render: function (row) { return intelNum(row.maxLikes) } },
      { title: t('intel.latest'), render: function (row) { return formatTime(row.latestPublishedAt) } },
      { title: t('common.actions'), render: function (row) {
        var on = intelFavorited('creator', row.id)
        return h('button', {
          class: 'btn small' + (on ? ' primary' : ''),
          onclick: function () { intelToggleFavorite('creator', row.id) },
        }, on ? t('intel.favorited') : t('intel.favorite'))
      } },
    ]
    return h('div', null,
      h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('input', {
            type: 'search',
            id: 'intel-creator-q',
            value: S.intel.q,
            placeholder: t('intel.creatorSearch'),
            'aria-label': t('intel.creatorSearch'),
            onchange: function (event) { S.intel.q = event.target.value },
          }),
          h('select', { id: 'intel-creator-platform', 'aria-label': t('intel.platformLabel'), onchange: function (event) { S.intel.platform = event.target.value } },
            intelOption('', t('intel.allPlatforms'), S.intel.platform),
            intelPlatformOptions(S.intel.platform)),
          h('select', { id: 'intel-creator-sort', 'aria-label': t('intel.sortLabel'), onchange: function (event) { S.intel.creatorSort = event.target.value } },
            intelOption('quality', t('intel.sortQuality'), S.intel.creatorSort),
            intelOption('recent', t('intel.sortRecentCreator'), S.intel.creatorSort),
            intelOption('interaction', t('intel.sortInteraction'), S.intel.creatorSort)),
          h('label', { class: 'check-row', for: 'intel-creator-favorites' },
            h('input', { id: 'intel-creator-favorites', type: 'checkbox', checked: S.intel.favoritesOnly, onchange: function (event) { S.intel.favoritesOnly = event.target.checked } }),
            h('span', null, t('intel.favoritesOnly'))),
          h('button', { class: 'btn primary', onclick: function () { S.intel.creators = null; S.intel.creatorPage = 1; void loadIntelCreators() } }, t('intel.query'))),
        h('div', { class: 'muted' }, t('intel.creatorHint'))),
      result ? h('div', { class: 'muted' }, t('intel.totalLine', { total: result.total || 0 })) : null,
      h('div', { class: 'panel' },
        table(columns, items, t('intel.empty')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', disabled: (S.intel.creatorPage || 1) <= 1, onclick: function () { S.intel.creatorPage = Math.max(1, (S.intel.creatorPage || 1) - 1); S.intel.creators = null; void loadIntelCreators() } }, t('intel.prev')),
          h('span', { class: 'muted' }, t('intel.page', { page: S.intel.creatorPage || 1 })),
          h('button', { class: 'btn', disabled: !(result && result.hasMore), onclick: function () { S.intel.creatorPage = (S.intel.creatorPage || 1) + 1; S.intel.creators = null; void loadIntelCreators() } }, t('intel.next')))))
  }

  var DAILY_VIEWS = ['artifacts', 'creation', 'word', 'ppt', 'excel', 'tables', 'code', 'prototype', 'mindmap', 'flowchart', 'meeting', 'bid-suite', 'tender', 'bid', 'research']
  var INSIGHT_VIEWS = ['collect', 'hotspot', 'trend', 'intel', 'fde', 'consulting', 'prospect', 'asset', 'settings']

  function boot () {
    render()
    loadDailyMeta()
    if (IS_DAILY) {
      // 从左侧「日常工作」菜单进来时先取一次账号与数据源，卡片上的连接状态才是真的。
      // 深链 ?view=<页面> 直接落到对应工具页；?view=settings 落到日常工作设置页。
      if (QUERY_VIEW === 'settings') S.dailySettings = true
      // 三栏工作台的子视图（project / workspace）仍要先进入编程页完成数据加载，页面由 daily-views 按 view 渲染。
      var initialView = DAILY_VIEWS.indexOf(QUERY_VIEW) >= 0 ? QUERY_VIEW : (QUERY_VIEW === 'project' || QUERY_VIEW === 'workspace') ? 'code' : 'home'
      if (dailyViews) dailyViews.go(initialView)
      return loadState(false)
    }
    if (INSIGHT_VIEWS.indexOf(QUERY_VIEW) >= 0) {
      openTool(QUERY_VIEW)
      // 资产分析页不触发状态加载：深链直达时补一次，页面才有元数据。
      if (QUERY_VIEW === 'asset') return loadState(false)
      // 数据采集页的内容采集 / 商品采集按需加载对应 scope 的洞察状态（ensureScopeState）。
      return
    }
    return loadState(false)
  }

  function loadState (silent) {
    var requestedScope = S.scope
    if (!silent) {
      S.loading = true
      render()
    }
    var request
    if (S.scope === 'intel') {
      request = Promise.all([apiGet('intel/status'), apiGet('intel/favorites'), apiGet('corpus/status').catch(function () { return null })]).then(function (results) {
        S.intelStatus = results[0]
        S.intel.favorites = results[1] || []
        S.corpusStatus = results[2]
        return { intel: true }
      })
    } else if (S.scope === 'prospect') {
      request = apiGet('prospect/state').then(function (state) {
        S.prospect.state = state
        if (!S.prospect.dataset && state.datasets && state.datasets.length) {
          S.prospect.dataset = state.datasets[0].dataset
        }
        return state
      })
    } else {
      // 智慧工作设置页要显示设备绑定状态：与洞察状态一起取，绑定失败不影响页面本身。
      var extra: any[] = []
      request = Promise.all([
        apiGet('state', { scope: S.scope, days: S.days[S.scope] }),
        apiGet('corpus/status').catch(function () { return null }),
      ].concat(extra)).then(function (results) {
        S.corpusStatus = results[1]
        if (results[2]) S.dailyAccount = (results[2] as any).account || null
        return results[0]
      })
    }
    return request.then(function (state) {
      S.state = state
      S.loadedScope = requestedScope
      S.appearance = state && state.settings && (state.settings.appearance === 'light' || state.settings.appearance === 'dark') ? state.settings.appearance : 'follow'
      applyTheme()
      S.error = ''
      S.loading = false
      if (S.view === 'tool' && S.tab[S.scope] === 'items') {
        return loadItems(true).then(function () { render() })
      }
      if (S.tool === 'fde' || S.tool === 'consulting') {
        void loadAnalyses(S.tool).then(function () { render() })
        return
      }
      render()
      if (S.scope === 'intel') return ensureIntelTab(S.tab.intel)
    }).catch(function (error) {
      S.error = t('error.load', { message: error instanceof Error ? error.message : String(error) })
      S.loadedScope = requestedScope
      S.loading = false
      render()
    })
  }

  function loadItems (silent, scope?: string) {
    var scopeValue = scope || S.scope
    S.itemsScope = scopeValue
    return apiGet('items', {
      scope: scopeValue,
      search: S.itemQuery,
      sourceId: S.itemSource,
      limit: 200,
    }).then(function (data) {
      S.items = data
      if (!silent) render()
    }).catch(function (error) {
      S.items = { items: [], total: 0 }
      reportError(error)
      if (!silent) render()
    })
  }

  // 卡片分组折叠状态（本机记忆），按分区键存。
  var GROUP_COLLAPSED: Record<string, boolean> = (function () {
    try { return JSON.parse(window.localStorage.getItem('insight.groups.collapsed') || '{}') } catch (error) { return {} }
  })()
  function toggleGroup (key) {
    GROUP_COLLAPSED[key] = !GROUP_COLLAPSED[key]
    try { window.localStorage.setItem('insight.groups.collapsed', JSON.stringify(GROUP_COLLAPSED)) } catch (error) { /* 隐私模式禁用存储时只影响记忆，不影响折叠本身。 */ }
    render()
  }

  // 分区卡片渲染：每组一个可折叠标题，空组不渲染；组内顺序保持稳定。
  function renderCardGroups (groups) {
    return h('div', { class: 'card-groups' }, groups.filter(function (group) { return group.cards && group.cards.length }).map(function (group) {
      var collapsed = !!GROUP_COLLAPSED[group.key]
      return h('section', { class: 'card-group' },
        h('button', { class: 'group-head', 'aria-expanded': collapsed ? 'false' : 'true', onclick: function () { toggleGroup(group.key) } },
          h('span', { class: 'group-caret' }, collapsed ? '▸' : '▾'),
          h('span', { class: 'group-title' }, group.title),
          h('span', { class: 'group-count' }, String(group.cards.length)),
          h('span', { class: 'muted' }, group.desc)),
        collapsed ? null : h('div', { class: 'feature-grid' }, group.cards.map(function (tool) {
          return h('article', { class: 'feature-card', key: tool.id },
            h('div', { class: 'tagline' }, tool.tag),
            h('h3', null, tool.title),
            h('p', null, tool.desc),
            h('div', { class: 'actions' },
              h('button', { class: 'btn primary', onclick: function () { openTool(tool.id) } }, t('home.open'))))
        })))
    }))
  }

  /** 首页与设置目录共用的工具卡片分组：分组标题、说明与卡片一一对应。 */
  function insightToolGroups () {
    return [
      { key: 'content', title: t('group.content'), desc: t('group.contentDesc'), cards: [
        { tag: 'COLLECT', title: t('nav.collect'), desc: t('collect.desc'), id: 'collect' },
        { tag: 'HOTSPOT', title: t('nav.hotspot'), desc: t('hotspot.desc'), id: 'hotspot' },
        { tag: 'TREND', title: t('nav.trend'), desc: t('trend.desc'), id: 'trend' },
        { tag: 'INTEL', title: t('nav.intel'), desc: t('intel.desc'), id: 'intel' },
      ] },
      { key: 'enterprise', title: t('group.enterprise'), desc: t('group.enterpriseDesc'), cards: [
        { tag: 'AI-FDE', title: t('nav.fde'), desc: t('fde.cardDesc'), id: 'fde' },
        { tag: 'CONSULT', title: t('nav.consulting'), desc: t('consulting.cardDesc'), id: 'consulting' },
        { tag: 'P2P', title: t('nav.prospect'), desc: t('prospect.desc'), id: 'prospect' },
      ] },
      { key: 'asset', title: t('group.asset'), desc: t('group.assetDesc'), cards: [
        { tag: 'ASSET', title: t('nav.assetAnalysis'), desc: t('asset.typeDesc'), id: 'asset' },
      ] },
    ]
  }

  function homePage () {
    if (S.loading) return h('div', { class: 'page' }, h('div', { class: 'panel' }, t('common.loading')))
    return h('div', { class: 'page' },
      hero(t('home.heroTitle'), t('home.heroDesc'), [], null),
      S.error ? panelError() : null,
      renderCardGroups(insightToolGroups()))
  }

  /** 页面级错误：可重试、可关闭，避免一次失败把整页卡住。 */
  function panelError () {
    return noticeBox(S.error, {
      kind: 'error',
      onRetry: function () { S.error = ''; void loadState(false) },
      onClose: function () { S.error = ''; render() },
    })
  }

  function render () {
    document.documentElement.lang = S.locale === 'en' ? 'en' : 'zh-CN'
    document.title = IS_DAILY ? t('nav.daily') : t('title')
    // 整页重绘会重建输入控件：先记住焦点与光标位置，绘完再恢复，避免打字时被后台刷新打断。
    var focused: any = document.activeElement
    var focusId = focused && focused.id && app.contains(focused) ? focused.id : ''
    var caretStart = focusId && typeof focused.selectionStart === 'number' ? focused.selectionStart : null
    var caretEnd = focusId && typeof focused.selectionEnd === 'number' ? focused.selectionEnd : null
    clear(app)
    app.appendChild(header())
    if (S.quickSearch.open) app.appendChild(quickSearchPage())
    else if (S.view === 'home') app.appendChild(homePage())
    else if (S.tool === 'collect') app.appendChild(collectPage())
    else if (S.tool === 'settings') app.appendChild(insightSettingsPage())
    else if (dailyViews && DAILY_TOOLS.indexOf(S.tool) >= 0) {
      app.appendChild(IS_DAILY && S.dailySettings ? dailySettingsPage() : dailyViews.page())
    }
    else if ((S.tool === 'fde' || S.tool === 'consulting') && analysisViews) app.appendChild(S.tool === 'fde' ? analysisViews.fdePage() : analysisViews.consultingPage())
    else if (assetViews && ASSET_TOOLS.indexOf(S.tool) >= 0) app.appendChild(assetViews.page())
    else app.appendChild(page())
    if (focusId) {
      var next: any = document.getElementById(focusId)
      if (next && typeof next.focus === 'function') {
        next.focus()
        if (caretStart !== null && typeof next.setSelectionRange === 'function') {
          try { next.setSelectionRange(caretStart, caretEnd) } catch (error) { /* 非文本控件不支持选区设置。 */ }
        }
      }
    }
    // 页面挂载后的收尾（如画布选中高亮、搜索过滤）；子视图没有该钩子时跳过。
    if (dailyViews && typeof dailyViews.afterRender === 'function') dailyViews.afterRender()
  }

  function page () {
    if (S.loading) return h('div', { class: 'page' }, h('div', { class: 'panel' }, t('common.loading')))
    if (!S.state) {
      return h('div', { class: 'page' }, h('div', { class: 'panel' },
        S.error ? panelError() : h('div', null,
          h('div', { class: 'notice error' }, t('common.error')),
          h('div', { class: 'toolbar' }, h('button', { class: 'btn', onclick: function () { void loadState(false) } }, t('common.retry'))))))
    }
    var content: any[] = []
    if (S.error) content.push(panelError())
    var tabs = (TABS as Record<string, string[][]>)[S.scope]
    content.push(h('div', { class: 'tabs' }, tabs.map(function (tab) {
      return h('button', {
        class: 'tab ' + (S.tab[S.scope] === tab[0] ? 'active' : ''),
        'aria-current': S.tab[S.scope] === tab[0] ? 'true' : undefined,
        onclick: function () { openTab(tab[0]) },
      }, t(tab[1]))
    })))
    content.push(tabContent())
    return h('div', { class: 'page' }, heroForScope(), content)
  }

  function openTab (tab) {
    S.tab[S.scope] = tab
    if (S.scope === 'intel') {
      render()
      void ensureIntelTab(tab)
      return
    }
    if (tab === 'items' && !S.items) {
      loadItems(false)
      return
    }
    render()
  }

  function heroForScope () {
    if (S.scope === 'prospect') {
      var pstate = S.prospect.state || {}
      var stats = pstate.stats || {}
      var bd = pstate.bigdata || {}
      return hero(t('prospect.title'), t('prospect.desc'), [
        (stats.total || 0) + ' ' + t('prospect.poolCount'),
        (stats.hot || 0) + ' ' + t('prospect.hotCount'),
        bd.enabled ? (bd.allowed ? t('prospect.dutyReady') : t('prospect.dutyPending')) : t('prospect.dutyOff'),
      ], [
        h('button', { class: 'btn primary', onclick: function () { S.tab.prospect = 'mine'; render() } }, t('prospect.tabMine')),
        h('button', { class: 'btn', onclick: function () { S.tab.prospect = 'pool'; render() } }, t('prospect.tabPool')),
      ])
    }
    if (S.scope === 'intel') {
      var status = S.intelStatus || {}
      var intelPills = [
        (status.contents || 0) + ' ' + t('board.contents'),
        (status.creators || 0) + ' ' + t('intel.creatorCount'),
        (status.activeSources || 0) + ' ' + t('board.activeSources'),
      ]
      if (status.lastRunAt) intelPills.push(t('intel.lastCollected', { time: formatTime(status.lastRunAt) }))
      intelPills.push(t('intel.localContents', { count: status.localContents || 0 }))
      if (status.sharedContents) intelPills.push(t('intel.sharedContents', { count: status.sharedContents }))
      var sharedReady = !!(S.corpusStatus && S.corpusStatus.enabled)
      return hero(t('intel.title'), t('intel.desc'), intelPills, [
        h('button', { class: 'btn primary', onclick: goIntelCollect }, t('collect.goCollect')),
        sharedReady ? h('button', { class: 'btn', disabled: S.busy, onclick: function () { void syncIntelCorpus() } }, t('intel.syncShared')) : null,
        h('button', { class: 'btn ghost', disabled: S.busy, onclick: function () {
          S.intel.feed = null; S.intel.digest = null; S.intel.creators = null
          void loadState(true)
        } }, t('common.refresh')),
      ])
    }
    var isHotspot = S.scope === 'hotspot'
    var counts = S.state.counts || {}
    var pills = [
      (isHotspot ? counts.contents : counts.products) + ' ' + (isHotspot ? t('board.contents') : t('board.products')),
      counts.activeSources + ' ' + t('board.activeSources'),
      t('subtitle'),
    ]
    // 采集已统一到「智慧分析 → 数据采集」：这里只留跳转入口，不再放立即采集 / 导入 / 抓取按钮。
    var actions = [
      h('button', { class: 'btn primary', onclick: function () { openCollect(isHotspot ? 'insight-content' : 'insight-product') } }, t('collect.goCollect')),
    ]
    return hero(isHotspot ? t('hotspot.title') : t('trend.title'), isHotspot ? t('hotspot.desc') : t('trend.desc'), pills, actions)
  }

  function tabContent () {
    if (S.scope === 'prospect') return prospectTab()
    if (S.scope === 'intel') return intelTab()
    var tab = S.tab[S.scope]
    if (tab === 'board') return boardTab()
    if (tab === 'list' && S.scope === 'hotspot') return hotspotListTab()
    if (tab === 'elements' && S.scope === 'trend') return elementsTab()
    if (tab === 'colors' && S.scope === 'trend') return colorsTab()
    if (tab === 'commercial' && S.scope === 'trend') return commercialTab()
    if (tab === 'quadrant' && S.scope === 'trend') return quadrantTab()
    if (tab === 'categories' && S.scope === 'trend') return categoriesTab()
    if (tab === 'attributes' && S.scope === 'trend') return attributesTab()
    if (tab === 'cross' && S.scope === 'trend') return crossTab()
    if (tab === 'priceTrend' && S.scope === 'trend') return priceTrendTab()
    if (tab === 'hotWords' && S.scope === 'trend') return hotWordsTab()
    if (tab === 'competitors' && S.scope === 'trend') return competitorsTab()
    if (tab === 'ranking' && S.scope === 'trend') return rankingTab()
    if (tab === 'research' && S.scope === 'trend') return researchTab()
    if (tab === 'vision' && S.scope === 'trend') return visionTab()
    if (tab === 'brand' && S.scope === 'trend') return brandTab()
    if (tab === 'reportAnalysis' && S.scope === 'trend') return reportAnalysisTab()
    if (tab === 'reportCompare' && S.scope === 'trend') return reportCompareTab()
    if (tab === 'derive' && S.scope === 'trend') return deriveTab()
    if (tab === 'display' && S.scope === 'trend') return displayTab()
    if (tab === 'sources') return sourcesTab(S.scope)
    if (tab === 'subscriptions') return subscriptionsTab(S.scope)
    if (tab === 'runs') return runsTab()
    if (tab === 'items') return itemsTab(S.scope)
    if (tab === 'report') return reportTab()
    return h('div', { class: 'panel' }, t('common.none'))
  }

  function boardTab () {
    var analysis = S.state.analysis || {}
    return S.scope === 'hotspot' ? hotspotBoard(analysis) : trendBoard(analysis)
  }

  function hotspotBoard (analysis) {
    var hotspots = analysis.hotspots || []
    if (!analysis.contents) {
      return h('div', { class: 'panel' },
        emptyState(t('board.emptyHotspot'), { actions: [
          h('button', { class: 'btn primary', onclick: function () { openCollect('insight-content') } }, t('collect.goCollect')),
        ] }))
    }
    var stages = (analysis.stageDistribution || []).filter(function (row) { return row.count > 0 })
    var platforms = analysis.platformDistribution || []
    return h('div', null,
      h('div', { class: 'stat-grid' },
        statCard(t('board.contents'), analysis.contents, t('board.window', { days: analysis.days })),
        statCard(t('board.new24h'), analysis.newContent24h),
        statCard(t('board.hotspots'), hotspots.length),
        statCard(t('board.activeSources'), S.state.counts.activeSources)),
      h('div', { class: 'panel' },
        h('h3', null, t('board.stageDist')),
        barList(stages, function (row) { return stageLabel(row.stage) }, function (row) { return row.count })),
      h('div', { class: 'panel' },
        h('h3', null, t('board.platformDist')),
        barList(platforms, function (row) { return row.platform }, function (row) { return row.count })),
      h('div', { class: 'panel' },
        h('h3', null, t('board.topHotspots')),
        table([
          { title: t('modal.stage'), render: function (row) { return badge(stageLabel(row.stage), stageTone(row.stage)) } },
          { title: t('sources.name'), render: function (row) { return h('span', { class: 'cell-strong' }, row.name) } },
          { title: t('modal.score'), key: 'hotScore' },
          { title: t('modal.growth'), render: function (row) { return Math.round(row.growthRate * 100) + '%' } },
          { title: t('modal.platforms'), render: function (row) { return row.platforms.map(platformLabel).join(t('common.listSep')) } },
          { title: t('board.contents'), key: 'contentCount' },
          { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openHotspot(row.name) } }, t('report.open')) } },
        ], hotspots.slice(0, 8), t('common.none'))))
  }

  function trendBoard (analysis) {
    var elements = analysis.elements || []
    var colors = analysis.colors || []
    var bands = (analysis.priceBands || []).filter(function (row) { return row.count > 0 })
    if (!analysis.products) {
      return h('div', { class: 'panel' },
        emptyState(t('board.emptyTrend'), { actions: [
          h('button', { class: 'btn primary', onclick: function () { openCollect('insight-product') } }, t('collect.goCollect')),
        ] }))
    }
    return h('div', null,
      h('div', { class: 'stat-grid' },
        statCard(t('board.products'), analysis.products, t('board.window', { days: analysis.days })),
        statCard(t('board.avgPrice'), analysis.avgPrice || t('common.none')),
        statCard(t('board.elements'), elements.length),
        statCard(t('board.topColors'), colors.length)),
      h('div', { class: 'panel' },
        h('h3', null, t('board.topElements')),
        barList(elements.slice(0, 10), function (row) { return row.tag }, function (row) { return row.count })),
      h('div', { class: 'panel' },
        h('h3', null, t('board.topColors')),
        colorGrid(colors.slice(0, 8))),
      h('div', { class: 'panel' },
        h('h3', null, t('board.priceBands')),
        priceTable(bands)),
      h('div', { class: 'panel' },
        h('h3', null, t('board.topProducts')),
        productTable((analysis.topProducts || []).slice(0, 10))))
  }

  function colorGrid (colors) {
    if (!colors.length) return h('div', { class: 'muted' }, t('colors.empty'))
    return h('div', { class: 'color-grid' }, colors.map(function (row) {
      return h('div', { class: 'color-card' },
        h('div', { class: 'color-chip', style: 'background:' + row.hex }),
        h('div', { class: 'color-meta' },
          h('strong', null, row.hex),
          row.count + ' · ' + row.share + '% · ' + Math.round(row.growthRate * 100) + '%'))
    }))
  }

  function priceTable (bands) {
    return table([
      { title: t('commercial.band'), key: 'band' },
      { title: t('commercial.count'), key: 'count' },
      { title: t('commercial.share'), render: function (row) { return row.share + '%' } },
      { title: t('commercial.avgPrice'), key: 'avgPrice' },
      { title: t('commercial.avgSales'), key: 'avgSales' },
      { title: t('commercial.newRatio'), render: function (row) { return row.newRatio + '%' } },
      { title: t('commercial.hotScore'), key: 'hotScore' },
    ], bands, t('common.none'))
  }

  function productTable (products) {
    return table([
      { title: t('items.titleField'), render: function (row) { return h('a', { class: 'link cell-strong', href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title) } },
      { title: t('items.author'), key: 'shop' },
      { title: t('commercial.price'), render: function (row) { return row.price === null ? t('common.none') : row.price } },
      { title: t('commercial.sales'), render: function (row) { return row.sales === null ? t('common.none') : row.sales } },
      { title: t('commercial.reviews'), render: function (row) { return row.reviews === null ? t('common.none') : row.reviews } },
      { title: t('elements.tag'), render: function (row) { return row.elementTags.join(t('common.listSep')) } },
    ], products, t('common.none'))
  }

  function hotspotListTab () {
    var hotspots = (S.state.analysis && S.state.analysis.hotspots) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.list')),
      table([
        { title: t('sources.name'), render: function (row) { return h('span', { class: 'cell-strong' }, row.name) } },
        { title: t('modal.stage'), render: function (row) { return badge(stageLabel(row.stage), stageTone(row.stage)) } },
        { title: t('modal.score'), key: 'hotScore' },
        { title: t('modal.growth'), render: function (row) { return Math.round(row.growthRate * 100) + '%' } },
        { title: t('modal.platforms'), render: function (row) { return row.platforms.map(platformLabel).join(t('common.listSep')) } },
        { title: t('board.contents'), key: 'contentCount' },
        { title: t('modal.keywords'), render: function (row) { return row.keywords.join(t('common.listSep')) } },
        { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openHotspot(row.name) } }, t('report.open')) } },
      ], hotspots, t('board.emptyHotspot')))
  }

  function openHotspot (name) {
    apiGet('hotspot', { name: name, days: S.days.hotspot }).then(function (hotspot) {
      var body = h('div', null,
        h('div', { class: 'stat-grid' },
          statCard(t('modal.score'), hotspot.hotScore),
          statCard(t('modal.stage'), stageLabel(hotspot.stage)),
          statCard(t('modal.growth'), Math.round(hotspot.growthRate * 100) + '%'),
          statCard(t('modal.platforms'), hotspot.platforms.map(platformLabel).join(t('common.listSep')))),
        h('div', { class: 'panel' },
          h('h3', null, t('modal.keywords')),
          h('div', null, hotspot.keywords.map(function (keyword) { return h('span', { class: 'pill', style: 'margin:0 6px 6px 0;display:inline-block' }, keyword) }))),
        h('div', { class: 'panel' },
          h('h3', null, t('modal.members')),
          table([
            { title: t('items.titleField'), render: function (row) { return h('a', { class: 'link', href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title) } },
            { title: t('items.author'), key: 'author' },
            { title: t('items.platform'), render: function (row) { return platformLabel(row.platform) } },
            { title: t('items.metrics'), render: function (row) { return row.likes + ' / ' + row.comments + ' / ' + row.shares + ' / ' + row.views } },
            { title: t('items.time'), render: function (row) { return formatTime(row.publishedAt) } },
          ], hotspot.members, t('common.none'))))
      showModal(t('modal.hotspot') + ' · ' + hotspot.name, body, [], true)
    }).catch(reportError)
  }

  function elementsTab () {
    var elements = (S.state.analysis && S.state.analysis.elements) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.elements')),
      barList(elements.slice(0, 20), function (row) { return row.tag }, function (row) { return row.count }),
      h('div', { class: 'mt-14' }),
      table([
        { title: t('elements.tag'), render: function (row) { return h('span', { class: 'cell-strong' }, row.tag) } },
        { title: t('elements.count'), key: 'count' },
        { title: t('elements.growth'), render: function (row) { return Math.round(row.growthRate * 100) + '%' } },
      ], elements, t('elements.empty')))
  }

  function colorsTab () {
    var colors = (S.state.analysis && S.state.analysis.colors) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.colors')),
      colorGrid(colors),
      h('div', { class: 'mt-14' }),
      table([
        { title: t('colors.hex'), render: function (row) { return h('span', { class: 'cell-strong' }, row.hex) } },
        { title: t('elements.count'), key: 'count' },
        { title: t('colors.share'), render: function (row) { return row.share + '%' } },
        { title: t('colors.growth'), render: function (row) { return Math.round(row.growthRate * 100) + '%' } },
      ], colors, t('colors.empty')))
  }

  function commercialTab () {
    var analysis = S.state.analysis || {}
    var bands = (analysis.priceBands || []).filter(function (row) { return row.count > 0 })
    return h('div', null,
      h('div', { class: 'panel' }, h('h3', null, t('commercial.band')), priceTable(bands)),
      h('div', { class: 'panel' }, h('h3', null, t('commercial.topProducts')), productTable((analysis.topProducts || []).slice(0, 10))))
  }

  function quadrantTab () {
    var points = (S.state.analysis && S.state.analysis.quadrant) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.quadrant')),
      h('div', { class: 'notice' }, t('quadrant.hint')),
      points.length ? quadrantSvg(points) : h('div', { class: 'muted' }, t('quadrant.empty')))
  }

  // ---------------- 知衣式趋势分析页签：品类结构 / 属性分析 / 交叉分析 / 价格趋势 / 热词 / 竞店对比 / 爆款榜 ----------------
  // 全部基于用户自己采集或导入的商品行统计；缺失字段的维度跳过，不补造数字。

  function categoriesTab () {
    var rows = (S.state.analysis && S.state.analysis.categories) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.categories')),
      h('div', { class: 'notice' }, t('trend.categoriesHint')),
      rows.length
        ? h('div', null,
          barList(rows.slice(0, 12), function (row) { return row.category }, function (row) { return row.count }),
          h('div', { class: 'mt-14' }),
          table([
            { title: t('trend.colCategory'), render: function (row) { return h('span', { class: 'cell-strong' }, row.category) } },
            { title: t('commercial.count'), key: 'count' },
            { title: t('commercial.share'), render: function (row) { return row.share + '%' } },
            { title: t('commercial.avgPrice'), key: 'avgPrice' },
            { title: t('commercial.avgSales'), key: 'avgSales' },
            { title: t('commercial.hotScore'), key: 'hotScore' },
          ], rows, t('trend.emptyCategories')))
        : h('div', { class: 'muted' }, t('trend.emptyCategories')))
  }

  function attributesTab () {
    var rows = (S.state.analysis && S.state.analysis.attributes) || []
    // 按维度分组展示，每个维度一张小表。
    var dimensions: string[] = []
    rows.forEach(function (row) { if (dimensions.indexOf(row.dimension) < 0) dimensions.push(row.dimension) })
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.attributes')),
      h('div', { class: 'notice' }, t('trend.attributesHint')),
      dimensions.length
        ? h('div', null, dimensions.map(function (dimension) {
          var list = rows.filter(function (row) { return row.dimension === dimension })
          return h('div', { class: 'panel', style: 'margin-top:8px' },
            h('h4', { class: 'section-title' }, attributeDimensionLabel(dimension)),
            table([
              { title: t('trend.colValue'), render: function (row) { return h('span', { class: 'cell-strong' }, row.value) } },
              { title: t('commercial.count'), key: 'count' },
              { title: t('commercial.share'), render: function (row) { return row.share + '%' } },
              { title: t('commercial.avgPrice'), key: 'avgPrice' },
              { title: t('commercial.avgSales'), key: 'avgSales' },
            ], list, t('common.none')))
        }))
        : h('div', { class: 'muted' }, t('trend.emptyAttributes')))
  }

  function attributeDimensionLabel (dimension: string) {
    var labels: Record<string, string> = {
      brand: t('trend.dim.brand'),
      style: t('trend.dim.style'),
      fabric: t('trend.dim.fabric'),
      silhouette: t('trend.dim.silhouette'),
      pattern: t('trend.dim.pattern'),
      craft: t('trend.dim.craft'),
      length: t('trend.dim.length'),
    }
    return labels[dimension] || dimension
  }

  function crossTab () {
    var tabs = (S.state.analysis && S.state.analysis.crossTabs) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.cross')),
      h('div', { class: 'notice' }, t('trend.crossHint')),
      tabs.length
        ? h('div', null, tabs.map(function (tab: any) {
          var rows = (tab.rows || []).map(function (row: string) {
            var cells: Record<string, any> = {}
            ;(tab.cells || []).forEach(function (cell: any) { if (cell.row === row) cells[cell.col] = cell })
            return { __row: row, __cells: cells }
          })
          var columns = [{ title: t('trend.colMatrix'), render: function (row: any) { return h('span', { class: 'cell-strong' }, row.__row) } }]
            .concat((tab.cols || []).map(function (col: string) {
              return {
                title: col,
                render: function (row: any) {
                  var cell = row.__cells[col]
                  if (!cell) return t('common.none')
                  return h('span', { title: t('trend.crossCellTitle', { price: cell.avgPrice, sales: cell.avgSales }) }, String(cell.count))
                },
              }
            }))
          return h('div', { class: 'panel', style: 'margin-top:8px' },
            h('h4', { class: 'section-title' }, tab.title),
            h('div', { class: 'muted', style: 'font-size:12px;margin-bottom:6px' }, tab.rowLabel + ' × ' + tab.colLabel + ' · ' + t('trend.crossCellHint')),
            table(columns, rows, t('common.none')))
        }))
        : h('div', { class: 'muted' }, t('trend.emptyCross')))
  }

  function priceTrendTab () {
    var points = (S.state.analysis && S.state.analysis.priceTrend) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.priceTrend')),
      h('div', { class: 'notice' }, t('trend.priceTrendHint')),
      points.length
        ? h('div', null,
          table([
            { title: t('trend.colPeriod'), render: function (row) { return h('span', { class: 'cell-strong' }, row.period) } },
            { title: t('commercial.count'), key: 'count' },
            { title: t('commercial.avgPrice'), key: 'avgPrice' },
            { title: t('commercial.avgSales'), key: 'avgSales' },
          ], points, t('trend.emptyPriceTrend')))
        : h('div', { class: 'muted' }, t('trend.emptyPriceTrend')))
  }

  function hotWordsTab () {
    var words = (S.state.analysis && S.state.analysis.hotWords) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.hotWords')),
      h('div', { class: 'notice' }, t('trend.hotWordsHint')),
      words.length
        ? h('div', null,
          h('div', { class: 'toolbar', style: 'flex-wrap:wrap' }, words.slice(0, 30).map(function (row) {
            return h('span', { class: 'pill', title: t('trend.hotWordTitle', { count: row.count, sales: row.avgSales }) }, row.word + ' · ' + row.count)
          })),
          h('div', { class: 'mt-14' }),
          table([
            { title: t('trend.colWord'), render: function (row) { return h('span', { class: 'cell-strong' }, row.word) } },
            { title: t('commercial.count'), key: 'count' },
            { title: t('commercial.avgSales'), key: 'avgSales' },
            { title: t('commercial.hotScore'), key: 'hotScore' },
          ], words, t('trend.emptyHotWords')))
        : h('div', { class: 'muted' }, t('trend.emptyHotWords')))
  }

  function competitorsTab () {
    var rows = (S.state.analysis && S.state.analysis.competitors) || []
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.competitors')),
      h('div', { class: 'notice' }, t('trend.competitorsHint')),
      rows.length
        ? table([
          { title: t('trend.colShop'), render: function (row) { return h('span', { class: 'cell-strong' }, row.shop) } },
          { title: t('commercial.count'), key: 'count' },
          { title: t('commercial.avgPrice'), key: 'avgPrice' },
          { title: t('trend.colTotalSales'), key: 'totalSales' },
          { title: t('trend.colAvgReviews'), key: 'avgReviews' },
          { title: t('commercial.newRatio'), render: function (row) { return row.newRatio + '%' } },
          { title: t('commercial.hotScore'), key: 'hotScore' },
        ], rows, t('trend.emptyCompetitors'))
        : h('div', { class: 'muted' }, t('trend.emptyCompetitors')))
  }

  function rankingTab () {
    var list = (S.state.analysis && S.state.analysis.rankings) || []
    var rows = list.map(function (row: any, index: number) { return Object.assign({}, row, { __rank: index + 1 }) })
    return h('div', { class: 'panel' },
      h('h3', null, t('tab.ranking')),
      h('div', { class: 'notice' }, t('trend.rankingsHint')),
      rows.length
        ? table([
          { title: t('trend.colRank'), render: function (row) { return String(row.__rank) } },
          { title: t('items.titleField'), render: function (row) { return h('a', { class: 'link cell-strong', href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title) } },
          { title: t('items.author'), key: 'shop' },
          { title: t('commercial.price'), render: function (row) { return row.price === null ? t('common.none') : row.price } },
          { title: t('commercial.sales'), render: function (row) { return row.sales === null ? t('common.none') : row.sales } },
          { title: t('commercial.reviews'), render: function (row) { return row.reviews === null ? t('common.none') : row.reviews } },
          { title: t('commercial.hotScore'), key: 'hotScore' },
        ], rows, t('trend.emptyRankings'))
        : h('div', { class: 'muted' }, t('trend.emptyRankings')))
  }

  // ---------------- 时尚趋势分析 AI 研判页签：趋势调研 / 视觉分析 / 品牌分析 / 报告解析 / 报告对比 / 款式衍生 / 陈列策划 ----------------
  // 输入 → 运行（运行中禁用）→ 结果（Markdown + 复制）；状态保存在 S.trendAi，切换页签后仍保留。

  function trendAiState (key: string): any {
    if (!S.trendAi) S.trendAi = {}
    if (!S.trendAi[key]) S.trendAi[key] = { busy: false, error: '', markdown: '' }
    return S.trendAi[key]
  }

  function trendProductOptions (selected: any) {
    var products = (S.state && S.state.analysis && S.state.analysis.topProducts) || []
    return [h('option', { value: '', selected: !selected }, t('trendAi.vision.productNone'))].concat(products.map(function (product: any) {
      return h('option', { value: String(product.id), selected: String(selected) === String(product.id) }, '#' + product.id + ' ' + product.title)
    }))
  }

  function copyText (text: string) {
    if (!text) return
    navigator.clipboard.writeText(text).then(function () { toast(t('common.copied'), 'ok') }).catch(function () { toast(t('common.error'), 'error') })
  }

  /** AI 研判页签的统一外壳：说明 + 输入区 + 运行按钮 + 错误 / 降级 / 结果区。 */
  function aiTabShell (key: string, titleKey: string, formNodes: any[], runLabelKey?: string, extraNodes?: any) {
    var state = trendAiState(key)
    var resultBlock = null
    if (state.busy) {
      resultBlock = h('div', { class: 'panel' }, h('div', { class: 'muted' }, t('trendAi.running')))
    } else if (state.error) {
      resultBlock = h('div', { class: 'panel' }, noticeBox(state.error, {
        kind: 'error',
        onRetry: function () { state.error = ''; runTrendAi(key) },
        retryLabel: t('common.retry'),
      }))
    } else if (state.markdown) {
      resultBlock = h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', null, t('trendAi.result')),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { copyText(state.markdown) } }, t('trendAi.copy'))),
        state.degraded && state.reason ? noticeBox(t('trendAi.degraded', { reason: state.reason }), { kind: 'warn' }) : null,
        h('pre', { class: 'report' }, state.markdown))
    } else {
      resultBlock = h('div', { class: 'panel' }, h('div', { class: 'muted' }, t('trendAi.emptyResult')))
    }
    return h('div', null,
      h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', null, t(titleKey)),
          h('span', { class: 'spacer' }),
          h('button', {
            class: 'btn primary',
            disabled: state.busy,
            onclick: function () { runTrendAi(key) },
          }, state.busy ? t('trendAi.running') : t(runLabelKey || 'trendAi.run'))),
        h('div', { class: 'notice' }, t('trendAi.hint')),
        extraNodes || null,
        h('div', { class: 'form-grid' }, formNodes)),
      resultBlock)
  }

  function missingProductsNotice () {
    return noticeBox(t('trendAi.needProducts'), {
      kind: 'warn',
      onRetry: function () { openCollect('insight-product') },
      retryLabel: t('trendAi.goCollect'),
    })
  }

  /** 发起一次 AI 研判请求，结果写回状态并重绘。 */
  function runTrendAi (key: string) {
    var state = trendAiState(key)
    if (state.busy) return
    if (key === 'research') return runResearch(state)
    if (key === 'vision') return runVision(state)
    if (key === 'brand') return runBrand(state)
    if (key === 'reportAnalysis') return runReportAnalysis(state)
    if (key === 'reportCompare') return runReportCompare(state)
    if (key === 'derive') return runDerive(state)
    if (key === 'display') return runDisplay(state)
  }

  function startTrendAi (state: any) {
    state.busy = true
    state.error = ''
    render()
  }

  function failTrendAi (state: any, error: any) {
    var message = error instanceof Error ? error.message : String(error)
    state.error = message + (error && error.guidance ? ' ' + error.guidance : '')
    state.busy = false
    render()
  }

  function runResearch (state: any) {
    startTrendAi(state)
    api('trend/research', { topic: state.topic, notes: state.notes }).then(function (result: any) {
      state.markdown = result.markdown || ''
      state.sources = result.sources || []
      state.degraded = result.degraded === true
      state.reason = result.reason || ''
      state.busy = false
      render()
    }).catch(function (error) { failTrendAi(state, error) })
  }

  function runVision (state: any) {
    startTrendAi(state)
    var payload: any = { description: state.description }
    if (state.imageUrl) payload.imageUrls = [state.imageUrl]
    if (state.productId) payload.productId = Number(state.productId)
    api('trend/vision-analysis', payload).then(function (result: any) {
      state.markdown = result.markdown || ''
      state.dimensions = result.dimensions || null
      state.searchPhrases = result.searchPhrases || []
      state.degraded = result.degraded === true
      state.reason = result.reason || ''
      state.busy = false
      render()
    }).catch(function (error) { failTrendAi(state, error) })
  }

  function runBrand (state: any) {
    startTrendAi(state)
    api('trend/brand-analysis', { brand: state.brand, shop: state.shop, brandUrl: state.brandUrl }).then(function (result: any) {
      state.markdown = result.markdown || ''
      state.stats = { products: result.products, avgPrice: result.avgPrice, totalSales: result.totalSales, newRatio: result.newRatio }
      state.degraded = result.degraded === true
      state.reason = result.reason || ''
      state.busy = false
      render()
    }).catch(function (error) { failTrendAi(state, error) })
  }

  function runReportAnalysis (state: any) {
    startTrendAi(state)
    api('trend/report-analysis', { text: state.text }).then(function (result: any) {
      state.markdown = result.markdown || ''
      state.category = result.category || ''
      state.dimensions = result.dimensions || []
      state.busy = false
      render()
    }).catch(function (error) { failTrendAi(state, error) })
  }

  function runReportCompare (state: any) {
    startTrendAi(state)
    api('trend/report-compare', { text: state.text }).then(function (result: any) {
      state.markdown = result.markdown || ''
      state.shared = result.shared || null
      state.productOnly = result.productOnly || null
      state.reportOnly = result.reportOnly || null
      state.busy = false
      render()
    }).catch(function (error) { failTrendAi(state, error) })
  }

  function runDerive (state: any) {
    startTrendAi(state)
    var payload: any = { mode: state.mode, referenceText: state.referenceText, note: state.note }
    if (state.productId) payload.productId = Number(state.productId)
    api('trend/derive', payload).then(function (result: any) {
      state.markdown = result.markdown || result.commentary || ''
      state.prompt = result.prompt || ''
      state.images = result.images || []
      state.degraded = result.degraded === true
      state.reason = result.reason || ''
      state.busy = false
      render()
    }).catch(function (error) { failTrendAi(state, error) })
  }

  function runDisplay (state: any) {
    startTrendAi(state)
    api('trend/display-plan', { theme: state.theme, categories: state.categories }).then(function (result: any) {
      state.markdown = result.markdown || ''
      state.prompt = result.prompt || ''
      state.images = result.images || []
      state.degraded = result.degraded === true
      state.reason = result.reason || ''
      state.busy = false
      render()
    }).catch(function (error) { failTrendAi(state, error) })
  }

  function writeBackFromVision (state: any) {
    if (!state.targetId || !state.dimensions) {
      toast(t('trendAi.vision.noTarget'), 'error')
      return
    }
    var dims = state.dimensions
    var fields: Record<string, unknown> = {}
    ;['category', 'silhouette', 'fabric', 'pattern', 'craft', 'length', 'style'].forEach(function (field) {
      if (dims[field]) fields[field] = dims[field]
    })
    if (dims.colors && dims.colors.length) fields.colors = dims.colors
    api('trend/write-back', { productId: Number(state.targetId), fields: fields }).then(function (updated: any) {
      toast(t('trendAi.savedBack', { id: updated.id }), 'ok')
      return loadState(true)
    }).catch(reportError)
  }

  function researchTab () {
    var state = trendAiState('research')
    return aiTabShell('research', 'tab.research', [
      labeledField(t('trendAi.research.topic'), 'ai-research-topic',
        h('input', { id: 'ai-research-topic', class: 'input-field', placeholder: t('trendAi.research.topicPlaceholder'), value: state.topic, oninput: function (event) { state.topic = event.target.value } }),
        { required: true, full: true }),
      labeledField(t('trendAi.research.notes'), 'ai-research-notes',
        h('textarea', { id: 'ai-research-notes', class: 'input-field', rows: '4', placeholder: t('trendAi.research.notesPlaceholder'), value: state.notes, oninput: function (event) { state.notes = event.target.value } }),
        { full: true }),
    ], 'trendAi.run', (state.sources && state.sources.length)
      ? h('div', { class: 'panel', style: 'margin-top:8px' },
        h('h4', { class: 'section-title' }, t('trendAi.research.sources', { count: state.sources.length })),
        table([
          { title: t('sources.name'), render: function (row: any) { return h('a', { class: 'link cell-strong', href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title || row.url) } },
          { title: t('trendAi.research.snippet'), render: function (row: any) { return row.snippet || t('common.none') } },
        ], state.sources, t('common.none')))
      : null)
  }

  function visionTab () {
    var state = trendAiState('vision')
    var hasProducts = ((S.state && S.state.analysis && S.state.analysis.products) || 0) > 0
    var dims = state.dimensions
    var dimRows: any[] = []
    if (dims) {
      ;[
        ['category', 'trend.dim.category'], ['silhouette', 'trend.dim.silhouette'], ['fabric', 'trend.dim.fabric'],
        ['pattern', 'trend.dim.pattern'], ['craft', 'trend.dim.craft'], ['length', 'trend.dim.length'], ['style', 'trend.dim.style'],
      ].forEach(function (pair) {
        if (dims[pair[0]]) dimRows.push({ name: t(pair[1]), value: dims[pair[0]] })
      })
      if (dims.colors && dims.colors.length) dimRows.push({ name: t('tab.colors'), value: (dims.colors || []).join(t('common.listSep')) })
    }
    return h('div', null,
      hasProducts ? null : missingProductsNotice(),
      aiTabShell('vision', 'tab.vision', [
        labeledField(t('trendAi.vision.description'), 'ai-vision-desc',
          h('textarea', { id: 'ai-vision-desc', class: 'input-field', rows: '3', placeholder: t('trendAi.vision.descriptionPlaceholder'), value: state.description, oninput: function (event) { state.description = event.target.value } }),
          { full: true }),
        labeledField(t('trendAi.vision.imageUrl'), 'ai-vision-image',
          h('input', { id: 'ai-vision-image', class: 'input-field', placeholder: t('trendAi.vision.imageUrlPlaceholder'), value: state.imageUrl, oninput: function (event) { state.imageUrl = event.target.value } }),
          { full: true }),
        labeledField(t('trendAi.vision.product'), 'ai-vision-product',
          h('select', { id: 'ai-vision-product', onchange: function (event) { state.productId = event.target.value; render() } }, trendProductOptions(state.productId)),
          { full: true }),
      ], 'trendAi.run', dims
        ? h('div', { class: 'panel', style: 'margin-top:8px' },
          h('h4', { class: 'section-title' }, t('trendAi.vision.phrases')),
          (state.searchPhrases && state.searchPhrases.length)
            ? h('div', { class: 'toolbar', style: 'flex-wrap:wrap' }, state.searchPhrases.map(function (phrase: string) { return h('span', { class: 'pill' }, phrase) }))
            : h('div', { class: 'muted' }, t('common.none')),
          h('div', { class: 'mt-14' }),
          table([
            { title: t('trend.colMatrix'), render: function (row: any) { return h('span', { class: 'cell-strong' }, row.name) } },
            { title: t('trend.colValue'), render: function (row: any) { return row.value } },
          ], dimRows, t('common.none')),
          h('div', { class: 'toolbar mt-14' },
            h('select', { id: 'ai-vision-target', class: 'input-field', 'aria-label': t('trendAi.vision.writeBackTo'), onchange: function (event) { state.targetId = event.target.value } },
              trendProductOptions(state.targetId)),
            h('button', { class: 'btn', onclick: function () { writeBackFromVision(state) } }, t('trendAi.vision.writeBack'))),
          h('div', { class: 'hint' }, t('trendAi.vision.writeBackHint')))
        : null))
  }

  function brandTab () {
    var state = trendAiState('brand')
    var hasProducts = ((S.state && S.state.analysis && S.state.analysis.products) || 0) > 0
    return h('div', null,
      hasProducts ? null : missingProductsNotice(),
      aiTabShell('brand', 'tab.brand', [
        labeledField(t('trendAi.brand.brand'), 'ai-brand-name',
          h('input', { id: 'ai-brand-name', class: 'input-field', placeholder: t('trendAi.brand.brandPlaceholder'), value: state.brand, oninput: function (event) { state.brand = event.target.value } })),
        labeledField(t('trendAi.brand.shop'), 'ai-brand-shop',
          h('input', { id: 'ai-brand-shop', class: 'input-field', placeholder: t('trendAi.brand.shopPlaceholder'), value: state.shop, oninput: function (event) { state.shop = event.target.value } })),
        labeledField(t('trendAi.brand.url'), 'ai-brand-url',
          h('input', { id: 'ai-brand-url', class: 'input-field', placeholder: t('trendAi.brand.urlPlaceholder'), value: state.brandUrl, oninput: function (event) { state.brandUrl = event.target.value } }),
          { full: true }),
      ], 'trendAi.run', state.stats
        ? h('div', { class: 'notice', style: 'margin-top:8px' },
          t('trendAi.brand.stats', { count: state.stats.products, avgPrice: state.stats.avgPrice, totalSales: state.stats.totalSales, newRatio: state.stats.newRatio }))
        : null))
  }

  function reportAnalysisTab () {
    var state = trendAiState('reportAnalysis')
    return aiTabShell('reportAnalysis', 'tab.reportAnalysis', [
      labeledField(t('trendAi.reportAnalysis.text'), 'ai-report-text',
        h('textarea', { id: 'ai-report-text', class: 'input-field', rows: '10', placeholder: t('trendAi.reportAnalysis.textPlaceholder'), value: state.text, oninput: function (event) { state.text = event.target.value } }),
        { full: true, required: true }),
    ], 'trendAi.run', state.category || (state.dimensions && state.dimensions.length)
      ? h('div', { class: 'panel', style: 'margin-top:8px' },
        state.category ? h('div', { class: 'notice' }, t('trendAi.reportAnalysis.category', { category: state.category })) : null,
        h('h4', { class: 'section-title' }, t('trendAi.reportAnalysis.dimensions')),
        table([
          { title: t('trend.colMatrix'), render: function (row: any) { return h('span', { class: 'cell-strong' }, row.name) } },
          { title: t('trend.colValue'), render: function (row: any) { return row.value || t('common.none') } },
        ], state.dimensions || [], t('common.none')))
      : null)
  }

  function metricTable (title: string, metrics: any) {
    if (!metrics) return null
    var rows = [
      { key: 'colors', label: t('trendAi.reportCompare.colors'), value: (metrics.colors || []).join(t('common.listSep')) || t('common.none') },
      { key: 'items', label: t('trendAi.reportCompare.items'), value: (metrics.items || []).join(t('common.listSep')) || t('common.none') },
      { key: 'silhouettes', label: t('trendAi.reportCompare.silhouettes'), value: (metrics.silhouettes || []).join(t('common.listSep')) || t('common.none') },
    ]
    return h('div', { class: 'panel', style: 'margin-top:8px' },
      h('h4', { class: 'section-title' }, title),
      table([
        { title: t('trend.colMatrix'), render: function (row: any) { return h('span', { class: 'cell-strong' }, row.label) } },
        { title: t('trend.colValue'), render: function (row: any) { return row.value } },
      ], rows, t('common.none')))
  }

  function reportCompareTab () {
    var state = trendAiState('reportCompare')
    return aiTabShell('reportCompare', 'tab.reportCompare', [
      labeledField(t('trendAi.reportCompare.text'), 'ai-compare-text',
        h('textarea', { id: 'ai-compare-text', class: 'input-field', rows: '8', placeholder: t('trendAi.reportCompare.textPlaceholder'), value: state.text, oninput: function (event) { state.text = event.target.value } }),
        { full: true }),
    ], 'trendAi.run', state.shared
      ? h('div', null,
        metricTable(t('trendAi.reportCompare.shared'), state.shared),
        metricTable(t('trendAi.reportCompare.productOnly'), state.productOnly),
        metricTable(t('trendAi.reportCompare.reportOnly'), state.reportOnly))
      : null)
  }

  var DERIVE_MODES = ['color', 'detail', 'fabric', 'silhouette', 'fusion']

  function imageStrip (images: any) {
    var rows = images || []
    if (!rows.length) return null
    return h('div', { class: 'toolbar', style: 'flex-wrap:wrap' }, rows.map(function (row: any) {
      var src = row.url || (row.path ? 'file://' + row.path : '')
      return h('div', null,
        src ? h('img', { src: src, alt: t('trendAi.vision.description'), style: 'max-width:220px;border-radius:8px' }) : null,
        row.path ? h('div', { class: 'hint' }, row.path) : null)
    }))
  }

  function deriveTab () {
    var state = trendAiState('derive')
    var hasProducts = ((S.state && S.state.analysis && S.state.analysis.products) || 0) > 0
    return h('div', null,
      hasProducts ? null : missingProductsNotice(),
      aiTabShell('derive', 'tab.derive', [
        labeledField(t('trendAi.derive.product'), 'ai-derive-product',
          h('select', { id: 'ai-derive-product', onchange: function (event) { state.productId = event.target.value } }, trendProductOptions(state.productId))),
        labeledField(t('trendAi.derive.mode'), 'ai-derive-mode',
          h('select', { id: 'ai-derive-mode', onchange: function (event) { state.mode = event.target.value } }, DERIVE_MODES.map(function (mode) {
            return h('option', { value: mode, selected: state.mode === mode }, t('trendAi.derive.mode.' + mode))
          }))),
        labeledField(t('trendAi.derive.referenceText'), 'ai-derive-ref',
          h('textarea', { id: 'ai-derive-ref', class: 'input-field', rows: '3', placeholder: t('trendAi.derive.referenceTextPlaceholder'), value: state.referenceText, oninput: function (event) { state.referenceText = event.target.value } }),
          { full: true }),
        labeledField(t('trendAi.derive.note'), 'ai-derive-note',
          h('input', { id: 'ai-derive-note', class: 'input-field', placeholder: t('trendAi.derive.notePlaceholder'), value: state.note, oninput: function (event) { state.note = event.target.value } }),
          { full: true }),
      ], 'trendAi.run', state.prompt || (state.images && state.images.length)
        ? h('div', { class: 'panel', style: 'margin-top:8px' },
          state.prompt ? h('div', null, h('h4', { class: 'section-title' }, t('trendAi.derive.prompt')), h('div', { class: 'notice' }, state.prompt)) : null,
          state.images && state.images.length ? h('div', { class: 'mt-14' }, h('h4', { class: 'section-title' }, t('trendAi.derive.images', { count: state.images.length })), imageStrip(state.images)) : null)
        : null))
  }

  function displayTab () {
    var state = trendAiState('display')
    return aiTabShell('display', 'tab.display', [
      labeledField(t('trendAi.display.theme'), 'ai-display-theme',
        h('input', { id: 'ai-display-theme', class: 'input-field', placeholder: t('trendAi.display.themePlaceholder'), value: state.theme, oninput: function (event) { state.theme = event.target.value } }),
        { full: true, required: true }),
      labeledField(t('trendAi.display.categories'), 'ai-display-categories',
        h('input', { id: 'ai-display-categories', class: 'input-field', placeholder: t('trendAi.display.categoriesPlaceholder'), value: state.categories, oninput: function (event) { state.categories = event.target.value } }),
        { full: true }),
    ], 'trendAi.run', state.prompt || (state.images && state.images.length)
      ? h('div', { class: 'panel', style: 'margin-top:8px' },
        state.prompt ? h('div', null, h('h4', { class: 'section-title' }, t('trendAi.display.prompt')), h('div', { class: 'notice' }, state.prompt)) : null,
        state.images && state.images.length ? h('div', { class: 'mt-14' }, h('h4', { class: 'section-title' }, t('trendAi.display.images', { count: state.images.length })), imageStrip(state.images)) : null)
      : null)
  }

  function quadrantSvg (points) {
    var width = 680
    var height = 360
    var pad = 52
    var maxX = Math.max.apply(null, points.map(function (point) { return point.interaction }).concat([1]))
    var maxY = Math.max.apply(null, points.map(function (point) { return point.commercial }).concat([1]))
    var svg = svgEl('svg', { class: 'quad-svg', viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': t('tab.quadrant') })
    svg.appendChild(svgEl('line', { x1: pad, y1: height - pad, x2: width - pad, y2: height - pad, stroke: '#2a3f3a', 'stroke-width': 1 }))
    svg.appendChild(svgEl('line', { x1: pad, y1: height - pad, x2: pad, y2: pad, stroke: '#2a3f3a', 'stroke-width': 1 }))
    svg.appendChild(svgEl('line', { x1: width / 2, y1: pad, x2: width / 2, y2: height - pad, stroke: '#1a2724', 'stroke-dasharray': '4 5' }))
    svg.appendChild(svgEl('line', { x1: pad, y1: height / 2, x2: width - pad, y2: height / 2, stroke: '#1a2724', 'stroke-dasharray': '4 5' }))
    svg.appendChild(svgEl('text', { x: width - pad, y: height - pad + 22, class: 'quad-label', 'text-anchor': 'end' }, t('quadrant.x')))
    svg.appendChild(svgEl('text', { x: pad - 30, y: pad - 14, class: 'quad-label' }, t('quadrant.y')))
    points.forEach(function (point) {
      var x = pad + (point.interaction / maxX) * (width - pad * 2)
      var y = height - pad - (point.commercial / maxY) * (height - pad * 2)
      var circle = svgEl('circle', { cx: x, cy: y, r: 5, class: 'quad-point' })
      circle.appendChild(svgEl('title', {}, t('quadrant.pointLabel', { concept: point.concept, interaction: point.interaction, commercial: point.commercial })))
      svg.appendChild(circle)
      svg.appendChild(svgEl('text', { x: x + 7, y: y + 3, class: 'quad-text' }, point.concept.slice(0, 10)))
    })
    return h('div', { class: 'quad-wrap' }, svg)
  }

  function options (items: any, selected: any, labelOf?: any, valueOf?: any) {
    return items.map(function (item) {
      var value = valueOf ? valueOf(item) : item
      var label = labelOf ? labelOf(item) : item
      return h('option', { value: value, selected: String(selected) === String(value) }, label)
    })
  }

  function latestRunBySource () {
    var map = {}
    ;(S.state.runs || []).forEach(function (run) {
      if (run.sourceId > 0 && !(map as any)[run.sourceId]) (map as any)[run.sourceId] = run
    })
    return map
  }

  /**
   * 采集工具族的 scope 参数：默认取 S.scope；从「数据采集」页调用时显式传 'hotspot' 或 'trend'，
   * 这样热点分析 / 电商情报 / 时尚趋势分析的采集全部在数据采集页完成。
   */
  function collectScope (scope) {
    return scope === 'trend' ? 'trend' : 'hotspot'
  }

  function scopeTabs (scope) {
    var scopeValue = collectScope(scope)
    if (!S.collectSubTab) S.collectSubTab = { hotspot: 'sources', trend: 'sources' }
    if (!S.collectSubTab[scopeValue]) S.collectSubTab[scopeValue] = 'sources'
    return S.collectSubTab[scopeValue]
  }

  /** 确保 S.state 是目标 scope 的洞察状态（数据采集页的内容采集 / 商品采集共用）。 */
  function ensureScopeState (scope) {
    var scopeValue = collectScope(scope)
    if (S.loadedScope === scopeValue) return S.state !== null
    if (S.loading) return false
    S.scope = scopeValue
    void loadState(false)
    return false
  }

  function sourcesTab (scope) {
    var scopeValue = collectScope(scope)
    var sources = S.state.sources || []
    var lastRuns = latestRunBySource()
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', null, t('sources.title')),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openSourceForm(scopeValue, null) } }, t('sources.add'))),
      table([
        { title: t('sources.name'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), statusBadge(row.status)) } },
        { title: t('sources.kind'), render: function (row) { return kindLabel(row.kind) + ' · ' + purposeLabel(row.purpose) } },
        { title: t('sources.platform'), render: function (row) { return platformLabel(row.platform) + ' · ' + pageObjectLabel(row.pageObject) } },
        { title: t('sources.keyword') + ' / URL', render: function (row) { return h('div', { class: 'cell-wrap' }, row.keyword || t('common.none'), h('div', { class: 'muted' }, row.urlTemplate || row.siteUrl || t('sources.noUrl'))) } },
        { title: t('sources.lastRun'), render: function (row) {
          var run = (lastRuns as Record<string, any>)[row.id]
          if (!run) return t('common.none')
          return h('div', null, runBadge(run.status), h('div', { class: 'muted' }, formatTime(run.startedAt) + ' · +' + run.inserted))
        } },
        { title: t('common.actions'), class: 'actions-cell', render: function (row) {
          return [
            h('button', { class: 'btn small', disabled: S.busy, onclick: function () { collectSource(scopeValue, row.id) } }, t('common.collect')),
            h('button', { class: 'btn small', onclick: function () { openSourceForm(scopeValue, row) } }, t('common.edit')),
            h('button', { class: 'btn small', onclick: function () { toggleSource(scopeValue, row) } }, row.status === 'active' ? t('common.paused') : t('common.enabled')),
            h('button', { class: 'btn small danger', onclick: function () { removeSource(scopeValue, row) } }, t('common.delete')),
          ]
        } },
      ], sources, t('sources.empty')))
  }

  function toggleSource (scope, row) {
    var payload = Object.assign({}, row, { scope: collectScope(scope), status: row.status === 'active' ? 'paused' : 'active' })
    api('source/save', payload).then(function () {
      toast(t('msg.updated'), 'ok')
      return loadState(true)
    }).catch(reportError)
  }

  async function removeSource (scope, row) {
    if (!(await confirmDialog(t('sources.deleteConfirm', { name: row.name }), { confirmLabel: t('common.delete') }))) return
    api('source/remove', { scope: collectScope(scope), id: row.id }).then(function () {
      toast(t('msg.deleted'), 'ok')
      S.items = null
      return loadState(true)
    }).catch(reportError)
  }

  function collectSource (scope, sourceId) {
    var scopeValue = collectScope(scope)
    if (S.busy) return
    S.busy = true
    render()
    toast(t('msg.collectStarted'))
    api('collect', { scope: scopeValue, sourceId: sourceId }).then(function (result) {
      toast(t('msg.collectDone', { inserted: result.inserted, failed: result.failed }), result.failed ? 'error' : 'ok')
      S.items = null
      return loadState(true)
    }).catch(reportError).then(function () {
      S.busy = false
      render()
    })
  }

  function defaultKind (scope) {
    return collectScope(scope) === 'hotspot' ? 'platformSearch' : 'ecomList'
  }

  function defaultPurpose (kind, scope) {
    if (kind === 'ecomList' || kind === 'shopPage') return 'trend-element'
    if (kind === 'customSite') return collectScope(scope) === 'trend' ? 'trend-element' : 'hotspot'
    return 'hotspot'
  }

  function defaultPlatform (kind) {
    if (kind === 'customSite') return 'custom'
    if (kind === 'ecomList' || kind === 'shopPage') return 'taobao'
    return 'xiaohongshu'
  }

  function defaultPageObject (kind) {
    return kind === 'topic' ? 'topic' : kind === 'creator' ? 'creator' : kind === 'ecomList' ? 'list' : kind === 'shopPage' ? 'shop' : kind === 'customSite' ? 'custom' : 'search'
  }

  function platformOptions (kind) {
    var meta = S.state.meta
    if (kind === 'customSite') return [{ key: 'custom', label: platformLabel('custom') }]
    if (kind === 'ecomList' || kind === 'shopPage') {
      return meta.ecomPlatforms.map(function (key) { return { key: key, label: platformLabel(key) } })
    }
    return meta.socialPlatforms.map(function (key) { return { key: key, label: platformLabel(key) } })
  }

  function openSourceForm (scope, existing) {
    var scopeValue = collectScope(scope)
    var kind = existing ? existing.kind : defaultKind(scopeValue)
    var draft: any = {
      id: existing ? existing.id : 0,
      scope: scopeValue,
      name: existing ? existing.name : '',
      kind: kind,
      purpose: existing ? existing.purpose : defaultPurpose(kind, scopeValue),
      platform: existing ? existing.platform : defaultPlatform(kind),
      keyword: existing ? existing.keyword : '',
      urlTemplate: existing ? existing.urlTemplate : '',
      siteUrl: existing ? existing.siteUrl : '',
      pageObject: existing ? existing.pageObject : defaultPageObject(kind),
      loginRequired: existing ? existing.loginRequired : false,
      note: existing ? existing.note : '',
      status: existing ? existing.status : 'active',
    }
    var container = h('div', { class: 'form-grid' })
    function sync () {
      ;['name', 'keyword', 'urlTemplate', 'siteUrl', 'note'].forEach(function (key) {
        var input: any = document.getElementById('src-' + key)
        if (input) draft[key] = input.value
      })
    }
    function build () {
      sync()
      clear(container)
      var purposeList = (S.state.meta.purposes || []).filter(function (item) {
        return scopeValue === 'hotspot' ? item.key === 'hotspot' : item.key !== 'hotspot'
      })
      var platforms = platformOptions(draft.kind)
      var pageObjects = S.state.meta.pageObjects || []
      append(container, [
        labeledField(t('sources.name'), 'src-name', h('input', { id: 'src-name', value: draft.name, placeholder: t('sources.name') })),
        labeledField(t('sources.kind'), 'src-kind', h('select', { id: 'src-kind', onchange: function (event) {
          draft.kind = event.target.value
          draft.purpose = defaultPurpose(draft.kind, scopeValue)
          draft.platform = defaultPlatform(draft.kind)
          draft.pageObject = defaultPageObject(draft.kind)
          build()
        } }, options((S.state.kinds || []).map(function (item) { return item.key }), draft.kind, kindLabel))),
        labeledField(t('sources.purpose'), 'src-purpose', h('select', { id: 'src-purpose' },
          options(purposeList, draft.purpose, function (item) { return item.label }, function (item) { return item.key }))),
        labeledField(t('sources.platform'), 'src-platform', h('select', { id: 'src-platform' },
          options(platforms, draft.platform, function (item) { return item.label }, function (item) { return item.key }))),
        labeledField(t('sources.keyword'), 'src-keyword', h('input', { id: 'src-keyword', value: draft.keyword, placeholder: t('sources.keywordPlaceholder') })),
        labeledField(t('sources.urlTemplate'), 'src-urlTemplate', h('input', { id: 'src-urlTemplate', value: draft.urlTemplate, placeholder: 'https://example.com/search?q={keyword}' })),
        labeledField(t('sources.siteUrl'), 'src-siteUrl', h('input', { id: 'src-siteUrl', value: draft.siteUrl, placeholder: 'https://example.com/list' })),
        labeledField(t('sources.pageObject'), 'src-pageObject', h('select', { id: 'src-pageObject' },
          options(pageObjects, draft.pageObject, pageObjectLabel))),
        labeledField(t('sources.status'), 'src-status', h('select', { id: 'src-status' },
          options(['active', 'paused'], draft.status, function (key) { return key === 'active' ? t('common.enabled') : t('common.paused') }))),
        labeledField(t('sources.loginRequired'), 'src-loginRequired',
          h('div', { class: 'check' }, h('input', { id: 'src-loginRequired', type: 'checkbox', checked: draft.loginRequired }))),
        labeledField(t('sources.note'), 'src-note', h('textarea', { id: 'src-note' }, draft.note), { full: true }),
        h('div', { class: 'field full' }, h('div', { class: 'hint' }, t('sources.empty'))),
      ])
    }
    build()
    var actions = [
      { label: t('common.cancel') },
      { label: t('common.save'), kind: 'primary', onClick: function (close) {
        sync()
        var payload = {
          id: draft.id,
          scope: scopeValue,
          name: (document.getElementById('src-name') as any).value,
          kind: (document.getElementById('src-kind') as any).value,
          purpose: (document.getElementById('src-purpose') as any).value,
          platform: (document.getElementById('src-platform') as any).value,
          keyword: (document.getElementById('src-keyword') as any).value,
          urlTemplate: (document.getElementById('src-urlTemplate') as any).value,
          siteUrl: (document.getElementById('src-siteUrl') as any).value,
          pageObject: (document.getElementById('src-pageObject') as any).value,
          loginRequired: (document.getElementById('src-loginRequired') as any).checked,
          status: (document.getElementById('src-status') as any).value,
          note: (document.getElementById('src-note') as any).value,
        }
        api('source/save', payload).then(function () {
          toast(existing ? t('msg.updated') : t('msg.created'), 'ok')
          close()
          return loadState(true)
        }).catch(reportError)
      } },
    ]
    showModal(existing ? t('common.edit') : t('sources.add'), container, actions)
  }

  function subscriptionsTab (scope) {
    var scopeValue = collectScope(scope)
    var subscriptions = S.state.subscriptions || []
    var sourceNames = {}
    ;(S.state.sources || []).forEach(function (source) { (sourceNames as any)[source.id] = source.name })
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', null, t('subscriptions.title')),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openSubscriptionForm(scopeValue, null) } }, t('subscriptions.add'))),
      table([
        { title: t('subscriptions.name'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), statusBadge(row.status)) } },
        { title: t('subscriptions.purpose'), render: function (row) { return purposeLabel(row.purpose) } },
        { title: t('subscriptions.sources'), render: function (row) { return row.sourceIds.map(function (id) { return (sourceNames as any)[id] || ('#' + id) }).join(t('common.listSep')) } },
        { title: t('subscriptions.frequency'), render: function (row) { var list = S.state.meta.frequencies || []; var found = list.filter(function (item) { return item.key === row.frequency })[0]; return found ? found.label : row.frequency } },
        { title: t('subscriptions.lastRun'), render: function (row) { return formatTime(row.lastRunAt) } },
        { title: t('subscriptions.nextRun'), render: function (row) { return nextRunLabel(row) } },
        { title: t('common.actions'), class: 'actions-cell', render: function (row) {
          return [
            h('button', { class: 'btn small', disabled: S.busy, onclick: function () { collectSubscription(scopeValue, row.id) } }, t('common.collect')),
            h('button', { class: 'btn small', onclick: function () { toggleSubscription(scopeValue, row) } }, row.status === 'active' ? t('common.paused') : t('common.enabled')),
            h('button', { class: 'btn small', onclick: function () { openSubscriptionForm(scopeValue, row) } }, t('common.edit')),
            h('button', { class: 'btn small danger', onclick: function () { removeSubscription(scopeValue, row) } }, t('common.delete')),
          ]
        } },
      ], subscriptions, t('subscriptions.empty')))
  }

  function collectSubscription (scope, id) {
    var scopeValue = collectScope(scope)
    if (S.busy) return
    S.busy = true
    render()
    toast(t('msg.collectStarted'))
    api('collect', { scope: scopeValue, subscriptionId: id }).then(function (result) {
      toast(t('msg.collectDone', { inserted: result.inserted, failed: result.failed }), result.failed ? 'error' : 'ok')
      S.items = null
      return loadState(true)
    }).catch(reportError).then(function () {
      S.busy = false
      render()
    })
  }

  function nextRunLabel (row) {
    if (row.frequency === 'manual' || row.status !== 'active') return t('common.none')
    var last = Date.parse(row.lastRunAt || '')
    if (!Number.isFinite(last)) return t('subscriptions.pending')
    var interval = row.frequency === 'daily' ? 86_400_000 : 7 * 86_400_000
    var next = last + interval
    return next <= Date.now() ? t('subscriptions.pending') : formatTime(new Date(next).toISOString())
  }

  function toggleSubscription (scope, row) {
    api('subscription/toggle', { scope: collectScope(scope), id: row.id, enabled: row.status !== 'active' }).then(function () {
      toast(t('msg.updated'), 'ok')
      return loadState(true)
    }).catch(reportError)
  }

  async function removeSubscription (scope, row) {
    if (!(await confirmDialog(t('subscriptions.deleteConfirm', { name: row.name }), { confirmLabel: t('common.delete') }))) return
    api('subscription/remove', { scope: collectScope(scope), id: row.id }).then(function () {
      toast(t('msg.deleted'), 'ok')
      return loadState(true)
    }).catch(reportError)
  }

  function openSubscriptionForm (scope, existing) {
    var scopeValue = collectScope(scope)
    var sources = S.state.sources || []
    var purposeList = (S.state.meta.purposes || []).filter(function (item) {
      return scopeValue === 'hotspot' ? item.key === 'hotspot' : item.key !== 'hotspot'
    })
    var initialPurpose = existing ? existing.purpose : (purposeList[0] && purposeList[0].key)
    var selected = existing
      ? existing.sourceIds.slice()
      : sources.filter(function (source) { return source.purpose === initialPurpose || source.kind === 'customSite' }).map(function (source) { return source.id })
    var body = h('div', { class: 'form-grid' },
      labeledField(t('subscriptions.name'), 'sub-name',
        h('input', { id: 'sub-name', value: existing ? existing.name : '', placeholder: t('subscriptions.name') })),
      labeledField(t('subscriptions.purpose'), 'sub-purpose',
        h('select', { id: 'sub-purpose' }, options(purposeList, existing ? existing.purpose : purposeList[0] && purposeList[0].key, function (item) { return item.label }, function (item) { return item.key }))),
      labeledField(t('subscriptions.frequency'), 'sub-frequency',
        h('select', { id: 'sub-frequency' }, options((S.state.meta.frequencies || []).map(function (item) { return item.key }), existing ? existing.frequency : 'manual', function (key) {
          var found = (S.state.meta.frequencies || []).filter(function (item) { return item.key === key })[0]
          return found ? found.label : key
        }))),
      labeledField(t('sources.status'), 'sub-status',
        h('select', { id: 'sub-status' }, options(['active', 'paused'], existing ? existing.status : 'active', function (key) { return key === 'active' ? t('common.enabled') : t('common.paused') }))),
      labeledField(t('subscriptions.sources'), 'sub-sources',
        sources.length ? h('div', { class: 'check-list', id: 'sub-sources', role: 'group', 'aria-label': t('subscriptions.sources') }, sources.map(function (source) {
          var checked = selected.indexOf(source.id) >= 0
          var boxId = 'sub-src-' + source.id
          return h('label', { class: 'check-row', for: boxId },
            h('input', { id: boxId, type: 'checkbox', value: String(source.id), checked: checked, onchange: function (event) {
              if (event.target.checked) {
                if (selected.indexOf(source.id) < 0) selected.push(source.id)
              } else {
                selected = selected.filter(function (id) { return id !== source.id })
              }
            } }),
            h('span', null, source.name + ' · ' + kindLabel(source.kind) + ' · ' + purposeLabel(source.purpose)))
        })) : noticeBox(t('sources.empty'), { kind: 'warn' }),
        { full: true }))
    var actions = [
      { label: t('common.cancel') },
      { label: t('common.save'), kind: 'primary', onClick: function (close) {
        api('subscription/save', {
          id: existing ? existing.id : 0,
          scope: scopeValue,
          name: (document.getElementById('sub-name') as any).value,
          purpose: (document.getElementById('sub-purpose') as any).value,
          frequency: (document.getElementById('sub-frequency') as any).value,
          status: (document.getElementById('sub-status') as any).value,
          sourceIds: selected,
        }).then(function () {
          toast(existing ? t('msg.updated') : t('msg.created'), 'ok')
          close()
          return loadState(true)
        }).catch(reportError)
      } },
    ]
    showModal(existing ? t('common.edit') : t('subscriptions.add'), body, actions)
  }

  function runsTab () {
    var runs = S.state.runs || []
    var sourceNames = {}
    ;(S.state.sources || []).forEach(function (source) { (sourceNames as any)[source.id] = source.name })
    return h('div', { class: 'panel' },
      h('h3', null, t('runs.title')),
      table([
        { title: t('runs.time'), render: function (row) { return formatTime(row.startedAt) } },
        { title: t('runs.source'), render: function (row) { return row.sourceId > 0 ? ((sourceNames as any)[row.sourceId] || ('#' + row.sourceId)) : t('items.import') } },
        { title: t('runs.mode'), render: function (row) { return modeLabel(row.mode) } },
        { title: t('runs.status'), render: function (row) { return runBadge(row.status) } },
        { title: t('runs.items'), key: 'itemCount' },
        { title: t('runs.inserted'), key: 'inserted' },
        { title: t('runs.skipped'), key: 'skipped' },
        { title: t('runs.error'), render: function (row) { return row.error ? h('div', { class: 'excerpt' }, row.error) : t('common.none') } },
      ], runs, t('runs.empty')))
  }

  function itemsTab (scope) {
    var scopeValue = collectScope(scope)
    var sources = S.state.sources || []
    var data = S.items
    var rows = data && data.items ? data.items : []
    var toolbar = h('div', { class: 'toolbar' },
      h('input', {
        id: 'items-search',
        value: S.itemQuery,
        placeholder: t('items.searchPlaceholder'),
        'aria-label': t('items.searchPlaceholder'),
        class: 'input-field grow-input',
        onkeydown: function (event) { if (event.key === 'Enter') applyItemFilters(scopeValue) },
      }),
      h('select', {
        id: 'items-source',
        'aria-label': t('items.source'),
        class: 'input-field',
        onchange: function (event) { S.itemSource = event.target.value; loadItems(false, scopeValue) },
      }, h('option', { value: '' }, t('common.all')), sources.map(function (source) {
        return h('option', { value: String(source.id), selected: String(S.itemSource) === String(source.id) }, source.name)
      })),
      h('button', { class: 'btn', onclick: function () { applyItemFilters(scopeValue) } }, t('common.search')),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: function () { openImport(scopeValue) } }, t('items.import')),
      h('button', { class: 'btn', onclick: function () { openImportUrl(scopeValue) } }, t('items.importUrl')),
      h('a', { class: 'btn', href: '/api/intelligent-work/export?scope=' + scopeValue + '&format=csv', target: '_blank', rel: 'noreferrer' }, t('items.exportCsv')),
      h('a', { class: 'btn', href: '/api/intelligent-work/export?scope=' + scopeValue + '&format=json', target: '_blank', rel: 'noreferrer' }, t('items.exportJson')))
    var columns = scopeValue === 'hotspot'
      ? [
        { title: t('items.titleField'), render: function (row) { return h('a', { class: 'link cell-strong', href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title) } },
        { title: t('items.platform'), render: function (row) { return platformLabel(row.platform) } },
        { title: t('items.author'), key: 'author' },
        { title: t('items.metrics'), render: function (row) { return row.likes + ' / ' + row.comments + ' / ' + row.shares + ' / ' + row.views } },
        { title: t('modal.keywords'), render: function (row) { return row.keywords.join(t('common.listSep')) } },
        { title: t('items.time'), render: function (row) { return h('div', null, h('div', null, formatTime(row.publishedAt)), h('div', { class: 'muted' }, formatTime(row.collectedAt))) } },
        { title: t('items.source'), key: 'sourceName' },
      ]
      : [
        { title: t('items.titleField'), render: function (row) { return h('a', { class: 'link cell-strong', href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title) } },
        { title: t('items.author'), key: 'shop' },
        { title: t('commercial.price'), render: function (row) { return row.price === null ? t('common.none') : row.price } },
        { title: t('commercial.sales') + ' / ' + t('commercial.reviews'), render: function (row) { return (row.sales === null ? t('common.none') : row.sales) + ' / ' + (row.reviews === null ? t('common.none') : row.reviews) } },
        { title: t('elements.tag'), render: function (row) { return row.elementTags.join(t('common.listSep')) } },
        { title: t('colors.hex'), render: function (row) { return row.colors.join(t('common.listSep')) } },
        { title: t('items.time'), render: function (row) { return h('div', null, h('div', null, formatTime(row.listedAt)), h('div', { class: 'muted' }, formatTime(row.collectedAt))) } },
        { title: t('items.source'), key: 'sourceName' },
      ]
    return h('div', { class: 'panel' },
      h('h3', null, t('items.title')),
      toolbar,
      data ? h('div', { class: 'muted', style: 'margin-bottom:10px' }, t('items.total', { total: data.total })) : h('div', { class: 'muted' }, t('common.loading')),
      data ? table(columns, rows, t('items.empty')) : null)
  }

  function applyItemFilters (scope) {
    var search: any = document.getElementById('items-search')
    var source: any = document.getElementById('items-source')
    if (search) S.itemQuery = search.value
    if (source) S.itemSource = source.value
    loadItems(false, scope)
  }

  function openImport (scope) {
    var scopeValue = collectScope(scope)
    var sources = S.state.sources || []
    var purposeList = (S.state.meta.purposes || []).filter(function (item) {
      return scopeValue === 'hotspot' ? item.key === 'hotspot' : item.key !== 'hotspot'
    })
    var body = h('div', { class: 'form-grid' },
      labeledField(t('import.content'), 'imp-content',
        h('textarea', { id: 'imp-content', placeholder: t('import.placeholder'), style: 'min-height:220px' }),
        { full: true }),
      labeledField(t('import.format'), 'imp-format',
        h('select', { id: 'imp-format' }, options(['auto', 'csv', 'json'], 'auto'))),
      labeledField(t('import.source'), 'imp-source',
        h('select', { id: 'imp-source' }, h('option', { value: '0' }, t('items.import')), sources.map(function (source) {
          return h('option', { value: String(source.id) }, source.name + ' · ' + purposeLabel(source.purpose))
        }))),
      labeledField(t('sources.purpose'), 'imp-purpose',
        h('select', { id: 'imp-purpose' }, options(purposeList, purposeList[0] && purposeList[0].key, function (item) { return item.label }, function (item) { return item.key })),
        { full: true }))
    var actions = [
      { label: t('common.cancel') },
      { label: t('items.import'), kind: 'primary', onClick: function (close) {
        var content = (document.getElementById('imp-content') as any).value
        if (!content.trim()) { toast(t('common.error'), 'error'); return }
        api('import', {
          scope: scopeValue,
          content: content,
          format: (document.getElementById('imp-format') as any).value,
          sourceId: Number((document.getElementById('imp-source') as any).value) || 0,
          purpose: (document.getElementById('imp-purpose') as any).value,
        }).then(function (run) {
          toast(t('msg.importDone', { inserted: run.inserted, skipped: run.skipped }), 'ok')
          close()
          S.items = null
          return loadState(true)
        }).catch(reportError)
      } },
    ]
    showModal(t('import.title'), body, actions, true)
  }

  function openImportUrl (scope) {
    var scopeValue = collectScope(scope)
    var sources = S.state.sources || []
    var purposeList = (S.state.meta.purposes || []).filter(function (item) {
      return scopeValue === 'hotspot' ? item.key === 'hotspot' : item.key !== 'hotspot'
    })
    var body = h('div', { class: 'form-grid' },
      labeledField(t('items.url'), 'imp-url',
        h('input', { id: 'imp-url', placeholder: t('import.urlPlaceholder') }),
        { full: true }),
      labeledField(t('import.source'), 'imp-url-source',
        h('select', { id: 'imp-url-source' }, h('option', { value: '0' }, t('items.import')), sources.map(function (source) {
          return h('option', { value: String(source.id) }, source.name + ' · ' + purposeLabel(source.purpose))
        }))),
      labeledField(t('sources.purpose'), 'imp-url-purpose',
        h('select', { id: 'imp-url-purpose' }, options(purposeList, purposeList[0] && purposeList[0].key, function (item) { return item.label }, function (item) { return item.key }))),
      h('div', { class: 'field full' }, h('div', { class: 'hint' }, t('import.urlHint'))))
    var actions = [
      { label: t('common.cancel') },
      { label: t('items.importUrl'), kind: 'primary', onClick: function (close) {
        var url = (document.getElementById('imp-url') as any).value.trim()
        if (!url) { toast(t('common.error'), 'error'); return }
        api('import-url', {
          scope: scopeValue,
          url: url,
          sourceId: Number((document.getElementById('imp-url-source') as any).value) || 0,
          purpose: (document.getElementById('imp-url-purpose') as any).value,
        }).then(function (run) {
          toast(run.status === 'FAILED' ? (run.error || t('common.error')) : t('msg.urlImportDone', { inserted: run.inserted }), run.status === 'FAILED' ? 'error' : 'ok')
          close()
          S.items = null
          return loadState(true)
        }).catch(reportError)
      } },
    ]
    showModal(t('import.urlTitle'), body, actions)
  }

  function collectNow (scope) {
    var scopeValue = collectScope(scope)
    if (S.busy) return
    S.busy = true
    render()
    toast(t('msg.collectStarted'))
    api('collect', { scope: scopeValue }).then(function (result) {
      toast(t('msg.collectDone', { inserted: result.inserted, failed: result.failed }), result.failed ? 'error' : 'ok')
      S.items = null
      return loadState(true)
    }).catch(reportError).then(function () {
      S.busy = false
      render()
    })
  }

  function reportTab () {
    var reports = S.state.reports || []
    var dayOptions = S.scope === 'hotspot' ? [1, 7, 30] : [7, 30, 90]
    var catalog = S.state.modelCatalog || { providers: [], defaultSelection: null }
    var fallback = catalog.defaultSelection || (S.state.settings && S.state.settings.parserSelection) || { provider: '', model: '' }
    var chosen = S.reportModel && S.reportModel.model ? S.reportModel : null
    var selection = chosen || fallback
    var models = (catalog.providers || []).filter(function (item) { return item.id === selection.provider })[0]
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', null, t('tab.report')),
        h('span', { class: 'spacer' }),
        h('select', { id: 'report-days', class: 'input-field', 'aria-label': t('report.period') },
          dayOptions.map(function (days) { return h('option', { value: String(days), selected: days === S.days[S.scope] }, t('report.days') + ' · ' + days + t('common.dayUnit')) })),
        h('select', {
          id: 'report-model', class: 'input-field', 'aria-label': t('settings.modelName'), title: t('report.modelHint'),
          onchange: function (event) {
            S.reportModel = event.target.value ? { provider: selection.provider, model: event.target.value } : null
          },
        }, h('option', { value: '' }, fallback.model ? t('report.modelDefault', { model: fallback.model }) : t('report.modelNone')),
        (models ? models.models : []).map(function (model) {
          return h('option', { value: model.id, selected: model.id === selection.model }, model.name)
        })),
        h('button', { class: 'btn primary', disabled: S.busy, onclick: generateReport }, t('report.generate'))),
      h('div', { class: 'notice' }, t('report.empty')),
      table([
        { title: t('report.title'), render: function (row) { return h('span', { class: 'cell-strong' }, row.title) } },
        { title: t('report.period'), render: function (row) { return row.periodDays + t('common.dayUnit') } },
        { title: t('report.model'), render: function (row) { return row.model === 'rules' ? badge(t('common.rules'), 'orange') : badge(t('common.host'), 'green') } },
        { title: t('report.createdAt'), render: function (row) { return formatTime(row.createdAt) } },
        { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openReport(row.id) } }, t('report.open')) } },
      ], reports, t('report.empty')))
  }

  function generateReport () {
    if (S.busy) return
    var daysSelect: any = document.getElementById('report-days')
    var days = daysSelect ? Number(daysSelect.value) : S.days[S.scope]
    var modelSelect: any = document.getElementById('report-model')
    var payload: any = { scope: S.scope, days: days }
    if (modelSelect && modelSelect.value) payload.parserSelection = S.reportModel || undefined
    S.busy = true
    render()
    toast(t('report.generating'))
    api('report/generate', payload).then(function (report) {
      toast(t('msg.reportDone'), 'ok')
      return loadState(true).then(function () { openReport(report.id) })
    }).catch(reportError).then(function () {
      S.busy = false
      render()
    })
  }

  function openReport (id) {
    apiGet('report', { id: id }).then(function (report) {
      var pre = h('pre', { class: 'report' }, report.content)
      var body = h('div', null,
        h('div', { class: 'toolbar' },
          badge(report.model === 'rules' ? t('common.rules') : t('common.host'), report.model === 'rules' ? 'orange' : 'green'),
          h('span', { class: 'muted' }, formatTime(report.createdAt)),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () {
            navigator.clipboard.writeText(report.content).then(function () { toast(t('common.copied'), 'ok') }).catch(reportError)
          } }, t('common.copy')),
          h('button', { class: 'btn small', onclick: function () { downloadReport(report) } }, t('report.downloadMd'))),
        pre)
      showModal(report.title, body, [], true)
    }).catch(reportError)
  }

  function downloadReport (report) {
    var blob = new Blob([report.content], { type: 'text/markdown;charset=utf-8' })
    var url = URL.createObjectURL(blob)
    var link = h('a', { href: url, download: 'insight-' + report.scope + '-' + report.id + '.md' })
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
  }

  /** 设置页按进入来源直达该应用自己的设置，不再列其它应用。 */

  function prospectTab () {
    return S.tab.prospect === 'pool' ? prospectPoolTab() : prospectMineTab()
  }

  function prospectDataset () {
    var state = S.prospect.state || {}
    return (state.datasets || []).filter(function (item) { return item.dataset === S.prospect.dataset })[0] || null
  }

  function prospectMineTab () {
    var state = S.prospect.state
    if (!state) return h('div', { class: 'panel' }, t('common.loading'))
    var bd = state.bigdata || {}
    if (!bd.enabled) {
      return h('div', { class: 'panel' },
        h('h3', null, t('prospect.title')),
        h('div', { class: 'notice warn' }, t('prospect.needBigdata')))
    }
    var datasets = state.datasets || []
    if (!datasets.length) {
      return h('div', { class: 'panel' },
        h('h3', null, t('prospect.title')),
        h('div', { class: 'notice warn' }, t('prospect.noDatasets')),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn', onclick: function () { loadState(true) } }, t('common.refresh'))))
    }
    var dataset = prospectDataset() || datasets[0]
    return h('div', null,
      bd.allowed ? null : h('div', { class: 'notice warn' }, (bd.guidance_zh || t('prospect.dutyPending'))),
      h('div', { class: 'panel' },
        h('h3', null, t('prospect.mineTitle')),
        h('div', { class: 'form-grid' },
          labeledField(t('prospect.dataset'), 'p-dataset',
            h('select', { id: 'p-dataset', onchange: function (event) {
              S.prospect.dataset = event.target.value
              S.prospect.filters = {}
              S.prospect.results = null
              render()
            } }, datasets.map(function (item) {
              return h('option', { value: item.dataset, selected: item.dataset === S.prospect.dataset }, item.label + ' (' + item.dataset + ')')
            }))),
          labeledField(t('prospect.limit'), 'p-limit',
            h('input', { id: 'p-limit', type: 'number', min: 1, max: 2000, value: String(S.prospect.limit), onchange: function (event) {
              S.prospect.limit = Math.max(1, Math.min(2000, Number(event.target.value) || 100))
            } })),
          labeledField(t('prospect.scene'), 'p-scene',
            h('input', { id: 'p-scene', type: 'text', value: S.prospect.scene, placeholder: t('prospect.scenePlaceholder'), onchange: function (event) { S.prospect.scene = event.target.value.trim() } }),
            { full: true })),
        (dataset.filter_fields || []).length ? h('div', null,
          h('h4', { class: 'section-title' }, t('prospect.filters')),
          h('div', { class: 'form-grid' }, dataset.filter_fields.map(function (field) {
            var inputId = 'p-filter-' + String(field.key).replace(/[^a-zA-Z0-9_-]/g, '_')
            return labeledField(field.label || field.key, inputId,
              h('input', {
                id: inputId,
                type: field.value_type === 'number' ? 'number' : 'text',
                value: S.prospect.filters[field.key] === undefined ? '' : String(S.prospect.filters[field.key]),
                onchange: function (event) {
                  var value = event.target.value.trim()
                  if (value === '') delete S.prospect.filters[field.key]
                  else S.prospect.filters[field.key] = value
                },
              }))
          }))) : null,
        h('div', { class: 'toolbar mt-12' },
          h('button', { class: 'btn primary', disabled: S.prospect.mining, onclick: function () { void mineProspects() } }, S.prospect.mining ? t('prospect.mining') : t('prospect.mine')),
          h('button', { class: 'btn ghost', onclick: function () {
            S.prospect.filters = {}
            S.prospect.results = null
            render()
          } }, t('prospect.clearFilters')))),
      S.prospect.error ? noticeBox(S.prospect.error, {
        kind: 'error',
        onRetry: function () { void mineProspects() },
        onClose: function () { S.prospect.error = ''; render() },
      }) : null,
      S.prospect.results ? prospectMineResults() : null)
  }

  function prospectMineResults () {
    var result = S.prospect.results
    var rows = result.rows || []
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', null, t('prospect.results', { total: result.total || rows.length })),
        h('div', { class: 'spacer' }),
        rows.length ? h('button', {
          class: 'btn primary',
          disabled: S.prospect.saving,
          'aria-busy': S.prospect.saving ? 'true' : undefined,
          onclick: function () { void saveProspectRows(rows) },
        }, S.prospect.saving ? t('common.working') : t('prospect.saveAll')) : null),
      h('p', { class: 'muted' }, t('prospect.servedBy', { by: result.served_by || 'local' })),
      rows.length ? table([
        {
          title: t('prospect.name'),
          class: 'cell-wrap',
          render: function (row) {
            return h('div', null,
              h('div', { class: 'cell-strong' }, row.name || t('common.none')),
              h('div', { class: 'muted' }, row.company || row.industry || t('common.none')))
          },
        },
        { title: t('prospect.platform'), render: function (row) { return row.platform || t('common.none') } },
        { title: t('prospect.region'), render: function (row) { return [row.country, row.city].filter(Boolean).join(' · ') || t('common.none') } },
        { title: t('prospect.email'), render: function (row) { return row.email || t('common.none') } },
        { title: t('prospect.phone'), render: function (row) { return row.phone || t('common.none') } },
        {
          title: t('common.actions'),
          render: function (row) {
            return h('button', { class: 'btn small', disabled: S.prospect.saving, onclick: function () { void saveProspectRows([row]) } }, t('prospect.saveOne'))
          },
        },
      ], rows) : h('div', { class: 'notice' }, t('prospect.noResults')))
  }

  async function mineProspects () {
    if (S.prospect.mining) return
    S.prospect.mining = true
    S.prospect.error = ''
    render()
    try {
      S.prospect.results = await api('prospect/mine', {
        dataset: S.prospect.dataset,
        filters: S.prospect.filters,
        limit: S.prospect.limit,
        scene: S.prospect.scene,
      })
    } catch (error) {
      S.prospect.results = null
      S.prospect.error = error instanceof Error ? error.message : String(error)
    } finally {
      S.prospect.mining = false
      render()
    }
  }

  async function saveProspectRows (rows) {
    if (S.prospect.saving || !rows || !rows.length) return
    S.prospect.saving = true
    render()
    try {
      var result = await api('prospect/save', { rows: rows })
      toast(t('prospect.saved', { created: result.created || 0, skipped: result.skipped || 0 }), 'ok')
      await loadState(true)
      S.tab.prospect = 'pool'
      render()
    } catch (error) {
      reportError(error)
    } finally {
      S.prospect.saving = false
      render()
    }
  }

  /** 枚举值文案：动态后缀缺失或值为空时退回原始值 / 可读占位，避免渲染出裸键。 */
  function enumLabel (prefix, value, fallback?) {
    var key = prefix + value
    var label = value ? t(key) : ''
    return label && label !== key ? label : (fallback || value || t('common.none'))
  }

  function prospectLevelBadge (level) {
    return badge(enumLabel('prospect.level.', level), level === 'HOT' ? 'green' : level === 'WARM' ? 'orange' : 'gray')
  }

  function prospectStatusBadge (status) {
    var tone = status === 'QUALIFIED' ? 'green' : status === 'REPLIED' ? 'sky' : status === 'CONTACTED' ? 'orange' : 'gray'
    return badge(enumLabel('prospect.status.', status), tone)
  }

  function prospectPoolTab () {
    var state = S.prospect.state
    if (!state) return h('div', { class: 'panel' }, t('common.loading'))
    var prospects = state.prospects || []
    var stats = state.stats || {}
    return h('div', null,
      h('div', { class: 'stat-grid' },
        statCard(t('prospect.poolCount'), stats.total || 0),
        statCard(t('prospect.hotCount'), stats.hot || 0),
        statCard(t('prospect.contactedCount'), stats.contacted || 0),
        statCard(t('prospect.qualifiedCount'), stats.qualified || 0)),
      h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', null, t('prospect.tabPool')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: function () { void loadState(true) } }, t('common.refresh')),
          prospects.length ? h('button', { class: 'btn', onclick: function () { exportProspects(prospects) } }, t('prospect.export')) : null),
        prospects.length ? table([
          {
            title: t('prospect.name'),
            class: 'cell-wrap',
            render: function (row) {
              return h('div', null,
                h('div', { class: 'cell-strong' }, row.name),
                h('div', { class: 'muted' }, row.company || row.datasetLabel || row.dataset))
            },
          },
          { title: t('prospect.contact'), render: function (row) { return row.email || row.phone || t('common.none') } },
          { title: t('prospect.score'), render: function (row) { return h('div', null, h('strong', null, String(row.score || 0) + ' '), prospectLevelBadge(row.level)) } },
          { title: t('prospect.status'), render: function (row) { return prospectStatusBadge(row.status) } },
          {
            title: t('common.actions'),
            render: function (row) {
              return h('div', { class: 'toolbar', style: 'margin:0' },
                h('button', { class: 'btn small primary', onclick: function () { openProspectDetail(row.id) } }, t('prospect.detail')),
                h('button', { class: 'btn small danger', disabled: S.prospect.busyId === row.id, onclick: function () { void removeProspect(row.id) } }, t('common.delete')))
            },
          },
        ], prospects) : h('div', { class: 'notice' }, t('prospect.emptyPool'))),
    )
  }

  function findProspect (id) {
    var state = S.prospect.state || {}
    return (state.prospects || []).filter(function (row) { return row.id === Number(id) })[0] || null
  }

  function openProspectDetail (id) {
    var row = findProspect(id)
    if (!row) return
    var state = S.prospect.state || {}
    var meta = state.meta || {}
    var channels = meta.channels || []
    var statuses = meta.statuses || []
    var body = h('div', null,
      h('div', { class: 'form-grid' },
        kvField(t('prospect.company'), row.company),
        kvField(t('prospect.jobTitle'), row.title),
        kvField(t('prospect.platform'), row.platform),
        kvField(t('prospect.industry'), row.industry),
        kvField(t('prospect.region'), [row.country, row.city].filter(Boolean).join(' · ')),
        kvField(t('prospect.email'), row.email),
        kvField(t('prospect.phone'), row.phone),
        kvField(t('prospect.website'), row.website || row.profileUrl),
        kvField(t('prospect.dataset'), row.datasetLabel || row.dataset),
        kvField(t('prospect.scene'), row.scene)),
      row.notes ? h('div', { class: 'notice' }, h('strong', null, t('prospect.notes')), h('div', null, row.notes)) : null,
      row.scoreReason ? h('div', { class: 'notice' }, h('strong', null, t('prospect.scoreReason')), h('div', null, row.scoreReason), row.opening ? h('div', { style: 'margin-top:6px' }, h('strong', null, t('prospect.opening')), ' ', row.opening) : null, row.risk ? h('div', { class: 'muted', style: 'margin-top:6px' }, h('strong', null, t('prospect.risk')), ' ', row.risk) : null) : null,
      h('div', { class: 'form-grid' },
        labeledField(t('prospect.status'), 'p-status',
          h('select', { id: 'p-status' }, statuses.map(function (item) {
            return h('option', { value: item.value, selected: item.value === row.status }, enumLabel('prospect.status.', item.value, item.label))
          }))),
        labeledField(t('prospect.outreachChannel'), 'p-channel',
          h('select', { id: 'p-channel' }, channels.map(function (item) {
            return h('option', { value: item.value }, item.label)
          })),
          { full: true }),
        labeledField(t('prospect.outreachGoal'), 'p-goal',
          h('input', { id: 'p-goal', type: 'text', placeholder: t('prospect.outreachGoalPlaceholder') }),
          { full: true })),
      row.outreachText ? h('div', { class: 'notice' }, h('strong', null, t('prospect.outreachText')), h('div', null, row.outreachText)) : null)
    showModal(row.name, body, [
      { label: t('prospect.scoreNow'), onClick: function (close) { close(); void scoreProspect(row.id) } },
      { label: t('prospect.generateOutreach'), kind: 'primary', onClick: function (close) {
        var channelNode: any = document.getElementById('p-channel')
        var goalNode: any = document.getElementById('p-goal')
        var channel = channelNode ? channelNode.value : 'EMAIL'
        var goal = goalNode ? goalNode.value : ''
        close()
        void outreachProspect(row.id, channel, goal)
      } },
      { label: t('common.save'), onClick: function (close) {
        var statusNode: any = document.getElementById('p-status')
        var status = statusNode ? statusNode.value : row.status
        close()
        void updateProspect(row.id, status)
      } },
    ], true)
  }

  /** 只读信息行：没有可编辑控件，用定义列表式排版而不是 label。 */
  function kvField (label, value) {
    return h('div', { class: 'kv-row' }, h('div', { class: 'kv-key' }, label), h('div', { class: 'kv-cell' }, value || t('common.none')))
  }

  async function scoreProspect (id) {
    S.prospect.busyId = id
    try {
      await api('prospect/score', { id: id, scene: S.prospect.scene })
      await loadState(true)
      toast(t('prospect.scored'), 'ok')
      openProspectDetail(id)
    } catch (error) {
      reportError(error)
    } finally {
      S.prospect.busyId = 0
      render()
    }
  }

  async function outreachProspect (id, channel, goal) {
    S.prospect.busyId = id
    try {
      await api('prospect/outreach', { id: id, channel: channel, goal: goal })
      await loadState(true)
      toast(t('prospect.outreachReady'), 'ok')
      openProspectDetail(id)
    } catch (error) {
      reportError(error)
    } finally {
      S.prospect.busyId = 0
      render()
    }
  }

  async function updateProspect (id, status) {
    try {
      await api('prospect/update', { id: id, status: status })
      await loadState(true)
      toast(t('msg.saved'), 'ok')
    } catch (error) {
      reportError(error)
    }
  }

  async function removeProspect (id) {
    if (!(await confirmDialog(t('prospect.deleteConfirm'), { confirmLabel: t('common.delete') }))) return
    S.prospect.busyId = id
    render()
    try {
      await api('prospect/remove', { id: id })
      await loadState(true)
      toast(t('msg.deleted'), 'ok')
    } catch (error) {
      reportError(error)
    } finally {
      S.prospect.busyId = 0
      render()
    }
  }

  function exportProspects (rows) {
    var header = [t('prospect.name'), t('prospect.company'), t('prospect.jobTitle'), t('prospect.platform'), t('prospect.email'), t('prospect.phone'), t('prospect.country'), t('prospect.city'), t('prospect.industry'), t('prospect.score'), t('prospect.level'), t('prospect.status'), t('prospect.scene'), t('prospect.notes'), t('prospect.dataset')]
    var lines = [header]
    rows.forEach(function (row) {
      lines.push([
        row.name, row.company, row.title, row.platform, row.email, row.phone, row.country, row.city,
        row.industry, row.score, row.level, row.status, row.scene, row.notes, row.datasetLabel || row.dataset,
      ])
    })
    var csv = '\ufeff' + lines.map(function (line) {
      return line.map(function (cell) { return '"' + String(cell === null || cell === undefined ? '' : cell).replace(/"/g, '""') + '"' }).join(',')
    }).join('\n')
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    var url = URL.createObjectURL(blob)
    var link = h('a', { href: url, download: 'prospects.csv' })
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
  }

  // daily-views.js 以独立脚本加载；缺失时日常工作入口不出现，其余工具照常。
  var dailyMeta = { skills: [], knowledgeProjects: [] }
  // 声明提前（var 提升）：openTool / backToHome / render 在赋值前被调用时只会拿到 undefined，不会抛错。
  var dailyViews: {
    go: (page: string) => void
    page: () => HTMLElement
    back: () => boolean
    atHome: () => boolean
    currentPage?: () => string
    loadMeta: () => Promise<void>
    afterRender?: () => void
    /** 全局搜索命中后按类型打开文档（pdf / word / excel / ppt / mindmap / flowchart / prototype / artifacts）。 */
    openDocument?: (kind: string, id: any) => void
    /** 创作域（panel/creation-views.ts）的入口：load 读取状态、page 渲染工作台、settingsPage 只渲染设置表单、reset 回到项目列表。 */
    creation?: {
      load: (options?: { keepProject?: boolean; keepScroll?: boolean }) => Promise<void>
      page: () => HTMLElement
      settingsPage?: () => HTMLElement
      reset?: () => void
      loaded: () => boolean
      state?: () => { loading?: boolean; error?: string }
    }
    /** 产物工作台（panel/artifact-preview.ts）的公共入口；脚本缺失时为 undefined。 */
    artifact?: {
      openArtifact?: (kind: string, rawId: any, options?: { reveal?: boolean }) => void
    } | null
  } | null = null
  function loadDailyMeta () {
    apiGet('daily/skills').then(function (rows) { dailyMeta.skills = rows || [] }).catch(function () {})
    apiGet('daily/knowledge-projects').then(function (rows) { dailyMeta.knowledgeProjects = rows || [] }).catch(function () {})
  }
  dailyViews = (window as any).AwbotdshInsightDailyViews
    ? (window as any).AwbotdshInsightDailyViews.install({
      h: h, t: t, api: api, apiGet: apiGet, table: table, toast: toast,
      reportError: reportError, showModal: showModal, confirmDialog: confirmDialog, formatTime: formatTime,
      render: render,
      skills: function () { return dailyMeta.skills },
      knowledgeProjects: function () { return dailyMeta.knowledgeProjects },
      // AI 邮箱是宿主侧的 React 面板，卡片只通知宿主切过去。
      openMail: function () {
        try {
          window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-mail' }, window.location.origin)
        } catch (error) {
          // 独立打开面板时没有父窗口，卡片点了没反应比报错好。
        }
      },
      askAiAgent: askAiAgent,
      askAiAgentEdit: askAiAgentEdit,
    })
    : null

  // analysis-views.js 同理：缺失时 AI-FDE / 企业咨询入口不出现。
  var analysisViews: { fdePage: () => HTMLElement; consultingPage: () => HTMLElement } | null = null
  function loadAnalyses (kind) {
    // 历史列表只更新状态，不重绘：分析页的输入框不能被后台刷新重建。
    return apiGet(kind + '/analyses').then(function (rows) {
      S.analyses[kind] = rows || []
    }).catch(function () { S.analyses[kind] = [] })
  }
  analysisViews = (window as any).AwbotdshInsightAnalysisViews
    ? (window as any).AwbotdshInsightAnalysisViews.install({
      h: h, t: t, api: api, apiGet: apiGet, table: table, toast: toast,
      reportError: reportError, showModal: showModal, confirmDialog: confirmDialog, formatTime: formatTime,
      render: render,
      state: function () { return S.state },
      busy: function () {
        return function (value) {
          if (value === undefined) return S.busy
          S.busy = !!value
        }
      },
      history: function (kind) { return S.analyses[kind] || [] },
      reload: function () { return Promise.all([loadAnalyses('fde'), loadAnalyses('consulting')]) },
    })
    : null

  // asset-views.js：资产分析五个工具（无状态确定性计算）。缺失时资产相关卡片点了无反应，其余工具照常。
  var assetViews: { page: () => HTMLElement; go: (tool: string) => void; toolIds: () => string[] } | null = null
  assetViews = (window as any).AwbotdshInsightAssetViews
    ? (window as any).AwbotdshInsightAssetViews.install({
      h: h, t: t, api: api, apiGet: apiGet, table: table, toast: toast,
      reportError: reportError, showModal: showModal, confirmDialog: confirmDialog, formatTime: formatTime,
      render: render,
      state: function () { return S.state },
    })
    : null

  // 智慧分析 · 数据采集：首页推荐流 / 关键词采集 / 采集方案 / 主页作品监控 / 评论监控 / 弹幕监控 / 采集设置。
  // 视图模块在 collect-views.ts（原「新媒体矩阵运营 → 采集与监控」按架构口径迁入智慧分析），这里负责安装与渲染。
  var collectViews: {
    tabs: () => Array<{ key: string; labelKey: string }>
    has: (key: string) => boolean
    render: (key: string) => unknown
  } | null = null
  collectViews = (window as any).AwbotdshInsightCollectViews
    ? (window as any).AwbotdshInsightCollectViews.install({
      h: h, t: t, api: api, apiGet: apiGet, table: table, toast: toast,
      reportError: reportError, showModal: showModal, confirmDialog: confirmDialog, formatTime: formatTime,
      render: render,
      state: function () { return S.state },
      onTabChange: function (key: string) {
        if (collectViews && collectViews.tabs().some(function (tab: { key: string }) { return tab.key === key })) {
          S.collectTab = key
          render()
        }
      },
    })
    : null

  function collectTabs (): Array<{ key: string; labelKey: string }> {
    return collectViews ? collectViews.tabs() : []
  }

  // 数据采集页顶部的智慧分析采集页签：内容采集（热点分析 / 电商情报共用）与商品采集（时尚趋势分析）。
  var COLLECT_INSIGHT_TABS = [
    { key: 'insight-content', labelKey: 'collect.tab.content', scope: 'hotspot' },
    { key: 'insight-product', labelKey: 'collect.tab.product', scope: 'trend' },
  ]

  function collectAllTabs (): Array<{ key: string; labelKey: string }> {
    return COLLECT_INSIGHT_TABS.map(function (tab) { return { key: tab.key, labelKey: tab.labelKey } }).concat(collectTabs())
  }

  function isCollectTab (key: string): boolean {
    return collectAllTabs().some(function (tab) { return tab.key === key })
  }

  /** 打开数据采集页并定位到指定页签（热点分析 / 电商情报 → insight-content；时尚趋势分析 → insight-product）。 */
  function openCollect (tab?: string) {
    if (tab && isCollectTab(tab)) S.collectTab = tab
    S.view = 'tool'
    S.tool = 'collect'
    render()
  }

  /** 在数据采集页内渲染某 scope 的采集面：子页签（数据源 / 订阅 / 批次 / 内容库）+ 采集动作。 */
  function collectInsightPage (scope: string) {
    var scopeValue = collectScope(scope)
    var ready = ensureScopeState(scopeValue)
    var sub = scopeTabs(scopeValue)
    var subTabs = [
      ['sources', 'tab.sources'],
      ['subscriptions', 'tab.subscriptions'],
      ['runs', 'tab.runs'],
      ['items', scopeValue === 'hotspot' ? 'tab.items' : 'collect.tab.productItems'],
    ]
    var switchSub = function (key: string) {
      if (!S.collectSubTab) S.collectSubTab = {}
      S.collectSubTab[scopeValue] = key
      render()
    }
    var body: any
    if (!ready) {
      body = h('div', { class: 'panel' },
        h('div', { class: 'notice' + (S.error ? ' error' : '') }, S.error || t('common.loading')),
        S.error
          ? h('div', { class: 'toolbar' }, h('button', { class: 'btn', onclick: function () { S.loadedScope = null; void loadState(false) } }, t('common.retry')))
          : null)
    } else if (sub === 'sources') {
      body = sourcesTab(scopeValue)
    } else if (sub === 'subscriptions') {
      body = subscriptionsTab(scopeValue)
    } else if (sub === 'runs') {
      body = runsTab()
    } else if (S.itemsScope !== scopeValue) {
      // 首次进入该 scope 的内容库：拉取后自动重绘。
      void loadItems(false, scopeValue)
      body = h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))
    } else {
      body = itemsTab(scopeValue)
    }
    return h('div', { class: 'collect-insight' },
      h('div', { class: 'toolbar' },
        h('div', { class: 'tabs', style: 'margin:0' }, subTabs.map(function (tab: string[]) {
          return h('button', {
            class: 'tab' + (sub === tab[0] ? ' active' : ''),
            'aria-current': sub === tab[0] ? 'true' : undefined,
            onclick: function () { switchSub(tab[0]) },
          }, t(tab[1]))
        })),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn primary', disabled: S.busy, onclick: function () { collectNow(scopeValue) } }, S.busy ? t('common.loading') : t('common.collect')),
        h('button', { class: 'btn', disabled: S.busy, onclick: function () { openImport(scopeValue) } }, t('items.import')),
        h('button', { class: 'btn ghost', disabled: S.busy, onclick: function () { openImportUrl(scopeValue) } }, t('items.importUrl'))),
      body)
  }

  /**
   * 数据采集页：统一承载智慧分析的采集面（内容采集 / 商品采集）与迁入的采集与监控视图
   * （首页推荐流 / 关键词采集 / 采集方案 / 主页作品监控 / 评论监控 / 弹幕监控 / 采集设置），
   * 作为其它业务数据采集的基础。视图来自 collect-views.ts，其它业务可用 panel/types/kit.ts 的 PanelKit 继续扩展。
   */
  function collectPage () {
    var insightTab = COLLECT_INSIGHT_TABS.filter(function (tab) { return tab.key === S.collectTab })[0]
    var tabs = collectAllTabs()
    var current = S.collectTab || (tabs[0] && tabs[0].key) || 'insight-content'
    var content = insightTab
      ? collectInsightPage(insightTab.scope)
      : collectViews && collectViews.has(current)
        ? collectViews.render(current)
        : h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('collect.unavailable')))
    // 「采集设置」页签同时承载 insight 的采集参数（启用采集 / 定时 / 单次条数 / 媒体接口）。
    var hubContent = current === 'settings' && !insightTab
      ? [S.state ? collectionPanel(S.state.settings || {}, S.state.meta || {}) : h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('common.loading')))].concat(Array.isArray(content) ? content : [content])
      : content
    return h('div', { class: 'page' },
      hero(t('collect.title'), t('collect.desc'), [], null),
      h('div', { class: 'tabs' }, tabs.map(function (tab: { key: string; labelKey: string }) {
        return h('button', {
          class: 'tab' + (current === tab.key ? ' active' : ''),
          'aria-current': current === tab.key ? 'true' : undefined,
          onclick: function () { S.collectTab = tab.key; render() },
        }, t(tab.labelKey))
      })),
      insightTab ? content : h('div', { class: 'hub-view' }, hubContent))
  }

  // __APPEND_END__

  window.addEventListener('message', function (event) {
    if (event.origin !== window.location.origin || event.source !== window.parent) return
    var data = event.data
    if (!data || typeof data !== 'object') return
    if (data.type === 'awbotdsh-intelligent-work:locale') {
      S.locale = data.locale === 'en' ? 'en' : 'zh'
      render()
      return
    }
    if (data.type === 'awbotdsh:theme' && (data.appearance === 'light' || data.appearance === 'dark')) {
      S.hostTheme = data.appearance
      applyTheme()
      return
    }
    if (data.type === 'awbotdsh-intelligent-work:open-office-result') {
      toast(t(data.ok === true ? 'daily.nativeOpened' : 'daily.nativeFailed'), data.ok === true ? 'ok' : 'error')
    }
    // 宿主在切换面板后通知打开某个工具页（如营销面板「采集设置」跳到数据采集）。
    if (data.type === 'awbotdsh-intelligent-work:open-view' && typeof data.view === 'string') {
      if (data.view === 'collect' && typeof data.tab === 'string' && isCollectTab(data.tab)) {
        S.collectTab = data.tab
      }
      if (INSIGHT_VIEWS.indexOf(data.view) >= 0) openTool(data.view)
    }
  })


  try {
    window.parent.postMessage({ type: 'awbotdsh-intelligent-work:ready' }, window.location.origin)
  } catch (error) {
    // 独立打开面板时没有父窗口
  }

  setInterval(function () {
    if (document.hidden || S.loading || S.busy) return
    if (S.tab[S.scope] !== 'runs') return
    if ((document.getElementById('modal-root') as HTMLElement).childElementCount > 0) return
    void loadState(true)
  }, 30_000)

  void boot()
})()
