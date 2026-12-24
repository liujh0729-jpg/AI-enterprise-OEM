(function () {
  'use strict'

  var LOCALES = window.MarketingLocales || { zh: {}, en: {} }
  // 接口请求默认超时（毫秒）：单次调用可用 api(action, body, { timeoutMs }) 覆盖。
  var API_TIMEOUT_MS = 120000
  // 表单字段控件的 id 序号：每个表单实例一个，重绘时保持不变，用于 label/for 与焦点恢复。
  var FORM_SEQ = 0
  // 核心兜底文案：locales 文件未收录时通过 hub.text 提供中英文。
  if (window.__AWBHUB__) {
    window.__AWBHUB__.text = window.__AWBHUB__.text || {}
    window.__AWBHUB__.text['error.timeout'] = { zh: '请求超时，请稍后重试', en: 'Request timed out, please retry later' }
    window.__AWBHUB__.text['error.aborted'] = { zh: '请求已取消', en: 'Request cancelled' }
  }
  var SEO_PROSPECT_LABELS = {
    NEW: 'seo.prospect.status.NEW',
    CONTACTED: 'seo.prospect.status.CONTACTED',
    REPLIED: 'seo.prospect.status.REPLIED',
    WON: 'seo.prospect.status.WON',
    REJECTED: 'seo.prospect.status.REJECTED'
  }
  var IS_SETTINGS = window.location.pathname === '/marketing/settings'
  /* ── postMessage 协议 ───────────────────────────────────────
   * 本面板收发的消息名只有这一份表，下面的监听与就绪通知都读它，不手写字面量。
   * 与 awbotdsh-media 的 PANEL_MESSAGES 同名同义：那边发 openMarketingView，
   * 这边收到后切到 view 指定的自媒体视图（distribution / wechat / social）。
   */
  var PROTOCOL = {
    ready: 'awbotdsh-marketing:ready',
    openMarketingView: 'awbotdsh-media:open-marketing-view',
    locale: 'awbotdsh-marketing:locale',
    theme: 'awbotdsh:theme'
  }
  // 跨插件消息可打开的自媒体视图：未知 view 一律忽略，不切页面。
  var MARKETING_VIEWS = ['distribution', 'wechat', 'social']

  /* ── 本机记忆（localStorage）──────────────────────────────────
   * 只存轻量的界面偏好：矩阵导航当前视图、平台芯片、AI 模型。
   * 隐私模式或禁用存储时读写都可能抛错，统一吞掉，只影响记忆不影响功能。
   */
  var HUB_NAV_KEY = 'marketing.hub.nav'
  var HUB_PLATFORM_KEY = 'marketing.hub.platform'
  var AI_MODEL_KEY = 'marketing.aiModel'
  function readStored (key) {
    try { return window.localStorage.getItem(key) || '' } catch (error) { return '' }
  }
  function writeStored (key, value) {
    try {
      if (value === undefined || value === null || value === '') window.localStorage.removeItem(key)
      else window.localStorage.setItem(key, String(value))
    } catch (error) { /* 隐私模式下只影响记忆 */ }
  }

  var S = {
    locale: 'zh',
    hostTheme: 'dark',
    appearance: 'follow',
    view: 'overview',
    feature: 'geo',
    // 一层导航：卡片点开后进入的详情页。kind 决定渲染哪个页面，关闭即清空。
    // 技能运行 / 结果 / 文章 / 编辑类页面都在这里，不再用弹层承载主流程。
    detail: null,
    // 迁移提示页：旧的自媒体运营深链（distribution / wechat / social）。
    migrated: '',
    // 主页技能卡的首个加载请求在途标记。
    skillsPending: false,
    geoView: 'dashboard',
    // GEO 工作区内的二级模式：geo（AI 引擎优化页签）或 seo（原「SEO 优化」工作区）。
    geoMode: 'geo',
    dashboard: null,
    // GEO → 落地页简报（融合原「SEO 落地页简报」技能）：关键词 + 页面类型 → 生成简报。
    geoBrief: { keyword: '', pageType: '落地页', busy: false, result: null, error: '' },
    taskMonitor: null,
    monitorTaskId: 0,
    geoLibraryId: 0,
    geoDistill: { open: false, keyword: '', company: '', count: 50, busy: false, questions: [], selected: {}, libraryId: 0, libraryName: '' },
    skillsData: null,
    // 设置页左侧目录当前选中项：general 或某个功能卡片 id。
    settingsSection: 'general',
    settingsInitFor: '',
    seoData: null,
    seoView: 'overview',
    seoQuery: '',
    seoCompetitorResult: null,
    seoBacklinkResult: null,
    seoSchemaResult: null,
    acqData: null,
    acqView: 'leads',
    acqTasks: null,
    acqTaskPoll: 0,
    acqCatalog: null,
    acqChannelPick: { region: 'cn', group: '', selected: [], keyword: '' },
    scrmData: null,
    scrmView: 'contacts',
    scrmCheckResult: null,
    navData: null,
    navQuery: '',
    navManage: false,
    objection: { data: null, view: 'diagnose', busy: false, query: '', objection: '', product: '', template: '', chatText: '' },
    growth: { KOL: null, GOOGLE: null },
    // 渲染路径专用的在途请求：同一类型同时只发一次，入口与壳层共用。
    growthPending: { KOL: null, GOOGLE: null },
    growthQuery: '',
    growthLevel: '',
    growthStatus: '',
    growthPlatform: '',
    growthCategory: '',
    googleResults: null,
    googleLoading: false,
    googleMax: 10,
    googleQuery: '',
    serpKeyInput: '',
    serpSaving: false,
    conn: {
      meta: null,
      list: null,
      total: 0,
      page: 1,
      pageSize: 9,
      loading: false,
      metaLoading: false,
      // 渲染路径专用的在途请求：入口与面板同时触发 meta 时只发一次。
      metaPending: null,
      // 正在新增到达人库的资源 id：按钮据此禁用，避免重复提交。
      addingId: '',
      // 请求序号守卫：快速切换分类 / 翻页 / 改筛选时，只有最新一次请求能写回结果。
      seq: 0,
      metaSeq: 0,
      error: '',
      category: 'marketing',
      keyword: '',
      province: '',
      city: '',
      filtersOpen: false,
      filters: {
        channels: [],
        talentCategories: [],
        talentTypes: [],
        serviceScenarios: [],
        identityTypes: [],
        associationTypes: [],
        categoryKeys: [],
        minFollowers: '',
        maxFollowers: '',
        minScore: '',
        minMembers: '',
        maxMembers: '',
        sort: 'latest'
      },
      detail: null
    },
    aiModel: '',
    // 自媒体运营：素材库、文案拆解与发布台账共用一份本地状态，换页不重新拉取列表以外的数据。
    creator: {
      view: 'materials',
      state: null,
      query: { source: '', kind: '', from: '', to: '', keyword: '', page: 1, pageSize: 10 },
      page: null,
      preview: null,
      analyze: { materialId: 0, text: '', preset: '', extra: '', result: '', model: '', busy: false, saving: false },
      assets: [],
      // 发布台账：筛选、分页、详情与导出共用的状态。
      ledgerQuery: { status: '', platform: '', keyword: '', page: 1, pageSize: 10 },
      ledgerPage: null,
      ledgerError: '',
      record: null,
      recordError: ''
    },
    state: null,
    projectId: null,
    projectData: null,
    report: null,
    observations: [],
    batchId: 0,
    error: '',
    busy: false,
    // 新媒体矩阵运营（CreatorHub 复刻）的子状态：当前导航视图、平台、"收纳空置平台"开关。
    // 进入时由 hubState() 从本机记忆恢复（仅当值仍在当前导航/平台目录中）。
    hub: { nav: 'overview', platform: 'all', balcony: false }
  }
  var app = document.getElementById('app')

  // 供 hub-*.js 各模块使用的共享核心：渲染原语、状态、接口与刷新入口。
  if (window.__AWBHUB__) {
    window.__AWBHUB__.core = {
      h: h,
      t: t,
      api: api,
      S: S,
      table: table,
      badge: badge,
      statCard: statCard,
      singleSelect: singleSelect,
      openForm: openForm,
      inlineModelSelect: inlineModelSelect,
      aiModelOptions: aiModelOptions,
      modelField: modelField,
      pickedModel: pickedModel,
      ensureAiModel: ensureAiModel,
      confirmDialog: confirmDialog,
      confirmDanger: confirmDanger,
      openModal: openModal,
      setHubNav: function (key) { setHubNav(key) },
      setHubPlatform: function (key) { setHubPlatform(key) },
      toast: toast,
      reportError: reportError,
      downloadText: downloadText,
      copyText: copyText,
      safeHref: safeHref,
      render: render
    }
  }

  function t (key, vars) {
    // 视图模块经 window.__AWBHUB__.text 注册自己的文案，避免多个模块改同一份 locales 文件；
    // 值可以是字符串（中文）或 { zh, en }。
    var extra = (window.__AWBHUB__ && window.__AWBHUB__.text) || {}
    var dict = LOCALES[S.locale] || {}
    var fallback = LOCALES.zh || {}
    var extraValue = extra[key]
    if (extraValue && typeof extraValue === 'object') extraValue = extraValue[S.locale] || extraValue.zh
    var value = dict[key] || fallback[key] || extraValue || key
    if (vars) {
      Object.keys(vars).forEach(function (name) {
        value = value.split('{' + name + '}').join(String(vars[name]))
      })
    }
    return value
  }

  function h (tag, attrs) {
    var node = document.createElement(tag)
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key]
        if (value === undefined || value === null || value === false) return
        if (key === 'class') node.className = value
        else if (key === 'text') node.textContent = String(value)
        else if (key === 'onclick') node.addEventListener('click', value)
        else if (key === 'onchange') node.addEventListener('change', value)
        else if (key === 'oninput') node.addEventListener('input', value)
        else if (key === 'value') node.value = value
        else if (key === 'checked') node.checked = Boolean(value)
        else if (key === 'disabled') node.disabled = Boolean(value)
        else if (key === 'multiple') node.multiple = Boolean(value)
        else node.setAttribute(key, String(value))
      })
    }
    for (var i = 2; i < arguments.length; i += 1) append(node, arguments[i])
    return node
  }

  function append (node, child) {
    if (child === null || child === undefined || child === false) return
    if (Array.isArray(child)) {
      child.forEach(function (item) { append(node, item) })
      return
    }
    if (child instanceof Node) node.appendChild(child)
    else node.appendChild(document.createTextNode(String(child)))
  }

  function clear (node) { node.replaceChildren() }

  function badge (text, tone) { return h('span', { class: 'badge ' + (tone || 'gray') }, text) }

  /**
   * 营销面板接口调用：统一处理超时、外部取消、错误消息与 guidance。
   * - api(action)：GET 语义（无 body）；
   * - api(action, body)：POST JSON；
   * - api(action, body, { timeoutMs, signal })：timeoutMs 覆盖默认 120 秒超时，signal 可外部取消。
   * 后端错误响应 { error, guidance } 会把 guidance 拼到 message 后，reportError 一次显示「原因 + 怎么办」。
   */
  async function api (action, body, options) {
    var opts = options || {}
    var timeoutMs = opts.timeoutMs === undefined || opts.timeoutMs === null ? API_TIMEOUT_MS : Number(opts.timeoutMs)
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    var init = body === undefined
      ? {}
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    if (controller) init.signal = controller.signal
    else if (opts.signal) init.signal = opts.signal
    var timedOut = false
    var externallyAborted = false
    var timer = 0
    var onExternalAbort = function () {
      externallyAborted = true
      if (controller) controller.abort()
    }
    if (opts.signal) {
      if (opts.signal.aborted) onExternalAbort()
      else if (typeof opts.signal.addEventListener === 'function') opts.signal.addEventListener('abort', onExternalAbort)
    }
    if (controller && timeoutMs > 0) {
      timer = setTimeout(function () {
        timedOut = true
        controller.abort()
      }, timeoutMs)
    }
    var response
    try {
      response = await fetch('/api/marketing/' + action, init)
    } catch (error) {
      if (timedOut) throw new Error(t('error.timeout'))
      if (externallyAborted) throw new Error(t('error.aborted'))
      throw error
    } finally {
      if (timer) clearTimeout(timer)
      if (opts.signal && typeof opts.signal.removeEventListener === 'function') opts.signal.removeEventListener('abort', onExternalAbort)
    }
    var data = null
    try { data = await response.json() } catch (error) { data = null }
    if (!response.ok) {
      var message = (data && data.error) || ('HTTP ' + response.status)
      // guidance：后端给出「怎么办」时的补充说明，附在原因后面一次展示。
      if (data && data.guidance) message = message + ' ' + data.guidance
      throw new Error(message)
    }
    return data
  }

  function toast (message, kind) {
    var root = document.getElementById('toast-root')
    if (!root) return
    var item = h('div', { class: 'toast ' + (kind || ''), role: kind === 'error' ? 'alert' : 'status' }, message)
    item.addEventListener('click', function () { item.remove() })
    root.appendChild(item)
    // 错误提示保留更久，并支持点击关闭；普通提示保持原来的 4.2 秒。
    setTimeout(function () { item.remove() }, kind === 'error' ? 12000 : 4200)
  }

  function reportError (prefix, error) {
    toast(prefix + ': ' + (error && error.message ? error.message : String(error)), 'error')
  }

  function downloadText (filename, content, type) {
    var blob = new Blob([content], { type: type })
    var url = URL.createObjectURL(blob)
    var link = document.createElement('a')
    link.href = url
    link.download = filename
    link.click()
    setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
  }

  /** 复制文本到剪贴板：成功统一提示「已复制」，失败或无剪贴板能力时提示错误，不静默。 */
  function copyText (value) {
    var text = String(value === null || value === undefined ? '' : value)
    if (!text) return
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast(t('common.copied'), 'ok')
      }).catch(function () {
        toast(t('common.copyFailed'), 'error')
      })
    } else {
      toast(t('common.copyFailed'), 'error')
    }
  }

  function csvCell (value) {
    return '"' + String(value === null || value === undefined ? '' : value).replace(/"/g, '""') + '"'
  }

  function csvText (rows) {
    return '\ufeff' + rows.map(function (row) { return row.map(csvCell).join(',') }).join('\n')
  }

  async function loadState () {
    try {
      setState(await api('state'))
      if (!S.projectId && S.state.projects.length) S.projectId = S.state.projects[0].id
      if (S.projectId) await loadProject()
      render()
    } catch (error) {
      S.error = t('error.loadState', { message: error.message || String(error) })
      render()
    }
  }

  async function loadSkills () {
    try {
      S.skillsData = await api('skills')
    } catch (error) {
      reportError(t('common.error'), error)
      S.skillsData = { skills: [], categories: [], context: null, runs: [], artifacts: [], loadError: true }
    }
  }

  async function loadScrm () {
    try {
      S.scrmData = await api('scrm')
    } catch (error) {
      reportError(t('common.error'), error)
      S.scrmData = { contacts: [], tags: [], codes: [], welcomes: [], mass: [], sops: [], sensitiveWords: [], materials: [], stats: {}, meta: {}, loadError: true }
    }
  }

  async function loadAcq () {
    try {
      S.acqData = await api('acq')
    } catch (error) {
      reportError(t('common.error'), error)
      S.acqData = { leads: [], outreach: [], profiles: [], playbooks: [], followUps: [], qcReviews: [], dashboard: null, meta: {}, loadError: true }
    }
  }

  async function loadAcqChannels () {
    if (S.acqCatalog) return S.acqCatalog
    try {
      S.acqCatalog = await api('acq/channels')
    } catch (error) {
      reportError(t('common.error'), error)
      S.acqCatalog = { groups: [], channels: [] }
    }
    return S.acqCatalog
  }

  async function loadAcqTasks () {
    try {
      var data = await api('acq/tasks')
      S.acqTasks = data.tasks || []
    } catch (error) {
      reportError(t('common.error'), error)
      S.acqTasks = []
    }
    scheduleAcqPoll()
  }

  /** 有进行中的任务时轮询刷新；全部结束即停止，避免常驻请求。 */
  function scheduleAcqPoll () {
    if (S.acqTaskPoll) { clearTimeout(S.acqTaskPoll); S.acqTaskPoll = 0 }
    var running = (S.acqTasks || []).some(function (task) { return task.status === 'QUEUED' || task.status === 'RUNNING' })
    if (!running) return
    S.acqTaskPoll = setTimeout(function () {
      S.acqTaskPoll = 0
      if (!runningVisible()) return
      void loadAcqTasks().then(render)
    }, 2500)
  }

  function runningVisible () {
    return S.view === 'feature' && (S.feature === 'acq' || S.feature === 'google-leads')
  }

  async function loadSeo () {
    try {
      S.seoData = await api('seo')
    } catch (error) {
      reportError(t('common.error'), error)
      S.seoData = { projects: [], project: null, overview: null, meta: { views: [] }, loadError: true }
    }
  }

  async function loadNav () {
    try {
      S.navData = await api('nav')
    } catch (error) {
      reportError(t('common.error'), error)
      S.navData = { categories: [], items: [], loadError: true }
    }
  }

  async function loadGrowth (type) {
    try {
      S.growth[type] = await api('growth?type=' + type)
    } catch (error) {
      reportError(t('common.error'), error)
      S.growth[type] = {
        meta: { statuses: [], levels: [], channels: [], outreachStatuses: [], types: [] },
        leads: [],
        outreach: [],
        followUps: [],
        stats: { total: 0, hot: 0, contacted: 0, qualified: 0, pendingFollowUps: 0 },
        loadError: true
      }
    }
  }

  /** 渲染路径用：同一类型已有请求在途时复用，避免入口与壳层重复发起。 */
  function ensureGrowth (type) {
    if (S.growthPending[type]) return S.growthPending[type]
    var task = loadGrowth(type).then(function () {
      if (S.growthPending[type] === task) S.growthPending[type] = null
    })
    S.growthPending[type] = task
    return task
  }

  async function openFeature (id) {
    // SEO 优化不再是独立功能页：业务价值已融合进 GEO 工作区，深链 / 旧入口统一进入 GEO 的 SEO 模式。
    if (id === 'seo') {
      id = 'geo'
      S.geoMode = 'seo'
    }
    S.view = 'feature'
    S.feature = id
    S.detail = null
    if (id === 'creator-hub') {
      // 新媒体矩阵运营：首次进入时从本机记忆恢复当前视图与平台芯片（见 hubState）。
      if (window.__AWBHUB__) hubState()
    } else if (id === 'geo') {
      if (S.projectId) await loadProject()
      if (S.geoMode === 'seo' && !S.seoData) await loadSeo()
    } else if (id === 'scrm') {
      S.scrmView = 'contacts'
      await loadScrm()
    } else if (id === 'acq') {
      S.acqView = 'leads'
      await loadAcq()
      void loadAcqTasks()
    } else if (id === 'nav') {
      await loadNav()
    } else if (id === 'kol') {
      S.growthLevel = ''; S.growthStatus = ''; S.growthPlatform = ''; S.growthCategory = ''; S.growthQuery = ''
      // 先渲染 loading 骨架再拉数据：growth 与 connections/meta 互不依赖，并行发起；
      // 列表依赖 meta 里的 platformKey，在 meta 返回后紧跟。
      S.conn.list = null
      S.conn.total = 0
      // 列表必然要等 meta，这里先置加载态，骨架从第一次 render 就可见。
      S.conn.loading = true
      render()
      await Promise.all([
        ensureGrowth('KOL'),
        loadConnectionsMeta().then(function () { return loadConnections() })
      ])
    } else if (id === 'google-leads') {
      S.growthLevel = ''; S.growthStatus = ''; S.growthPlatform = ''; S.growthCategory = ''
      void loadAcqTasks()
      await ensureGrowth('GOOGLE')
    } else if (id === 'objection') {
      S.objection.view = 'diagnose'
      await loadObjection()
    }
    render()
  }

  function featureShell () {
    if (!S.state) return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    if (S.migrated) return migratedShell()
    if (S.feature === 'creator-hub') return creatorHubShell()
    if (S.feature === 'scrm') return scrmShell()
    if (S.feature === 'acq') return acqShell()
    // SEO 优化的业务价值已融合进 GEO 工作区：seo 深链进入 GEO 的 SEO 模式，不再渲染独立页面。
    if (S.feature === 'seo') { S.geoMode = 'seo'; return geoShell() }
    if (S.feature === 'nav') return navShell()
    if (S.feature === 'kol') return growthShell('KOL')
    if (S.feature === 'google-leads') return growthShell('GOOGLE')
    if (S.feature === 'objection') return objectionShell()
    return geoShell()
  }

  async function loadObjection () {
    try {
      S.objection.data = await api('objection')
    } catch (error) {
      reportError(t('common.error'), error)
      S.objection.data = { presets: [], groups: [], records: [], push: null, loadError: true }
    }
  }

  function objectionShell () {
    var data = S.objection.data
    if (!data) return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    var tabs = [['diagnose', t('obj.diagnose')], ['records', t('obj.records')], ['presets', t('obj.presets')], ['push', t('obj.pushSettings')]]
    return h('main', { class: 'page' },
      h('section', { class: 'hero' },
        h('h2', { text: t('obj.title') }),
        h('p', { text: t('obj.hint') })
      ),
      h('div', { class: 'tabs' }, tabs.map(function (item) {
        return h('button', {
          class: 'tab' + (S.objection.view === item[0] ? ' active' : ''),
          onclick: function () { S.objection.view = item[0]; render() }
        }, item[1])
      })),
      S.objection.view === 'records'
        ? objectionRecordsView()
        : S.objection.view === 'presets'
          ? objectionPresetsView()
          : S.objection.view === 'push'
            ? objectionPushView()
            : objectionDiagnoseView()
    )
  }

  function objectionDiagnoseView () {
    var data = S.objection.data
    var enabled = (data.presets || []).filter(function (item) { return item.enabled })
    return h('div', { class: 'panel' },
      h('div', { class: 'form-grid' },
        h('div', { class: 'field' },
          h('label', null, t('obj.objection')),
          singleSelect(enabled.map(function (item) { return { value: item.label, label: item.group + ' · ' + item.label } }), S.objection.objection, function (value) { S.objection.objection = value })
        ),
        h('div', { class: 'field' },
          h('label', null, t('obj.product')),
          h('input', { type: 'text', value: S.objection.product, onchange: function (event) { S.objection.product = event.target.value } })
        ),
        h('div', { class: 'field full' },
          h('label', null, t('obj.template')),
          singleSelect([
            { value: '', label: t('obj.templateStandard') },
            { value: 'sales-pitch', label: t('obj.templateSalesPitch') }
          ], S.objection.template, function (value) { S.objection.template = value }),
          h('div', { class: 'hint' }, t('obj.templateHint'))
        ),
        h('div', { class: 'field full' },
          h('label', null, t('obj.chatText')),
          h('textarea', { placeholder: t('obj.chatHint'), rows: 8, onchange: function (event) { S.objection.chatText = event.target.value } }, S.objection.chatText)
        ),
        h('div', { class: 'field full' },
          h('label', null, t('obj.screenshots')),
          h('div', { class: 'hint' }, t('obj.screenshotsHint'))
        )
      ),
      h('div', { class: 'toolbar', style: 'margin-top:12px' },
        inlineModelSelect(),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', disabled: S.objection.busy, onclick: function () { void runObjectionDiagnose() } },
          S.objection.busy ? t('skills.runningHint') : t('obj.diagnose'))
      )
    )
  }

  async function runObjectionDiagnose () {
    S.objection.busy = true
    render()
    try {
      var record = await api('objection/diagnose', {
        objection: S.objection.objection,
        product: S.objection.product,
        chatText: S.objection.chatText,
        template: S.objection.template || '',
        model: S.aiModel
      })
      await loadObjection()
      S.objection.view = 'records'
      S.objection.chatText = ''
      toast(t('common.saved'), 'ok')
      render()
      if (record) openObjectionDetail(record.id)
    } catch (error) {
      reportError(t('common.error'), error)
    } finally {
      S.objection.busy = false
      render()
    }
  }

  function objectionRecordOf (id) {
    return ((S.objection.data && S.objection.data.records) || []).filter(function (row) { return row.id === id })[0] || null
  }

  function objectionRecordsView () {
    var rows = ((S.objection.data && S.objection.data.records) || []).filter(function (row) {
      var q = S.objection.query.trim().toLowerCase()
      if (!q) return true
      return [row.customer, row.objection, row.diagnosis, row.script, (row.tags || []).join(' ')].join('\n').toLowerCase().indexOf(q) >= 0
    })
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search', placeholder: t('obj.searchPlaceholder'), value: S.objection.query, style: 'flex:1;min-width:240px',
          onchange: function (event) { S.objection.query = event.target.value; render() }
        })
      ),
      rows.length ? table([
        { title: t('obj.customer'), key: 'customer', class: 'cell-wrap cell-strong' },
        { title: t('obj.stage'), key: 'stage' },
        { title: t('obj.objection'), key: 'objection', class: 'cell-wrap' },
        { title: t('obj.tag'), render: function (row) { return (row.tags || []).join('、') } },
        { title: t('skills.createdAt'), render: function (row) { return row.createdAt ? new Date(row.createdAt).toLocaleString() : '—' } },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openObjectionDetail(row.id) } }, t('skills.view')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteObjectionRecord(row) } }, t('common.delete'))
            )
          }
        }
      ], rows) : h('div', { class: 'notice' }, t('obj.noRecords'))
    )
  }

  function openObjectionDetail (id) {
    var row = objectionRecordOf(id)
    if (!row) return
    // 已在栈里就刷新它，避免重复压栈。
    var existing = findDetail(function (node) { return node.kind === 'objection' && node.row && node.row.id === id })
    if (existing) revealDetail(Object.assign(existing, { row: row }))
    else pushDetail({ kind: 'objection', row: row, openId: '' })
  }

  function objectionDetailPage (detail) {
    var row = detail.row
    var body = function (label, value) {
      return value ? h('div', { style: 'margin-top:10px' }, h('strong', null, label), h('div', { class: 'excerpt', style: 'white-space:pre-wrap' }, value)) : null
    }
    var openId = h('input', { type: 'text', placeholder: t('obj.openId'), oninput: function (event) { detail.openId = event.target.value } })
    openId.value = detail.openId || ''
    return h('div', { class: 'panel' },
      h('div', { class: 'muted' }, row.stage + ' · ' + row.objection),
      body(t('obj.diagnosis'), row.diagnosis),
      body(t('obj.script'), row.script),
      body(t('obj.evidence'), row.evidence),
      body(t('obj.followUp'), row.followUp),
      h('div', { class: 'field', style: 'margin-top:12px' }, h('label', null, t('obj.openId')), openId),
      h('div', { class: 'toolbar', style: 'margin-top:16px' },
        h('button', { class: 'btn', onclick: function () { void pushObjection(row, 'wecom') } }, t('obj.pushWecom')),
        h('button', { class: 'btn', onclick: function () { void pushObjection(row, 'wechat', detail.openId) } }, t('obj.pushWechat'))
      )
    )
  }

  async function pushObjection (row, channel, openId) {
    try {
      var result = await api('objection/push', { id: row.id, channel: channel, openId: openId || '' })
      toast((result && result.note) || t('common.saved'), result && result.ok ? 'ok' : 'error')
      await loadObjection()
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteObjectionRecord (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('obj.deleteRecordConfirm')))) return
    try {
      await api('objection/delete', { id: row.id })
      await loadObjection()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function objectionPresetsView () {
    var presets = ((S.objection.data && S.objection.data.presets) || [])
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('span', { class: 'muted' }, t('obj.presets')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: openObjectionPresetForm }, '＋ ' + t('obj.addPreset'))
      ),
      presets.length ? table([
        { title: t('obj.presetLabel'), key: 'label' },
        { title: t('obj.presetGroup'), key: 'group' },
        { title: t('skills.kind'), render: function (row) { return badge(row.enabled ? (row.builtin ? t('obj.builtin') : t('skills.custom')) : t('obj.disabled'), row.enabled ? (row.builtin ? 'sky' : 'green') : 'gray') } },
        {
          title: t('common.actions'),
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: async function () {
                try { await api('objection/preset', { key: row.key, enabled: !row.enabled }); await loadObjection(); render() } catch (error) { reportError(t('common.error'), error) }
              } }, row.enabled ? t('common.disable') : t('common.enable')),
              row.builtin ? null : h('button', { class: 'btn small danger', onclick: async function () {
                if (!(await confirmDialog(t('confirm.deleteTitle'), t('obj.deletePresetConfirm', { label: row.label })))) return
                try { await api('objection/preset/delete', { key: row.key }); await loadObjection(); render() } catch (error) { reportError(t('common.error'), error) }
              } }, t('common.delete'))
            )
          }
        }
      ], presets) : h('div', { class: 'notice' }, t('common.none'))
    )
  }

  function openObjectionPresetForm () {
    var groups = ((S.objection.data && S.objection.data.groups) || []).map(function (group) { return { value: group, label: group } })
    openForm({
      title: t('obj.addPreset'),
      submitText: t('common.save'),
      fields: [
        { name: 'label', label: t('obj.presetLabel'), required: true },
        { name: 'group', label: t('obj.presetGroup'), type: 'select', options: groups, value: groups[0] ? groups[0].value : '' }
      ],
      onSubmit: async function (values) {
        await api('objection/preset', { label: values.label, group: values.group })
        await loadObjection()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function objectionPushView () {
    var push = (S.objection.data && S.objection.data.push) || {}
    var wecom = push.wecom || {}
    var wechat = push.wechat || {}
    var input = h('input', { type: 'text', placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…', style: 'flex:1;min-width:280px' })
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 6px' }, t('obj.pushWecom')),
      h('div', { class: 'muted' }, wecom.configured ? (t('obj.wecomSaved') + ' · ' + (wecom.masked || '')) : t('obj.wecomWebhook')),
      h('div', { class: 'toolbar', style: 'margin-top:8px' },
        input,
        h('button', { class: 'btn primary', onclick: async function () {
          try { await api('objection/push-config', { webhook: input.value }); await loadObjection(); toast(t('obj.wecomSaved'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
        } }, t('common.save')),
        wecom.configured ? h('button', { class: 'btn danger', onclick: async function () {
          var ok = await confirmDialog(t('common.delete'), t('obj.wecomClearConfirm'), { danger: true })
          if (!ok) return
          try { await api('objection/push-config', { clear: true }); await loadObjection(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
        } }, t('common.delete')) : null
      ),
      h('h3', { style: 'margin:18px 0 6px' }, t('obj.pushWechat')),
      h('div', { class: 'muted' }, t('obj.wechatHint')),
      h('div', { class: 'muted', style: 'margin-top:6px' },
        (wechat.appConfigured ? 'AppID ' + t('common.saved') : 'AppID ' + t('common.none')) + ' · ' +
        (wechat.secret && wechat.secret.configured ? 'AppSecret ' + (wechat.secret.masked || t('common.saved')) : 'AppSecret ' + t('common.none')))
    )
  }

  async function loadProject () {
    if (!S.projectId) { S.projectData = null; S.report = null; return }
    try {
      S.projectData = await api('project?id=' + S.projectId)
      S.auto = S.projectData.auto || null
      S.report = await api('report?projectId=' + S.projectId + '&batchId=' + (S.batchId || 0))
      if (S.geoView === 'dashboard') S.dashboard = await api('dashboard?projectId=' + S.projectId)
      if (S.geoView === 'monitor' && S.monitorTaskId) S.taskMonitor = await api('task/monitor?taskId=' + S.monitorTaskId)
      if (S.geoView === 'batchDetail') await loadObservations(S.batchId)
    } catch (error) {
      reportError(t('error.loadProject', { message: error.message || String(error) }), error)
    }
  }

  async function loadDashboard () {
    if (!S.projectId) return
    try {
      S.dashboard = await api('dashboard?projectId=' + S.projectId)
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function loadTaskMonitor (taskId) {
    if (!taskId) return
    S.monitorTaskId = Number(taskId)
    try {
      S.taskMonitor = await api('task/monitor?taskId=' + S.monitorTaskId)
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function loadReport (batchId) {
    if (!S.projectId) return
    S.batchId = batchId || 0
    try {
      S.report = await api('report?projectId=' + S.projectId + '&batchId=' + S.batchId)
      render()
    } catch (error) { reportError(t('error.loadProject', { message: error.message || String(error) }), error) }
  }

  async function loadObservations (batchId) {
    if (!batchId) { S.observations = []; return }
    try {
      S.observations = await api('observations?batchId=' + batchId)
      render()
    } catch (error) { reportError(t('error.loadProject', { message: error.message || String(error) }), error) }
  }

  async function selectProject (id) {
    S.projectId = Number(id)
    S.batchId = 0
    S.projectData = null
    S.report = null
    S.observations = []
    S.dashboard = null
    S.taskMonitor = null
    S.monitorTaskId = 0
    await loadProject()
    render()
  }

  // 旧深链的别名（技能库 / 技能 / 营销技能库）都归到主页的技能卡：
  // 技能已经平铺在营销工具主页，不再有独立的「营销技能」详情页。
  var SKILLS_FEATURE_ID = 'skills'
  var FEATURE_ALIASES = {
    skills: SKILLS_FEATURE_ID,
    'skills-library': SKILLS_FEATURE_ID,
    'marketing-skills': SKILLS_FEATURE_ID,
    skill: SKILLS_FEATURE_ID
  }
  // 已迁往创作工作台的自媒体视图与文章工作台：深链只给迁移提示，不自动跳转。
  var MIGRATED_VIEWS = {
    distribution: true,
    wechat: true,
    social: true,
    'wechat-mp': true,
    article: true,
    articles: true,
    'article-publish': true
  }

  /** 从 ?feature= 或 #feature / #/feature 读取深链目标，不做别名归一。 */
  function rawRequestedFeature () {
    var value = ''
    try {
      value = new URLSearchParams(window.location.search).get('feature') || ''
      if (!value) {
        var hash = String(window.location.hash || '').replace(/^#\/?/, '')
        value = new URLSearchParams(hash).get('feature') || hash.split('/')[0] || ''
      }
    } catch (error) { value = '' }
    return value
  }

  /** 深链目标：旧别名（技能库 / 技能 / 营销技能库）归一到现有 id。 */
  function requestedFeature () {
    var value = rawRequestedFeature()
    return value ? (FEATURE_ALIASES[value] || value) : ''
  }

  /** ?skill=<key>：营销技能页要直接打开的技能（长文 / 社媒等），无则空串。 */
  function requestedSkill () {
    try { return new URLSearchParams(window.location.search).get('skill') || '' } catch (error) { return '' }
  }

  function currentFeature () {
    return ((S.state && S.state.features) || []).filter(function (feature) { return feature.id === S.feature })[0] || null
  }

  function featureLabel (feature) {
    return feature ? feature.name : ''
  }

  function featureDescription (feature) {
    return feature.description
  }

  function featureTags (feature) {
    return feature.tags || []
  }

  function backToOverview () {
    S.view = 'overview'
    S.detail = null
    S.migrated = ''
    if (IS_SETTINGS) window.history.replaceState({}, '', '/marketing')
    render()
  }

  /** 当前视图是否在 AI Agent 右栏里（右栏实例不重复显示页内按钮）。 */
  function aiSurfaceSide () {
    try { return new URLSearchParams(window.location.search).get('aiSurface') === 'side' } catch (error) { return false }
  }

  /** 当前页面对应的 AI Agent 目标：功能页与设置页有，总览/分类页没有。 */
  function aiSurfaceTarget () {
    if (aiSurfaceSide()) return null
    if (S.view === 'settings') return { kind: 'marketing-settings', title: t('settings.title') }
    if (S.view === 'feature' && S.feature) {
      var feature = currentFeature()
      return { kind: 'marketing-' + S.feature, title: feature ? featureLabel(feature) : String(S.feature) }
    }
    return null
  }

  function aiAgentButton () {
    var target = aiSurfaceTarget()
    if (!target) return null
    var kind = target.kind
    var title = target.title
    return h('button', {
      class: 'btn small', 'data-ai-surface-toggle': kind, title: title,
      onclick: function () {
        // AI 助手统一由宿主 DSH 的 Agent 承担：通知宿主把本页移入右栏三栏（左：页面，中：对话，右：面板）。
        // 独立打开面板（没有宿主 iframe）时给出提示，不再在面板内另做一套对话。
        if (window.parent === window) {
          toast(t('hub.aiAgentHostOnly'), 'ok')
          return
        }
        try { window.parent.postMessage({ type: 'awbotdsh-ai-surface:open', kind: kind, title: title }, window.location.origin) } catch (error) { /* 独立打开面板时没有宿主。 */ }
      },
    }, '✦ AI Agent')
  }

  function header () {
    var feature = currentFeature()
    var inSettings = S.view === 'settings'
    return h('header', { class: 'topbar' },
      h('div', { class: 'brand' },
        h('div', { class: 'logo' }, 'M'),
        h('div', null, h('h1', { text: t('title') }), h('p', { text: inSettings ? t('settings.title') : t('subtitle') }))
      ),
      h('div', { class: 'topnav' },
        S.view === 'feature' && feature && !inSettings ? h('span', { class: 'muted' }, featureLabel(feature)) : null,
        // 右上角按钮统一顺序：AI Agent、返回工具、设置。
        aiAgentButton(),
        (S.view === 'feature' || S.view === 'settings')
          ? h('button', { class: 'btn small', onclick: backToOverview }, '← ' + t('common.backHome'))
          : null,
        h('button', {
          class: 'btn small' + (inSettings ? ' primary' : ''),
          'aria-current': inSettings ? 'page' : undefined,
          onclick: openSettingsView
        }, t('nav.settings'))
      )
    )
  }

  // 营销技能平铺到主页：技能分类并入营销工具现有四组，不再单独一层「营销技能」页。
  // CONTENT / SEO / ADS → 内容与搜索增长；SOCIAL / EMAIL → 触达与客户运营；
  // RESEARCH → 数据与线索挖掘；SALES → 获客与转化。
  var SKILL_CATEGORY_GROUP = {
    CONTENT: 'content',
    SEO: 'content',
    ADS: 'content',
    SOCIAL: 'touch',
    EMAIL: 'touch',
    RESEARCH: 'data',
    SALES: 'acquisition'
  }
  // 已迁往创作工作台 / 已平铺为技能卡的功能不再作为主页功能卡出现。
  var HIDDEN_FEATURE_IDS = [SKILLS_FEATURE_ID, 'distribution', 'wechat-mp', 'kol']
  // 长文创作与社媒多平台帖文已并入智慧生态 AI Word/Markdown/HTML/社媒编辑器，不再作为技能卡展示。
  // 广告投放文案 A/B、竞品调研提纲：业务价值已迁入本地知识库（方法模板条目），不再作为首页技能卡展示；
  // 邮件营销序列：已融合进「日常工作 → AI 邮箱 → 营销邮件序列」，不再作为首页技能卡展示；
  // 销售异议应对话术：已融合进「销售技能（异议诊断）→ 话术模板」，不再作为首页技能卡展示；
  // SEO 落地页简报：业务价值已融合进「GEO-AI引擎优化 → 落地页简报」页签，不再作为首页技能卡展示。
  // 这些技能本身仍在 BUILTIN_SKILLS 里，可经工具 / MCP 运行。
  var HIDDEN_SKILL_KEYS = ['content-blog', 'social-post', 'ads-copy', 'market-research', 'seo-brief', 'email-campaign', 'sales-pitch']

  // 技能库周边的平铺入口已全部迁走：渠道连接已迁入「新媒体矩阵运营 → 安全与系统 → 渠道连接」
  // （panel/hub-views-accounts.js），营销首页不再渲染工具卡。
  // 内容资产 / 品牌上下文 / 广告投放文案 A/B 的业务价值迁入宿主本地知识库（知识库 → 知识库）；
  // 定时任务使用本 DSH 自带的定时任务，不再重复实现。

  function overview () {
    // 技能卡直接平铺在主页：首次进入时按需拉取技能库，在途期间不重复请求。
    if (!S.skillsData && !S.skillsPending) {
      S.skillsPending = true
      void loadSkills().then(function () { S.skillsPending = false; render() })
    }
    // 业务价值已融合进其它工作区的功能卡不再单独出现（SEO 优化 → GEO-AI引擎优化工作区的 SEO 模式）。
    var MERGED_FEATURE_IDS = ['seo']
    var features = ((S.state && S.state.features) || []).filter(function (feature) {
      return HIDDEN_FEATURE_IDS.indexOf(feature.id) < 0 && MERGED_FEATURE_IDS.indexOf(feature.id) < 0 && !feature.hidden
    })
    var groups = [
      { key: 'acquisition', label: t('group.acquisition'), desc: t('group.acquisitionDesc') },
      { key: 'content', label: t('group.content'), desc: t('group.contentDesc') },
      { key: 'data', label: t('group.data'), desc: t('group.dataDesc') },
      { key: 'touch', label: t('group.touch'), desc: t('group.touchDesc') }
    ]
    var skills = (S.skillsData && S.skillsData.skills) || []
    var cardsFor = function (groupKey) {
      var cards = features.filter(function (feature) { return (feature.group || 'content') === groupKey }).map(function (feature) {
        return {
          id: feature.id,
          name: featureLabel(feature),
          description: featureDescription(feature),
          tags: featureTags(feature),
          tagline: feature.status === 'ready' ? 'READY' : feature.status,
          actionLabel: t('overview.open'),
          open: function () { void openFeature(feature.id) }
        }
      })
      skills.filter(function (skill) { return HIDDEN_SKILL_KEYS.indexOf(skill.key) < 0 && (SKILL_CATEGORY_GROUP[skill.category] || 'content') === groupKey }).forEach(function (skill) {
        cards.push({
          id: 'skill-' + skill.key,
          skill: skill.key,
          name: skill.name,
          description: skill.description,
          tags: [skillCategoryLabel(skill.category), t('skills.runs', { count: skill.runCount || 0 })],
          tagline: skill.builtin ? t('skills.builtin') : t('skills.custom'),
          actionLabel: t('skills.run'),
          open: function () { openSkillRun(skill) }
        })
      })
      return cards
    }
    return h('main', { class: 'page' },
      h('section', { class: 'hero' },
        h('h2', { text: t('overview.heroTitle') }),
        h('p', { text: t('overview.heroDesc') }),
        h('div', { class: 'meta' },
          h('span', { class: 'pill' }, t('overview.standalone')),
          h('span', { class: 'pill' }, t('overview.local') + ': ' + ((S.state && S.state.meta && S.state.meta.dataDir) || '—'))
        )
      ),
      h('div', { class: 'card-groups' }, groups.map(function (group) {
        var cards = cardsFor(group.key)
        var collapsed = !!MKT_GROUP_COLLAPSED[group.key]
        return h('section', { key: group.key, class: 'card-group', 'data-group': group.key },
          h('button', { class: 'group-head', onclick: function () { toggleMktGroup(group.key) } },
            h('span', { class: 'group-caret' }, collapsed ? '▸' : '▾'),
            h('span', { class: 'group-title' }, group.label),
            h('span', { class: 'group-count' }, String(cards.length)),
            h('span', { class: 'muted', style: 'margin-left:2px' }, group.desc)
          ),
          collapsed ? null : cards.length
            ? h('div', { class: 'feature-grid' }, cards.map(function (card) {
              return h('article', {
                class: 'feature-card',
                'data-feature': card.skill ? undefined : card.id,
                'data-skill': card.skill
              },
                h('div', { class: 'tagline' }, card.tagline),
                h('h3', { text: card.name }),
                h('p', { text: card.description }),
                h('div', { class: 'tags' }, card.tags.filter(Boolean).map(function (tag) { return h('span', { class: 'pill' }, tag) })),
                h('div', { class: 'actions' },
                  h('button', { class: 'btn primary', onclick: card.open }, card.actionLabel)
                )
              )
            }))
            : h('div', { class: 'notice' }, t('group.empty'))
        )
      }))
    )
  }

  // 分组折叠状态（本机记忆），与智慧分析的折叠交互一致。
  var MKT_GROUP_COLLAPSED = (function () {
    try { return JSON.parse(window.localStorage.getItem('marketing.groups.collapsed') || '{}') } catch (error) { return {} }
  })()
  function toggleMktGroup (key) {
    MKT_GROUP_COLLAPSED[key] = !MKT_GROUP_COLLAPSED[key]
    try { window.localStorage.setItem('marketing.groups.collapsed', JSON.stringify(MKT_GROUP_COLLAPSED)) } catch (error) { /* 隐私模式下只影响记忆 */ }
    render()
  }

  function projectToolbar () {
    var projects = (S.state && S.state.projects) || []
    return h('div', { class: 'toolbar' },
      h('label', { class: 'muted' }, t('geo.projects')),
      h('select', {
        value: S.projectId || '',
        onchange: function (event) { void selectProject(event.target.value) }
      }, projects.map(function (project) {
        return h('option', { value: project.id, selected: project.id === S.projectId }, project.brand + (project.industry ? '（' + project.industry + '）' : ''))
      })),
      h('button', { class: 'btn', onclick: function () { openQuickCheckForm() } }, t('geo.quickCheck')),
      h('button', { class: 'btn primary', onclick: function () { openProjectForm(null) } }, '＋ ' + t('geo.newProject')),
      S.projectData ? h('button', { class: 'btn', onclick: function () { openProjectForm(S.projectData.project) } }, t('geo.projectSettings')) : null,
      S.projectData ? h('button', { class: 'btn danger', onclick: function () { deleteProject() } }, t('geo.deleteProject')) : null
    )
  }

  function geoSummary () {
    var project = S.projectData && S.projectData.project
    if (!project) return null
    return h('div', { class: 'notice' },
      t('geo.summary', {
        brand: project.brand,
        industry: project.industry || t('geo.noIndustry'),
        competitors: (project.competitors || []).join(' / ') || t('geo.noCompetitors'),
        platforms: (project.platforms || []).join(' / ') || t('geo.noPlatforms')
      })
    )
  }

  /**
   * GEO 工作区顶部的二级模式切换：GEO 优化（生成式 AI 可见度）与 SEO 优化（传统搜索引擎工作台）。
   * 原「SEO 优化」功能卡片已融合到这里，不再有独立的平行页面。
   */
  function geoModeTabs () {
    var modes = [['geo', t('geo.modeGeo')], ['seo', t('geo.modeSeo')]]
    return h('div', { class: 'tabs', 'data-geo-modes': 'true' }, modes.map(function (item) {
      return h('button', {
        class: 'tab' + ((S.geoMode || 'geo') === item[0] ? ' active' : ''),
        'data-geo-mode': item[0],
        onclick: function () {
          if ((S.geoMode || 'geo') === item[0]) return
          S.geoMode = item[0]
          if (item[0] === 'seo') {
            if (!S.seoData) { render(); void loadSeo().then(render) } else render()
            return
          }
          render()
        }
      }, item[1])
    }))
  }

  function seoModeWorkspace () {
    if (!S.seoData) {
      if (!S.busy) {
        S.busy = true
        void loadSeo().then(function () { S.busy = false; render() })
      }
      return h('div', { class: 'notice' }, t('common.loading'))
    }
    return h('div', { 'data-geo-seo-workspace': 'true' },
      h('p', { class: 'muted' }, t('geo.seoModeHint')),
      seoWorkspace(S.seoData)
    )
  }

  function geoShell () {
    if (!S.state) return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    if (S.geoMode === 'seo') {
      return h('main', { class: 'page' },
        geoModeTabs(),
        seoModeWorkspace()
      )
    }
    if (!(S.state.projects || []).length) {
      return h('main', { class: 'page' },
        projectToolbar(),
        geoModeTabs(),
        h('div', { class: 'panel' }, h('p', { class: 'muted' }, t('geo.noProject')))
      )
    }
    return h('main', { class: 'page' },
      projectToolbar(),
      geoSummary(),
      geoModeTabs(),
      h('div', { class: 'tabs' }, [
        ['dashboard', t('geo.dashboard')], ['report', t('geo.report')], ['questions', t('geo.questions')],
        ['knowledge', t('geo.knowledge')], ['brief', t('geo.landingBrief')], ['tasks', t('geo.tasks')], ['monitor', t('geo.monitor')],
        ['batches', t('geo.batches')], ['topics', t('geo.topics')], ['press', t('geo.press')]
      ].map(function (item) {
        return h('button', {
          class: 'tab' + (S.geoView === item[0] || (S.geoView === 'batchDetail' && item[0] === 'batches') ? ' active' : ''),
          onclick: function () {
            S.geoView = item[0]
            if (item[0] === 'report') void loadReport(S.batchId)
            else if (item[0] === 'dashboard') { S.dashboard = null; render(); void loadDashboard() }
            else if (item[0] === 'monitor') { render(); if (S.monitorTaskId) void loadTaskMonitor(S.monitorTaskId) }
            else render()
          }
        }, item[1])
      })),
      geoViewContent()
    )
  }

  function geoViewContent () {
    if (!S.projectData) return h('div', { class: 'panel' }, h('p', { class: 'muted' }, t('common.loading')))
    if (S.geoView === 'dashboard') return dashboardView()
    if (S.geoView === 'report') return reportView()
    if (S.geoView === 'questions') return questionsView()
    if (S.geoView === 'knowledge') return knowledgeView()
    if (S.geoView === 'tasks') return tasksView()
    if (S.geoView === 'monitor') return monitorView()
    if (S.geoView === 'batches') return batchesView()
    if (S.geoView === 'batchDetail') return batchDetailView()
    if (S.geoView === 'topics') return topicsView()
    if (S.geoView === 'press') return pressView()
    if (S.geoView === 'brief') return landingBriefView()
    return h('div')
  }

  function stat (label, value, hint) {
    return h('div', { class: 'stat' },
      h('div', { class: 'label' }, label),
      h('div', { class: 'value' }, value),
      hint ? h('div', { class: 'hint' }, hint) : null
    )
  }

  function table (columns, rows) {
    var head = h('tr', null, columns.map(function (column) { return h('th', null, column.title) }))
    var body = rows.length
      ? rows.map(function (row, index) {
        return h('tr', null, columns.map(function (column) {
          var value = column.render ? column.render(row, index) : row[column.key]
          return h('td', { class: column.class || '' }, value === null || value === undefined || value === '' ? t('common.none') : value)
        }))
      })
      : [h('tr', null, h('td', { class: 'empty', colspan: columns.length }, t('common.none')))]
    return h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' }, h('thead', null, head), h('tbody', null, body)))
  }

  function pct (value) {
    if (value === null || value === undefined) return '—'
    return (value * 100).toFixed(1) + '%'
  }

  function score (value) {
    if (value === null || value === undefined) return '—'
    return Number(value).toFixed(1)
  }

  function tierTone (tier) {
    if (tier === '优') return 'green'
    if (tier === '良') return 'sky'
    if (tier === '中') return 'orange'
    return 'red'
  }

  function priorityTone (priority) {
    if (priority === 'P0') return 'red'
    if (priority === 'P1') return 'orange'
    return 'gray'
  }

  function reportView () {
    if (!S.report) return h('div', { class: 'panel' }, h('p', { class: 'muted' }, t('report.loading')))
    var report = S.report
    if (!report.current) {
      return h('div', { class: 'panel' }, h('p', { class: 'muted' }, t('report.noBatch')))
    }
    var current = report.current
    var m = report.metrics
    var prev = report.prevMetrics
    var simulated = current.dataNature !== 'real'
    var batchBar = h('div', { class: 'toolbar' },
      h('span', { class: 'muted' }, t('report.batch')),
      h('select', {
        value: current.id,
        onchange: function (event) { void loadReport(Number(event.target.value)) }
      }, report.batches.map(function (batch) {
        return h('option', {
          value: batch.id,
          selected: batch.id === current.id
        }, batch.periodLabel + '（' + (batch.dataNature === 'real' ? t('batch.real') : t('batch.simulated')) + ' · ' + (batch.observationCount || 0) + '）')
      })),
      badge(simulated ? t('batch.simulated') : t('batch.real'), simulated ? 'orange' : 'green'),
      h('span', { class: 'muted' }, report.baseline && report.baseline.id !== current.id
        ? t('report.baseline') + ': ' + report.baseline.periodLabel
        : t('report.firstBaseline')),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn', disabled: !m || !m.total, onclick: function () { void copyReport() } }, t('report.copy')),
      h('button', { class: 'btn', onclick: function () { exportGeoReportJson() } }, t('report.exportJson')),
      h('button', { class: 'btn', disabled: !(report.gaps || []).length, onclick: function () { exportGeoReportCsv() } }, t('report.exportCsv'))
    )
    if (!m || !m.total) {
      return h('div', null,
        batchBar,
        h('div', { class: 'notice warn' }, t('report.noObservation')),
        h('button', { class: 'btn primary', onclick: function () { S.geoView = 'batches'; render() } }, '＋ ' + t('report.goRecord'))
      )
    }
    return h('div', null,
      batchBar,
      h('div', { class: 'notice' + (simulated ? ' warn' : '') },
        h('strong', null, t('report.summary')),
        h('ol', { class: 'summary-list' }, (report.summary || []).map(function (line) { return h('li', null, line) }))
      ),
      h('div', { class: 'stat-grid' },
        stat(t('report.exposure'), h('span', null, score(m.exposureScore) + ' ', badge(m.tier, tierTone(m.tier))), t('report.metricHint')),
        stat(t('report.mentionRate'), pct(m.mentionRate), prev ? t('report.prev', { value: pct(prev.mentionRate) }) : t('report.firstBaseline')),
        stat(t('report.listRate'), pct(m.listRate), prev ? t('report.prev', { value: pct(prev.listRate) }) : t('report.firstBaseline')),
        stat(t('report.avgRank'), m.avgRank === null ? t('report.noRank') : t('report.rankValue', { value: score(m.avgRank) }), prev && prev.avgRank !== null ? t('report.prev', { value: t('report.rankValue', { value: score(prev.avgRank) }) }) : ''),
        stat(t('report.citationQuality'), score(m.citationQuality), t('report.citationQualityHint')),
        stat(t('report.samples'), m.total + ' ' + t('unit.items'), t('report.samplesHint', { mentioned: m.mentioned, negative: m.negative }))
      ),
      h('h3', { class: 'section-title' }, t('report.platformTable')),
      table([
        { title: t('report.platform'), key: 'platform', class: 'cell-strong' },
        { title: t('report.total'), key: 'total' },
        { title: t('report.mentioned'), key: 'mentioned' },
        { title: t('geo.mentionRate'), render: function (row) { return row.mentionRate === undefined ? '—' : pct(row.mentionRate) } },
        { title: t('geo.investmentCount'), render: function (row) { return row.investmentCount || 0 } },
        { title: t('geo.momRate'), render: function (row) { return row.momRate === null || row.momRate === undefined ? '—' : (row.momRate >= 0 ? '+' : '') + row.momRate + '%' } },
        { title: t('report.listed'), key: 'listed' },
        { title: t('report.avgRank'), render: function (row) { return row.avgRank === null ? t('report.noRank') : score(row.avgRank) } },
        { title: t('report.topCitation'), key: 'topCitation' },
        { title: t('report.note'), render: function (row) { return row.tip ? badge(row.tip, 'orange') : '—' } }
      ], report.platforms || []),
      h('h3', { class: 'section-title' }, t('report.competitorTable')),
      (report.competitors || []).length
        ? table([
          { title: t('report.competitor'), key: 'name', class: 'cell-strong' },
          { title: t('report.mentionRate'), render: function (row) { return row.mentionRate + '%' } },
          { title: t('report.coverGap'), render: function (row) { return row.coverGap ? badge(row.coverGap, 'red') : '0' } },
          { title: t('geo.competitorTopics'), class: 'cell-wrap', render: function (row) { return (row.topics || []).length ? row.topics.join(' / ') : '—' } }
        ], report.competitors)
        : h('div', { class: 'notice' }, t('report.noCompetitors')),
      h('h3', { class: 'section-title' }, t('report.gaps')),
      h('p', { class: 'muted' }, t('report.gapHint')),
      (report.gaps || []).length
        ? table([
          { title: t('report.priority'), render: function (row) { return badge(row.priority, priorityTone(row.priority)) } },
          { title: t('report.gapType'), key: 'gapType' },
          { title: t('report.question'), key: 'text', class: 'cell-wrap' },
          { title: t('report.questionType'), key: 'type' },
          { title: t('report.platforms'), render: function (row) { return (row.platforms || []).join(' / ') } },
          { title: t('report.detail'), key: 'detail', class: 'cell-wrap' },
          { title: t('report.suggestForm'), key: 'suggestForm' },
          {
            title: t('common.actions'),
            render: function (row) {
              return h('button', { class: 'btn small primary', onclick: function () { addTopicFromGap(row) } }, t('report.addTopic'))
            }
          }
        ], report.gaps)
        : h('div', { class: 'notice ok' }, t('report.noGaps')),
      h('h3', { class: 'section-title' }, t('report.actions')),
      table([
        { title: t('report.priority'), render: function (row) { return badge(row.priority, priorityTone(row.priority)) } },
        { title: t('report.action'), key: 'action', class: 'cell-wrap' },
        { title: t('report.skill'), key: 'skill' },
        { title: t('report.owner'), key: 'owner' },
        { title: t('report.due'), key: 'due' }
      ], report.actions || [])
    )
  }

  function reportMarkdown () {
    var report = S.report
    if (!report || !report.current) return ''
    var m = report.metrics
    var lines = [
      t('report.md.title', { brand: report.project.brand }),
      '',
      t('report.md.batchLine', { period: report.current.periodLabel }),
      t('report.md.sampleLine', { total: m.total, mentioned: m.mentioned }),
      '',
      t('report.md.coreMetrics'),
      t('report.md.exposure', { score: score(m.exposureScore), tier: m.tier }),
      t('report.md.mentionRate', { value: pct(m.mentionRate) }),
      t('report.md.listRate', { value: pct(m.listRate) }),
      t('report.md.avgRank', {
        value: m.avgRank === null ? t('report.md.avgRankNone') : t('report.md.avgRankValue', { value: score(m.avgRank) }),
      }),
      t('report.md.citationQuality', { value: score(m.citationQuality) }),
      t('report.md.negativeRate', { value: pct(m.negativeRate) }),
      '',
      t('report.md.summary')
    ]
    ;(report.summary || []).forEach(function (line, index) { lines.push((index + 1) + '. ' + line) })
    lines.push('', t('report.md.platformTable'), t('report.md.platformHeader'), t('report.md.sep'))
    ;(report.platforms || []).forEach(function (row) {
      lines.push('| ' + row.platform + ' | ' + row.total + ' | ' + row.mentioned + ' | ' + row.listed + ' | ' + (row.avgRank === null ? '—' : score(row.avgRank)) + ' | ' + row.topCitation + ' |')
    })
    lines.push('', t('report.md.gaps'), t('report.md.gapsHeader'), t('report.md.gapsSep'))
    if ((report.gaps || []).length) {
      report.gaps.forEach(function (row) { lines.push('| ' + row.priority + ' | ' + row.gapType + ' | ' + row.text + ' | ' + row.detail + ' | ' + row.suggestForm + ' |') })
    } else lines.push(t('report.md.noGapsRow'))
    lines.push('', t('report.md.actions'), t('report.md.actionsHeader'), t('report.md.actionsSep'))
    ;(report.actions || []).forEach(function (row) { lines.push('| ' + row.priority + ' | ' + row.action + ' | ' + row.owner + ' | ' + row.due + ' |') })
    return lines.join('\n')
  }

  function exportGeoReportJson () {
    if (!S.report) return
    downloadText('geo-report.json', JSON.stringify(S.report, null, 2), 'application/json')
  }

  function exportGeoReportCsv () {
    if (!S.report) return
    var rows = [[
      t('report.priority'), t('report.gapType'), t('report.question'), t('report.questionType'),
      t('report.platforms'), t('report.detail'), t('report.suggestForm')
    ]]
    ;(S.report.gaps || []).forEach(function (gap) {
      rows.push([gap.priority, gap.gapType, gap.text, gap.type, (gap.platforms || []).join(' / '), gap.detail, gap.suggestForm])
    })
    downloadText('geo-gaps.csv', csvText(rows), 'text/csv;charset=utf-8')
  }

  async function copyReport () {
    try {
      await navigator.clipboard.writeText(reportMarkdown())
      toast(t('report.copied'), 'ok')
    } catch (error) { toast(t('report.copyFailed'), 'error') }
  }

  function openProjectForm (project) {
    var meta = (S.state && S.state.meta) || {}
    openForm({
      title: project ? t('geo.projectSettings') : t('geo.newProject'),
      submitText: t('common.save'),
      fields: [
        { name: 'brand', label: t('geo.projectBrand'), value: project ? project.brand : '', required: true },
        { name: 'brand_aliases', label: t('geo.projectBrandAliases'), value: project ? project.brandAliases : '' },
        { name: 'industry', label: t('geo.projectIndustry'), value: project ? project.industry : '' },
        { name: 'competitors', label: t('geo.projectCompetitors'), value: project ? (project.competitors || []).join(',') : '' },
        { name: 'platforms', label: t('geo.projectPlatforms'), type: 'multiselect', value: project ? project.platforms : (meta.platforms || []), options: (meta.platforms || []).map(function (item) { return { value: item, label: item } }) },
        { name: 'note', label: t('geo.projectNote'), type: 'textarea', value: project ? project.note : '' }
      ],
      onSubmit: async function (values) {
        if (project) await api('project/update', Object.assign({ id: project.id }, values))
        else {
          var created = await api('project/create', values)
          S.projectId = created.id
        }
        setState(await api('state'))
        await loadProject()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteProject () {
    var project = S.projectData && S.projectData.project
    if (!project) return
    var ok = await confirmDialog(t('confirm.deleteTitle'), t('geo.deleteProjectConfirm', { brand: project.brand }), { confirmLabel: t('common.delete'), danger: true })
    if (!ok) return
    try {
      await api('project/delete', { id: project.id })
      S.projectId = null
      S.projectData = null
      S.report = null
      setState(await api('state'))
      if (S.state.projects.length) S.projectId = S.state.projects[0].id
      if (S.projectId) await loadProject()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function fileToAttachment (file) {
    return new Promise(function (resolve) {
      var reader = new FileReader()
      reader.onload = function () {
        var data = String(reader.result || '')
        var comma = data.indexOf(',')
        resolve({
          name: file.name || 'file',
          mime: file.type || 'application/octet-stream',
          size: file.size || 0,
          base64: comma >= 0 ? data.slice(comma + 1) : data
        })
      }
      reader.onerror = function () { resolve(null) }
      reader.readAsDataURL(file)
    })
  }

  function attachmentField (name, label, existing, accept, multiple) {
    var list = (existing || []).slice()
    var input = h('input', { type: 'file', accept: accept || '', multiple: Boolean(multiple) })
    var summary = h('div', { class: 'muted', style: 'margin-top:4px' }, list.length ? t('geo.attachmentsCount', { count: list.length }) : t('geo.noAttachments'))
    input.addEventListener('change', function () {
      var files = Array.prototype.slice.call(input.files || [])
      Promise.all(files.map(fileToAttachment)).then(function (items) {
        items.forEach(function (item) { if (item) list.push(item) })
        summary.textContent = t('geo.attachmentsCount', { count: list.length })
      })
    })
    return {
      name: name,
      label: label,
      type: 'custom',
      full: true,
      render: function () {
        return h('div', null,
          list.length ? h('div', { class: 'muted', style: 'margin-bottom:4px' }, list.map(function (item) { return item.name }).join(' / ')) : null,
          input, summary)
      },
      getter: function () { return list.slice() }
    }
  }

  function openQuickCheckForm () {
    openForm({
      title: t('geo.quickCheck'),
      submitText: t('geo.quickCheckSubmit'),
      notice: t('geo.quickCheckHint'),
      fields: [
        { name: 'companyName', label: t('geo.quickCompany') + ' *', required: true },
        { name: 'industry', label: t('geo.quickIndustry') },
        { name: 'competitors', label: t('geo.quickCompetitors') }
      ],
      onSubmit: async function (values) {
        var result = await api('project/quick-check', {
          companyName: values.companyName,
          industry: values.industry,
          competitors: values.competitors
        })
        setState(await api('state'))
        S.projectId = result.projectId
        S.geoView = 'dashboard'
        S.dashboard = null
        await loadProject()
        toast(t('geo.quickCheckStarted'), 'ok')
        render()
      }
    })
  }

  function dashboardView () {
    var data = S.dashboard
    if (!data) return h('div', { class: 'panel' }, h('p', { class: 'muted' }, t('common.loading')))
    if (data.error) return h('div', { class: 'notice error' }, data.error)
    var platforms = data.platforms || []
    var diagnosis = data.diagnosis
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('geo.dashboard')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: function () { void loadDashboard() } }, t('common.refresh'))
      ),
      h('div', { class: 'stat-grid' }, platforms.map(function (item) {
        return h('div', { class: 'stat' },
          h('div', { class: 'label' }, item.platform),
          h('div', { class: 'value' }, String(item.indexed || 0) + ' ' + t('geo.unitCollected')),
          h('div', { class: 'hint' },
            t('geo.mentionRate') + ': ' + pct(item.mentionRate) +
            ' · ' + t('geo.momRate') + ': ' + (item.momRate === null || item.momRate === undefined ? '—' : (item.momRate >= 0 ? '+' : '') + item.momRate + '%') +
            ' · ' + t('geo.investmentCount') + ': ' + (item.investmentCount || 0)),
          h('div', { class: 'hint' }, t('geo.answers') + ': ' + (item.answers || 0)))
      })),
      h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h3', { style: 'margin:0 0 6px' }, t('geo.weeklyDiagnosis')),
        diagnosis
          ? h('div', null,
            h('div', { class: 'toolbar', style: 'margin:0 0 6px' },
              h('strong', null, diagnosis.summary || ''),
              badge(new Date(diagnosis.createdAt).toLocaleString(), 'gray')),
            h('ul', { class: 'summary-list' }, (diagnosis.suggestions || []).map(function (line) { return h('li', null, line) })))
          : h('div', { class: 'muted' }, data.weeklyDue ? t('geo.weeklyDiagnosisPending') : t('geo.noDiagnosis'))),
      h('h3', { class: 'section-title' }, t('geo.competitorTopics')),
      (data.competitorTopics || []).length
        ? table([
          { title: t('report.question'), key: 'question', class: 'cell-wrap' },
          { title: t('geo.competitors'), render: function (row) { return (row.competitors || []).join(' / ') } },
          { title: t('report.platforms'), render: function (row) { return (row.platforms || []).join(' / ') } }
        ], data.competitorTopics)
        : h('div', { class: 'notice' }, t('geo.noCompetitorTopics'))
    )
  }

  function knowledgeView () {
    var data = S.projectData || {}
    var enterprise = data.enterpriseKbs || []
    var products = data.productKbs || []
    var round1 = function (value) { return value === undefined || value === null ? '—' : (Number(value) * 100).toFixed(1) + '%' }
    void round1
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('geo.enterpriseKb')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openEnterpriseKbForm(null) } }, '＋ ' + t('geo.addEnterpriseKb'))
      ),
      enterprise.length ? table([
        { title: t('geo.kbName'), key: 'name', class: 'cell-strong' },
        { title: t('geo.kbLegalName'), key: 'legalName' },
        { title: t('geo.kbPhones'), key: 'phones' },
        { title: t('geo.kbWebsite'), key: 'website' },
        { title: t('geo.kbProject'), render: function (row) { return row.knowledgeProject ? badge(row.knowledgeProject, 'sky') : h('span', { class: 'muted' }, t('geo.kbProjectUnbound')) } },
        { title: t('geo.attachments'), render: function (row) { return String((row.attachments || []).length) } },
        {
          title: t('common.actions'),
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openEnterpriseKbForm(row) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: async function () {
                if (!(await confirmDialog(t('confirm.deleteTitle'), t('geo.deleteKbConfirm', { name: row.name })))) return
                try { await api('enterprise-kb/delete', { id: row.id }); await loadProject(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
              } }, t('common.delete')))
          }
        }
      ], enterprise) : h('div', { class: 'notice' }, t('geo.noEnterpriseKb')),
      h('div', { class: 'toolbar', style: 'margin-top:20px' },
        h('h3', { style: 'margin:0' }, t('geo.productKb')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openProductKbForm(null) } }, '＋ ' + t('geo.addProductKb'))
      ),
      products.length ? table([
        { title: t('geo.productName'), key: 'name', class: 'cell-strong' },
        { title: t('geo.productSpec'), key: 'spec' },
        { title: t('geo.productCategory'), key: 'category' },
        { title: t('geo.productOrigin'), key: 'origin' },
        { title: t('geo.productPositioning'), key: 'positioning' },
        { title: t('geo.kbProject'), render: function (row) { return row.knowledgeProject ? badge(row.knowledgeProject, 'sky') : h('span', { class: 'muted' }, t('geo.kbProjectUnbound')) } },
        { title: t('geo.images'), render: function (row) { return String((row.images || []).length) } },
        {
          title: t('common.actions'),
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openProductKbForm(row) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: async function () {
                if (!(await confirmDialog(t('confirm.deleteTitle'), t('geo.deleteKbConfirm', { name: row.name })))) return
                try { await api('product-kb/delete', { id: row.id }); await loadProject(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
              } }, t('common.delete')))
          }
        }
      ], products) : h('div', { class: 'notice' }, t('geo.noProductKb'))
    )
  }

  // 宿主「知识库」里用户自建的项目（分类）选项：不绑定 + 各项目（含条目数）。
  function kbProjectOptions (current) {
    var projects = (S.projectData && S.projectData.knowledgeProjects) || []
    var options = [{ value: '', label: t('geo.kbProjectNone') }].concat(projects.map(function (item) {
      return { value: item.name, label: item.name + '（' + item.count + '）' }
    }))
    if (current && !projects.some(function (item) { return item.name === current })) {
      options.push({ value: current, label: current })
    }
    return options
  }

  function kbProjectField (value) {
    return {
      name: 'knowledgeProject',
      label: t('geo.kbProject'),
      type: 'select',
      value: value.knowledgeProject || '',
      options: kbProjectOptions(value.knowledgeProject || ''),
      hint: t('geo.kbProjectHint')
    }
  }

  function openEnterpriseKbForm (row) {
    var value = row || {}
    var hasProjects = ((S.projectData && S.projectData.knowledgeProjects) || []).length > 0
    openForm({
      title: row ? t('common.edit') + ' · ' + row.name : t('geo.addEnterpriseKb'),
      submitText: t('common.save'),
      notice: hasProjects ? t('geo.kbProjectHint') : t('geo.kbProjectMissing'),
      fields: [
        { name: 'name', label: t('geo.kbName') + ' *', value: value.name || '', required: true },
        kbProjectField(value),
        !hasProjects
          ? { name: 'kbProjectGo', label: '', type: 'custom', full: true,
            render: function () {
              return h('div', { class: 'toolbar', style: 'margin:0' },
                h('button', { class: 'btn small', type: 'button', onclick: function () { window.open('/kb', '_blank') } }, t('geo.kbProjectGo')))
            },
            getter: function () { return null } }
          : null,
        { name: 'legalName', label: t('geo.kbLegalName'), value: value.legalName || '' },
        { name: 'brandName', label: t('geo.kbBrandName'), value: value.brandName || '' },
        { name: 'brandShortName', label: t('geo.kbBrandShortName'), value: value.brandShortName || '' },
        { name: 'address', label: t('geo.kbAddress'), value: value.address || '' },
        { name: 'phones', label: t('geo.kbPhones'), value: value.phones || '' },
        { name: 'website', label: t('geo.kbWebsite'), value: value.website || '' },
        { name: 'icpSubject', label: t('geo.kbIcp'), value: value.icpSubject || '' },
        { name: 'profile', label: t('geo.kbProfile'), type: 'textarea', value: value.profile || '', full: true },
        { name: 'endorsements', label: t('geo.kbEndorsements'), type: 'textarea', value: value.endorsements || '', full: true },
        { name: 'promoImages', label: t('geo.kbPromoImages'), type: 'textarea', value: value.promoImages || '', full: true },
        { name: 'trustMaterials', label: t('geo.kbTrustMaterials'), type: 'textarea', value: value.trustMaterials || '', full: true },
        attachmentField('attachments', t('geo.kbAttachments'), value.attachments || [], '.doc,.docx,.pdf,.xls,.xlsx,image/*', true)
      ],
      onSubmit: async function (values) {
        await api('enterprise-kb/save', Object.assign({ projectId: S.projectId, id: row ? row.id : 0 }, values))
        await loadProject()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openProductKbForm (row) {
    var value = row || {}
    var hasProjects = ((S.projectData && S.projectData.knowledgeProjects) || []).length > 0
    openForm({
      title: row ? t('common.edit') + ' · ' + row.name : t('geo.addProductKb'),
      submitText: t('common.save'),
      notice: hasProjects ? t('geo.kbProjectHint') : t('geo.kbProjectMissing'),
      fields: [
        { name: 'name', label: t('geo.productName') + ' *', value: value.name || '', required: true },
        kbProjectField(value),
        !hasProjects
          ? { name: 'kbProjectGo', label: '', type: 'custom', full: true,
            render: function () {
              return h('div', { class: 'toolbar', style: 'margin:0' },
                h('button', { class: 'btn small', type: 'button', onclick: function () { window.open('/kb', '_blank') } }, t('geo.kbProjectGo')))
            },
            getter: function () { return null } }
          : null,
        { name: 'spec', label: t('geo.productSpec'), value: value.spec || '' },
        { name: 'category', label: t('geo.productCategory'), value: value.category || '' },
        { name: 'origin', label: t('geo.productOrigin'), value: value.origin || '' },
        { name: 'year', label: t('geo.productYear'), value: value.year || '' },
        { name: 'harvestSeason', label: t('geo.productHarvest'), value: value.harvestSeason || '' },
        { name: 'grade', label: t('geo.productGrade'), value: value.grade || '' },
        { name: 'treeType', label: t('geo.productTree'), value: value.treeType || '' },
        { name: 'process', label: t('geo.productProcess'), type: 'textarea', value: value.process || '', full: true },
        { name: 'flavor', label: t('geo.productFlavor'), type: 'textarea', value: value.flavor || '', full: true },
        { name: 'brewing', label: t('geo.productBrewing'), value: value.brewing || '', full: true },
        { name: 'storage', label: t('geo.productStorage'), value: value.storage || '', full: true },
        { name: 'positioning', label: t('geo.productPositioning'), value: value.positioning || '' },
        { name: 'sellingPoints', label: t('geo.productSellingPoints'), type: 'textarea', value: value.sellingPoints || '', full: true },
        { name: 'priceRange', label: t('geo.productPrice'), value: value.priceRange || '' },
        { name: 'services', label: t('geo.productServices'), type: 'textarea', value: value.services || '', full: true },
        { name: 'other', label: t('geo.productOther'), type: 'textarea', value: value.other || '', full: true },
        attachmentField('images', t('geo.productImages'), value.images || [], 'image/*', true)
      ],
      onSubmit: async function (values) {
        await api('product-kb/save', Object.assign({ projectId: S.projectId, id: row ? row.id : 0 }, values))
        await loadProject()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function taskChannelField (existing) {
    var meta = S.state.meta || {}
    var catalog = meta.channelCatalog || []
    var picked = {}
    catalog.forEach(function (platform) {
      picked[platform.platform] = {}
      ;(platform.sources || []).forEach(function (source) {
        var key = platform.platform + ':' + source.key
        picked[platform.platform][source.key] = {
          checked: Boolean(existing && existing.channels && (existing.channels[platform.platform] || []).indexOf(source.key) >= 0),
          account: (existing && existing.accounts && (existing.accounts[key] || existing.accounts[platform.platform])) || ''
        }
      })
    })
    var nodes = catalog.map(function (platform) {
      var sourceNodes = platform.sources.map(function (source) {
        var box = h('input', { type: 'checkbox', checked: picked[platform.platform][source.key].checked })
        box.addEventListener('change', function () { picked[platform.platform][source.key].checked = box.checked })
        var acc = h('input', { type: 'text', value: picked[platform.platform][source.key].account, placeholder: t('geo.channelAccount') })
        acc.addEventListener('input', function () { picked[platform.platform][source.key].account = acc.value })
        var links = []
        if (source.registerUrl) links.push(h('a', { href: source.registerUrl, target: '_blank', rel: 'noreferrer' }, t('geo.channelRegister')))
        if (source.loginUrl) links.push(h('a', { href: source.loginUrl, target: '_blank', rel: 'noreferrer' }, t('geo.channelLogin')))
        if (source.needsSite) links.push(h('span', { class: 'muted' }, t('geo.channelSiteHint')))
        return h('div', { class: 'check', style: 'align-items:flex-start;flex-wrap:wrap;gap:6px;padding:4px 0' },
          h('label', { class: 'check' }, box, source.name),
          acc, links,
          source.hint ? h('div', { class: 'hint', style: 'width:100%' }, source.hint) : null)
      })
      return h('details', { style: 'margin-bottom:6px' },
        h('summary', null, platform.platform),
        h('div', { class: 'hint' }, t('geo.channelSourcesHint')),
        sourceNodes)
    })
    return {
      name: 'channelSelection',
      label: t('geo.channelAccountConfig'),
      type: 'custom',
      full: true,
      render: function () { return h('div', null, nodes) },
      getter: function () {
        var channels = {}
        var accounts = {}
        catalog.forEach(function (platform) {
          var list = []
          platform.sources.forEach(function (source) {
            var row = picked[platform.platform][source.key]
            if (row.checked) list.push(source.key)
            var value = String(row.account || '').trim()
            if (value) accounts[platform.platform + ':' + source.key] = value
          })
          if (list.length) channels[platform.platform] = list
        })
        return { channels: channels, accounts: accounts }
      }
    }
  }

  function tasksView () {
    var rows = (S.projectData && S.projectData.deliveryTasks) || []
    var questions = (S.projectData && S.projectData.questions) || []
    var enterprise = (S.projectData && S.projectData.enterpriseKbs) || []
    var products = (S.projectData && S.projectData.productKbs) || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openTaskForm(null) } }, '＋ ' + t('geo.newTask')),
        h('span', { class: 'muted' }, t('geo.taskHint'))
      ),
      rows.length ? table([
        { title: t('geo.taskName'), key: 'name', class: 'cell-strong cell-wrap' },
        { title: t('geo.taskStatus'), render: function (row) { return badge(row.status === 'ACTIVE' ? t('geo.taskActive') : t('geo.taskPaused'), row.status === 'ACTIVE' ? 'green' : 'gray') } },
        { title: t('geo.platforms'), render: function (row) { return (row.platforms || []).join(' / ') } },
        {
          title: t('geo.taskQuestion'),
          render: function (row) {
            var q = questions.find(function (item) { return item.id === row.questionId })
            return q ? q.text : '—'
          }
        },
        {
          title: t('geo.taskKnowledge'),
          render: function (row) {
            var e = enterprise.find(function (item) { return item.id === row.enterpriseKbId })
            var p = products.find(function (item) { return item.id === row.productKbId })
            return [e && e.name, p && p.name].filter(Boolean).join(' + ') || '—'
          }
        },
        { title: t('geo.taskAuto'), render: function (row) { return row.auto ? badge(row.cron === 'weekly' ? t('geo.autoWeekly') : t('geo.autoDaily'), 'sky') : badge(t('geo.autoOnce'), 'gray') } },
        { title: t('geo.taskMonitorShort'), render: function (row) { return String(row.runCount || 0) + ' · ' + pct(row.aiIndexRate || 0) } },
        {
          title: t('common.actions'),
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0;flex-wrap:wrap' },
              h('button', { class: 'btn small', onclick: function () { openTaskForm(row) } }, t('common.edit')),
              h('button', { class: 'btn small', onclick: async function () {
                try {
                  await api('task/save', { projectId: S.projectId, id: row.id, status: row.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE' })
                  await loadProject(); toast(t('common.saved'), 'ok'); render()
                } catch (error) { reportError(t('common.error'), error) }
              } }, row.status === 'ACTIVE' ? t('common.disable') : t('common.enable')),
              h('button', { class: 'btn small primary', onclick: async function () {
                try {
                  S.taskMonitor = await api('task/run', { id: row.id })
                  S.monitorTaskId = row.id
                  S.geoView = 'monitor'
                  await loadProject(); render(); toast(t('common.saved'), 'ok')
                } catch (error) { reportError(t('common.error'), error) }
              } }, t('geo.runTask')),
              h('button', { class: 'btn small', onclick: function () { S.geoView = 'monitor'; void loadTaskMonitor(row.id) } }, t('geo.taskMonitor')),
              h('button', { class: 'btn small danger', onclick: async function () {
                if (!(await confirmDialog(t('confirm.deleteTitle'), t('geo.deleteTaskConfirm', { name: row.name })))) return
                try { await api('task/delete', { id: row.id }); await loadProject(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
              } }, t('common.delete'))
            )
          }
        }
      ], rows) : h('div', { class: 'notice' }, t('geo.noTasks'))
    )
  }

  function openTaskForm (row) {
    var meta = S.state.meta || {}
    var data = S.projectData || {}
    var questions = (data.questions || []).filter(function (item) { return item.status === 'ACTIVE' || (row && item.id === row.questionId) })
    var enterprise = data.enterpriseKbs || []
    var products = data.productKbs || []
    var knowledgeProjects = data.knowledgeProjects || []
    var kbOptions = function (list) {
      return list.map(function (item) {
        var suffix = item.knowledgeProject ? ' · ' + t('geo.kbProjectBoundTag', { name: item.knowledgeProject }) : ''
        return { value: item.id, label: item.name + suffix }
      })
    }
    var value = row || {}
    var kbHints = knowledgeProjects.length ? [t('geo.kbProjectSummaryHint')] : []
    var noticeNode = function () {
      return {
        name: 'kbProjectNotice',
        label: '',
        type: 'custom',
        full: true,
        render: function () {
          return h('div', { class: 'notice' },
            h('div', null, t('geo.kbProjectMissingTask')),
            h('div', { class: 'toolbar', style: 'margin:8px 0 0' },
              h('button', { class: 'btn small primary', type: 'button', onclick: function () { window.open('/kb', '_blank') } }, t('geo.kbProjectGo'))))
        },
        getter: function () { return null }
      }
    }
    // 字段按条件拼装：不能把 null 放进 fields（formFieldNodes 会读取 field.full 导致整页空白）。
    var fields = []
    if (knowledgeProjects.length === 0) fields.push(noticeNode())
    if (enterprise.length === 0) {
      fields.push({ name: 'enterpriseKbNotice', label: t('geo.enterpriseKb'), type: 'custom', full: true,
        render: function () {
          return h('div', { class: 'notice' },
            h('div', { class: 'toolbar', style: 'margin:0' },
              h('span', null, t('geo.noEnterpriseKbForTask')),
              h('button', { class: 'btn small', type: 'button', onclick: function () { S.geoView = 'knowledge'; popDetail() } }, t('geo.goKbTab'))))
        },
        getter: function () { return null } })
    }
    fields.push(
      { name: 'name', label: t('geo.taskName') + ' *', value: value.name || '', required: true, placeholder: t('geo.taskNamePlaceholder') },
      { name: 'platforms', label: t('geo.platforms') + ' *', type: 'multiselect', value: value.platforms || [], options: (meta.platforms || []).map(function (item) { return { value: item, label: item } }) },
      taskChannelField(row),
      {
        name: 'questionId', label: t('geo.taskQuestion') + ' *', type: 'select', required: true,
        value: value.questionId || '',
        options: questions.map(function (item) { return { value: item.id, label: item.type + '｜' + item.text } })
      },
      {
        name: 'enterpriseKbId', label: t('geo.enterpriseKb') + ' *', type: 'select', required: true,
        value: value.enterpriseKbId || '',
        hint: kbHints.join('；'),
        options: enterprise.length
          ? kbOptions(enterprise)
          : [{ value: '', label: t('geo.noEnterpriseKbForTask') }]
      },
      {
        name: 'productKbId', label: t('geo.productKb'), type: 'select',
        value: value.productKbId || '',
        hint: kbHints.join('；'),
        options: [{ value: '', label: t('common.none') }].concat(kbOptions(products))
      },
      { name: 'auto', label: t('geo.taskAuto'), type: 'checkbox', value: Boolean(value.auto), placeholder: t('geo.taskAutoHint') },
      { name: 'cron', label: t('geo.taskRepeat'), type: 'select', value: value.cron || 'daily', options: [{ value: 'daily', label: t('geo.autoDaily') }, { value: 'weekly', label: t('geo.autoWeekly') }] },
      { name: 'status', label: t('geo.taskStatus'), type: 'select', value: value.status || 'ACTIVE', options: [{ value: 'ACTIVE', label: t('geo.taskActive') }, { value: 'PAUSED', label: t('geo.taskPaused') }] }
    )
    openForm({
      title: row ? t('common.edit') + ' · ' + row.name : t('geo.newTask'),
      submitText: t('common.save'),
      notice: t('geo.taskFormHint'),
      fields: fields,
      onSubmit: async function (values) {
        var channelSelection = values.channelSelection || { channels: {}, accounts: {} }
        var payload = {
          projectId: S.projectId,
          id: row ? row.id : 0,
          name: values.name,
          platforms: values.platforms,
          channels: channelSelection.channels,
          accounts: channelSelection.accounts,
          questionId: Number(values.questionId || 0),
          enterpriseKbId: Number(values.enterpriseKbId || 0),
          productKbId: values.productKbId ? Number(values.productKbId) : 0,
          auto: Boolean(values.auto),
          cron: values.cron,
          status: values.status
        }
        await api('task/save', payload)
        await loadProject()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function monitorView () {
    var rows = (S.projectData && S.projectData.deliveryTasks) || []
    var data = S.taskMonitor
    var select = rows.length
      ? h('select', {
        value: S.monitorTaskId || (rows[0] && rows[0].id) || '',
        onchange: function (event) { void loadTaskMonitor(Number(event.target.value)) }
      }, rows.map(function (row) { return h('option', { value: row.id, selected: Number(S.monitorTaskId) === row.id }, row.name) }))
      : h('span', { class: 'muted' }, t('geo.noTasks'))
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('span', { class: 'muted' }, t('geo.selectTask')),
        select,
        h('div', { class: 'spacer' }),
        S.monitorTaskId ? h('button', { class: 'btn', onclick: function () { void loadTaskMonitor(S.monitorTaskId) } }, t('common.refresh')) : null
      ),
      !data ? h('div', { class: 'notice' }, t('geo.monitorEmpty'))
        : data.error ? h('div', { class: 'notice error' }, data.error)
          : h('div', null,
            h('div', { class: 'stat-grid' },
              stat(t('geo.taskRuns'), String(data.totalRuns || 0), t('geo.investmentCount')),
              stat(t('geo.aiIndexRate'), pct(data.aiIndexRate || 0), t('geo.unitCollected'))),
            h('h3', { class: 'section-title' }, t('geo.platformMonitor')),
            table([
              { title: t('geo.platform'), key: 'platform', class: 'cell-strong' },
              { title: t('geo.investmentCount'), key: 'total' },
              { title: t('geo.successCount'), key: 'success' },
              { title: t('geo.indexedCount'), key: 'indexed' },
              { title: t('geo.aiIndexRate'), render: function (row) { return pct(row.aiIndexRate || 0) } }
            ], data.platforms || []),
            h('h3', { class: 'section-title' }, t('geo.diagnosisTitle')),
            data.diagnosis
              ? h('div', { class: 'panel' },
                h('div', { class: 'toolbar', style: 'margin:0 0 6px' }, h('strong', null, data.diagnosis.summary), badge(new Date(data.diagnosis.createdAt).toLocaleString(), 'gray')),
                h('ul', { class: 'summary-list' }, (data.diagnosis.suggestions || []).map(function (line) { return h('li', null, line) })))
              : h('div', { class: 'notice' }, data.diagnosisDue ? t('geo.weeklyDiagnosisPending') : t('geo.noDiagnosis')),
            h('h3', { class: 'section-title' }, t('geo.recentRuns')),
            (data.recentRuns || []).length ? table([
              { title: t('geo.platform'), key: 'platform' },
              { title: t('geo.channelSource'), key: 'source' },
              { title: t('geo.taskStatus'), render: function (row) { return badge(row.status, row.status === 'SUCCESS' ? 'green' : 'red') } },
              { title: t('geo.aiIndexed'), render: function (row) { return row.aiIndexed ? badge(t('geo.yes'), 'green') : badge(t('geo.no'), 'gray') } },
              { title: t('common.time'), render: function (row) { return new Date(row.createdAt).toLocaleString() } },
              { title: t('geo.contentPreview'), class: 'cell-wrap', render: function (row) { return String(row.content || '').slice(0, 120) } }
            ], data.recentRuns) : h('div', { class: 'notice' }, t('geo.noRuns'))
          )
    )
  }

  function questionsView () {
    var data = S.projectData
    var allRows = data.questions || []
    var libraries = data.questionLibraries || []
    var rows = S.geoLibraryId ? allRows.filter(function (row) { return row.libraryId === S.geoLibraryId }) : allRows
    var meta = S.state.meta || {}
    var quota = (meta.questionTypes || []).map(function (item) {
      var count = rows.filter(function (row) { return row.type === item.type }).length
      return item.type + ' ' + count + '/' + item.target + '（' + item.share + '%）'
    }).join(' · ')
    var distill = S.geoDistill
    return h('div', null,
      h('div', { class: 'notice' }, t('question.quota', { quota: quota })),
      h('div', { class: 'toolbar' },
        h('select', {
          value: S.geoLibraryId,
          onchange: function (event) { S.geoLibraryId = Number(event.target.value) || 0; render() }
        }, [{ value: 0, label: t('geo.allLibraries') }].concat(libraries.map(function (item) { return { value: item.id, label: item.name + (item.keyword ? '（' + item.keyword + '）' : '') } })).map(function (item) {
          return h('option', { value: item.value, selected: Number(item.value) === Number(S.geoLibraryId) }, item.label)
        })),
        h('button', { class: 'btn small', onclick: function () { openLibraryForm(null) } }, '＋ ' + t('geo.newLibrary')),
        h('button', { class: 'btn small', onclick: function () { S.geoDistill.open = !S.geoDistill.open; render() } }, t('geo.aiDistill')),
        h('button', { class: 'btn small', onclick: function () { openBatchQuestionForm() } }, t('geo.batchAdd')),
        h('button', { class: 'btn primary', onclick: function () { openQuestionForm(null) } }, '＋ ' + t('question.add')),
        h('span', { class: 'muted' }, t('question.count', { count: rows.length }))
      ),
      distill.open ? h('div', { class: 'panel', style: 'margin-bottom:12px' },
        h('h3', { style: 'margin:0 0 8px' }, t('geo.aiDistillTitle')),
        h('div', { class: 'form-grid' },
          h('div', { class: 'field' }, h('label', null, t('geo.mainKeyword')),
            h('input', { type: 'text', value: distill.keyword, placeholder: t('geo.mainKeywordPlaceholder'), oninput: function (event) { distill.keyword = event.target.value } })),
          h('div', { class: 'field' }, h('label', null, t('geo.companyName')),
            h('input', { type: 'text', value: distill.company, placeholder: t('geo.companyNamePlaceholder'), oninput: function (event) { distill.company = event.target.value } })),
          h('div', { class: 'field' }, h('label', null, t('geo.distillCount')),
            h('input', { type: 'number', min: 1, max: 50, value: distill.count, oninput: function (event) { distill.count = Number(event.target.value) || 50 } }))),
        h('div', { class: 'toolbar', style: 'margin-top:8px' },
          h('button', { class: 'btn primary', disabled: distill.busy, onclick: function () { void runGeoDistill() } }, distill.busy ? t('common.loading') : t('geo.generateQuestions'))),
        distill.questions.length ? h('div', { style: 'margin-top:12px' },
          h('div', { class: 'toolbar' },
            h('span', { class: 'muted' }, t('geo.distillResult', { count: distill.questions.length })),
            h('button', { class: 'btn small', onclick: function () { distill.questions.forEach(function (q) { distill.selected[q] = true }); render() } }, t('geo.selectAll')),
            h('select', {
              value: distill.libraryId || 0,
              onchange: function (event) { distill.libraryId = Number(event.target.value) || 0; render() }
            }, [{ value: 0, label: t('geo.newLibraryNamePlaceholder') }].concat(libraries.map(function (item) { return { value: item.id, label: item.name } })).map(function (item) {
              return h('option', { value: item.value, selected: Number(item.value) === Number(distill.libraryId) }, item.label)
            })),
            !distill.libraryId ? h('input', { type: 'text', placeholder: t('geo.newLibraryName'), value: distill.libraryName, oninput: function (event) { distill.libraryName = event.target.value } }) : null,
            h('button', { class: 'btn small primary', onclick: function () { void saveDistilledQuestions() } }, t('geo.addSelected'))),
          h('div', { style: 'margin-top:8px;max-height:280px;overflow:auto;border:1px solid var(--in-border-soft);border-radius:8px;padding:8px' },
            distill.questions.map(function (text) {
              var box = h('input', { type: 'checkbox', checked: Boolean(distill.selected[text]), onchange: function (event) { distill.selected[text] = Boolean(event.target.checked) } })
              return h('label', { class: 'check', style: 'display:flex;padding:3px 0' }, box, text)
            }))) : null) : null,
      table([
        { title: t('question.seq'), key: 'seq' },
        { title: t('question.text'), key: 'text', class: 'cell-wrap' },
        { title: t('geo.library'), render: function (row) { var lib = libraries.find(function (x) { return x.id === row.libraryId }); return lib ? lib.name : '—' } },
        { title: t('question.type'), key: 'type' },
        { title: t('question.scenario'), key: 'scenario' },
        { title: t('question.expectedForm'), key: 'expectedAnswerForm' },
        { title: t('question.priority'), render: function (row) { return badge(row.priority, priorityTone(row.priority)) } },
        {
          title: t('question.status'),
          render: function (row) { return row.status === 'ACTIVE' ? badge(t('question.active'), 'green') : badge(t('question.retired'), 'gray') }
        },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openQuestionForm(row) } }, t('common.edit')),
              h('button', {
                class: 'btn small',
                onclick: function () { void toggleQuestion(row) }
              }, row.status === 'ACTIVE' ? t('question.retire') : t('question.enable')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteQuestion(row) } }, t('common.delete'))
            )
          }
        }
      ], rows)
    )
  }

  async function runGeoDistill () {
    var d = S.geoDistill
    if (!d.keyword.trim() && !d.company.trim()) { toast(t('geo.distillNeedInput'), 'error'); return }
    d.busy = true
    render()
    try {
      var result = await api('geo/distill', {
        projectId: S.projectId, keyword: d.keyword, companyName: d.company, count: d.count || 50
      })
      d.questions = result.questions || []
      d.selected = {}
      d.questions.forEach(function (q) { d.selected[q] = true })
      d.busy = false
      render()
    } catch (error) {
      d.busy = false
      reportError(t('common.error'), error)
    }
  }

  async function saveDistilledQuestions () {
    var d = S.geoDistill
    var texts = d.questions.filter(function (q) { return d.selected[q] })
    if (!texts.length) { toast(t('geo.selectQuestionsRequired'), 'error'); return }
    try {
      await api('question/batch', {
        projectId: S.projectId,
        libraryId: d.libraryId || 0,
        libraryName: d.libraryId ? '' : (d.libraryName || (d.keyword ? t('geo.distillLibraryName', { keyword: d.keyword }) : t('geo.distillLibraryDefault'))),
        keyword: d.keyword,
        companyName: d.company,
        texts: texts
      })
      await loadProject()
      d.questions = []; d.selected = {}; d.libraryName = ''; d.open = false
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function openLibraryForm (row) {
    openForm({
      title: row ? t('common.edit') : t('geo.newLibrary'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('geo.libraryName') + ' *', value: row ? row.name : '', required: true },
        { name: 'keyword', label: t('geo.mainKeyword'), value: row ? row.keyword : '' },
        { name: 'companyName', label: t('geo.companyName'), value: row ? row.companyName : '' }
      ],
      onSubmit: async function (values) {
        await api('library/save', Object.assign({ projectId: S.projectId, id: row ? row.id : 0 }, values))
        await loadProject(); toast(t('common.saved'), 'ok'); render()
      }
    })
  }

  function openBatchQuestionForm () {
    var libraries = (S.projectData && S.projectData.questionLibraries) || []
    openForm({
      title: t('geo.batchAdd'),
      submitText: t('common.save'),
      notice: t('geo.batchAddHint'),
      fields: [
        { name: 'libraryId', label: t('geo.library'), type: 'select', value: S.geoLibraryId || 0, options: [{ value: 0, label: t('geo.defaultLibrary') }].concat(libraries.map(function (item) { return { value: item.id, label: item.name } })) },
        { name: 'text', label: t('geo.batchQuestions') + ' *', type: 'textarea', required: true, full: true, placeholder: t('geo.batchQuestionsPlaceholder') }
      ],
      onSubmit: async function (values) {
        await api('question/batch', { projectId: S.projectId, libraryId: Number(values.libraryId || 0), texts: String(values.text || '').split(/\r?\n/).map(function (line) { return line.trim() }).filter(Boolean) })
        await loadProject(); toast(t('common.saved'), 'ok'); render()
      }
    })
  }

  function openQuestionForm (question) {
    var meta = S.state.meta || {}
    var libraries = (S.projectData && S.projectData.questionLibraries) || []
    openForm({
      title: question ? t('common.edit') : t('question.add'),
      submitText: t('common.save'),
      fields: [
        { name: 'text', label: t('question.text') + ' *', value: question ? question.text : '', required: true },
        { name: 'libraryId', label: t('geo.library'), type: 'select', value: question && question.libraryId ? question.libraryId : (S.geoLibraryId || 0), options: [{ value: 0, label: t('geo.defaultLibrary') }].concat(libraries.map(function (item) { return { value: item.id, label: item.name } })) },
        { name: 'type', label: t('question.type'), type: 'select', value: question ? question.type : '品类词', options: (meta.questionTypes || []).map(function (item) { return { value: item.type, label: item.type } }) },
        { name: 'priority', label: t('question.priority'), type: 'select', value: question ? question.priority : 'P1', options: ['P0', 'P1', 'P2'].map(function (item) { return { value: item, label: item } }) },
        { name: 'scenario', label: t('question.scenario'), value: question ? question.scenario : '' },
        { name: 'expected_answer_form', label: t('question.expectedForm'), value: question ? question.expectedAnswerForm : '' }
      ],
      onSubmit: async function (values) {
        values.libraryId = Number(values.libraryId || 0)
        if (question) await api('question/update', Object.assign({ id: question.id }, values))
        else await api('question/create', Object.assign({ projectId: S.projectId }, values))
        await loadProject()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function toggleQuestion (question) {
    var retiring = question.status === 'ACTIVE'
    var ok = await confirmDialog(
      retiring ? t('question.retire') : t('question.enable'),
      t(retiring ? 'question.retireConfirm' : 'question.enableConfirm', { text: question.text }),
      { danger: false }
    )
    if (!ok) return
    try {
      await api('question/update', { id: question.id, status: retiring ? 'RETIRED' : 'ACTIVE' })
      await loadProject()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteQuestion (question) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('question.deleteConfirm', { text: question.text })))) return
    try {
      await api('question/delete', { id: question.id })
      await loadProject()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function autoCard () {
    var auto = S.auto
    if (!auto) return null
    var run = auto.currentRun
    return h('div', { class: 'auto-card' },
      h('div', { class: 'row' },
        h('strong', null, auto.enabled ? t('batch.autoOn', { week: auto.weekLabel }) : t('batch.autoOff')),
        badge(auto.enabled ? t('question.active') : t('common.none'), auto.enabled ? 'green' : 'gray'),
        h('div', { class: 'spacer' }),
        h('button', {
          class: 'btn' + (auto.enabled ? ' danger' : ' primary'),
          onclick: function () { void toggleAuto(!auto.enabled) }
        }, auto.enabled ? t('batch.autoDisable') : t('batch.autoEnable')),
        h('button', { class: 'btn', onclick: function () { void collectNow() } }, t('batch.collectNow')),
        auto.enabled && run && (run.status === 'PENDING' || run.status === 'RUNNING')
          ? h('button', { class: 'btn danger', onclick: function () { void cancelRun(run.id) } }, t('batch.cancel'))
          : null
      ),
      h('div', { class: 'muted', style: 'margin-top:8px' }, t('batch.autoHint')),
      h('div', { class: 'muted', style: 'margin-top:6px' },
        t('batch.plan') + ': ' + auto.questionCount + ' × ' + auto.usablePlatforms.length + ' = ' + auto.plannedPerRun + ' ' + t('unit.items')
        + ' · ' + t('batch.window') + ': ' + (auto.windowStart ? new Date(auto.windowStart).toLocaleString() : t('common.none'))
      ),
      auto.usablePlatforms.length
        ? h('div', { class: 'muted' }, t('batch.usable', { value: auto.usablePlatforms.join(' / ') }) + (auto.skippedPlatforms.length ? ' · ' + t('batch.skipped', { value: auto.skippedPlatforms.join('、') }) : ''))
        : h('div', { class: 'notice warn', style: 'margin-top:8px' }, t('batch.needBind')),
      run ? h('div', { class: 'progress' },
        badge(t('batch.currentRun') + ': ' + run.periodLabel, run.status === 'RUNNING' ? 'sky' : 'gray'),
        badge(t('batch.plan') + ' ' + run.planned, 'gray'),
        badge(t('batch.done') + ' ' + run.done, 'green'),
        badge(t('batch.failed') + ' ' + run.failed, 'red'),
        badge(t('batch.pending') + ' ' + run.pending, 'orange'),
        run.lastError ? h('span', { class: 'muted' }, run.lastError) : null
      ) : null
    )
  }

  async function toggleAuto (enabled) {
    if (enabled && !(await confirmDialog(t('batch.autoEnable'), t('batch.startConfirm'), { danger: false }))) return
    try {
      S.auto = await api('project/auto', { id: S.projectId, enabled: enabled })
      await loadProject()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('error.collect', { message: error.message || String(error) }), error) }
  }

  async function collectNow () {
    if (!(await confirmDialog(t('batch.collectNow'), t('batch.collectConfirm'), { danger: false }))) return
    try {
      S.auto = await api('project/collect', { id: S.projectId })
      toast(t('common.saved'), 'ok')
      render()
      setTimeout(function () { void loadProject().then(render) }, 2500)
    } catch (error) { reportError(t('error.collect', { message: error.message || String(error) }), error) }
  }

  async function cancelRun (runId) {
    try {
      await api('collect/cancel', { runId: runId })
      await loadProject()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('error.collect', { message: error.message || String(error) }), error) }
  }

  function batchesView () {
    var data = S.projectData
    var rows = data.batches || []
    return h('div', null,
      autoCard(),
      h('div', { class: 'toolbar', style: 'margin-top:12px' },
        h('button', { class: 'btn primary', onclick: function () { openBatchForm(null) } }, '＋ ' + t('batch.add')),
        h('span', { class: 'muted' }, t('batch.count', { count: rows.length }))
      ),
      table([
        { title: t('batch.period'), key: 'periodLabel', class: 'cell-strong' },
        { title: t('batch.channel'), render: function (row) { return badge(row.channel === 'C' ? t('batch.channelC') : row.channel === 'B' ? t('batch.channelB') : t('batch.channelA'), row.channel === 'C' ? 'sky' : 'gray') } },
        { title: t('batch.nature'), render: function (row) { return badge(row.dataNature === 'real' ? t('batch.real') : t('batch.simulated'), row.dataNature === 'real' ? 'green' : 'orange') } },
        { title: t('batch.platforms'), render: function (row) { return (row.platforms || []).join(' / ') } },
        { title: t('batch.observations'), key: 'observationCount' },
        { title: t('batch.note'), key: 'note', class: 'cell-wrap' },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small primary', onclick: function () { enterBatch(row) } }, t('batch.record')),
              h('button', { class: 'btn small', onclick: function () { openBatchForm(row) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteBatch(row) } }, t('common.delete'))
            )
          }
        }
      ], rows)
    )
  }

  function openBatchForm (batch) {
    var meta = S.state.meta || {}
    openForm({
      title: batch ? t('common.edit') : t('batch.add'),
      submitText: t('common.save'),
      fields: [
        { name: 'period_label', label: t('batch.period') + ' *', value: batch ? batch.periodLabel : '', placeholder: t('batch.periodPlaceholder'), required: true },
        { name: 'channel', label: t('batch.channel'), type: 'select', value: batch ? batch.channel : 'A', options: [{ value: 'A', label: t('batch.channelA') }, { value: 'B', label: t('batch.channelB') }, { value: 'C', label: t('batch.channelC') }] },
        { name: 'data_nature', label: t('batch.nature'), type: 'select', value: batch ? batch.dataNature : 'simulated', options: [{ value: 'simulated', label: t('batch.simulated') }, { value: 'real', label: t('batch.real') }] },
        { name: 'platforms', label: t('batch.platforms'), type: 'multiselect', value: batch ? batch.platforms : (meta.platforms || []), options: (meta.platforms || []).map(function (item) { return { value: item, label: item } }) },
        { name: 'note', label: t('batch.note'), type: 'textarea', value: batch ? batch.note : '' }
      ],
      onSubmit: async function (values) {
        if (batch) await api('batch/update', Object.assign({ id: batch.id }, values))
        else await api('batch/create', Object.assign({ projectId: S.projectId }, values))
        await loadProject()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteBatch (batch) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('batch.deleteConfirm', { period: batch.periodLabel, count: batch.observationCount || 0 })))) return
    try {
      await api('batch/delete', { id: batch.id })
      await loadProject()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function enterBatch (batch) {
    S.batchId = batch.id
    S.geoView = 'batchDetail'
    void loadObservations(batch.id)
  }

  function batchDetailView () {
    var data = S.projectData
    var batch = (data.batches || []).find(function (item) { return item.id === S.batchId })
    if (!batch) { S.geoView = 'batches'; return batchesView() }
    var questions = data.questions || []
    var active = questions.filter(function (item) { return item.status === 'ACTIVE' })
    var platforms = batch.platforms.length ? batch.platforms : ((S.state.meta && S.state.meta.platforms) || [])
    var coveredQuestions = new Set(S.observations.map(function (row) { return row.questionId })).size
    var coveredPlatforms = new Set(S.observations.map(function (row) { return row.platform })).size
    var recorded = new Set(S.observations.map(function (row) { return row.questionId + '|' + row.platform }))
    var pending = 0
    active.forEach(function (question) {
      platforms.forEach(function (platform) { if (!recorded.has(question.id + '|' + platform)) pending += 1 })
    })
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn', onclick: function () { S.geoView = 'batches'; render() } }, '← ' + t('common.back')),
        badge(batch.periodLabel, 'gray'),
        badge(batch.dataNature === 'real' ? t('batch.real') : t('batch.simulated'), batch.dataNature === 'real' ? 'green' : 'orange'),
        h('button', { class: 'btn primary', onclick: function () { openObservationForm(batch, null) } }, '＋ ' + t('batch.addObservation')),
        h('span', { class: 'muted' }, t('batch.coverage', { rows: S.observations.length, questions: coveredQuestions + '/' + active.length, platforms: coveredPlatforms + '/' + platforms.length })),
        pending ? h('span', { class: 'muted' }, t('batch.pendingGroups', { count: pending })) : h('span', { class: 'muted' }, t('batch.fullyCovered'))
      ),
      table([
        { title: t('observation.question'), key: 'questionText', class: 'cell-wrap' },
        { title: t('observation.platform'), key: 'platform' },
        { title: t('observation.mentioned'), render: function (row) { return row.brandMentioned ? badge(t('observation.mentionedYes'), 'green') : badge(t('observation.mentionedNo'), 'gray') } },
        { title: t('observation.rank'), render: function (row) { return row.rankPosition ? '#' + row.rankPosition : '—' } },
        { title: t('observation.sentiment'), key: 'sentiment' },
        { title: t('observation.citationGenre'), key: 'citationGenre' },
        { title: t('observation.citationDomains'), key: 'citationDomains' },
        { title: t('observation.modelVersion'), key: 'modelVersion' },
        {
          title: t('observation.excerpt'),
          class: 'cell-wrap',
          render: function (row) {
            if (!row.answerExcerpt) return '—'
            return h('details', null, h('summary', { class: 'muted' }, t('common.view')), h('div', { class: 'excerpt' }, row.answerExcerpt))
          }
        },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openObservationForm(batch, row) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteObservation(row) } }, t('common.delete'))
            )
          }
        }
      ], S.observations)
    )
  }

  function observationFormFields (batch, row) {
    var meta = S.state.meta || {}
    var questions = (S.projectData.questions || []).filter(function (item) { return item.status === 'ACTIVE' || (row && item.id === row.questionId) })
    var platforms = batch.platforms.length ? batch.platforms : (meta.platforms || [])
    return [
      { name: 'question_id', label: t('observation.question') + ' *', type: 'select', value: row ? row.questionId : '', required: true, options: questions.map(function (item) { return { value: item.id, label: item.type + '｜' + item.text } }) },
      { name: 'platform', label: t('observation.platform') + ' *', type: 'select', value: row ? row.platform : '', required: true, options: platforms.map(function (item) { return { value: item, label: item } }) },
      { name: 'brand_mentioned', label: t('observation.mentioned'), type: 'select', value: row ? String(row.brandMentioned) : '0', options: [{ value: '1', label: t('observation.mentionedYes') }, { value: '0', label: t('observation.mentionedNo') }] },
      { name: 'rank_position', label: t('observation.rank'), type: 'number', value: row && row.rankPosition ? row.rankPosition : '', min: 1 },
      { name: 'sentiment', label: t('observation.sentiment'), type: 'select', value: row ? row.sentiment : '中性', options: (meta.sentiments || []).map(function (item) { return { value: item, label: item } }) },
      { name: 'citation_genre', label: t('observation.citationGenre'), type: 'select', value: row ? row.citationGenre : '无', options: (meta.citationGenres || []).map(function (item) { return { value: item, label: item } }) },
      { name: 'citation_domains', label: t('observation.citationDomains'), value: row ? row.citationDomains : '' },
      { name: 'model_version', label: t('observation.modelVersion'), value: row ? row.modelVersion : '' },
      { name: 'answer_excerpt', label: t('observation.excerpt'), type: 'textarea', value: row ? row.answerExcerpt : '', full: true }
    ]
  }

  function openObservationForm (batch, row) {
    openForm({
      title: row ? t('observation.edit') : t('observation.add'),
      submitText: t('common.save'),
      fields: observationFormFields(batch, row),
      onSubmit: async function (values) {
        if (row) await api('observation/update', Object.assign({ id: row.id }, values))
        else await api('observation/create', Object.assign({ batchId: batch.id }, values))
        await loadProject()
        await loadObservations(batch.id)
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteObservation (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('observation.deleteConfirm', { question: row.questionText, platform: row.platform })))) return
    try {
      await api('observation/delete', { id: row.id })
      await loadProject()
      await loadObservations(S.batchId)
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function addTopicFromGap (gap) {
    S.geoView = 'topics'
    render()
    setTimeout(function () {
      openTopicForm({
        title: gap.text,
        gapType: gap.gapType,
        questionId: gap.questionId,
        platformCount: (gap.platforms || []).length,
        gapScore: gap.gapType === '引用真空点' || gap.gapType === '品牌被错误描述点' ? 9 : gap.gapType === '竞品覆盖点' ? 7 : gap.gapType === '名次缺口' ? 5 : 4,
        citableScore: 8,
        businessScore: gap.type === '品牌词' ? 4 : gap.type === '竞品对比词' ? 7 : 9,
        supplyScore: 6,
        styleBonus: 0,
        status: 'CANDIDATE',
        blacklisted: false,
        note: t('topic.gapNote', { type: gap.gapType, detail: gap.detail, platforms: (gap.platforms || []).join(' / ') })
      }, true)
    }, 0)
  }

  function topicsView () {
    var rows = S.projectData.topics || []
    var questions = S.projectData.questions || []
    return h('div', null,
      h('div', { class: 'notice' }, t('topic.formula')),
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openTopicForm(null, false) } }, '＋ ' + t('topic.add')),
        h('span', { class: 'muted' }, t('topic.count', { count: rows.length }))
      ),
      table([
        { title: t('topic.title'), key: 'title', class: 'cell-wrap cell-strong' },
        { title: t('topic.gapType'), key: 'gapType' },
        {
          title: t('topic.questionLink'),
          render: function (row) {
            var question = questions.find(function (item) { return item.id === row.questionId })
            return question ? question.text : '—'
          }
        },
        { title: t('topic.platformCount'), key: 'platformCount' },
        {
          title: t('geo.deliveryDimension'),
          render: function (row) {
            var tasks = ((S.projectData && S.projectData.deliveryTasks) || []).filter(function (task) { return task.questionId === row.questionId })
            if (!tasks.length) return '—'
            return tasks.map(function (task) { return task.name + '（' + pct(task.aiIndexRate || 0) + '）' }).join(' / ')
          }
        },
        { title: t('topic.scores'), render: function (row) { return row.gapScore + ' / ' + row.citableScore + ' / ' + row.businessScore + ' / ' + row.supplyScore } },
        { title: t('topic.styleBonus'), key: 'styleBonus' },
        { title: t('topic.total'), render: function (row) { return row.blacklisted ? badge('0', 'red') : h('strong', null, score(row.totalScore)) } },
        {
          title: t('topic.status'),
          render: function (row) {
            var tone = row.status === 'SELECTED' ? 'green' : row.status === 'REJECTED' ? 'red' : 'gray'
            var label = row.status === 'SELECTED' ? t('topic.selected') : row.status === 'REJECTED' ? t('topic.rejected') : t('topic.candidate')
            return badge(label, tone)
          }
        },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small', onclick: function () { openTopicForm(row, false) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteTopic(row) } }, t('common.delete'))
            )
          }
        }
      ], rows)
    )
  }

  function openTopicForm (source, preset) {
    var meta = S.state.meta || {}
    var row = source && source.id ? source : null
    var value = source || {}
    var questions = S.projectData.questions || []
    openForm({
      title: row ? t('common.edit') : t('topic.add'),
      submitText: t('common.save'),
      notice: preset ? t('topic.presetNotice') : '',
      fields: [
        { name: 'title', label: t('topic.title') + ' *', value: value.title || '', required: true, full: true },
        { name: 'gap_type', label: t('topic.gapType'), type: 'select', value: value.gapType || '引用真空点', options: (meta.gapTypes || []).map(function (item) { return { value: item, label: item } }) },
        { name: 'question_id', label: t('topic.questionLink') + '（' + t('topic.questionOptional') + '）', type: 'select', value: value.questionId || '', options: [{ value: '', label: t('common.none') }].concat(questions.map(function (item) { return { value: item.id, label: item.type + '｜' + item.text } })) },
        { name: 'gap_score', label: t('topic.gapScore'), type: 'number', value: value.gapScore || 0, min: 0, max: 10 },
        { name: 'citable_score', label: t('topic.citableScore'), type: 'number', value: value.citableScore || 0, min: 0, max: 10 },
        { name: 'business_score', label: t('topic.businessScore'), type: 'number', value: value.businessScore || 0, min: 0, max: 10 },
        { name: 'supply_score', label: t('topic.supplyScore'), type: 'number', value: value.supplyScore || 0, min: 0, max: 10 },
        { name: 'platform_count', label: t('topic.platformCount'), type: 'number', value: value.platformCount || 0, min: 0 },
        { name: 'style_bonus', label: t('topic.styleBonus'), type: 'number', value: value.styleBonus || 0, min: 0, max: 2 },
        { name: 'status', label: t('topic.status'), type: 'select', value: value.status || 'CANDIDATE', options: [{ value: 'CANDIDATE', label: t('topic.candidate') }, { value: 'SELECTED', label: t('topic.selected') }, { value: 'REJECTED', label: t('topic.rejected') }] },
        { name: 'blacklisted', label: t('topic.blacklist'), type: 'checkbox', value: Boolean(value.blacklisted) },
        { name: 'note', label: t('topic.note'), type: 'textarea', value: value.note || '', full: true }
      ],
      onSubmit: async function (values) {
        values.blacklisted = values.blacklisted ? 1 : 0
        if (row) await api('topic/update', Object.assign({ id: row.id }, values))
        else await api('topic/create', Object.assign({ projectId: S.projectId }, values))
        await loadProject()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteTopic (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('topic.deleteConfirm', { title: row.title })))) return
    try {
      await api('topic/delete', { id: row.id })
      await loadProject()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  /**
   * 落地页简报（融合原「SEO 落地页简报」技能 `seo-brief`）：
   * 目标关键词 + 页面类型 → 调用宿主模型生成简报，结果展示在页内，并自动存入知识库。
   */
  function landingBriefView () {
    var brief = S.geoBrief || (S.geoBrief = { keyword: '', pageType: '落地页', busy: false, result: null, error: '' })
    var pageTypes = ['产品页', '专题页', '博客', '落地页']
    var generate = function () {
      if (brief.busy) return
      if (!String(brief.keyword || '').trim()) { toast(t('geo.landingBriefNeedKeyword'), 'error'); return }
      if (!S.aiModel) { toast(t('geo.landingBriefNeedModel'), 'error'); return }
      brief.busy = true
      brief.error = ''
      render()
      api('skill/run', {
        skillKey: 'seo-brief',
        inputs: { keyword: String(brief.keyword).trim(), pageType: brief.pageType || '落地页' },
        model: S.aiModel
      }).then(function (result) {
        brief.result = result && result.artifact ? result.artifact : null
        loadSkills().catch(function () {})
      }).catch(function (error) {
        brief.error = error && error.message ? error.message : String(error)
        reportError(t('common.error'), error)
      }).then(function () {
        brief.busy = false
        render()
      })
    }
    var result = brief.result
    return h('div', null,
      h('div', { class: 'notice' }, t('geo.landingBriefHint')),
      h('div', { class: 'panel', style: 'margin-top:10px' },
        h('div', { class: 'form-grid' },
          h('div', { class: 'field' },
            h('label', { for: 'geo-brief-keyword' }, t('geo.landingBriefKeyword')),
            h('input', {
              id: 'geo-brief-keyword', type: 'text', placeholder: t('geo.landingBriefKeywordPlaceholder'),
              value: brief.keyword, oninput: function (event) { brief.keyword = event.target.value }
            })),
          h('div', { class: 'field' },
            h('label', { for: 'geo-brief-page-type' }, t('geo.landingBriefPageType')),
            h('select', { id: 'geo-brief-page-type', value: brief.pageType, onchange: function (event) { brief.pageType = event.target.value } },
              pageTypes.map(function (type) {
                return h('option', { value: type, selected: type === (brief.pageType || '落地页') }, type)
              })))),
        h('div', { class: 'toolbar', style: 'margin-top:10px' },
          inlineModelSelect(),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: brief.busy, onclick: generate },
            brief.busy ? t('common.loading') : (result ? t('geo.landingBriefRegenerate') : t('geo.landingBriefGenerate')))),
        brief.error ? h('div', { class: 'notice error', style: 'margin-top:8px' }, brief.error) : null),
      result
        ? h('div', { class: 'panel', style: 'margin-top:12px' },
          h('div', { class: 'toolbar' },
            h('h3', { style: 'margin:0' }, t('geo.landingBriefResult') + ' · ' + (result.title || '')),
            h('div', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () {
              if (navigator.clipboard) navigator.clipboard.writeText(result.body || '').then(function () { toast(t('geo.landingBriefCopied'), 'ok') }).catch(function (error) { reportError(t('common.error'), error) })
            } }, t('geo.landingBriefCopy'))),
          h('pre', { class: 'excerpt', style: 'white-space:pre-wrap;margin-top:8px' }, result.body || ''))
        : h('div', { class: 'notice', style: 'margin-top:12px' }, t('geo.landingBriefEmpty'))
    )
  }

  function pressView () {
    var meta = S.state.meta || {}
    var filters = S.pressFilters || (S.pressFilters = { pricing: 'all', language: 'all' })
    var labels = {}
    ;(meta.pressLanguages || []).forEach(function (item) { labels[item.value] = item.label })
    var rows = (meta.pressPlatforms || []).filter(function (item) {
      return (filters.pricing === 'all' || item.pricing === filters.pricing)
        && (filters.language === 'all' || (item.languages || []).indexOf(filters.language) >= 0)
    })
    return h('div', null,
      h('div', { class: 'notice' }, t('press.desc')),
      h('div', { class: 'toolbar' },
        h('select', {
          value: filters.pricing,
          onchange: function (event) { filters.pricing = event.target.value; render() }
        }, [{ value: 'all', label: t('common.all') }].concat((meta.pressPricing || []).map(function (item) { return { value: item.value, label: item.label } })).map(function (item) {
          return h('option', { value: item.value, selected: item.value === filters.pricing }, item.label)
        })),
        h('select', {
          value: filters.language,
          onchange: function (event) { filters.language = event.target.value; render() }
        }, [{ value: 'all', label: t('common.all') }].concat(meta.pressLanguages || []).map(function (item) {
          return h('option', { value: item.value, selected: item.value === filters.language }, item.label)
        })),
        h('span', { class: 'muted' }, t('press.count', { count: rows.length }))
      ),
      table([
        { title: t('press.name'), key: 'name', class: 'cell-strong' },
        { title: t('press.type'), render: function (row) { return badge(row.pricing === 'paid' ? t('press.paid') : t('press.free'), row.pricing === 'paid' ? 'orange' : 'green') } },
        { title: t('press.languages'), render: function (row) { return (row.languages || []).map(function (key) { return labels[key] || key }).join(' / ') } },
        { title: t('press.intro'), key: 'intro', class: 'cell-wrap' },
        { title: t('press.url'), render: function (row) { var href = safeHref(row.url); return href ? h('a', { href: href, target: '_blank', rel: 'noreferrer', class: 'muted' }, row.url) : h('span', { class: 'muted' }, row.url || t('common.none')) } }
      ], rows)
    )
  }

  function ensureBindingDraft () {
    if (S.bindingDraft) return
    var settings = (S.state && S.state.settings) || {}
    S.bindingDraft = {}
    Object.keys(settings.modelBindings || {}).forEach(function (platform) {
      S.bindingDraft[platform] = { provider: settings.modelBindings[platform].provider, model: settings.modelBindings[platform].model }
    })
    S.parserValue = settings.parserSelection ? settings.parserSelection.provider + '::' + settings.parserSelection.model : ''
  }

  function resetBindingDraft () { S.bindingDraft = null; S.parserValue = '' }

  function providerOptions () {
    var catalog = (S.state && S.state.modelCatalog) || {}
    return (catalog.providers || [])
      .filter(function (provider) { return provider.source === 'platform' })
      .map(function (provider) { return { value: provider.id, label: provider.name || provider.id } })
  }

  function platformProviders () {
    var catalog = (S.state && S.state.modelCatalog) || {}
    return (catalog.providers || []).filter(function (provider) { return provider.source === 'platform' })
  }

  function modelOptions (providerId) {
    var catalog = (S.state && S.state.modelCatalog) || {}
    var provider = (catalog.providers || []).find(function (item) { return item.id === providerId })
    return (provider && provider.models ? provider.models : []).map(function (model) { return { value: model.id, label: model.name || model.id } })
  }

  function settingsPageView () {
    ensureBindingDraft()
    var features = (S.state && S.state.features) || []
    var sections = [{ key: 'general', label: t('settings.general') }].concat(features.map(function (feature) {
      return { key: feature.id, label: featureLabel(feature) }
    }))
    if (!sections.some(function (item) { return item.key === S.settingsSection })) S.settingsSection = 'general'
    return h('div', { class: 'settings-layout' },
      h('aside', { class: 'settings-nav' },
        h('div', { class: 'settings-nav-title' }, t('settings.catalog')),
        sections.map(function (item) {
          return h('button', {
            class: 'settings-nav-item' + (S.settingsSection === item.key ? ' active' : ''),
            onclick: function () { S.settingsSection = item.key; render() }
          }, item.label)
        })
      ),
      h('div', { class: 'settings-body' }, settingsSectionContent(features))
    )
  }

  function settingsSectionContent (features) {
    if (S.settingsSection === 'general') return settingsGeneralSection()
    if (S.settingsSection === 'geo') return settingsGeoSection()
    if (S.settingsSection === 'google-leads') return serpSettingsPanel()
    var feature = features.filter(function (item) { return item.id === S.settingsSection })[0]
    return h('div', { class: 'panel' },
      h('h3', null, feature ? featureLabel(feature) : ''),
      h('p', { class: 'muted' }, t('settings.noConfig'))
    )
  }

  /** 通用分区：外观主题与数据目录。 */
  function settingsGeneralSection () {
    return h('div', null,
      h('div', { class: 'panel' },
        h('h3', null, t('settings.appearance')),
        h('div', { class: 'form-grid' },
          h('div', { class: 'field full' },
            h('label', null, t('settings.appearance')),
            h('select', { id: 'set-appearance', onchange: function (event) {
              S.appearance = event.target.value
              applyTheme()
            } }, ['follow', 'light', 'dark'].map(function (value) {
              return h('option', { value: value, selected: ((S.state.settings || {}).appearance || 'follow') === value }, t('appearance.' + value))
            })),
            h('div', { class: 'muted' }, t('settings.appearanceHint'))))
      ),
      h('div', { class: 'notice', style: 'margin-top:12px' },
        t('settings.dataDir') + ': ' + (((S.state.meta || {}).dataDir) || '—'))
    )
  }

  /** GEO 分区：平台「模型设置」同步状态与监控平台绑定。 */
  function settingsGeoSection () {
    var meta = S.state.meta || {}
    var providers = platformProviders()
    var platforms = meta.platforms || []
    var sync = S.state.platformSync || {}
    void providers
    var parserOptions = [{ value: '', label: t('settings.followDefault') }]
    platformProviders().forEach(function (provider) {
      ;(provider.models || []).forEach(function (model) {
        parserOptions.push({ value: provider.id + '::' + model.id, label: provider.name + ' / ' + (model.name || model.id) })
      })
    })
    return h('div', null,
      h('div', { class: 'panel' },
        h('h3', null, t('settings.parser')),
        h('p', { class: 'muted' }, t('settings.parserHint')),
        h('div', { class: 'form-grid' },
          h('div', { class: 'field full' },
            h('label', null, t('settings.parser')),
            singleSelect(parserOptions, S.parserValue, function (value) { S.parserValue = value })
          )
        )
      ),
      h('div', { class: 'notice', style: 'margin-top:12px' }, t('settings.bindHint')),
      sync.error
        ? h('div', { class: 'notice error' }, t('settings.syncError', { message: sync.error }))
        : platformProviders().length
          ? h('div', { class: 'notice' }, t('settings.syncOk', { count: (sync.providers || []).length, time: sync.syncedAt }))
          : h('div', { class: 'notice warn' }, t('settings.syncMissing')),
      h('div', { class: 'panel', style: 'margin-top:12px' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t('settings.bindings')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: function () { void syncPlatformModels() } }, t('settings.sync')),
          h('button', { class: 'btn', onclick: function () { autoMatchBindings() } }, t('settings.autoMatch')),
          h('button', { class: 'btn primary', onclick: function () { void saveBindings() } }, t('settings.save'))
        ),
        h('div', { class: 'bind-grid' }, platforms.map(function (platform) {
          var binding = S.bindingDraft[platform] || { provider: '', model: '' }
          return h('div', { class: 'bind-row' },
            h('div', { class: 'name' }, platform),
            singleSelect([{ value: '', label: t('settings.unbound') }].concat(providerOptions()), binding.provider, function (value) {
              S.bindingDraft[platform] = { provider: value, model: value ? ((modelOptions(value)[0] || {}).value || '') : '' }
              render()
            }),
            singleSelect(modelOptions(binding.provider), binding.model, function (value) {
              S.bindingDraft[platform] = { provider: binding.provider, model: value }
            })
          )
        }))
      )
    )
  }

  function serpSettingsPanel () {
    var serp = (S.state && S.state.serpKey) || {}
    return h('div', { class: 'panel' },
      h('h3', null, t('settings.serp')),
      h('p', { class: 'muted' }, t('settings.serpHint')),
      h('div', { class: serp.configured ? 'notice' : 'notice warn' },
        serp.configured ? t('settings.serpReady', { masked: serp.masked || '' }) : t('settings.serpMissing')),
      h('div', { class: 'form-grid' },
        h('div', { class: 'field full' },
          h('label', null, t('settings.serpKey')),
          h('input', {
            type: 'password',
            autocomplete: 'off',
            placeholder: t('settings.serpPlaceholder'),
            value: S.serpKeyInput,
            oninput: function (event) { S.serpKeyInput = event.target.value }
          })),
        h('div', { class: 'field full' },
          h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn primary', disabled: S.serpSaving, onclick: function () { void saveSerpKey(false) } }, t('common.save')),
            h('button', { class: 'btn', disabled: S.serpSaving || !serp.configured, onclick: function () { void saveSerpKey(true) } }, t('settings.serpClear')),
            h('a', { class: 'btn', href: 'https://serpapi.com/manage-api-key', target: '_blank', rel: 'noreferrer' }, t('growth.serpOpenSite'))))
      )
    )
  }

  async function saveSerpKey (clear) {
    if (clear) {
      var confirmed = await confirmDialog(t('settings.serpClear'), t('settings.serpClearConfirm'), { danger: true })
      if (!confirmed) return
    }
    S.serpSaving = true
    try {
      await api('serp/key', clear ? { clear: true } : { key: S.serpKeyInput })
      S.serpKeyInput = ''
      setState(await api('state'))
      toast(t('settings.serpSaved'), 'ok')
      render()
    } catch (error) {
      reportError(t('error.save', { message: error.message || String(error) }), error)
    } finally {
      S.serpSaving = false
    }
  }

  function autoMatchBindings () {
    ensureBindingDraft()
    var providers = platformProviders()
    var rules = [
      ['DeepSeek', /deepseek/i],
      ['豆包', /doubao|volc|ark/i],
      ['元宝', /hunyuan|yuanbao|tencent/i],
      ['Kimi', /kimi|moonshot/i],
      ['千问', /qwen|dashscope|tongyi|aliyun/i],
      ['GLM', /glm|zhipu|bigmodel/i],
      ['MiMo', /mimo|xiaomi/i],
      ['MiniMax', /minimax/i],
      ['GPT', /openai|gpt/i],
      ['Claude', /anthropic|claude/i],
      ['Gemini', /google|gemini/i],
      ['Grok', /xai|grok/i]
    ]
    var count = 0
    rules.forEach(function (rule) {
      var provider = providers.find(function (item) { return rule[1].test(item.id + ' ' + item.name) })
      if (!provider || !(provider.models || []).length) return
      S.bindingDraft[rule[0]] = { provider: provider.id, model: provider.models[0].id }
      count += 1
    })
    toast(t('settings.autoMatched', { count: count }), 'ok')
    render()
  }

  async function syncPlatformModels () {
    try {
      await api('models/sync', {})
      setState(await api('state'))
      resetBindingDraft()
      var count = ((S.state.platformSync && S.state.platformSync.providers) || []).length
      toast(t('settings.synced', { count: count }), 'ok')
      render()
    } catch (error) { reportError(t('error.save', { message: error.message || String(error) }), error) }
  }

  async function saveBindings () {
    ensureBindingDraft()
    var bindings = {}
    Object.keys(S.bindingDraft).forEach(function (platform) {
      var binding = S.bindingDraft[platform]
      if (binding && binding.provider && binding.model) bindings[platform] = { provider: binding.provider, model: binding.model }
    })
    var parserSelection = null
    if (S.parserValue) {
      var parts = S.parserValue.split('::')
      if (parts[0] && parts[1]) parserSelection = { provider: parts[0], model: parts[1] }
    }
    try {
      var appearanceSelect = document.getElementById('set-appearance')
      var appearance = appearanceSelect ? appearanceSelect.value : S.appearance
      await api('settings', { appearance: appearance, modelBindings: bindings, parserSelection: parserSelection })
      setState(await api('state'))
      resetBindingDraft()
      if (S.projectId) await loadProject()
      toast(t('settings.saved'), 'ok')
      render()
    } catch (error) { reportError(t('error.save', { message: error.message || String(error) }), error) }
  }

  function singleSelect (options, value, onChange) {
    var select = h('select', onChange ? { onchange: function (event) { onChange(event.target.value) } } : {})
    ;(options || []).forEach(function (option) {
      select.appendChild(h('option', { value: option.value }, option.label))
    })
    var target = value === undefined || value === null ? '' : String(value)
    select.value = target
    if (select.value !== target && options && options.length) select.selectedIndex = 0
    return select
  }

  /* ── 一层导航：S.detail 堆栈 ───────────────────────────────
   * 卡片点开进入一个页面（page），页面里的下一步再开一页时压栈，
   * 「← 返回」出栈。只有破坏性确认、toast 与图片放大仍用弹层。
   */
  function pushDetail (detail) {
    detail.parent = S.detail || null
    S.detail = detail
    render()
  }

  /** 当前页自身刷新（例如保存后重读详情）：保留它下面的栈。 */
  function replaceDetail (detail) {
    detail.parent = S.detail ? S.detail.parent : null
    S.detail = detail
    render()
  }

  /** 回到栈里已有的页（刷新它并丢弃它上面的页）。 */
  function revealDetail (detail) {
    S.detail = detail
    render()
  }

  function popDetail () {
    if (S.detail) S.detail = S.detail.parent
    render()
  }

  /** 在栈里找已有的同类页（例如线索详情刷新），找到就退回到它。 */
  function findDetail (predicate) {
    var node = S.detail
    while (node) {
      if (predicate(node)) return node
      node = node.parent
    }
    return null
  }

  function detailTitle (detail) {
    if (detail.kind === 'form') return detail.options.title || ''
    if (detail.kind === 'skill') return detail.skill.name
    if (detail.kind === 'artifact') return detail.artifact.title || t('skills.artifacts')
    if (detail.kind === 'objection') return detail.row ? (detail.row.customer || t('obj.title')) : t('obj.title')
    if (detail.kind === 'lead' && detail.data) return detail.data.name
    if (detail.kind === 'connection') return detail.row.name
    if (detail.kind === 'acq-lead') return detail.data ? detail.data.nickname : t('acq.detail')
    if (detail.kind === 'seo-report') return detail.report.title
    return ''
  }

  function detailShell () {
    var detail = S.detail
    return h('main', { class: 'page' },
      h('div', { class: 'toolbar', style: 'margin-bottom:12px' },
        h('button', { class: 'btn small', onclick: popDetail }, '← ' + t('common.back')),
        h('h2', { style: 'margin:0;font-size:18px' }, detailTitle(detail))
      ),
      detailContent(detail)
    )
  }

  function detailContent (detail) {
    if (detail.kind === 'form') return formPage(detail.options, detail)
    if (detail.kind === 'skill') return skillRunPage(detail)
    if (detail.kind === 'artifact') return artifactPage(detail)
    if (MIGRATED_VIEWS[detail.kind]) return migratedShell()
    if (detail.kind === 'objection') return objectionDetailPage(detail)
    if (detail.kind === 'lead') return leadDetailPage(detail)
    if (detail.kind === 'connection') return connectionDetailPage(detail)
    if (detail.kind === 'acq-lead') return acqLeadDetailPage(detail)
    if (detail.kind === 'seo-report') return seoReportPage(detail)
    return h('div', { class: 'notice' }, t('common.none'))
  }

  /**
   * 表单字段：页面与页面内的小表单共用同一套控件。
   * formId 是表单实例编号；控件 id 形如 field-<name>-<formId>，同一表单重绘后不变，
   * 用于 label/for 关联与渲染后的焦点恢复。每个控件的 input/change 会把最新值写回
   * field.value，提交失败重绘时表单保留用户已输入的内容。
   */
  function formFieldNodes (fields, grid, getters, formId) {
    var values = {}
    ;(fields || []).forEach(function (field) {
      // 调用方可能按条件在 fields 里放 null / false：直接跳过，不让一个空字段拖垮整页渲染。
      if (!field || typeof field !== 'object') return
      var wrap = h('div', { class: 'field' + (field.full ? ' full' : '') })
      // collapsed：字段收进 <details>，作为「高级」入口，展开前不占版面。
      var host = wrap
      var labelNode = null
      if (field.collapsed) {
        host = h('details', { class: 'field-details' })
        host.appendChild(h('summary', null, field.label))
        wrap.appendChild(host)
      } else {
        labelNode = h('label', null, field.label)
        wrap.appendChild(labelNode)
      }
      // 稳定控件 id：字段名去除非标识符字符，加表单实例编号避免不同表单的 id 冲突。
      var controlId = 'field-' + String(field.name || 'field').replace(/[^A-Za-z0-9_-]/g, '_') + '-' + (formId || '0')
      var labelTargetId = controlId
      var input
      var getter
      var writeBack = null
      var boxes = null
      if (field.type === 'password') {
        input = h('input', { id: controlId, type: 'password', placeholder: field.placeholder || '', autocomplete: 'off' })
        input.value = field.value === undefined || field.value === null ? '' : String(field.value)
        getter = function () { return input.value }
        writeBack = function () { field.value = input.value }
      } else if (field.type === 'textarea') {
        input = h('textarea', { id: controlId, placeholder: field.placeholder || '' })
        input.value = field.value === undefined || field.value === null ? '' : String(field.value)
        getter = function () { return input.value }
        writeBack = function () { field.value = input.value }
      } else if (field.type === 'number') {
        input = h('input', { id: controlId, type: 'number', placeholder: field.placeholder || '' })
        if (field.min !== undefined) input.setAttribute('min', String(field.min))
        if (field.max !== undefined) input.setAttribute('max', String(field.max))
        input.value = field.value === undefined || field.value === null ? '' : String(field.value)
        getter = function () { return input.value === '' ? null : Number(input.value) }
        writeBack = function () { field.value = input.value === '' ? '' : Number(input.value) }
      } else if (field.type === 'select') {
        input = singleSelect(field.options || [], field.value, null)
        input.id = controlId
        getter = function () { return input.value }
        writeBack = function () { field.value = input.value }
      } else if (field.type === 'multiselect') {
        var selected = Array.isArray(field.value) ? field.value.map(String) : []
        boxes = {}
        input = h('div', { class: 'check-list', id: controlId }, (field.options || []).map(function (option, index) {
          var boxId = controlId + '-' + index
          var box = h('input', { type: 'checkbox', id: boxId, checked: selected.indexOf(String(option.value)) >= 0 })
          boxes[option.value] = box
          return h('label', { class: 'check', for: boxId }, box, option.label)
        }))
        getter = function () {
          return Object.keys(boxes).filter(function (value) { return boxes[value].checked })
        }
        writeBack = function () {
          field.value = Object.keys(boxes).filter(function (value) { return boxes[value].checked })
        }
      } else if (field.type === 'checkbox') {
        input = h('input', { id: controlId, type: 'checkbox', checked: Boolean(field.value) })
        getter = function () { return input.checked }
        writeBack = function () { field.value = input.checked }
      } else if (field.type === 'custom') {
        // custom：由调用方渲染控件并给出取值函数（例如级联选择器）；重渲染时保留最新值。
        (function (fieldRef) {
          var customHost = h('div', null, fieldRef.render ? fieldRef.render() : null)
          var inner = customHost.querySelector('input,select,textarea')
          if (inner) {
            if (!inner.id) inner.id = controlId
            labelTargetId = inner.id
          } else {
            customHost.id = controlId
          }
          input = customHost
          getter = function () { return fieldRef.getter ? fieldRef.getter() : null }
        })(field)
      } else {
        input = h('input', { id: controlId, type: 'text', placeholder: field.placeholder || '' })
        input.value = field.value === undefined || field.value === null ? '' : String(field.value)
        getter = function () { return input.value }
        writeBack = function () { field.value = input.value }
      }
      if (labelNode) labelNode.setAttribute('for', labelTargetId)
      if (writeBack) {
        if (field.type === 'multiselect') {
          Object.keys(boxes).forEach(function (key) { boxes[key].addEventListener('change', writeBack) })
        } else {
          input.addEventListener('input', writeBack)
          input.addEventListener('change', writeBack)
        }
      }
      host.appendChild(input)
      if (field.type === 'checkbox') {
        wrap.appendChild(h('label', { class: 'check', for: controlId }, input, field.placeholder || ''))
      }
      if (field.hint) host.appendChild(h('div', { class: 'hint' }, field.hint))
      grid.appendChild(wrap)
      getters[field.name] = getter
      values[field.name] = field.value
    })
    return values
  }

  function readFormValues (fields, getters) {
    var values = {}
    var missing = false
    ;(fields || []).forEach(function (field) {
      if (!field || typeof field !== 'object') return
      var value = getters[field.name] ? getters[field.name]() : ''
      if (field.required && (value === null || value === undefined || String(value).trim() === '')) missing = true
      values[field.name] = value
    })
    return { values: values, missing: missing }
  }

  /**
   * 一层表单页：原来的 openForm 弹层改为整页，提交成功回到上一页。错误存在 store 上，重渲染后仍可见。
   * 表单实例编号存在 store 上，同一表单重绘时控件的 id 保持不变，label/for 与焦点恢复都依赖它。
   */
  function formPage (options, store) {
    // 由 detailContent 直接调用时，detail 本身就是错误与导航状态的宿主。
    if (!store) store = options
    if (!store.formId) { FORM_SEQ += 1; store.formId = FORM_SEQ }
    var getters = {}
    var grid = h('div', { class: 'form-grid' })
    formFieldNodes(options.fields, grid, getters, store.formId)
    // Enter 键防误提交：单行 input / select 上按 Enter 不触发任何提交动作（textarea 保留换行）。
    grid.addEventListener('keydown', onFormGridKeydown)
    var errorBox = store.error
      ? h('div', { class: 'notice error' }, store.error)
      : null
    var submit = h('button', { class: 'btn primary' }, options.submitText || t('common.save'))
    var cancel = h('button', { class: 'btn', onclick: popDetail }, t('common.cancel'))
    submit.addEventListener('click', function () {
      var read = readFormValues(options.fields, getters)
      if (read.missing) {
        store.error = t('modal.required')
        render()
        return
      }
      submit.disabled = true
      cancel.disabled = true
      Promise.resolve(options.onSubmit(read.values)).then(function () {
        // onSubmit 可能已经替换 / 退出了当前页（例如生成后直接进文章页），此时不再出栈。
        if (S.detail === store) popDetail()
      }).catch(function (error) {
        if (S.detail !== store) return
        store.error = error && error.message ? error.message : String(error)
        render()
      })
    })
    return h('div', { class: 'panel' },
      options.notice ? h('div', { class: 'notice' }, options.notice) : null,
      errorBox,
      grid,
      h('div', { class: 'toolbar', style: 'margin-top:16px;justify-content:flex-end' }, cancel, submit)
    )
  }

  /** Enter 防误提交：单行 input / select 上按 Enter 不触发提交（textarea 保留换行）。 */
  function onFormGridKeydown (event) {
    if (event.key !== 'Enter') return
    var tag = event.target && event.target.tagName ? String(event.target.tagName).toLowerCase() : ''
    if (tag === 'input' || tag === 'select') event.preventDefault()
  }

  function openForm (options) {
    // 每次打开都是新的 detail 与新表单实例：字段回写只发生在本次 options.fields 上，不污染其他表单。
    FORM_SEQ += 1
    var detail = { kind: 'form', options: options, error: '', formId: FORM_SEQ }
    pushDetail(detail)
  }

  function confirmDialog (title, message, options) {
    var opts = options || {}
    return new Promise(function (resolve) {
      var root = document.getElementById('modal-root')
      clear(root)
      var settled = false
      var previous = document.activeElement
      var done = function (value) {
        if (settled) return
        settled = true
        document.removeEventListener('keydown', onKeydown)
        clear(root)
        if (previous && previous !== document.body && typeof previous.focus === 'function') {
          try { previous.focus() } catch (error) { /* 旧节点已不在文档中时忽略 */ }
        }
        resolve(value)
      }
      // Esc 等价于取消；只在弹窗存在期间监听。
      var onKeydown = function (event) {
        if (event.key === 'Escape' || event.key === 'Esc') {
          event.preventDefault()
          done(false)
        }
      }
      var danger = opts.danger !== undefined
        ? opts.danger !== false
        : /删除|清除|移除|Delete|Clear|Remove/i.test(String(title || ''))
      var cancel = h('button', { class: 'btn' }, opts.cancelLabel || t('common.cancel'))
      var ok = h('button', { class: 'btn ' + (danger ? 'danger' : 'primary') }, opts.confirmLabel || (danger ? t('common.delete') : t('common.confirm')))
      var backdrop = h('div', { class: 'modal-backdrop' },
        h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', style: 'max-width:520px' },
          h('h3', null, title),
          h('div', { class: 'confirm-body' }, message),
          h('div', { class: 'modal-actions' }, cancel, ok)
        )
      )
      backdrop.addEventListener('click', function (event) { if (event.target === backdrop) done(false) })
      cancel.addEventListener('click', function () { done(false) })
      ok.addEventListener('click', function () { done(true) })
      document.addEventListener('keydown', onKeydown)
      root.appendChild(backdrop)
      ok.focus()
    })
  }

  /**
   * 通用弹层：清空 #modal-root 后渲染 .modal-backdrop > .modal（role="dialog"、aria-modal="true"、
   * tabindex="-1"），支持点击遮罩关闭 / Esc 关闭，关闭时移除 keydown 监听并把焦点还给打开前的元素。
   * options: { content: DOM 节点, width: CSS 宽度字符串（可选）, style: 追加到 .modal 的样式（可选）, onClose: function（可选） }
   * 返回 { close: function }。
   */
  function openModal (options) {
    var opts = options || {}
    var root = document.getElementById('modal-root')
    if (!root) return { close: function () {} }
    // 同一时间只保留一个通用弹层：再次打开时先关闭上一个，避免旧的 keydown 监听泄漏。
    if (activeModalClose) {
      var previousClose = activeModalClose
      activeModalClose = null
      previousClose()
    }
    clear(root)
    var previous = document.activeElement
    var closed = false
    var style = [opts.width ? 'width:' + opts.width : '', opts.style || ''].filter(Boolean).join(';')
    var modal = h('div', {
      class: 'modal',
      role: 'dialog',
      'aria-modal': 'true',
      tabindex: '-1',
      style: style || undefined
    }, opts.content)
    var backdrop = h('div', { class: 'modal-backdrop' }, modal)
    var close = function () {
      if (closed) return
      closed = true
      if (activeModalClose === close) activeModalClose = null
      document.removeEventListener('keydown', onKeydown)
      clear(root)
      if (previous && previous !== document.body && typeof previous.focus === 'function') {
        try { previous.focus() } catch (error) { /* 旧节点已不在文档中时忽略 */ }
      }
      if (typeof opts.onClose === 'function') opts.onClose()
    }
    // Esc 等价于关闭；只在弹层存在期间监听。
    var onKeydown = function (event) {
      if (event.key === 'Escape' || event.key === 'Esc') {
        event.preventDefault()
        close()
      }
    }
    backdrop.addEventListener('click', function (event) {
      if (event.target === backdrop) close()
    })
    document.addEventListener('keydown', onKeydown)
    root.appendChild(backdrop)
    if (typeof modal.focus === 'function') {
      try { modal.focus() } catch (error) { /* jsdom 或已移除节点时忽略 */ }
    }
    activeModalClose = close
    return { close: close }
  }
  var activeModalClose = null

  /**
   * 统一的破坏性操作确认：内部走 confirmDialog 的危险样式；用户确认后才执行 onConfirm，
   * 并把结果原样透传。取消时不调用 onConfirm，Promise resolve(false)。
   * onConfirm 返回（或抛出）带 unconfirmed 标记的值时视为「待再次确认」，不抛错、原样返回，
   * 由调用方决定是否继续提示。
   */
  function confirmDanger (options) {
    var opts = options || {}
    return confirmDialog(opts.title || t('common.confirm'), opts.message || '', {
      danger: true,
      confirmLabel: opts.confirmLabel
    }).then(function (confirmed) {
      if (!confirmed) return false
      if (typeof opts.onConfirm !== 'function') return true
      return Promise.resolve().then(function () { return opts.onConfirm() }).then(function (result) {
        return result
      }, function (error) {
        if (error && error.unconfirmed) return error
        throw error
      })
    })
  }

  function skillCategoryLabel (key) {
    var categories = (S.skillsData && S.skillsData.categories) || []
    var hit = categories.find(function (item) { return item.key === key })
    return hit ? hit.label : key
  }

  // 技能库不再有独立的详情页与页签：技能卡平铺在营销工具主页，点开即进入运行页。

  // 渠道连接已迁入「新媒体矩阵运营 → 渠道连接」（panel/hub-views-accounts.js 的 'capabilities' 视图）。

  /** 技能卡点开即进入它的运行页（一层页面，不是弹层）。 */
  function openSkillRun (skill) {
    pushDetail({ kind: 'skill', skill: skill })
  }

  function skillRunPage (detail) {
    var skill = detail.skill
    var fields = (skill.inputs || []).map(function (field) {
      var type = field.type === 'TEXTAREA'
        ? 'textarea'
        : field.type === 'NUMBER'
          ? 'number'
          : field.type === 'SELECT'
            ? 'select'
            : 'text'
      return {
        name: field.key,
        label: field.label + (field.required ? ' *' : ''),
        type: type,
        required: Boolean(field.required),
        placeholder: field.placeholder || '',
        options: (field.options || []).map(function (option) { return { value: option, label: option } }),
        full: field.type === 'TEXTAREA'
      }
    })
    // 表单页的错误写回技能页本身，重渲染后仍能显示；提交成功的跳转由 onSubmit 决定。
    return formPage({
      title: skill.name,
      submitText: t('skills.run'),
      notice: t('skills.runningHint'),
      fields: fields.concat([modelField()]),
      onSubmit: async function (values) {
        var model = pickedModel(values)
        var inputs = Object.assign({}, values)
        delete inputs.model
        var result = await api('skill/run', { skillKey: skill.key, inputs: inputs, model: model })
        await loadSkills()
        toast(t('common.saved'), 'ok')
        // 运行结果直接打开结果页；返回时回到主页的技能卡。
        if (result && result.artifact) replaceDetail({ kind: 'artifact', artifact: result.artifact })
        else popDetail()
      }
    }, detail)
  }

  /** 技能结果：内容资产正文 + 复制 + 配图生成，整页展示。 */
  function artifactPage (detail) {
    var artifact = detail.artifact
    var copy = h('button', {
      class: 'btn',
      onclick: async function () {
        try {
          await navigator.clipboard.writeText(artifact.body || '')
          toast(t('skills.copied'), 'ok')
        } catch (error) { toast(t('report.copyFailed'), 'error') }
      }
    }, t('skills.copy'))
    var imageBox = h('div', { style: 'margin-top:10px' })
    var imageBtn = h('button', {
      class: 'btn',
      onclick: function () {
        imageBox.replaceChildren(h('div', { class: 'field' },
          h('label', null, t('skills.imagePrompt')),
          h('textarea', { rows: 3, placeholder: t('skills.imagePromptHint'), id: 'mkt-image-prompt' }, (artifact.title || '') + '：' + String(artifact.body || '').slice(0, 600)),
          h('div', { class: 'hint' }, t('skills.imageMaterialHint')),
          h('div', { class: 'toolbar', style: 'margin-top:8px' },
            h('button', { class: 'btn primary', onclick: function () { void runArtifactImage(artifact, imageBox) } }, t('skills.imageGenerate'))
          )
        ))
      }
    }, t('skills.imageAction'))
    return h('div', { class: 'panel' },
      h('div', { class: 'muted', style: 'margin-bottom:8px' }, (artifact.kind || '') + ' · ' + (artifact.createdAt || '')),
      h('div', { class: 'excerpt', style: 'white-space:pre-wrap' }, artifact.body || ''),
      imageBox,
      h('div', { class: 'toolbar', style: 'margin-top:16px' }, imageBtn, copy)
    )
  }

  async function runArtifactImage (artifact, box) {
    var input = document.getElementById('mkt-image-prompt')
    var prompt = input ? input.value.trim() : ''
    if (!prompt) { toast(t('skills.imagePrompt'), 'error'); return }
    var material = window.prompt ? window.prompt(t('skills.imageMaterialInput'), '') : ''
    var images = String(material || '').split(/\n+/).map(function (item) { return item.trim() }).filter(Boolean)
    box.appendChild(h('div', { class: 'notice' }, t('skills.runningHint')))
    try {
      var result = await api('image/generate', { prompt: prompt, images: images })
      var list = (result && result.images) || []
      box.replaceChildren(h('div', { class: 'notice' },
        (result && result.mode === 'edit' ? t('skills.imageEdited') : t('skills.imageGenerated')) + ' · ' + ((result && result.model) || ''),
        list.length ? h('div', { style: 'margin-top:6px;word-break:break-all' }, list.map(function (image) { return image.url || image.path }).join('\n')) : null
      ))
      toast(t('common.saved'), 'ok')
    } catch (error) {
      box.replaceChildren(h('div', { class: 'notice error' }, error && error.message ? error.message : String(error)))
    }
  }

  function openCustomSkillForm (skill) {
    var data = S.skillsData
    var categories = (data.categories || []).map(function (item) { return { value: item.key, label: item.label } })
    openForm({
      title: skill ? t('common.edit') : t('skills.customTitle'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('skills.customName'), value: skill ? skill.name : '', required: true },
        { name: 'category', label: t('skills.customCategory'), type: 'select', value: skill ? skill.category : 'CONTENT', options: categories },
        { name: 'description', label: t('skills.customDesc'), value: skill ? skill.description : '' },
        { name: 'channel', label: t('skills.customChannel'), value: skill ? skill.channel : '' },
        { name: 'outputFormat', label: t('skills.customFormat'), type: 'select', value: skill ? skill.outputFormat : 'MARKDOWN', options: [{ value: 'MARKDOWN', label: 'MARKDOWN' }, { value: 'BRIEF', label: 'BRIEF' }, { value: 'TEXT', label: 'TEXT' }] },
        { name: 'promptTemplate', label: t('skills.customPrompt'), type: 'textarea', value: skill ? skill.promptTemplate : '', required: true, full: true },
        { name: 'inputs', label: t('skills.customInputs'), type: 'textarea', value: skill ? JSON.stringify(skill.inputs || [], null, 2) : '[]', hint: t('skills.customInputsHint'), full: true }
      ],
      onSubmit: async function (values) {
        var inputs
        try {
          inputs = JSON.parse(values.inputs || '[]')
        } catch (error) {
          throw new Error(t('skills.customInvalidJson'))
        }
        if (!Array.isArray(inputs)) throw new Error(t('skills.customInvalidJson'))
        await api('skill/save', {
          id: skill && skill.id > 0 ? skill.id : 0,
          name: values.name,
          category: values.category,
          description: values.description,
          channel: values.channel,
          outputFormat: values.outputFormat,
          promptTemplate: values.promptTemplate,
          inputs: inputs
        })
        await loadSkills()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteCustomSkill (skill) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('skills.deleteConfirm', { name: skill.name })))) return
    try {
      await api('skill/delete', { id: skill.id })
      await loadSkills()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  // ---------- 企微 SCRM（字段对齐平台 packages/contracts/src/wecom-scrm.ts） ----------

  function scrmShell () {
    if (!S.scrmData) {
      if (!S.busy) {
        S.busy = true
        void loadScrm().then(function () { S.busy = false; render() })
      }
      return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = S.scrmData
    var tabs = [
      ['contacts', t('scrm.contacts')],
      ['codes', t('scrm.codes')],
      ['mass', t('scrm.mass')],
      ['sops', t('scrm.sops')],
      ['compliance', t('scrm.compliance')],
      ['materials', t('scrm.materials')]
    ]
    return h('main', { class: 'page' },
      data.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      h('section', { class: 'hero' },
        h('h2', { text: t('scrm.title') }),
        h('p', { text: t('scrm.hint') })
      ),
      h('div', { class: 'stat-grid' },
        stat(t('scrm.contactCount'), (data.stats && data.stats.contacts) || 0),
        stat(t('scrm.todayAdded'), (data.stats && data.stats.todayAdded) || 0),
        stat(t('scrm.lost'), (data.stats && data.stats.lost) || 0),
        stat(t('scrm.activeStaff'), (data.stats && data.stats.activeStaff) || 0)
      ),
      h('div', { class: 'tabs' }, tabs.map(function (item) {
        return h('button', {
          class: 'tab' + (S.scrmView === item[0] ? ' active' : ''),
          onclick: function () { S.scrmView = item[0]; render() }
        }, item[1])
      })),
      S.scrmView === 'codes'
        ? scrmCodesView(data)
        : S.scrmView === 'mass'
          ? scrmMassView(data)
          : S.scrmView === 'sops'
            ? scrmSopsView(data)
            : S.scrmView === 'compliance'
              ? scrmComplianceView(data)
              : S.scrmView === 'materials'
                ? scrmMaterialsView(data)
                : scrmContactsView(data)
    )
  }

  function scrmContactsView (data) {
    var rows = data.contacts || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openScrmContactForm(data, null) } }, '＋ ' + t('scrm.addContact')),
        h('button', { class: 'btn', onclick: function () { openScrmTagForm(null) } }, '＋ ' + t('scrm.addTag'))
      ),
      (data.tags || []).length ? h('div', { class: 'tags', style: 'margin:8px 0' }, data.tags.map(function (tag) { return h('span', { class: 'pill', key: tag.id }, tag.name) })) : null,
      rows.length ? table([
        { title: t('scrm.name'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.name), h('div', { class: 'muted' }, row.externalUserId)) } },
        { title: t('scrm.status'), render: function (row) { return badge(row.status === 'ACTIVE' ? t('scrm.active') : t('scrm.lostBadge'), row.status === 'ACTIVE' ? 'green' : 'gray') } },
        { title: t('scrm.tags'), render: function (row) { return (row.tags || []).map(function (tag) { return tag.name }).join(' / ') || '—' } },
        { title: t('scrm.region'), key: 'region' },
        { title: t('scrm.addedAt'), render: function (row) { return row.addedAt ? new Date(row.addedAt).toLocaleString() : '—' } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { openScrmContactForm(data, row) } }, t('common.edit')),
            h('button', { class: 'btn small danger', onclick: function () { void deleteScrmContact(row) } }, t('common.delete')))
        } }
      ], rows) : h('div', { class: 'notice' }, t('scrm.noContacts'))
    )
  }

  function openScrmContactForm (data, row) {
    var tagOptions = (data.tags || []).map(function (tag) { return { value: tag.id, label: tag.name } })
    openForm({
      title: row ? t('common.edit') : t('scrm.addContact'),
      submitText: t('common.save'),
      fields: [
        { name: 'externalUserId', label: t('scrm.externalId') + ' *', value: row ? row.externalUserId : '', required: true },
        { name: 'name', label: t('scrm.name'), value: row ? row.name : '' },
        { name: 'region', label: t('scrm.region'), value: row ? row.region : '' },
        { name: 'remark', label: t('scrm.remark'), value: row ? row.remark : '' },
        { name: 'status', label: t('scrm.status'), type: 'select', value: row ? row.status : 'ACTIVE', options: (data.meta.contactStatuses || []) },
        { name: 'tagIds', label: t('scrm.tags'), type: 'multiselect', value: row ? (row.tags || []).map(function (tag) { return tag.id }) : [], options: tagOptions }
      ],
      onSubmit: async function (values) {
        if (row) await api('scrm/contact/update', { id: row.id, status: values.status, remark: values.remark, tagIds: values.tagIds })
        else await api('scrm/contact', values)
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openScrmTagForm (row) {
    openForm({
      title: row ? t('common.edit') : t('scrm.addTag'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('scrm.tagName') + ' *', value: row ? row.name : '', required: true },
        { name: 'groupName', label: t('scrm.tagGroup'), value: row ? row.groupName : '' }
      ],
      onSubmit: async function (values) {
        await api('scrm/tag', Object.assign({ id: row ? row.id : 0 }, values))
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteScrmContact (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('scrm.deleteContactConfirm', { name: row.name })))) return
    try { await api('scrm/contact/delete', { id: row.id }); await loadScrm(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function scrmCodesView (data) {
    var rows = data.codes || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openScrmCodeForm(data, null) } }, '＋ ' + t('scrm.newCode')),
        h('button', { class: 'btn', onclick: function () { openScrmWelcomeForm(null) } }, '＋ ' + t('scrm.newWelcome'))
      ),
      h('h3', { class: 'section-title' }, t('scrm.codes')),
      rows.length ? table([
        { title: t('scrm.codeName'), key: 'name', class: 'cell-strong' },
        { title: t('scrm.staffStrategy'), render: function (row) { return row.staffStrategy } },
        { title: t('scrm.dailyLimit'), key: 'dailyLimit' },
        { title: t('scrm.scannedAdded'), render: function (row) { return row.scanned + ' / ' + row.added } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { openScrmCodeForm(data, row) } }, t('common.edit')),
            h('button', { class: 'btn small danger', onclick: function () { void deleteScrmCode(row) } }, t('common.delete')))
        } }
      ], rows) : h('div', { class: 'notice' }, t('scrm.noCodes')),
      h('h3', { class: 'section-title' }, t('scrm.welcomes')),
      (data.welcomes || []).length ? table([
        { title: t('scrm.welcomeName'), key: 'name', class: 'cell-strong' },
        { title: t('scrm.scope'), key: 'scope' },
        { title: t('scrm.text'), key: 'text', class: 'cell-wrap' }
      ], data.welcomes) : h('div', { class: 'notice' }, t('scrm.noWelcomes'))
    )
  }

  function openScrmCodeForm (data, row) {
    var tagOptions = (data.tags || []).map(function (tag) { return { value: tag.id, label: tag.name } })
    openForm({
      title: row ? t('common.edit') : t('scrm.newCode'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('scrm.codeName') + ' *', value: row ? row.name : '', required: true },
        { name: 'groupName', label: t('scrm.groupName'), value: row ? row.groupName : '' },
        { name: 'staffStrategy', label: t('scrm.staffStrategy'), type: 'select', value: row ? row.staffStrategy : 'ROUND_ROBIN', options: (data.meta.staffStrategies || []) },
        { name: 'dailyLimit', label: t('scrm.dailyLimit'), type: 'number', value: row ? row.dailyLimit : 0, min: 0 },
        { name: 'tagIds', label: t('scrm.tags'), type: 'multiselect', value: row ? row.tagIds : [], options: tagOptions }
      ],
      onSubmit: async function (values) {
        await api('scrm/code', Object.assign({ id: row ? row.id : 0 }, values))
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openScrmWelcomeForm (row) {
    openForm({
      title: row ? t('common.edit') : t('scrm.newWelcome'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('scrm.welcomeName') + ' *', value: row ? row.name : '', required: true },
        { name: 'scope', label: t('scrm.scope'), type: 'select', value: row ? row.scope : 'ALL', options: [{ value: 'ALL', label: t('scrm.scope.all') }, { value: 'STAFF', label: t('scrm.scope.staff') }, { value: 'CHAT', label: t('scrm.scope.chat') }] },
        { name: 'text', label: t('scrm.text'), type: 'textarea', value: row ? row.text : '', full: true }
      ],
      onSubmit: async function (values) {
        await api('scrm/welcome', Object.assign({ id: row ? row.id : 0 }, values))
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteScrmCode (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('scrm.deleteCodeConfirm', { name: row.name })))) return
    try { await api('scrm/code/delete', { id: row.id }); await loadScrm(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function scrmMassView (data) {
    var rows = data.mass || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openScrmMassForm(data, null) } }, '＋ ' + t('scrm.newMass')),
        h('span', { class: 'muted' }, t('scrm.massConfirmHint'))
      ),
      rows.length ? table([
        { title: t('scrm.massName'), key: 'name', class: 'cell-strong' },
        { title: t('scrm.type'), render: function (row) { return scrmLabel(data.meta.massTypes, row.type) } },
        { title: t('scrm.status'), render: function (row) { return badge(scrmLabel(data.meta.massStatuses, row.status), row.status === 'DONE' ? 'green' : row.status === 'REJECTED' || row.status === 'FAILED' ? 'red' : 'sky') } },
        { title: t('scrm.targets'), key: 'total' },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            row.status === 'PENDING_REVIEW' ? h('button', { class: 'btn small', onclick: function () { void reviewScrmMass(row, 'approve') } }, t('scrm.approve')) : null,
            row.status === 'PENDING_REVIEW' ? h('button', { class: 'btn small danger', onclick: function () { void reviewScrmMass(row, 'reject') } }, t('scrm.reject')) : null,
            h('button', { class: 'btn small', onclick: function () { openScrmMassForm(data, row) } }, t('common.edit')))
        } }
      ], rows) : h('div', { class: 'notice' }, t('scrm.noMass'))
    )
  }

  function scrmLabel (list, value) {
    var item = (list || []).find(function (row) { return row.value === value })
    return item ? item.label : value
  }

  function openScrmMassForm (data, row) {
    openForm({
      title: row ? t('common.edit') : t('scrm.newMass'),
      submitText: t('common.save'),
      notice: t('scrm.massConfirmHint'),
      fields: [
        { name: 'name', label: t('scrm.massName') + ' *', value: row ? row.name : '', required: true },
        { name: 'type', label: t('scrm.type'), type: 'select', value: row ? row.type : 'CONTACT', options: (data.meta.massTypes || []) },
        { name: 'text', label: t('scrm.text'), type: 'textarea', value: row ? row.content.text : '', full: true },
        { name: 'linkUrl', label: t('scrm.linkUrl'), value: row ? row.content.linkUrl : '' },
        { name: 'linkTitle', label: t('scrm.linkTitle'), value: row ? row.content.linkTitle : '' }
      ],
      onSubmit: async function (values) {
        await api('scrm/mass', {
          id: row ? row.id : 0,
          name: values.name,
          type: values.type,
          content: { text: values.text, linkUrl: values.linkUrl, linkTitle: values.linkTitle }
        })
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function reviewScrmMass (row, decision) {
    try { await api('scrm/mass/review', { id: row.id, decision: decision }); await loadScrm(); toast(t('common.saved'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function scrmSopsView (data) {
    var rows = data.sops || []
    return h('div', null,
      h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: function () { openScrmSopForm(data, null) } }, '＋ ' + t('scrm.newSop'))),
      rows.length ? table([
        { title: t('scrm.sopName'), key: 'name', class: 'cell-strong' },
        { title: t('scrm.trigger'), render: function (row) { return scrmLabel(data.meta.sopTriggers, row.trigger) } },
        { title: t('scrm.actions'), render: function (row) { return (row.actions || []).map(function (action) { return scrmLabel(data.meta.sopActions, action.kind) }).join(' → ') } },
        { title: t('scrm.version'), key: 'version' },
        { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openScrmSopForm(data, row) } }, t('common.edit')) } }
      ], rows) : h('div', { class: 'notice' }, t('scrm.noSops'))
    )
  }

  function openScrmSopForm (data, row) {
    openForm({
      title: row ? t('common.edit') : t('scrm.newSop'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('scrm.sopName') + ' *', value: row ? row.name : '', required: true },
        { name: 'trigger', label: t('scrm.trigger'), type: 'select', value: row ? row.trigger : 'JOIN', options: (data.meta.sopTriggers || []) },
        { name: 'actions', label: t('scrm.actionKinds'), type: 'multiselect', value: row ? row.actions.map(function (action) { return action.kind }) : [], options: (data.meta.sopActions || []) },
        { name: 'enabled', label: t('scrm.enabled'), type: 'checkbox', value: row ? row.enabled : true }
      ],
      onSubmit: async function (values) {
        await api('scrm/sop', {
          id: row ? row.id : 0,
          name: values.name,
          trigger: values.trigger,
          actions: (values.actions || []).map(function (kind) { return { kind: kind, config: {} } }),
          enabled: Boolean(values.enabled)
        })
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function scrmComplianceView (data) {
    var words = data.sensitiveWords || []
    var check = S.scrmCheckResult
    return h('div', null,
      h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', { class: 'section-title', style: 'margin:0' }, t('scrm.sensitiveWords')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', onclick: function () { openScrmSensitiveForm(null) } }, '＋ ' + t('scrm.addWord'))
        ),
        words.length ? table([
          { title: t('scrm.word'), key: 'word', class: 'cell-strong' },
          { title: t('scrm.group'), key: 'group' },
          { title: t('scrm.action'), render: function (row) { return scrmLabel(data.meta.sensitiveActions, row.action) } },
          { title: t('scrm.direction'), render: function (row) { return scrmLabel(data.meta.sensitiveDirections, row.direction) } },
          { title: t('scrm.enabled'), render: function (row) { return row.enabled ? badge(t('scrm.yes'), 'green') : badge(t('scrm.no'), 'gray') } },
          { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openScrmSensitiveForm(row) } }, t('common.edit')) } }
        ], words) : h('div', { class: 'notice' }, t('scrm.noWords'))
      ),
      h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h3', { class: 'section-title' }, t('scrm.checkText')),
        h('div', { field: 'text' }, h('textarea', { id: 'scrm-check-text', rows: 3, style: 'width:100%' })),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', onclick: async function () {
            var node = document.getElementById('scrm-check-text')
            try { S.scrmCheckResult = await api('scrm/check', { text: node ? node.value : '' }); render() } catch (error) { reportError(t('common.error'), error) }
          } }, t('scrm.runCheck'))
        ),
        check ? h('div', null,
          h('div', null, check.blocked ? badge(t('scrm.blocked'), 'red') : badge(t('scrm.passed'), 'green')),
          h('div', { class: 'excerpt', style: 'margin-top:6px;white-space:pre-wrap' }, check.replaced),
          (check.hits || []).length ? h('div', { class: 'tags' }, check.hits.map(function (hit, index) { return h('span', { class: 'pill', key: index }, hit.word + ' · ' + hit.action) })) : null
        ) : null
      )
    )
  }

  function openScrmSensitiveForm (row) {
    var data = S.scrmData
    openForm({
      title: row ? t('common.edit') : t('scrm.addWord'),
      submitText: t('common.save'),
      fields: [
        { name: 'word', label: t('scrm.word') + ' *', value: row ? row.word : '', required: true },
        { name: 'group', label: t('scrm.group'), value: row ? row.group : '' },
        { name: 'action', label: t('scrm.action'), type: 'select', value: row ? row.action : 'BLOCK', options: (data.meta.sensitiveActions || []) },
        { name: 'direction', label: t('scrm.direction'), type: 'select', value: row ? row.direction : 'OUTBOUND', options: (data.meta.sensitiveDirections || []) },
        { name: 'replacement', label: t('scrm.replacement'), value: row ? row.replacement : '' }
      ],
      onSubmit: async function (values) {
        await api('scrm/sensitive', Object.assign({ id: row ? row.id : 0 }, values))
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function scrmMaterialsView (data) {
    var rows = data.materials || []
    return h('div', null,
      h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: function () { openScrmMaterialForm(null) } }, '＋ ' + t('scrm.newMaterial'))),
      rows.length ? table([
        { title: t('scrm.materialTitle'), key: 'title', class: 'cell-strong' },
        { title: t('scrm.type'), render: function (row) { return scrmLabel(data.meta.materialTypes, row.type) } },
        { title: t('scrm.text'), key: 'content', class: 'cell-wrap' },
        { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openScrmMaterialForm(row) } }, t('common.edit')) } }
      ], rows) : h('div', { class: 'notice' }, t('scrm.noMaterials'))
    )
  }

  function openScrmMaterialForm (row) {
    openForm({
      title: row ? t('common.edit') : t('scrm.newMaterial'),
      submitText: t('common.save'),
      fields: [
        { name: 'title', label: t('scrm.materialTitle') + ' *', value: row ? row.title : '', required: true },
        { name: 'type', label: t('scrm.type'), type: 'select', value: row ? row.type : 'TEXT', options: (S.scrmData.meta.materialTypes || []) },
        { name: 'content', label: t('scrm.text'), type: 'textarea', value: row ? row.content : '', full: true },
        { name: 'link', label: t('scrm.linkUrl'), value: row ? row.link : '' }
      ],
      onSubmit: async function (values) {
        await api('scrm/material', Object.assign({ id: row ? row.id : 0 }, values))
        await loadScrm()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  // ---------- AI 获客（字段对齐平台 packages/contracts/src/acquisition.ts） ----------

  function acqShell () {
    if (!S.acqData) {
      if (!S.busy) {
        S.busy = true
        void loadAcq().then(function () { S.busy = false; render() })
      }
      return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = S.acqData
    var tabs = [
      ['leads', t('acq.leads')],
      ['intel', t('hub.leads.title')],
      ['outreach', t('acq.outreach')],
      ['profiles', t('acq.profiles')],
      ['playbooks', t('acq.playbooks')],
      ['followups', t('acq.followups')],
      ['insights', t('acq.insights')]
    ]
    return h('main', { class: 'page' },
      data.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      h('section', { class: 'hero' },
        h('h2', { text: t('acq.title') }),
        h('p', { text: t('acq.hint') })
      ),
      h('div', { class: 'tabs' }, tabs.map(function (item) {
        return h('button', {
          class: 'tab' + (S.acqView === item[0] ? ' active' : ''),
          onclick: function () { S.acqView = item[0]; render() }
        }, item[1])
      })),
      S.acqView === 'outreach'
        ? acqOutreachView(data)
        : S.acqView === 'intel'
          ? (window.__AWBHUB__ && window.__AWBHUB__.renderAcqIntel
            ? window.__AWBHUB__.renderAcqIntel(window.__AWBHUB__.core)
            : h('div', { class: 'notice' }, t('common.loading')))
          : S.acqView === 'profiles'
            ? acqProfilesView(data)
            : S.acqView === 'playbooks'
              ? acqPlaybooksView(data)
              : S.acqView === 'followups'
                ? acqFollowUpsView(data)
                : S.acqView === 'insights'
                  ? acqInsightsView(data)
                  : acqLeadsView(data)
    )
  }

  function acqLeadsView (data) {
    var leads = data.leads || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openAcqImportForm() } }, '＋ ' + t('acq.importLeads'))
      ),
      acqTaskList(),
      leads.length ? table([
        { title: t('acq.nickname'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.nickname), h('div', { class: 'muted' }, row.platform || row.profileUrl || '—')) } },
        { title: t('acq.score'), render: function (row) { return h('strong', null, String(row.intentScore || 0) + ' ') } },
        { title: t('acq.level'), render: function (row) { return growthLevelBadge(row.intentLevel) } },
        { title: t('acq.status'), render: function (row) { return badge(acqStatusLabel(data, row.status), row.status === 'CONVERTED' ? 'green' : row.status === 'IGNORED' ? 'gray' : 'sky') } },
        { title: t('acq.evidence'), render: function (row) { return row.evidenceCount || 0 } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small primary', onclick: function () { void openAcqLeadDetail(row.id) } }, t('acq.detail')),
            h('button', { class: 'btn small', onclick: function () { void scoreAcqLead(row.id) } }, t('acq.aiScore')))
        } }
      ], leads) : h('div', { class: 'notice' }, t('acq.noLeads'))
    )
  }

  /** 顶部平台芯片只在「指挥概览」显示：其它页面用各自页内的平台筛选，不在顶部重复一排按钮。 */
  var HUB_PLATFORM_SCOPED = { overview: true }

  function hubNavExists (hub, key) {
    if (!hub || !hub.navItems) return false
    return hub.navItems().some(function (item) { return item.key === key })
  }

  function hubPlatformExists (hub, key) {
    if (key === 'all') return true
    return Boolean(hub && hub.platform && hub.platform(key))
  }

  /** 当前导航项在导航树中的位置：分组名、子分组名、条目本身。 */
  function hubNavLocation (hub, key) {
    if (hub && hub.locate) return hub.locate(key)
    if (hub && hub.navItems) {
      var item = hub.navItems().filter(function (row) { return row.key === key })[0] || null
      return item ? { group: null, subheader: '', item: item } : null
    }
    return null
  }

  /**
   * 新媒体矩阵的子状态。首次进入时从本机记忆恢复（当前视图与平台芯片），
   * 值不在当前导航/平台目录中时回落到默认（overview / 全平台）。
   */
  function hubState () {
    var hub = window.__AWBHUB__
    if (!S.hub) S.hub = { nav: 'overview', platform: 'all', balcony: false }
    // 只在本次会话首次需要矩阵状态时恢复；之后以内存中的当前值为准（视图内跳转直接改 S.hub）。
    if (!S.hub.restored) {
      S.hub.restored = true
      var nav = readStored(HUB_NAV_KEY)
      var platform = readStored(HUB_PLATFORM_KEY)
      if (nav && !hubNavExists(hub, nav)) writeStored(HUB_NAV_KEY, '')
      if (platform && !hubPlatformExists(hub, platform)) writeStored(HUB_PLATFORM_KEY, '')
      S.hub.nav = hubNavExists(hub, nav) ? nav : 'overview'
      S.hub.platform = hubPlatformExists(hub, platform) ? platform : 'all'
    }
    return S.hub
  }

  /** 切换矩阵导航视图，并写入本机记忆。 */
  function setHubNav (key) {
    hubState()
    S.hub.nav = key
    writeStored(HUB_NAV_KEY, key)
    render()
  }

  /** 切换平台芯片筛选，并写入本机记忆。 */
  function setHubPlatform (key) {
    hubState()
    S.hub.platform = key
    writeStored(HUB_PLATFORM_KEY, key)
    render()
  }

  /** 记住 AI 模型选择：内存状态 + 本机记忆（key 为 marketing.aiModel）。 */
  function rememberAiModel (value) {
    S.aiModel = value
    writeStored(AI_MODEL_KEY, value)
    return S.aiModel
  }

  /**
   * 新媒体矩阵运营（CreatorHub 复刻）：左侧导航 + 平台芯片（仅指挥概览）+ 视图区。
   * 视图由 hub-*.js 模块通过 window.__AWBHUB__.register(key, render) 提供；
   * 导航与平台目录来自 panel/hub-core.js。未注册的视图显示占位说明。
   */
  function creatorHubShell () {
    var hub = window.__AWBHUB__
    if (!hub) return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('hub.loading')))
    var hubSt = hubState()
    // 记住的视图若已从导航中移除，回落到默认并清掉过期记忆。
    if (!hubNavExists(hub, hubSt.nav)) { hubSt.nav = 'overview'; writeStored(HUB_NAV_KEY, '') }
    if (!hubPlatformExists(hub, hubSt.platform)) { hubSt.platform = 'all'; writeStored(HUB_PLATFORM_KEY, '') }
    var scoped = Boolean(HUB_PLATFORM_SCOPED[hubSt.nav])
    var activePlatform = scoped ? hubSt.platform : ''
    var platform = scoped ? hub.platform(activePlatform) : null
    var currentNav = hubNavLocation(hub, hubSt.nav)
    var visibleGroups = hub.NAV_GROUPS.map(function (group) {
      var items = group.items.filter(function (item) {
        return S.hub.balcony ? true : true
      })
      return { group: group, items: items }
    })
    var switchPlatform = function (key) {
      setHubPlatform(key)
    }
    var chips = [{ key: 'all', label: t('hub.allPlatforms') }].concat(hub.PLATFORMS.map(function (item) { return { key: item.key, label: item.label } }))
    // 导航条目的显示文案：有 labelKey 时按当前语言翻译，否则回退到中文 label。
    var labelOf = function (entry) {
      if (!entry) return ''
      return entry.labelKey ? t(entry.labelKey) : (entry.label || '')
    }
    // 面包屑：分组名 › 视图名 › 平台名（平台只在支持平台筛选的视图显示）。
    var breadcrumbParts = []
    if (currentNav && currentNav.group && (currentNav.group.labelKey || currentNav.group.label)) breadcrumbParts.push(labelOf(currentNav.group))
    if (currentNav && currentNav.item) breadcrumbParts.push(labelOf(currentNav.item))
    if (platform) breadcrumbParts.push(platform.label)
    var breadcrumbText = breadcrumbParts.length ? breadcrumbParts.join(' › ') : t('hub.allMatrix')
    var modelOptions = aiModelOptions()
    // AI 模型条：面板有模型时给下拉，否则只给「未配置模型」提示；只占一行，不抢主内容。
    var aiModelBar = h('div', { class: 'hub-ai-model ai-model', style: 'margin:0 0 8px' },
      h('span', null, t('ai.model')),
      modelOptions.length
        ? singleSelect(modelOptions, S.aiModel, function (value) { rememberAiModel(value); render() })
        : h('span', { class: 'muted' }, t('ai.modelMissing'))
    )
    return h('main', { class: 'page hub-page' },
      h('div', { class: 'hub-shell', style: 'display:flex;gap:20px;align-items:flex-start' },
        // 左侧导航
        h('aside', { class: 'hub-nav', 'aria-label': t('hub.allMatrix'), style: 'min-width:210px;max-width:210px;flex:0 0 210px;position:sticky;top:16px' },
          visibleGroups.map(function (entry) {
            return h('div', { style: 'margin-bottom:14px' },
              entry.group.label ? h('div', { class: 'muted', style: 'padding:4px 8px;font-size:12px;letter-spacing:.02em' }, labelOf(entry.group)) : null,
              entry.items.map(function (item) {
                if (item.type === 'subheader') {
                  return h('div', { class: 'hub-nav-subheader muted', style: 'padding:6px 8px 2px;font-size:11px;font-weight:600;letter-spacing:.04em;opacity:.8' }, t(item.label || ''))
                }
                var active = hubSt.nav === item.key
                var itemLabel = labelOf(item)
                return h('button', {
                  class: 'btn' + (active ? ' primary' : ''),
                  title: itemLabel,
                  'aria-current': active ? 'page' : undefined,
                  style: 'display:flex;width:100%;justify-content:space-between;align-items:center;margin:2px 0;text-align:left',
                  onclick: function () { setHubNav(item.key) }
                }, h('span', null, (item.icon ? item.icon + ' ' : '') + itemLabel), item.badge ? h('span', { class: 'muted' }, item.badge) : null)
              })
            )
          })
        ),
        // 右侧主区
        h('div', { style: 'flex:1;min-width:0' },
          scoped
            ? h('div', { class: 'toolbar', style: 'flex-wrap:wrap;gap:6px;margin:0 0 4px' },
              chips.map(function (chip) {
                return h('button', {
                  class: 'pill' + (hubSt.platform === chip.key ? ' active' : ''),
                  'aria-pressed': hubSt.platform === chip.key ? 'true' : 'false',
                  style: hubSt.platform === chip.key && platform ? 'outline:2px solid ' + platform.color : '',
                  onclick: function () { switchPlatform(chip.key) }
                }, chip.label + (chip.key === 'all' ? ' · ' + hub.PLATFORMS.length : ''))
              })
            )
            : null,
          h('div', { class: 'hub-breadcrumb muted', 'aria-label': t('hub.allMatrix'), style: 'margin:8px 0 12px;font-size:12px' }, breadcrumbText),
          aiModelBar,
          h('div', { class: 'hub-view' }, hub.render(hubSt.nav, { S: S, platform: activePlatform }))
        )
      )
    )
  }

  function acqStatusLabel (data, status) {
    var item = ((data.meta && data.meta.leadStatuses) || []).find(function (row) { return row.value === status })
    return item ? item.label : status
  }

  /**
   * 获客渠道级联选择：区域 → 类型 → 平台，避免一次铺开上百个平台；
   * 搜索框可跳过层级直接过滤。结果写入 S.acqChannelPick.selected。
   * 控件常嵌在弹窗里，因此只局部重绘自己，不触发整页 render。
   */
  function acqChannelPicker () {
    var pick = S.acqChannelPick
    var catalog = S.acqCatalog || { groups: [], channels: [] }
    var root = h('div', { class: 'panel', style: 'margin:8px 0' })
    var searchRef = null
    var draw = function () {
      // 局部重绘会替换搜索框：先记住焦点与光标位置，绘完再恢复，避免输入时失焦。
      var active = document.activeElement
      var refocus = Boolean(active && active === searchRef)
      var caret = refocus && typeof active.selectionStart === 'number' ? active.selectionStart : null
      clear(root)
      searchRef = null
      var regionGroups = (catalog.groups || []).filter(function (item) { return item.region === pick.region })
      var groups = regionGroups.length ? regionGroups[0].groups : []
      if (!pick.group && groups.length) pick.group = groups[0].key
      var kw = String(pick.keyword || '').trim().toLowerCase()
      var platforms = (catalog.channels || []).filter(function (channel) {
        if (kw) return (channel.label + ' ' + channel.key).toLowerCase().indexOf(kw) >= 0
        return channel.region === pick.region && channel.group === pick.group
      })
      var selectedLabels = pick.selected.map(function (key) {
        var hit = (catalog.channels || []).filter(function (channel) { return channel.key === key })[0]
        return hit ? hit.label : key
      })
      var toggle = function (key) {
        var index = pick.selected.indexOf(key)
        if (index >= 0) pick.selected.splice(index, 1)
        else pick.selected.push(key)
        draw()
      }
      var search = h('input', {
        type: 'search',
        placeholder: t('acq.channelSearch'),
        value: pick.keyword,
        'aria-label': t('acq.channelSearch'),
        style: 'min-width:180px',
        oninput: function (event) { pick.keyword = event.target.value; draw() }
      })
      searchRef = search
      root.appendChild(h('div', { class: 'toolbar' },
        h('button', { class: 'tab' + (pick.region === 'cn' ? ' active' : ''), onclick: function () { pick.region = 'cn'; pick.group = ''; pick.keyword = ''; draw() } }, t('acq.regionCn')),
        h('button', { class: 'tab' + (pick.region === 'intl' ? ' active' : ''), onclick: function () { pick.region = 'intl'; pick.group = ''; pick.keyword = ''; draw() } }, t('acq.regionIntl')),
        h('div', { class: 'spacer' }),
        search))
      root.appendChild(h('div', { class: 'tabs' }, groups.map(function (group) {
        var count = (catalog.channels || []).filter(function (channel) { return channel.region === pick.region && channel.group === group.key }).length
        return h('button', {
          class: 'tab' + (pick.group === group.key ? ' active' : ''),
          onclick: function () { pick.group = group.key; pick.keyword = ''; draw() }
        }, group.label + ' (' + count + ')')
      })))
      root.appendChild(h('div', { class: 'tags', style: 'margin:8px 0' }, platforms.map(function (channel) {
        var on = pick.selected.indexOf(channel.key) >= 0
        return h('button', {
          class: 'pill' + (on ? ' active' : ''),
          style: on ? 'outline:2px solid var(--accent,#3b82f6)' : '',
          onclick: function () { toggle(channel.key) }
        }, channel.label + (channel.method === 'media' ? t('acq.channelApiSuffix') : ''))
      })))
      root.appendChild(h('div', { class: 'toolbar' },
        h('span', { class: 'muted' }, pick.selected.length ? t('acq.selectedCount', { count: pick.selected.length, list: selectedLabels.join('、') }) : t('acq.selectNone')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: function () { platforms.forEach(function (channel) { if (pick.selected.indexOf(channel.key) < 0) pick.selected.push(channel.key) }); draw() } }, t('acq.selectAllGroup')),
        h('button', { class: 'btn small', onclick: function () { pick.selected = []; draw() } }, t('acq.clearSelection'))))
      if (refocus && searchRef) {
        searchRef.focus()
        if (caret !== null && typeof searchRef.setSelectionRange === 'function') {
          try { searchRef.setSelectionRange(caret, caret) } catch (error) { /* 非文本控件不支持选区设置。 */ }
        }
      }
    }
    draw()
    return root
  }

  function acqTaskStatusLabel (status) {
    var map = { QUEUED: t('acq.taskQueued'), RUNNING: t('acq.taskRunning'), DONE: t('acq.taskDone'), FAILED: t('acq.taskFailed'), CANCELLED: t('acq.taskCancelled') }
    return map[status] || status
  }

  /** 任务卡片：进行中显示阶段与渠道进度，完成后可导入候选或查看结果。 */
  function acqTaskList () {
    var tasks = S.acqTasks || []
    if (!tasks.length) return null
    return h('div', { class: 'panel', style: 'margin:12px 0' },
      h('h3', { style: 'margin:0 0 8px' }, t('acq.tasks')),
      tasks.map(function (task) {
        var running = task.status === 'QUEUED' || task.status === 'RUNNING'
        return h('div', { class: 'notice', style: 'margin-bottom:8px' },
          h('div', { class: 'toolbar' },
            badge(acqTaskStatusLabel(task.status), task.status === 'DONE' ? 'green' : task.status === 'FAILED' ? 'orange' : task.status === 'CANCELLED' ? 'gray' : 'sky'),
            h('strong', null, (task.kind === 'GOOGLE_PROSPECT' ? t('acq.taskGoogle') : t('acq.taskKindImport')) + ' #' + task.id),
            h('span', { class: 'muted' }, task.stage),
            h('div', { class: 'spacer' }),
            running ? h('button', { class: 'btn small', onclick: function () { void cancelAcqTask(task.id) } }, t('acq.taskCancel')) : null,
            task.status === 'DONE' && (task.candidates || []).length ? h('button', { class: 'btn small primary', onclick: function () { void importAcqTask(task.id) } }, t('acq.taskImport', { count: task.candidates.length })) : null),
          h('div', { class: 'muted', style: 'margin:4px 0' }, task.prompt.slice(0, 160)),
          h('div', { class: 'tags' }, (task.channels || []).map(function (channel) {
            return h('span', { class: 'pill' }, channel.label + ' · ' + channel.status + (channel.found ? ' · ' + t('acq.taskFound', { count: channel.found }) : ''))
          })),
          (task.warnings || []).length ? h('div', { class: 'muted' }, task.warnings.slice(0, 3).join('；')) : null,
          task.error ? h('div', { class: 'muted' }, task.error) : null)
      }))
  }

  async function cancelAcqTask (id) {
    try {
      await api('acq/task/cancel', { id: id })
      await loadAcqTasks()
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function importAcqTask (id) {
    try {
      var result = await api('acq/task/import', { id: id })
      await Promise.all([loadAcq(), loadAcqTasks()])
      toast(t('acq.imported', { created: result.created || 0, duplicate: result.duplicate || 0 }), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  /** 导入线索：提示词 + 级联渠道选择 + 模型/数量，提交后变成后台任务持续执行。 */
  function openAcqImportForm () {
    void loadAcqChannels().then(function () {
      S.acqChannelPick.selected = []
      openForm({
        title: t('acq.importLeads'),
        submitText: t('acq.importSubmit'),
        notice: t('acq.importPromptNotice'),
        fields: [{
          name: 'prompt',
          label: t('acq.importPromptHint'),
          type: 'textarea',
          full: true,
          required: true,
          placeholder: t('acq.importPromptPlaceholder')
        }, {
          name: 'channels',
          label: t('acq.importChannels'),
          type: 'custom',
          full: true,
          render: function () { return acqChannelPicker() },
          getter: function () { return S.acqChannelPick.selected.slice() }
        }, {
          name: 'maxResults',
          label: t('acq.importCount'),
          type: 'number',
          value: 10,
          min: 1,
          max: 20
        }, modelField(), {
          name: 'json',
          label: t('acq.importAdvanced'),
          type: 'textarea',
          full: true,
          collapsed: true,
          placeholder: '[{"nickname":"某某","platform":"小红书","profileUrl":"https://…","excerpt":"…","contacts":[{"field":"wechat","value":"abc"}]}]',
          hint: t('acq.importAdvancedHint')
        }],
        onSubmit: async function (values) {
          if (String(values.json || '').trim()) {
            var parsed
            try { parsed = JSON.parse(values.json) } catch (error) { throw new Error(t('acq.importBadJson')) }
            if (!Array.isArray(parsed) || !parsed.length) throw new Error(t('acq.importBadJson'))
            var direct = await api('acq/lead/import', { leads: parsed })
            await loadAcq()
            toast(t('acq.imported', { created: direct.created || 0, duplicate: direct.duplicate || 0 }), 'ok')
            render()
            return
          }
          var model = pickedModel(values)
          if (!model) throw new Error(t('ai.modelMissing'))
          if (!values.channels.length) throw new Error(t('acq.selectAtLeastOne'))
          await api('acq/task/start', {
            kind: 'LEAD_IMPORT',
            prompt: values.prompt,
            channelKeys: values.channels,
            maxResults: values.maxResults || 10,
            model: model
          })
          await loadAcqTasks()
          toast(t('acq.taskStarted'), 'ok')
          render()
        }
      })
    })
  }

  async function scoreAcqLead (id) {
    try {
      if (!S.aiModel) { toast(t('ai.modelMissing'), 'error'); return }
      await api('acq/lead/score', { id: id, model: S.aiModel })
      await loadAcq()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function openAcqLeadDetail (id) {
    try {
      var detail = await api('acq/lead?id=' + id)
      var existing = findDetail(function (node) { return node.kind === 'acq-lead' && node.data && node.data.id === id })
      if (existing) revealDetail(Object.assign(existing, { data: detail }))
      else pushDetail({ kind: 'acq-lead', data: detail })
    } catch (error) { reportError(t('common.error'), error) }
  }

  function acqLeadDetailPage (detail) {
    var lead = detail.data
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        growthLevelBadge(lead.intentLevel),
        h('span', { class: 'muted' }, lead.platform)
      ),
      lead.scoreReason ? h('div', { class: 'notice' }, lead.scoreReason) : null,
      h('h4', { class: 'section-title' }, t('acq.contacts')),
      (lead.contacts || []).length ? h('div', { class: 'tags' }, lead.contacts.map(function (contact, index) { return h('span', { class: 'pill', key: index }, contact.field + ': ' + contact.value + (contact.visibility === 'BIO_PUBLIC' ? '（简介公开）' : '（主页公开）')) })) : h('p', { class: 'muted' }, t('common.none')),
      h('h4', { class: 'section-title' }, t('acq.evidence')),
      h('div', { class: 'excerpt' },
        (lead.evidence || []).map(function (item, index) {
          return h('div', { key: index, style: 'margin-bottom:8px' }, h('div', { class: 'muted' }, item.sourceType + ' · ' + item.url), h('div', null, item.excerpt || item.summary || '—'))
        })),
      h('h4', { class: 'section-title' }, t('acq.outreachHistory')),
      (lead.outreach || []).length ? table([
        { title: t('acq.channel'), key: 'channel' },
        { title: t('acq.status'), key: 'status' },
        { title: t('acq.receipt'), key: 'receiptStatus' },
        { title: t('acq.message'), key: 'finalText', class: 'cell-wrap' }
      ], lead.outreach) : h('p', { class: 'muted' }, t('common.none')),
      h('div', { class: 'toolbar', style: 'margin-top:16px' },
        h('button', { class: 'btn', onclick: function () { openAcqOutreachForm(lead) } }, t('acq.createOutreach')),
        h('button', { class: 'btn', onclick: function () { void promoteAcqLead(lead) } }, t('acq.promote'))
      )
    )
  }

  function openAcqOutreachForm (lead) {
    var channels = ((S.acqData && S.acqData.meta && S.acqData.meta.channels) || [])
    openForm({
      title: t('acq.createOutreach') + ' · ' + lead.nickname,
      submitText: t('acq.generateDraft'),
      fields: [
        { name: 'channel', label: t('acq.channel'), type: 'select', value: 'WECHAT', options: channels },
        { name: 'goal', label: t('acq.goal'), value: '' },
        { name: 'text', label: t('acq.message'), type: 'textarea', full: true, hint: t('acq.messageHint') }
      ],
      onSubmit: async function (values) {
        await api('acq/outreach', { leadId: lead.id, channel: values.channel, goal: values.goal, text: values.text, model: S.aiModel })
        await loadAcq()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function promoteAcqLead (lead) {
    try {
      await api('acq/profile/promote', { leadId: lead.id, displayName: lead.nickname })
      await loadAcq()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function acqOutreachView (data) {
    var rows = data.outreach || []
    return rows.length ? table([
      { title: t('acq.lead'), key: 'leadNickname', class: 'cell-strong' },
      { title: t('acq.channel'), key: 'channel' },
      { title: t('acq.status'), render: function (row) { return badge(row.status, row.status === 'SENT' || row.status === 'REPLIED' ? 'green' : row.status === 'FAILED' || row.status === 'BLOCKED' ? 'red' : 'sky') } },
      { title: t('acq.receipt'), key: 'receiptStatus' },
      { title: t('acq.message'), render: function (row) { return h('div', { class: 'excerpt' }, row.finalText || row.draft) } },
      { title: t('common.actions'), render: function (row) {
        return h('div', { class: 'toolbar', style: 'margin:0' },
          h('button', { class: 'btn small', onclick: function () { void updateAcqOutreach(row, 'SENT') } }, t('acq.markSent')),
          h('button', { class: 'btn small', onclick: function () { void updateAcqOutreach(row, 'REPLIED') } }, t('acq.markReplied')))
      } }
    ], rows) : h('div', { class: 'notice' }, t('acq.noOutreach'))
  }

  async function updateAcqOutreach (row, status) {
    try { await api('acq/outreach/update', { id: row.id, status: status }); await loadAcq(); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function acqProfilesView (data) {
    var rows = data.profiles || []
    return rows.length ? table([
      { title: t('acq.customer'), key: 'displayName', class: 'cell-strong' },
      { title: t('acq.businessStatus'), render: function (row) { return badge(row.businessStatus, row.businessStatus === 'WON' ? 'green' : row.businessStatus === 'LOST' ? 'gray' : 'sky') } },
      { title: t('acq.purpose'), key: 'purpose' },
      { title: t('acq.health'), key: 'healthScore' },
      { title: t('acq.tags'), render: function (row) { return (row.tags || []).join(' / ') || '—' } },
      { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small', onclick: function () { openAcqProfileForm(row) } }, t('common.edit')) } }
    ], rows) : h('div', { class: 'notice' }, t('acq.noProfiles'))
  }

  function openAcqProfileForm (profile) {
    var statuses = (S.acqData.meta.businessStatuses) || []
    openForm({
      title: t('common.edit'),
      submitText: t('common.save'),
      fields: [
        { name: 'displayName', label: t('acq.customer'), value: profile.displayName },
        { name: 'businessStatus', label: t('acq.businessStatus'), type: 'select', value: profile.businessStatus, options: statuses },
        { name: 'purpose', label: t('acq.purpose'), value: profile.purpose },
        { name: 'budget', label: t('acq.budget'), value: profile.budget },
        { name: 'timeline', label: t('acq.timeline'), value: profile.timeline },
        { name: 'decisionRole', label: t('acq.decisionRole'), value: profile.decisionRole },
        { name: 'tags', label: t('acq.tags'), value: (profile.tags || []).join(',') }
      ],
      onSubmit: async function (values) {
        await api('acq/profile/update', Object.assign({ id: profile.id }, values))
        await loadAcq()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function acqPlaybooksView (data) {
    var rows = data.playbooks || []
    return h('div', null,
      h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: function () { openAcqPlaybookForm(data.playbooks || [], null) } }, '＋ ' + t('acq.newPlaybook'))),
      rows.length ? table([
        { title: t('acq.playbookName'), key: 'name', class: 'cell-strong' },
        { title: t('acq.goal'), key: 'goal' },
        { title: t('acq.status'), render: function (row) { return badge(row.status, row.status === 'PUBLISHED' ? 'green' : row.status === 'ARCHIVED' ? 'gray' : 'sky') } },
        { title: t('acq.version'), key: 'currentVersion' },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { openAcqPlaybookForm(rows, row) } }, t('common.edit')),
            h('button', { class: 'btn small danger', onclick: function () { void deleteAcqPlaybook(row) } }, t('common.delete')))
        } }
      ], rows) : h('div', { class: 'notice' }, t('acq.noPlaybooks'))
    )
  }

  function openAcqPlaybookForm (all, row) {
    openForm({
      title: row ? t('common.edit') : t('acq.newPlaybook'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('acq.playbookName') + ' *', value: row ? row.name : '', required: true },
        { name: 'goal', label: t('acq.goal'), value: row ? row.goal : '' },
        { name: 'status', label: t('acq.status'), type: 'select', value: row ? row.status : 'DRAFT', options: [{ value: 'DRAFT', label: t('acq.status.draft') }, { value: 'PUBLISHED', label: t('acq.status.published') }, { value: 'ARCHIVED', label: t('acq.status.archived') }] },
        { name: 'personaAlias', label: t('acq.personaAlias'), value: row ? row.persona.alias : '' },
        { name: 'personaTone', label: t('acq.personaTone'), value: row ? row.persona.tone : '' },
        { name: 'threshold', label: t('acq.escalationTriggers'), value: row ? row.escalation.triggers.join(',') : '', hint: t('seo.commaHint') }
      ],
      onSubmit: async function (values) {
        await api('acq/playbook', {
          id: row ? row.id : 0,
          name: values.name,
          goal: values.goal,
          status: values.status,
          persona: { alias: values.personaAlias, tone: values.personaTone },
          escalation: { triggers: values.threshold }
        })
        await loadAcq()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
    void all
  }

  async function deleteAcqPlaybook (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('acq.deletePlaybookConfirm', { name: row.name })))) return
    try { await api('acq/playbook/delete', { id: row.id }); await loadAcq(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function acqFollowUpsView (data) {
    var rows = data.followUps || []
    return rows.length ? table([
      { title: t('acq.customer'), key: 'profileName', class: 'cell-strong' },
      { title: t('acq.followUpAt'), render: function (row) { return row.followUpAt ? new Date(row.followUpAt).toLocaleString() : '—' } },
      { title: t('acq.reason'), key: 'reason', class: 'cell-wrap' },
      { title: t('acq.status'), render: function (row) { return badge(row.status, row.status === 'DONE' ? 'green' : row.status === 'PENDING' ? 'sky' : 'gray') } },
      { title: t('common.actions'), render: function (row) {
        return h('div', { class: 'toolbar', style: 'margin:0' },
          h('button', { class: 'btn small', onclick: function () { void updateAcqFollowUp(row, 'DONE') } }, t('acq.done')),
          h('button', { class: 'btn small danger', onclick: function () { void updateAcqFollowUp(row, 'CANCELLED') } }, t('acq.cancel')))
      } }
    ], rows) : h('div', { class: 'notice' }, t('acq.noFollowUps'))
  }

  async function updateAcqFollowUp (row, status) {
    try { await api('acq/followup/update', { id: row.id, status: status }); await loadAcq(); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function acqInsightsView (data) {
    var dashboard = data.dashboard || { funnel: [], channels: [] }
    var reviews = data.qcReviews || []
    return h('div', null,
      h('div', { class: 'stat-grid' }, (dashboard.funnel || []).map(function (item) {
        return stat(item.label, item.count, t('acq.rate', { rate: Math.round((item.rate || 0) * 100) + '%' }))
      })),
      h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h3', { class: 'section-title' }, t('acq.channelConversion')),
        (dashboard.channels || []).length ? table([
          { title: t('acq.channel'), key: 'label' },
          { title: t('acq.leads'), key: 'leads' },
          { title: t('acq.contactedShort'), key: 'contacted' },
          { title: t('acq.repliedShort'), key: 'replied' },
          { title: t('acq.qualifiedShort'), key: 'qualified' },
          { title: t('acq.conversion'), render: function (row) { return Math.round((row.conversionRate || 0) * 100) + '%' } }
        ], dashboard.channels) : h('p', { class: 'muted' }, t('common.none'))
      ),
      h('div', { class: 'panel', style: 'margin-top:12px' },
        h('div', { class: 'toolbar' },
          h('h3', { class: 'section-title', style: 'margin:0' }, t('acq.qcTitle')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', onclick: function () { openAcqQcForm(data.playbooks || []) } }, t('acq.runQc'))
        ),
        reviews.length ? table([
          { title: '#', key: 'id' },
          { title: t('acq.score'), key: 'score' },
          { title: t('acq.dimensions'), render: function (row) { return (row.dimensions || []).map(function (dim) { return dim.name + ' ' + dim.score }).join(' / ') } },
          { title: t('acq.suggestions'), render: function (row) { return (row.suggestions || []).join('；') } }
        ], reviews) : h('p', { class: 'muted' }, t('acq.noQc'))
      )
    )
  }

  function openAcqQcForm (playbooks) {
    openForm({
      title: t('acq.runQc'),
      submitText: t('acq.runQc'),
      fields: [
        { name: 'playbookId', label: t('acq.playbookName'), type: 'select', value: '', options: [{ value: '', label: t('common.none') }].concat(playbooks.map(function (row) { return { value: row.id, label: row.name } })) },
        { name: 'text', label: t('acq.qcText'), type: 'textarea', full: true, required: true }
      ],
      onSubmit: async function (values) {
        await api('acq/qc', { playbookId: values.playbookId, text: values.text, model: S.aiModel })
        await loadAcq()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  // ---------- SEO 优化（字段对齐平台 packages/contracts/src/seo.ts） ----------

  /** SEO 工作区本体（项目栏 + SEO 页签 + 当前页签内容），供 GEOSEO 模式复用，不重复渲染 main / hero。 */
  function seoWorkspace (data) {
    var views = (data.meta && data.meta.views) || []
    return h('div', { 'data-seo-workspace': 'true' },
      data.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      seoProjectBar(data),
      data.project
        ? h('div', { class: 'tabs' }, views.map(function (view) {
          return h('button', {
            class: 'tab' + (S.seoView === view.value ? ' active' : ''),
            onclick: function () { S.seoView = view.value; render() }
          }, view.label)
        }))
        : h('div', { class: 'notice' }, t('seo.noProject')),
      data.project ? seoViewContent(data) : null
    )
  }

  function seoShell () {
    if (!S.seoData) {
      if (!S.busy) {
        S.busy = true
        void loadSeo().then(function () { S.busy = false; render() })
      }
      return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = S.seoData
    return h('main', { class: 'page' },
      h('section', { class: 'hero' },
        h('h2', { text: t('seo.title') }),
        h('p', { text: t('seo.hint') })
      ),
      seoWorkspace(data)
    )
  }

  function seoProjectBar (data) {
    var projects = data.projects || []
    return h('div', { class: 'toolbar' },
      projects.length ? singleSelect(projects.map(function (item) { return { value: item.id, label: item.domain + (item.brandName ? '（' + item.brandName + '）' : '') } }), data.project ? data.project.id : '', function (value) { void selectSeoProject(Number(value)) }) : null,
      h('button', { class: 'btn primary', onclick: function () { openSeoProjectForm(null) } }, '＋ ' + t('seo.newProject')),
      data.project ? h('button', { class: 'btn', onclick: function () { openSeoProjectForm(data.project) } }, t('seo.projectSettings')) : null,
      data.project ? h('button', { class: 'btn danger', onclick: function () { void deleteSeoProject(data.project) } }, t('seo.deleteProject')) : null
    )
  }

  async function selectSeoProject (id) {
    if (S.seoData) S.seoData.project = (S.seoData.projects || []).find(function (item) { return item.id === id }) || null
    render()
  }

  function seoViewContent (data) {
    if (S.seoView === 'audit') return seoAuditView(data)
    if (S.seoView === 'keywords') return seoKeywordsView(data)
    if (S.seoView === 'rank') return seoRankView(data)
    if (S.seoView === 'competitors') return seoCompetitorsView(data)
    if (S.seoView === 'backlinks') return seoBacklinksView(data)
    if (S.seoView === 'local') return seoLocalView(data)
    if (S.seoView === 'programmatic') return seoProgrammaticView(data)
    if (S.seoView === 'schema') return seoSchemaView(data)
    if (S.seoView === 'reports') return seoReportsView(data)
    return seoOverviewView(data)
  }

  function seoOverviewView (data) {
    var overview = data.overview
    if (!overview) return h('div', { class: 'notice' }, t('seo.noProject'))
    return h('div', null,
      h('div', { class: 'stat-grid' },
        stat(t('seo.health'), overview.healthScore === null ? '—' : overview.healthScore),
        stat(t('seo.keywordCount'), overview.keywordCount),
        stat(t('seo.trackers'), overview.trackerCount),
        stat(t('seo.audits'), overview.auditCount)
      ),
      h('div', { class: 'panel' },
        h('h3', { class: 'section-title' }, t('seo.setup')),
        overview.setup.map(function (item) {
          return h('div', { class: 'toolbar', key: item.key },
            badge(item.done ? '✓' : '○', item.done ? 'green' : 'gray'),
            h('span', null, item.label)
          )
        })
      )
    )
  }

  function seoAuditView (data) {
    var audits = data.audits || []
    var pages = data.pages || []
    var issues = data.issues || []
    var last = audits.slice().sort(function (a, b) { return b.id - a.id })[0]
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openSeoAuditForm(data.project) } }, t('seo.runAudit')),
        h('span', { class: 'muted' }, t('seo.auditHint'))
      ),
      last ? h('div', { class: 'notice' },
        t('seo.lastAudit', { url: last.startUrl, pages: last.pageCount, issues: last.issueCount, score: last.healthScore === null ? '—' : last.healthScore }),
        ' ',
        badge(last.status === 'DONE' ? t('seo.done') : last.status, last.status === 'DONE' ? 'green' : 'orange')
      ) : null,
      issues.length ? h('div', null,
        h('h3', { class: 'section-title' }, t('seo.issues')),
        table([
          { title: t('seo.issueType'), key: 'typeLabel' },
          { title: t('seo.severity'), render: function (row) { return badge(row.severity, row.severity === 'CRITICAL' ? 'red' : row.severity === 'WARNING' ? 'orange' : 'gray') } },
          { title: t('seo.page'), key: 'url', class: 'cell-wrap' },
          { title: t('seo.detail'), key: 'detail' },
          { title: t('seo.fixHint'), key: 'fixHint', class: 'cell-wrap' }
        ], issues)
      ) : null,
      pages.length ? h('div', null,
        h('h3', { class: 'section-title' }, t('seo.pages')),
        table([
          { title: 'URL', key: 'url', class: 'cell-wrap' },
          { title: t('seo.titleTag'), key: 'title', class: 'cell-wrap' },
          { title: t('seo.words'), key: 'wordCount' },
          { title: 'H1', render: function (row) { return (row.h1 || []).length } },
          { title: t('seo.imagesAlt'), render: function (row) { return (row.imageCount || 0) + ' / ' + (row.imagesMissingAlt || 0) } },
          { title: t('seo.fetch'), render: function (row) { return badge(row.fetchStatus, row.fetchStatus === 'OK' ? 'green' : 'red') } }
        ], pages)
      ) : null
    )
  }

  function openSeoAuditForm (project) {
    openForm({
      title: t('seo.runAudit'),
      submitText: t('seo.runAudit'),
      notice: t('seo.auditRunningHint'),
      fields: [
        { name: 'startUrl', label: t('seo.startUrl'), value: 'https://' + project.domain + '/', full: true },
        { name: 'maxPages', label: t('seo.maxPages'), type: 'number', value: 30, min: 1 }
      ],
      onSubmit: async function (values) {
        await api('seo/audit', { projectId: project.id, startUrl: values.startUrl, maxPages: values.maxPages })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function seoKeywordsView (data) {
    var keywords = data.keywords || []
    var clusters = data.clusters || []
    var query = (S.seoQuery || '').toLowerCase()
    var rows = keywords.filter(function (row) { return !query || row.keyword.toLowerCase().indexOf(query) >= 0 })
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('input', { type: 'search', placeholder: t('seo.searchKeyword'), value: S.seoQuery, style: 'min-width:200px', onchange: function (event) { S.seoQuery = event.target.value.trim(); render() } }),
        h('button', { class: 'btn primary', onclick: function () { openSeoResearchForm(data.project) } }, t('seo.aiResearch')),
        h('button', { class: 'btn', onclick: function () { openSeoKeywordForm(data.project) } }, '＋ ' + t('seo.addKeyword')),
        h('button', { class: 'btn', disabled: !keywords.length, onclick: function () { void clusterSeo(data.project) } }, t('seo.cluster')),
        h('button', { class: 'btn', disabled: !keywords.length, onclick: function () { void refreshSeoMetrics(data.project) } }, t('seo.refreshMetrics'))
      ),
      clusters.length ? h('div', { class: 'tags', style: 'margin:10px 0' }, clusters.map(function (cluster) { return h('span', { class: 'pill', key: cluster.id }, cluster.name + ' · ' + cluster.keywordCount) })) : null,
      rows.length ? table([
        { title: t('seo.keyword'), key: 'keyword', class: 'cell-strong' },
        { title: t('seo.volume'), render: function (row) { return row.volume === null ? '—' : row.volume } },
        { title: 'CPC', render: function (row) { return row.cpc === null ? '—' : row.cpc } },
        { title: t('seo.difficulty'), render: function (row) { return row.difficulty === null ? '—' : row.difficulty } },
        { title: t('seo.intent'), key: 'intent' },
        { title: t('seo.source'), key: 'source' },
        { title: t('common.actions'), render: function (row) { return h('button', { class: 'btn small danger', onclick: function () { void deleteSeoKeyword(row) } }, t('common.delete')) } }
      ], rows) : h('div', { class: 'notice' }, t('seo.noKeywords'))
    )
  }

  function openSeoResearchForm (project) {
    openForm({
      title: t('seo.aiResearch'),
      submitText: t('seo.research'),
      notice: t('skills.runningHint'),
      fields: [
        { name: 'seed', label: t('seo.seed'), required: true, full: true },
        { name: 'region', label: t('seo.region'), value: '中文' },
        modelField()
      ],
      onSubmit: async function (values) {
        var model = pickedModel(values)
        await api('seo/keywords/research', { projectId: project.id, seed: values.seed, region: values.region, model: model })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openSeoKeywordForm (project) {
    openForm({
      title: t('seo.addKeyword'),
      submitText: t('common.save'),
      fields: [
        { name: 'keywords', label: t('seo.keywordList'), type: 'textarea', full: true, placeholder: t('seo.keywordListHint') }
      ],
      onSubmit: async function (values) {
        var list = String(values.keywords || '').split(/[\n,，、]+/).map(function (item) { return item.trim() }).filter(Boolean).map(function (keyword) { return { keyword: keyword, source: 'AI' } })
        if (!list.length) throw new Error(t('modal.required'))
        await api('seo/keywords', { projectId: project.id, keywords: list })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function clusterSeo (project) {
    try { await api('seo/cluster', { projectId: project.id }); await loadSeo(); toast(t('common.saved'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  async function refreshSeoMetrics (project) {
    try {
      var count = await api('seo/keywords/metrics', { projectId: project.id })
      await loadSeo()
      toast(t('seo.metricsUpdated', { count: count || 0 }), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteSeoKeyword (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('seo.deleteKeywordConfirm', { keyword: row.keyword })))) return
    try { await api('seo/keyword/delete', { id: row.id }); await loadSeo(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function seoRankView (data) {
    var trackers = data.trackers || []
    var rankKeywords = data.rankKeywords || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openSeoRankTrackerForm(data.project, null) } }, '＋ ' + t('seo.newTracker'))
      ),
      trackers.length ? trackers.map(function (tracker) {
        var rows = rankKeywords.filter(function (row) { return row.trackerId === tracker.id })
        return h('article', { class: 'feature-card', key: tracker.id, style: 'margin-bottom:12px' },
          h('div', { class: 'tagline' }, (data.meta.devices || []).map(function (item) { return item.value === tracker.device ? item.label : '' }).join('') || tracker.device),
          h('h3', null, tracker.domain + ' ', badge(tracker.frequency, 'sky')),
          h('p', { class: 'muted' }, t('seo.trackerSummary', { count: tracker.keywordCount, reads: tracker.reads, position: tracker.lastPosition === null ? '—' : tracker.lastPosition })),
          rows.length ? h('div', { class: 'tags' }, rows.map(function (row) { return h('span', { class: 'pill', key: row.id }, row.keyword + '：' + (row.lastPosition === null ? '未排名' : '#' + row.lastPosition)) })) : h('p', { class: 'muted' }, t('seo.noRankKeywords')),
          h('div', { class: 'actions' },
            h('button', { class: 'btn small', onclick: function () { openSeoRankKeywordsForm(tracker) } }, t('seo.addKeywords')),
            h('button', { class: 'btn small primary', onclick: function () { void runSeoRank(tracker) } }, t('seo.runCheck')),
            h('button', { class: 'btn small', onclick: function () { openSeoRankTrackerForm(data.project, tracker) } }, t('common.edit'))
          )
        )
      }) : h('div', { class: 'notice' }, t('seo.noTrackers'))
    )
  }

  function openSeoRankTrackerForm (project, tracker) {
    openForm({
      title: tracker ? t('common.edit') : t('seo.newTracker'),
      submitText: t('common.save'),
      fields: [
        { name: 'device', label: t('seo.device'), type: 'select', value: tracker ? tracker.device : 'DESKTOP', options: (S.seoData.meta.devices || []).map(function (item) { return { value: item.value, label: item.label } }) },
        { name: 'frequency', label: t('seo.frequency'), type: 'select', value: tracker ? tracker.frequency : 'WEEKLY', options: (S.seoData.meta.frequencies || []).map(function (item) { return { value: item.value, label: item.label } }) },
        { name: 'depth', label: t('seo.depth'), type: 'number', value: tracker ? tracker.depth : 20, min: 10, max: 100 }
      ],
      onSubmit: async function (values) {
        await api('seo/tracker', Object.assign({ id: tracker ? tracker.id : 0, projectId: project.id }, values))
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openSeoRankKeywordsForm (tracker) {
    openForm({
      title: t('seo.addKeywords'),
      submitText: t('common.save'),
      fields: [{ name: 'keywords', label: t('seo.keywordList'), type: 'textarea', full: true, placeholder: t('seo.keywordListHint') }],
      onSubmit: async function (values) {
        await api('seo/tracker/keywords', { trackerId: tracker.id, keywords: values.keywords })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function runSeoRank (tracker) {
    try {
      await api('seo/tracker/run', { trackerId: tracker.id })
      await loadSeo()
      toast(t('common.saved'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function seoCompetitorsView (data) {
    var result = S.seoCompetitorResult
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { void runSeoCompetitors(data.project) } }, t('seo.runCompare')),
        h('span', { class: 'muted' }, t('seo.compareHint'))
      ),
      result && result.pages ? table([
        { title: t('seo.domain'), key: 'domain', class: 'cell-strong' },
        { title: t('seo.titleTag'), key: 'title', class: 'cell-wrap' },
        { title: t('seo.words'), key: 'wordCount' },
        { title: 'H1', key: 'h1' },
        { title: t('seo.internalLinks'), key: 'internalLinks' },
        { title: t('seo.images'), key: 'images' },
        { title: 'JSON-LD', render: function (row) { return row.hasJsonLd ? badge('✓', 'green') : badge('✗', 'gray') } }
      ], result.pages) : null,
      result && result.aiAnalysis ? h('div', { class: 'panel', style: 'margin-top:12px' }, h('h3', { class: 'section-title' }, t('seo.aiAnalysis')), h('div', { style: 'white-space:pre-wrap' }, result.aiAnalysis)) : null,
      result && result.aiAnalysisError ? h('div', { class: 'notice error', style: 'margin-top:12px' }, t('seo.aiAnalysisFailed', { message: result.aiAnalysisError })) : null
    )
  }

  async function runSeoCompetitors (project) {
    try {
      if (!S.aiModel) { toast(t('ai.modelMissing'), 'error'); return }
      S.seoCompetitorResult = await api('seo/competitors', { projectId: project.id, model: S.aiModel })
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function seoBacklinksView (data) {
    var prospects = data.prospects || []
    var result = S.seoBacklinkResult
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn', onclick: function () { void runSeoBacklinks(data.project) } }, t('seo.queryBacklinks')),
        h('button', { class: 'btn primary', onclick: function () { openSeoProspectForm(data.project) } }, '＋ ' + t('seo.addProspect'))
      ),
      result ? h('div', { class: 'notice' }, result.available ? t('seo.backlinksSummary', { total: result.totalBacklinks, domains: result.referringDomains }) : (result.note || t('seo.backlinksUnavailable'))) : null,
      prospects.length ? table([
        { title: t('seo.domain'), key: 'domain', class: 'cell-strong' },
        { title: 'URL', key: 'url', class: 'cell-wrap' },
        { title: t('seo.contactEmail'), key: 'contactEmail' },
        { title: t('seo.status'), render: function (row) {
          var labelKey = SEO_PROSPECT_LABELS[row.status]
          return badge(labelKey ? t(labelKey) : row.status, row.status === 'WON' ? 'green' : row.status === 'REJECTED' ? 'gray' : 'sky')
        } },
        { title: t('common.actions'), render: function (row) { return h('div', { class: 'toolbar', style: 'margin:0' }, h('button', { class: 'btn small', onclick: function () { void advanceProspect(row) } }, t('seo.advance')), h('button', { class: 'btn small danger', onclick: function () { void deleteProspect(row) } }, t('common.delete'))) } }
      ], prospects) : h('div', { class: 'notice' }, t('seo.noProspects'))
    )
  }

  async function runSeoBacklinks (project) {
    try { S.seoBacklinkResult = await api('seo/backlinks', { projectId: project.id }); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function openSeoProspectForm (project) {
    openForm({
      title: t('seo.addProspect'),
      submitText: t('common.save'),
      fields: [
        { name: 'url', label: 'URL *', required: true, placeholder: 'https://' },
        { name: 'domain', label: t('seo.domain') },
        { name: 'contactEmail', label: t('seo.contactEmail') },
        { name: 'contactUrl', label: t('seo.contactUrl') },
        { name: 'outreachAngle', label: t('seo.outreachAngle'), type: 'textarea', full: true },
        { name: 'note', label: t('seo.note'), type: 'textarea', full: true }
      ],
      onSubmit: async function (values) {
        await api('seo/prospect', Object.assign({ projectId: project.id }, values))
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function advanceProspect (row) {
    var order = ['NEW', 'CONTACTED', 'REPLIED', 'WON']
    var next = order[Math.min(order.length - 1, order.indexOf(row.status) + 1)]
    try { await api('seo/prospect/update', { id: row.id, status: next }); await loadSeo(); render() } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteProspect (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('seo.deleteProspectConfirm', { domain: row.domain })))) return
    try { await api('seo/prospect/delete', { id: row.id }); await loadSeo(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function seoLocalView (data) {
    return h('div', { class: 'panel' },
      h('h3', { class: 'section-title' }, t('seo.localTitle')),
      h('p', { class: 'muted' }, t('seo.localHint')),
      h('p', { class: 'muted' }, t('seo.localData', { domain: data.project ? data.project.domain : '' }))
    )
  }

  function seoProgrammaticView (data) {
    var runs = data.programmaticRuns || []
    var pages = data.programmaticPages || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openSeoProgrammaticForm(data.project) } }, t('seo.generatePages'))
      ),
      runs.length ? runs.map(function (run) {
        var runPages = pages.filter(function (page) { return page.runId === run.id })
        return h('article', { class: 'feature-card', key: run.id, style: 'margin-bottom:12px' },
          h('h3', null, run.keywordPattern + ' ', badge(t('seo.rankPages', { count: run.rowCount }), 'sky')),
          h('p', { class: 'muted' }, new Date(run.createdAt).toLocaleString()),
          h('div', { class: 'tags' }, runPages.slice(0, 8).map(function (page) { return h('span', { class: 'pill', key: page.id }, page.slug) })),
          h('div', { class: 'actions' },
            h('button', { class: 'btn small', onclick: function () { exportProgrammatic(run, runPages) } }, t('seo.exportJson')),
            h('button', { class: 'btn small danger', onclick: function () { void deleteSeoProgrammatic(run) } }, t('common.delete'))
          )
        )
      }) : h('div', { class: 'notice' }, t('seo.noProgrammatic'))
    )
  }

  function openSeoProgrammaticForm (project) {
    openForm({
      title: t('seo.generatePages'),
      submitText: t('seo.generate'),
      notice: t('skills.runningHint'),
      fields: [
        { name: 'keywordPattern', label: t('seo.pagePattern'), value: '{keyword}', full: true },
        { name: 'keywords', label: t('seo.keywordList'), type: 'textarea', full: true, placeholder: t('seo.keywordListHint') },
        modelField()
      ],
      onSubmit: async function (values) {
        var model = pickedModel(values)
        await api('seo/programmatic', { projectId: project.id, keywordPattern: values.keywordPattern, keywords: values.keywords, model: model })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function exportProgrammatic (run, pages) {
    downloadText('seo-' + run.id + '.json', JSON.stringify(pages, null, 2), 'application/json')
  }

  async function deleteSeoProgrammatic (run) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('seo.deleteProgrammaticConfirm', { name: run.keywordPattern })))) return
    try { await api('seo/programmatic/delete', { id: run.id }); await loadSeo(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function seoSchemaView (data) {
    var result = S.seoSchemaResult
    var indexnow = data.indexnow || []
    var baidu = data.baidu || []
    return h('div', null,
      h('div', { class: 'panel' },
        h('h3', { class: 'section-title' }, t('seo.schemaTitle')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn primary', onclick: function () { openSeoSchemaForm(data.project) } }, t('seo.generateSchema'))
        ),
        result ? h('div', { style: 'margin-top:10px' },
          h('div', { class: 'toolbar' }, badge(result.mode === 'llm' ? 'AI' : t('seo.ruleMode'), result.mode === 'llm' ? 'sky' : 'gray'), badge(result.valid ? t('seo.valid') : t('seo.invalid'), result.valid ? 'green' : 'red')),
          result.issues && result.issues.length ? h('div', { class: 'notice warn' }, result.issues.join('；')) : null,
          h('pre', { class: 'excerpt', style: 'white-space:pre-wrap;max-height:240px;overflow:auto' }, result.jsonLd)
        ) : null
      ),
      h('div', { class: 'panel', style: 'margin-top:12px' },
        h('h3', { class: 'section-title' }, t('seo.indexingTitle')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', onclick: function () { openSeoSubmitForm('indexnow') } }, t('seo.submitIndexnow')),
          h('button', { class: 'btn', onclick: function () { openSeoSubmitForm('baidu') } }, t('seo.submitBaidu'))
        ),
        indexnow.length || baidu.length ? table([
          { title: t('seo.channel'), render: function (row) { return row.channel } },
          { title: t('seo.urlCount'), render: function (row) { return (row.urls || []).length } },
          { title: t('seo.submittedAt'), render: function (row) { return new Date(row.createdAt).toLocaleString() } }
        ], indexnow.map(function (row) { return Object.assign({ channel: 'IndexNow' }, row) }).concat(baidu.map(function (row) { return Object.assign({ channel: '百度' }, row) }))) : h('p', { class: 'muted' }, t('seo.noSubmissions'))
      )
    )
  }

  function openSeoSchemaForm (project) {
    var types = (S.seoData.meta.schemaTypes || [])
    openForm({
      title: t('seo.generateSchema'),
      submitText: t('seo.generate'),
      fields: [
        { name: 'type', label: t('seo.schemaType'), type: 'select', value: 'ARTICLE', options: types },
        { name: 'name', label: t('seo.schemaName'), required: true },
        { name: 'url', label: 'URL', value: project ? 'https://' + project.domain + '/' : '', required: true },
        { name: 'description', label: t('seo.description'), type: 'textarea', full: true },
        { name: 'useAi', label: t('seo.useAi'), type: 'checkbox', value: true },
        modelField()
      ],
      onSubmit: async function (values) {
        var model = pickedModel(values)
        S.seoSchemaResult = await api('seo/schema', Object.assign({ model: model }, values))
        render()
      }
    })
  }

  function openSeoSubmitForm (channel) {
    openForm({
      title: channel === 'indexnow' ? t('seo.submitIndexnow') : t('seo.submitBaidu'),
      submitText: t('common.save'),
      notice: t('seo.submitHint'),
      fields: [{ name: 'urls', label: t('seo.urls'), type: 'textarea', full: true, placeholder: 'https://example.com/a\nhttps://example.com/b' }],
      onSubmit: async function (values) {
        await api(channel === 'indexnow' ? 'seo/indexnow' : 'seo/baidu', { urls: values.urls })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function seoReportsView (data) {
    var reports = data.reports || []
    return h('div', null,
      h('div', { class: 'toolbar' },
        h('button', { class: 'btn primary', onclick: function () { openSeoReportForm(data.project) } }, t('seo.generateReport'))
      ),
      reports.length ? table([
        { title: t('seo.reportTitle'), key: 'title', class: 'cell-strong' },
        { title: t('seo.createdAt'), render: function (row) { return new Date(row.createdAt).toLocaleString() } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small', onclick: function () { openReportModal(row) } }, t('skills.view')),
            h('button', { class: 'btn small', onclick: function () { downloadText('seo-report-' + row.id + '.md', row.body || '', 'text/markdown') } }, t('seo.download')),
            h('button', { class: 'btn small danger', onclick: function () { void deleteSeoReport(row) } }, t('common.delete')))
        } }
      ], reports) : h('div', { class: 'notice' }, t('seo.noReports'))
    )
  }

  function openSeoReportForm (project) {
    openForm({
      title: t('seo.generateReport'),
      submitText: t('seo.generate'),
      notice: t('skills.runningHint'),
      fields: [modelField()],
      onSubmit: async function (values) {
        var model = pickedModel(values)
        await api('seo/report', { projectId: project.id, model: model })
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openReportModal (report) {
    pushDetail({ kind: 'seo-report', report: report })
  }

  function seoReportPage (detail) {
    var report = detail.report
    return h('div', { class: 'panel' },
      h('div', { class: 'excerpt', style: 'white-space:pre-wrap' }, report.body || '')
    )
  }

  async function deleteSeoReport (row) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('seo.deleteReportConfirm', { title: row.title })))) return
    try { await api('seo/report/delete', { id: row.id }); await loadSeo(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function openSeoProjectForm (project) {
    var roles = (S.seoData && S.seoData.meta && S.seoData.meta.keyPageRoles) || []
    openForm({
      title: project ? t('seo.projectSettings') : t('seo.newProject'),
      submitText: t('common.save'),
      fields: [
        { name: 'domain', label: t('seo.domain') + ' *', value: project ? project.domain : '', required: true, placeholder: 'example.com' },
        { name: 'brandName', label: t('seo.brandName'), value: project ? project.brandName : '' },
        { name: 'languageCode', label: t('seo.language'), value: project ? project.languageCode : 'zh' },
        { name: 'locationCode', label: t('seo.location'), type: 'number', value: project ? project.locationCode : 2840 },
        { name: 'competitors', label: t('seo.competitors'), value: project ? (project.competitors || []).join(',') : '', hint: t('seo.commaHint') },
        { name: 'note', label: t('seo.note'), type: 'textarea', value: project ? project.note : '', full: true }
      ],
      onSubmit: async function (values) {
        await api('seo/project', Object.assign({ id: project ? project.id : 0 }, values))
        await loadSeo()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteSeoProject (project) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('seo.deleteProjectConfirm', { domain: project.domain })))) return
    try { await api('seo/project/delete', { id: project.id }); await loadSeo(); toast(t('common.deleted'), 'ok'); render() } catch (error) { reportError(t('common.error'), error) }
  }

  function navShell () {
    if (!S.navData) {
      if (!S.busy) {
        S.busy = true
        void loadNav().then(function () { S.busy = false; render() })
      }
      return h('main', { class: 'page' }, h('div', { class: 'notice' }, t('common.loading')))
    }
    var data = S.navData
    var categories = (data.categories || []).slice().sort(function (left, right) {
      return left.sortOrder - right.sortOrder || left.id - right.id
    })
    var byId = {}
    categories.forEach(function (category) { byId[category.id] = category })
    var query = S.navQuery.toLowerCase()
    var items = (data.items || []).filter(function (item) {
      if (!S.navManage && !item.visible) return false
      if (!query) return true
      return (item.title + ' ' + item.description).toLowerCase().indexOf(query) >= 0
    })
    var sections = categories.filter(function (category) { return category.parentId === null }).map(function (category) {
      var children = categories.filter(function (item) { return item.parentId === category.id }).map(function (child) {
        return { category: child, rows: items.filter(function (item) { return item.categoryId === child.id }) }
      })
      return {
        category: category,
        rows: items.filter(function (item) { return item.categoryId === category.id }),
        children: children
      }
    }).filter(function (section) {
      return S.navManage || section.rows.length || section.children.some(function (child) { return child.rows.length })
    })
    return h('main', { class: 'page' },
      data.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      h('section', { class: 'hero' },
        h('h2', { text: t('nav.title') }),
        h('p', { text: t('nav.hint') })
      ),
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('nav.searchPlaceholder'),
          value: S.navQuery,
          style: 'min-width:240px',
          onchange: function (event) { S.navQuery = event.target.value.trim(); render() }
        }),
        h('button', { class: 'btn', onclick: function () { S.navQuery = ''; render() } }, t('common.all')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: function () { exportNav() } }, t('nav.export')),
        h('button', { class: 'btn', onclick: function () { openNavImport() } }, t('nav.import')),
        h('button', { class: 'btn', onclick: function () { openNavCategoryForm(null) } }, '＋ ' + t('nav.addCategory')),
        h('button', {
          class: 'btn',
          disabled: !categories.length,
          onclick: function () { openNavItemForm(null) }
        }, '＋ ' + t('nav.addItem')),
        h('button', {
          class: 'btn' + (S.navManage ? ' primary' : ''),
          onclick: function () { S.navManage = !S.navManage; render() }
        }, S.navManage ? t('nav.done') : t('nav.manage'))
      ),
      S.navManage ? h('div', { class: 'notice' }, t('nav.manageHint')) : null,
      sections.length ? sections.map(function (section) {
        var total = S.navQuery || !S.navManage
          ? section.rows.length + section.children.reduce(function (sum, child) { return sum + child.rows.length }, 0)
          : (section.category.itemCount !== undefined ? section.category.itemCount : section.rows.length)
        return h('div', { key: section.category.id },
          h('div', { class: 'toolbar', style: 'margin-top:12px' },
            h('h3', { style: 'margin:0' }, section.category.name),
            h('span', { class: 'muted' }, t('nav.itemCount', { count: total })),
            S.navManage ? h('div', { class: 'spacer' }) : null,
            S.navManage ? h('button', { class: 'btn small', onclick: function () { openNavCategoryForm(section.category) } }, t('common.edit')) : null,
            S.navManage ? h('button', { class: 'btn small danger', onclick: function () { void deleteNavCategory(section.category) } }, t('common.delete')) : null
          ),
          navItemGrid(section.rows),
          section.children.map(function (child) {
            return h('div', { key: child.category.id },
              h('div', { class: 'toolbar', style: 'margin-top:10px' },
                h('h4', { style: 'margin:0' }, child.category.name),
                h('span', { class: 'muted' }, t('nav.itemCount', { count: child.rows.length })),
                S.navManage ? h('div', { class: 'spacer' }) : null,
                S.navManage ? h('button', { class: 'btn small', onclick: function () { openNavCategoryForm(child.category) } }, t('common.edit')) : null,
                S.navManage ? h('button', { class: 'btn small danger', onclick: function () { void deleteNavCategory(child.category) } }, t('common.delete')) : null
              ),
              navItemGrid(child.rows)
            )
          })
        )
      }) : h('div', { class: 'notice' }, t('nav.empty'))
    )
  }

  function navItemGrid (rows) {
    return h('div', { class: 'feature-grid' }, rows.map(function (item) {
      var categories = (S.navData && S.navData.categories) || []
      var category = categories.find(function (row) { return row.id === item.categoryId })
      return h('article', { class: 'feature-card', key: item.id },
        h('div', { class: 'tagline' },
          item.logoUrl ? h('img', { src: safeHref(item.logoUrl), alt: item.title, style: 'width:18px;height:18px;object-fit:contain;vertical-align:-3px;margin-right:5px' }) : null,
          category ? category.name : ''
        ),
        h('h3', null, item.title),
        h('p', { text: item.description || '—' }),
        h('div', { class: 'actions' },
          h('a', { class: 'btn primary', href: safeHref(item.url) || '#', target: '_blank', rel: 'noreferrer' }, t('nav.open')),
          S.navManage ? h('button', { class: 'btn small', onclick: function () { openNavItemForm(item) } }, t('common.edit')) : null,
          S.navManage ? h('button', { class: 'btn small danger', onclick: function () { void deleteNavItem(item) } }, t('common.delete')) : null
        )
      )
    }))
  }

  function exportNav () {
    var json = JSON.stringify({ categories: S.navData.categories || [], items: S.navData.items || [] }, null, 2)
    var blob = new Blob([json], { type: 'application/json' })
    var url = URL.createObjectURL(blob)
    var link = document.createElement('a')
    link.href = url
    link.download = 'awbotdsh-nav.json'
    link.click()
    setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
  }

  function openNavImport () {
    openForm({
      title: t('nav.import'),
      submitText: t('nav.import'),
      fields: [
        { name: 'json', label: t('nav.importHint'), type: 'textarea', value: '', full: true }
      ],
      onSubmit: async function (values) {
        var parsed
        try {
          parsed = JSON.parse(values.json || '{}')
        } catch (error) {
          throw new Error(t('nav.importHint'))
        }
        if (!parsed || typeof parsed !== 'object' || (!Array.isArray(parsed.categories) && !Array.isArray(parsed.items))) {
          throw new Error(t('nav.importHint'))
        }
        var result = await api('nav/import', parsed)
        await loadNav()
        toast(t('nav.imported', { categories: result.categories || 0, items: result.items || 0 }), 'ok')
        render()
      }
    })
  }

  function navCategoryOptions (excludeId) {
    var categories = (S.navData && S.navData.categories) || []
    var byId = {}
    categories.forEach(function (item) { byId[item.id] = item })
    return categories
      .filter(function (item) { return item.id !== excludeId })
      .map(function (item) {
        var parent = item.parentId ? byId[item.parentId] : null
        return { value: item.id, label: parent ? parent.name + ' / ' + item.name : item.name }
      })
  }

  function openNavCategoryForm (category) {
    var parents = (S.navData.categories || []).filter(function (item) {
      return item.parentId === null && (!category || item.id !== category.id)
    }).map(function (item) { return { value: item.id, label: item.name } })
    openForm({
      title: category ? t('common.edit') : t('nav.addCategory'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('nav.category') + ' *', value: category ? category.name : '', required: true },
        { name: 'parentId', label: t('nav.parentCategory'), type: 'select', value: category && category.parentId ? category.parentId : '', options: [{ value: '', label: t('nav.noneParent') }].concat(parents) },
        { name: 'sortOrder', label: t('nav.sort'), type: 'number', value: category ? category.sortOrder : 0, min: 0 },
        { name: 'visible', label: t('nav.visible'), type: 'checkbox', value: category ? category.visible : true }
      ],
      onSubmit: async function (values) {
        await api('nav/category', {
          id: category ? category.id : 0,
          name: values.name,
          parentId: values.parentId === '' ? null : values.parentId,
          sortOrder: values.sortOrder,
          visible: Boolean(values.visible)
        })
        await loadNav()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openNavItemForm (item) {
    var options = navCategoryOptions(0)
    if (!options.length) {
      toast(t('nav.empty'), 'error')
      return
    }
    openForm({
      title: item ? t('common.edit') : t('nav.addItem'),
      submitText: t('common.save'),
      fields: [
        { name: 'categoryId', label: t('nav.category'), type: 'select', value: item ? item.categoryId : options[0].value, options: options },
        { name: 'title', label: t('nav.site'), value: item ? item.title : '', required: true },
        { name: 'url', label: t('nav.url'), value: item ? item.url : '', required: true, placeholder: 'https://' },
        { name: 'description', label: t('nav.description'), type: 'textarea', value: item ? item.description : '', full: true },
        { name: 'sortOrder', label: t('nav.sort'), type: 'number', value: item ? item.sortOrder : 0, min: 0 },
        { name: 'visible', label: t('nav.visible'), type: 'checkbox', value: item ? item.visible : true }
      ],
      onSubmit: async function (values) {
        await api('nav/item', {
          id: item ? item.id : 0,
          categoryId: values.categoryId,
          title: values.title,
          url: values.url,
          description: values.description,
          sortOrder: values.sortOrder,
          visible: Boolean(values.visible)
        })
        await loadNav()
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  async function deleteNavCategory (category) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('nav.deleteCategoryConfirm', { name: category.name })))) return
    try {
      await api('nav/category/delete', { id: category.id })
      await loadNav()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteNavItem (item) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('nav.deleteItemConfirm', { name: item.title })))) return
    try {
      await api('nav/item/delete', { id: item.id })
      await loadNav()
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function growthFeature (type) {
    var key = type === 'KOL' ? 'kol' : 'google-leads'
    return ((S.state && S.state.features) || []).find(function (item) { return item.id === key }) || { name: '', description: '' }
  }

  function growthLabel (data, group, value) {
    var hit = ((data.meta && data.meta[group]) || []).find(function (item) { return item.value === value })
    return hit ? hit.label : value
  }

  function growthLevelBadge (level) {
    return badge(level === 'HOT' ? t('growth.hotLevel') : level === 'WARM' ? t('growth.warmLevel') : t('growth.coldLevel'), level === 'HOT' ? 'green' : level === 'WARM' ? 'orange' : 'gray')
  }

  function growthStatusBadge (data, status) {
    var tone = status === 'QUALIFIED' ? 'green' : status === 'REPLIED' ? 'sky' : status === 'CONTACTED' ? 'orange' : status === 'IGNORED' ? 'gray' : 'gray'
    return badge(growthLabel(data, 'statuses', status), tone)
  }

  function growthShell (type) {
    var data = S.growth[type]
    if (!data) {
      if (!S.growthPending[type]) {
        void ensureGrowth(type).then(function () { render() })
      }
      // KOL 的建联资源独立于 growth 数据：growth 未到时先给出该面板自己的加载态。
      var loadingFeature = growthFeature(type)
      return h('main', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', { text: loadingFeature.name }),
          h('p', { text: type === 'KOL' ? t('growth.kolHint') : t('growth.googleHint') })),
        type === 'KOL' ? connectionsPanel() : null,
        h('div', { class: 'notice' }, type === 'KOL' ? t('growth.kolSearching') : t('common.loading'))
      )
    }
    var feature = growthFeature(type)
    var query = S.growthQuery.toLowerCase()
    var leads = (data.leads || []).filter(function (lead) {
      if (S.growthLevel && lead.level !== S.growthLevel) return false
      if (S.growthStatus && lead.status !== S.growthStatus) return false
      if (S.growthPlatform && lead.platform !== S.growthPlatform) return false
      if (S.growthCategory && lead.category !== S.growthCategory) return false
      if (!query) return true
      return (lead.name + ' ' + lead.company + ' ' + lead.notes).toLowerCase().indexOf(query) >= 0
    })
    var platforms = Array.from(new Set((data.leads || []).map(function (lead) { return lead.platform }).filter(Boolean)))
    var categories = Array.from(new Set((data.leads || []).map(function (lead) { return lead.category }).filter(Boolean)))
    var stat = data.stats || {}
    return h('main', { class: 'page' },
      data.loadError ? h('div', { class: 'notice error' }, t('common.error')) : null,
      h('section', { class: 'hero' },
        h('h2', { text: feature.name }),
        h('p', { text: type === 'KOL' ? t('growth.kolHint') : t('growth.googleHint') })
      ),
      type === 'GOOGLE' ? googleProspectPanel() : type === 'KOL' ? connectionsPanel() : null,
      h('div', { class: 'stat-grid' },
        statCard(t('growth.total'), stat.total || 0),
        statCard(t('growth.hot'), stat.hot || 0),
        statCard(t('growth.contacted'), stat.contacted || 0),
        statCard(t('growth.qualified'), stat.qualified || 0),
        statCard(t('growth.pendingFollowUps'), stat.pendingFollowUps || 0)
      ),
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('growth.search'),
          value: S.growthQuery,
          style: 'min-width:200px',
          onchange: function (event) { S.growthQuery = event.target.value.trim(); render() }
        }),
        singleSelect([{ value: '', label: t('growth.allLevels') }].concat((data.meta.levels || []).map(function (item) {
          return { value: item.value, label: item.label }
        })), S.growthLevel, function (value) { S.growthLevel = value; render() }),
        singleSelect([{ value: '', label: t('growth.allStatuses') }].concat((data.meta.statuses || []).map(function (item) {
          return { value: item.value, label: item.label }
        })), S.growthStatus, function (value) { S.growthStatus = value; render() }),
        platforms.length ? singleSelect([{ value: '', label: t('growth.allPlatforms') }].concat(platforms.map(function (value) {
          return { value: value, label: value }
        })), S.growthPlatform, function (value) { S.growthPlatform = value; render() }) : null,
        categories.length ? singleSelect([{ value: '', label: t('growth.allCategories') }].concat(categories.map(function (value) {
          return { value: value, label: value }
        })), S.growthCategory, function (value) { S.growthCategory = value; render() }) : null,
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: function () { openLeadImport(type) } }, '＋ ' + t('growth.import')),
        h('button', { class: 'btn', onclick: function () { exportLeadsCsv(type, leads) } }, t('growth.export')),
        h('button', { class: 'btn primary', onclick: function () { openLeadForm(null, type) } }, '＋ ' + t('growth.add'))
      ),
      leads.length ? table([
        {
          title: t('growth.name'),
          class: 'cell-wrap',
          render: function (row) {
            return h('div', null,
              h('div', { class: 'cell-strong' }, row.name),
              h('div', { class: 'muted' }, row.company || row.profileUrl || '—')
            )
          }
        },
        {
          title: type === 'KOL' ? t('growth.category') : t('growth.source'),
          render: function (row) {
            return type === 'KOL'
              ? ((row.platform || '—') + (row.followers ? ' · ' + row.followers : '') + (row.category ? ' · ' + row.category : ''))
              : (row.source || '—')
          }
        },
        { title: t('growth.score'), render: function (row) { return h('div', null, h('strong', null, String(row.score || 0) + ' '), growthLevelBadge(row.level)) } },
        { title: t('growth.status'), render: function (row) { return growthStatusBadge(data, row.status) } },
        {
          title: t('growth.followUps'),
          render: function (row) {
            var rows = (data.followUps || []).filter(function (item) { return item.leadId === row.id && item.status === 'PENDING' })
            return String(rows.length)
          }
        },
        {
          title: t('common.actions'),
          class: 'actions-cell',
          render: function (row) {
            return h('div', { class: 'toolbar', style: 'margin:0' },
              h('button', { class: 'btn small primary', onclick: function () { openLeadDetail(row.id, type) } }, t('growth.detail')),
              h('button', { class: 'btn small', onclick: function () { openLeadForm(row, type) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: function () { void deleteLead(row, type) } }, t('common.delete'))
            )
          }
        }
      ], leads) : h('div', { class: 'notice' }, t('growth.noResults'))
    )
  }

  function statCard (label, value) {
    return h('div', { class: 'stat' },
      h('div', { class: 'label' }, label),
      h('div', { class: 'value' }, String(value))
    )
  }

  function exportLeadsCsv (type, leads) {
    var rows = [[
      t('growth.name'), t('growth.company'), t('growth.title'), t('growth.platform'), t('growth.category'),
      t('growth.followers'), t('growth.contact'), t('growth.email'), t('growth.phone'), t('growth.score'),
      t('growth.level'), t('growth.status'), t('growth.tags'), t('growth.notes'), t('growth.profileUrl'), t('growth.source')
    ]]
    ;(leads || []).forEach(function (lead) {
      rows.push([
        lead.name, lead.company, lead.title, lead.platform, lead.category, lead.followers,
        lead.contact, lead.email, lead.phone, lead.score, lead.level, lead.status,
        (lead.tags || []).join(' / '), lead.notes, lead.profileUrl, lead.source
      ])
    })
    downloadText('leads-' + type + '.csv', csvText(rows), 'text/csv;charset=utf-8')
  }

  function openLeadForm (lead, type) {
    openForm({
      title: lead ? t('growth.edit') : t('growth.add'),
      submitText: t('common.save'),
      fields: [
        { name: 'name', label: t('growth.name'), value: lead ? lead.name : '', required: true },
        { name: 'company', label: t('growth.company'), value: lead ? lead.company : '' },
        { name: 'title', label: t('growth.title'), value: lead ? lead.title : '' },
        { name: 'platform', label: t('growth.platform'), value: lead ? lead.platform : '' },
        { name: 'profileUrl', label: t('growth.profileUrl'), value: lead ? lead.profileUrl : '' },
        { name: 'contact', label: t('growth.contact'), value: lead ? lead.contact : '' },
        { name: 'email', label: t('growth.email'), value: lead ? lead.email : '' },
        { name: 'phone', label: t('growth.phone'), value: lead ? lead.phone : '' },
        { name: 'category', label: t('growth.category'), value: lead ? lead.category : '' },
        { name: 'followers', label: t('growth.followers'), type: 'number', value: lead ? lead.followers : 0, min: 0 },
        { name: 'tags', label: t('growth.tags'), value: lead ? (lead.tags || []).join(',') : '' },
        { name: 'source', label: t('growth.source'), value: lead ? lead.source : '' },
        { name: 'status', label: t('growth.status'), type: 'select', value: lead ? lead.status : 'NEW', options: ((S.growth[type] && S.growth[type].meta.statuses) || []).map(function (item) { return { value: item.value, label: item.label } }) },
        { name: 'notes', label: t('growth.notes'), type: 'textarea', value: lead ? lead.notes : '', full: true }
      ],
      onSubmit: async function (values) {
        await api('lead/save', Object.assign({ id: lead ? lead.id : 0, type: type }, values))
        await loadGrowth(type)
        toast(t('common.saved'), 'ok')
        render()
      }
    })
  }

  function openLeadImport (type) {
    openForm({
      title: t('growth.import'),
      submitText: t('growth.import'),
      fields: [
        { name: 'text', label: t('growth.importHint'), type: 'textarea', value: '', placeholder: t('growth.importPlaceholder'), full: true }
      ],
      onSubmit: async function (values) {
        var rows = String(values.text || '').split(/\n+/).map(function (line) {
          var parts = line.split(',').map(function (item) { return item.trim() })
          if (!parts[0]) return null
          return {
            name: parts[0],
            company: parts[1] || '',
            contact: parts[2] || '',
            notes: parts.slice(3).join(',')
          }
        }).filter(Boolean)
        if (!rows.length) throw new Error(t('modal.required'))
        var result = await api('lead/import', { type: type, leads: rows })
        await loadGrowth(type)
        toast(t('growth.imported', { created: result.created || 0, skipped: result.skipped || 0 }), 'ok')
        render()
      }
    })
  }

  async function deleteLead (lead, type) {
    if (!(await confirmDialog(t('confirm.deleteTitle'), t('growth.deleteConfirm', { name: lead.name })))) return
    try {
      await api('lead/delete', { id: lead.id })
      await loadGrowth(type)
      toast(t('common.deleted'), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  function safeHref (url) {
    return /^https?:\/\//i.test(String(url || '')) ? String(url) : ''
  }

  function openLeadDetail (id, type) {
    var data = S.growth[type]
    var lead = ((data && data.leads) || []).find(function (item) { return item.id === id })
    if (!lead) return
    // 已在栈里就刷新那一页（评分、生成话术等操作后会重进），否则压入新页。
    var existing = findDetail(function (node) { return node.kind === 'lead' && node.data && node.data.id === id })
    if (existing) revealDetail(Object.assign(existing, { data: lead, type: type }))
    else pushDetail({ kind: 'lead', data: lead, type: type })
  }

  function leadDetailPage (detail) {
    var lead = detail.data
    var type = detail.type
    var data = S.growth[type]
    var id = lead.id
    var outreach = ((data && data.outreach) || []).filter(function (item) { return item.leadId === id })
    var followUps = ((data && data.followUps) || []).filter(function (item) { return item.leadId === id })
    var scoreModel = singleSelect(aiModelOptions(), S.aiModel, function (value) { rememberAiModel(value) })
    var scoreButton = h('button', {
      class: 'btn',
      onclick: async function () {
        if (scoreButton.disabled) return
        scoreButton.disabled = true
        scoreButton.textContent = t('growth.scoring')
        try {
          await api('lead/score', { id: lead.id, model: scoreModel.value })
          await loadGrowth(type)
          toast(t('common.saved'), 'ok')
          openLeadDetail(id, type)
        } catch (error) {
          reportError(t('common.error'), error)
          scoreButton.disabled = false
          scoreButton.textContent = t('growth.scoreNow')
        }
      }
    }, t('growth.scoreNow'))
    var info = h('div', { class: 'form-grid' },
      infoField(t('growth.company'), lead.company),
      infoField(t('growth.title'), lead.title),
      infoField(t('growth.platform'), lead.platform),
      infoField(t('growth.category'), lead.category),
      infoField(t('growth.followers'), lead.followers ? String(lead.followers) : ''),
      infoField(t('growth.contact'), lead.contact),
      infoField(t('growth.email'), lead.email),
      infoField(t('growth.phone'), lead.phone),
      infoField(t('growth.source'), lead.source),
      infoField(t('growth.tags'), (lead.tags || []).join(' / ')),
      h('div', { class: 'field full' },
        h('label', null, t('growth.profileUrl')),
        lead.profileUrl ? h('a', { href: safeHref(lead.profileUrl), target: '_blank', rel: 'noreferrer', class: 'muted' }, lead.profileUrl) : h('div', { class: 'muted' }, '—')
      ),
      h('div', { class: 'field full' }, h('label', null, t('growth.notes')), h('div', { class: 'muted' }, lead.notes || '—'))
    )
    var evidence = (lead.evidence || []).length
      ? h('div', { class: 'notice' },
        h('strong', null, t('growth.sources')),
        h('ul', { class: 'summary-list' }, lead.evidence.map(function (item) {
          return h('li', null, h('a', { href: safeHref(item.url), target: '_blank', rel: 'noreferrer' }, item.title || item.url), ' ', item.snippet || '')
        }))
      )
      : null
    var outreachCards = outreach.length ? outreach.map(function (record) {
      var text = record.finalText || record.draft
      return h('div', { class: 'feature-card', key: record.id },
        h('div', { class: 'tagline' }, growthLabel(data, 'channels', record.channel) + ' · ' + growthLabel(data, 'outreachStatuses', record.status)),
        h('div', { class: 'excerpt', style: 'max-height:120px' }, text || '—'),
        h('div', { class: 'actions' },
          h('button', {
            class: 'btn small',
            onclick: async function () {
              try { await navigator.clipboard.writeText(text || ''); toast(t('growth.copied'), 'ok') } catch (error) { toast(t('report.copyFailed'), 'error') }
            }
          }, t('growth.copy')),
          h('button', { class: 'btn small', onclick: function () { void setOutreachStatus(lead, type, record, 'SENT') } }, t('growth.markSent')),
          h('button', { class: 'btn small', onclick: function () { void setOutreachStatus(lead, type, record, 'REPLIED') } }, t('growth.markReplied')),
          h('button', { class: 'btn small', onclick: function () { void setOutreachStatus(lead, type, record, 'FAILED') } }, t('growth.markFailed')),
          h('button', { class: 'btn small danger', onclick: function () { void deleteOutreach(lead, type, record) } }, t('common.delete'))
        )
      )
    }) : [h('div', { class: 'notice' }, t('growth.noOutreach'))]
    var followRows = followUps.length ? table([
      { title: t('growth.dueAt'), render: function (row) { return row.dueAt ? new Date(row.dueAt).toLocaleString() : '—' } },
      { title: t('growth.followUpNote'), key: 'note', class: 'cell-wrap' },
      { title: t('growth.status'), render: function (row) { return badge(t('growth.follow.' + row.status), row.status === 'DONE' ? 'green' : row.status === 'CANCELLED' ? 'gray' : 'orange') } },
      {
        title: t('common.actions'),
        class: 'actions-cell',
        render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            row.status === 'PENDING' ? h('button', { class: 'btn small', onclick: function () { void completeFollowUp(lead, type, row) } }, t('growth.markDone')) : null,
            h('button', { class: 'btn small danger', onclick: function () { void deleteFollowUp(lead, type, row) } }, t('common.delete'))
          )
        }
      }
    ], followUps) : h('div', { class: 'notice' }, t('growth.noFollowUps'))
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        growthLevelBadge(lead.level),
        growthStatusBadge(data, lead.status),
        h('div', { class: 'spacer' }),
        scoreModel,
        scoreButton
      ),
      info,
      lead.scoreReason ? h('div', { class: 'notice' }, h('strong', null, t('growth.scoreReason')), h('div', null, lead.scoreReason), lead.opening ? h('div', { style: 'margin-top:6px' }, h('strong', null, t('growth.opening')), ' ', lead.opening) : null, lead.risk ? h('div', { class: 'muted', style: 'margin-top:6px' }, h('strong', null, t('growth.risk')), ' ', lead.risk) : null) : null,
      evidence,
      h('div', { class: 'toolbar', style: 'margin-top:16px' },
        h('h3', { style: 'margin:0' }, t('growth.outreach')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn primary', onclick: function () { openOutreachForm(lead, type) } }, t('growth.generateOutreach'))
      ),
      h('div', { class: 'feature-grid' }, outreachCards),
      h('div', { class: 'toolbar', style: 'margin-top:16px' },
        h('h3', { style: 'margin:0' }, t('growth.followUps')),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: function () { openFollowUpForm(lead, type) } }, t('growth.addFollowUp'))
      ),
      followRows
    )
  }

  function infoField (label, value) {
    return h('div', { class: 'field' }, h('label', null, label), h('div', { class: 'muted' }, value || '—'))
  }

  function openOutreachForm (lead, type) {
    var data = S.growth[type]
    openForm({
      title: t('growth.generateOutreach') + ' · ' + lead.name,
      submitText: t('growth.generate'),
      fields: [
        { name: 'channel', label: t('growth.channel'), type: 'select', value: 'WECHAT', options: (data.meta.channels || []).map(function (item) { return { value: item.value, label: item.label } }) },
        { name: 'goal', label: t('growth.goal'), value: '', full: true },
        modelField()
      ],
      onSubmit: async function (values) {
        await api('outreach/generate', { leadId: lead.id, channel: values.channel, goal: values.goal, model: pickedModel(values) })
        await loadGrowth(type)
        toast(t('common.saved'), 'ok')
        openLeadDetail(lead.id, type)
      }
    })
  }

  async function setOutreachStatus (lead, type, record, status) {
    try {
      await api('outreach/save', {
        id: record.id,
        leadId: lead.id,
        channel: record.channel,
        draft: record.draft,
        finalText: record.finalText,
        status: status
      })
      await loadGrowth(type)
      toast(t('common.saved'), 'ok')
      openLeadDetail(lead.id, type)
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteOutreach (lead, type, record) {
    try {
      await api('outreach/delete', { id: record.id })
      await loadGrowth(type)
      toast(t('common.deleted'), 'ok')
      openLeadDetail(lead.id, type)
    } catch (error) { reportError(t('common.error'), error) }
  }

  function openFollowUpForm (lead, type) {
    var due = new Date(Date.now() + 86400000)
    openForm({
      title: t('growth.addFollowUp') + ' · ' + lead.name,
      submitText: t('common.save'),
      fields: [
        { name: 'dueAt', label: t('growth.dueAt'), value: due.toISOString().slice(0, 16) },
        { name: 'note', label: t('growth.followUpNote'), type: 'textarea', value: '', full: true }
      ],
      onSubmit: async function (values) {
        await api('followup/save', { leadId: lead.id, dueAt: values.dueAt, note: values.note, status: 'PENDING' })
        await loadGrowth(type)
        toast(t('common.saved'), 'ok')
        openLeadDetail(lead.id, type)
      }
    })
  }

  async function completeFollowUp (lead, type, record) {
    try {
      await api('followup/save', {
        id: record.id,
        leadId: lead.id,
        dueAt: record.dueAt,
        note: record.note,
        status: 'DONE'
      })
      await loadGrowth(type)
      toast(t('common.saved'), 'ok')
      openLeadDetail(lead.id, type)
    } catch (error) { reportError(t('common.error'), error) }
  }

  async function deleteFollowUp (lead, type, record) {
    try {
      await api('followup/delete', { id: record.id })
      await loadGrowth(type)
      toast(t('common.deleted'), 'ok')
      openLeadDetail(lead.id, type)
    } catch (error) { reportError(t('common.error'), error) }
  }

  function googleProspectPanel () {
    var serp = (S.state && S.state.serpKey) || {}
    return h('div', { class: 'panel' },
      h('h3', { style: 'margin:0 0 6px' }, t('growth.googleQuery')),
      h('p', { class: 'muted', style: 'margin:0 0 10px' }, t('growth.googleHint')),
      serp.configured
        ? h('div', { class: 'notice' }, t('growth.serpReady', { masked: serp.masked || '' }))
        : h('div', { class: 'notice warn' },
          h('div', null, t('growth.serpNeedKey')),
          h('div', { class: 'toolbar', style: 'margin:8px 0 0' },
            h('button', { class: 'btn', onclick: openSettingsView }, t('growth.serpGoSettings')),
            h('a', { class: 'btn', href: 'https://serpapi.com/manage-api-key', target: '_blank', rel: 'noreferrer' }, t('growth.serpOpenSite')))),
      h('div', { class: 'field full' },
        h('textarea', {
          rows: 5,
          placeholder: t('growth.googleQueryPlaceholder'),
          value: S.googleQuery,
          oninput: function (event) { S.googleQuery = event.target.value }
        })),
      h('div', { class: 'toolbar', style: 'margin-top:12px' },
        h('label', { class: 'ai-model' }, t('growth.googleMax'),
          h('input', {
            type: 'number',
            min: 1,
            max: 20,
            value: S.googleMax,
            style: 'width:84px',
            onchange: function (event) { S.googleMax = Math.max(1, Math.min(20, Number(event.target.value) || 10)) }
          })),
        inlineModelSelect(),
        h('div', { class: 'spacer' }),
        h('button', {
          class: 'btn primary',
          disabled: S.googleLoading,
          onclick: function () { void runGoogleProspect() }
        }, S.googleLoading ? t('growth.googleSearching') : t('growth.googleSearch'))
      ),
      acqTaskList(),
      S.googleResults ? googleResultsView() : null
    )
  }

  function openSettingsView () {
    if (S.view === 'feature' && (S.state.features || []).some(function (item) { return item.id === S.feature })) {
      S.settingsSection = S.feature
    }
    S.view = 'settings'
    S.conn.detail = null
    render()
  }

  /** 提交 Google 潜客任务：变成后台持续执行的任务卡，面板轮询进度。 */
  async function runGoogleProspect () {
    if (!S.googleQuery.trim()) { toast(t('modal.required'), 'error'); return }
    if (!S.aiModel) { toast(t('ai.modelMissing'), 'error'); return }
    var serp = (S.state && S.state.serpKey) || {}
    if (!serp.configured) { toast(t('growth.serpNeedKey'), 'error'); return }
    S.googleLoading = true
    render()
    try {
      await api('acq/task/start', {
        kind: 'GOOGLE_PROSPECT',
        prompt: S.googleQuery,
        channelKeys: ['google'],
        maxResults: S.googleMax,
        model: S.aiModel
      })
      S.googleResults = null
      await loadAcqTasks()
      toast(t('acq.taskStarted'), 'ok')
    } catch (error) {
      reportError(t('common.error'), error)
    } finally {
      S.googleLoading = false
      render()
    }
  }

  function googleProcessView (result) {
    var queries = result.searchQueries || []
    var pages = result.pagesReadSummary || []
    if (!queries.length && !pages.length) return null
    return h('div', { class: 'panel', style: 'margin-bottom:12px' },
      h('h3', { style: 'margin:0 0 6px' }, t('growth.googleProcess')),
      queries.length
        ? h('div', null,
          h('strong', null, t('growth.googleSearchQueries')),
          h('ul', { class: 'summary-list' }, queries.map(function (query) { return h('li', null, query) })))
        : null,
      h('div', null, t('growth.googlePagesRead', { count: result.pagesRead || 0 })),
      pages.length
        ? h('ul', { class: 'summary-list' }, pages.map(function (page) {
          return h('li', null, (page.title || page.url) + ' · ' + t('growth.googlePageChars', { count: page.chars || 0 }))
        }))
        : null
    )
  }

  function googleResultsView () {
    var result = S.googleResults
    var candidates = result.candidates || []
    var sources = result.sources || []
    return h('div', null,
      result.warning ? h('div', { class: 'notice warn' }, t('growth.googleWarning', { message: result.warning })) : null,
      googleProcessView(result),
      result.answer ? h('div', { class: 'notice' }, h('strong', null, t('growth.answer')), h('div', null, result.answer)) : null,
      candidates.length ? h('div', null,
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t('growth.googleCandidates')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn primary', onclick: function () { void importGoogleLeads(candidates) } }, t('growth.importAll'))
        ),
        table([
          { title: t('growth.name'), render: function (row) { return (row.name || '') + (row.company ? ' · ' + row.company : '') } },
          { title: t('growth.category'), key: 'category' },
          { title: t('growth.contact'), key: 'contact' },
          { title: t('growth.notes'), key: 'notes', class: 'cell-wrap' },
          {
            title: t('common.actions'),
            render: function (row) {
              return h('button', { class: 'btn small', onclick: function () { void importGoogleLeads([row]) } }, t('growth.importOne'))
            }
          }
        ], candidates)
      ) : h('div', { class: 'notice' }, t('growth.noResults')),
      sources.length ? h('div', null,
        h('h3', { class: 'section-title' }, t('growth.sources')),
        table([
          { title: t('growth.name'), render: function (row) { return h('a', { href: safeHref(row.url), target: '_blank', rel: 'noreferrer' }, row.title || row.url) } },
          { title: t('growth.notes'), key: 'snippet', class: 'cell-wrap' },
          {
            title: t('common.actions'),
            render: function (row) {
              return h('button', {
                class: 'btn small',
                onclick: function () {
                  void importGoogleLeads([{
                    name: row.title || row.url,
                    profileUrl: row.url,
                    notes: row.snippet || ''
                  }])
                }
              }, t('growth.importOne'))
            }
          }
        ], sources)
      ) : null
    )
  }

  function connectionsPanel () {
    var meta = S.conn.meta
    if (!meta) {
      if (!S.conn.metaLoading) void loadConnectionsMeta()
      return h('div', { class: 'panel' }, h('div', { class: 'notice' }, t('conn.loadingMeta')))
    }
    var platformKey = meta.platformKey || {}
    if (meta.error) {
      return h('div', { class: 'panel' },
        h('h3', null, t('conn.title')),
        h('div', { class: 'notice error' }, meta.error),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn', disabled: S.conn.metaLoading, onclick: function () { void reloadConnectionsMeta() } }, S.conn.metaLoading ? t('conn.loadingMeta') : t('common.refresh'))))
    }
    if (!platformKey.configured) {
      return h('div', { class: 'panel' },
        h('h3', null, t('conn.title')),
        h('div', { class: 'notice warn' }, t('conn.needKey')),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn', disabled: S.conn.metaLoading, onclick: function () { void reloadConnectionsMeta() } }, S.conn.metaLoading ? t('conn.loadingMeta') : t('common.refresh'))))
    }
    var categories = meta.categories || []
    var dictionaryIssues = (meta.dictionaries && meta.dictionaries.issues) || []
    return h('div', { class: 'panel' },
      h('div', { class: 'toolbar' },
        h('h3', { style: 'margin:0' }, t('conn.title')),
        h('div', { class: 'spacer' }),
        S.conn.loading ? h('span', { class: 'muted' }, t('conn.loading')) : null,
        h('span', { class: 'muted' }, t('conn.total', { count: S.conn.total || 0 }))),
      h('div', { class: 'tabs' }, categories.map(function (item) {
        return h('button', {
          class: 'tab ' + (S.conn.category === item.value ? 'active' : ''),
          disabled: S.conn.loading,
          onclick: function () { void switchConnectionCategory(item.value) }
        }, item.label)
      })),
      dictionaryIssues.length ? h('div', { class: 'notice warn' }, dictionaryIssues.map(function (issue) { return issue.message }).join('；')) : null,
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('conn.searchPlaceholder'),
          value: S.conn.keyword,
          style: 'flex:1;min-width:220px',
          onchange: function (event) { S.conn.keyword = event.target.value.trim() }
        }),
        h('button', { class: 'btn primary', disabled: S.conn.loading, onclick: function () { S.conn.page = 1; void loadConnections() } }, S.conn.loading ? t('conn.loading') : t('conn.search')),
        h('button', { class: 'btn', onclick: function () { S.conn.filtersOpen = !S.conn.filtersOpen; render() } }, S.conn.filtersOpen ? t('conn.hideFilters') : t('conn.moreFilters'))),
      S.conn.filtersOpen ? connectionFilters(meta) : null,
      S.conn.error ? h('div', { class: 'notice error' }, S.conn.error) : null,
      S.conn.loading ? h('div', { class: 'notice' }, t('conn.loading')) : connectionResults(),
      connectionPager()
    )
  }

  function connectionFilters (meta) {
    var dictionaries = (meta.dictionaries && meta.dictionaries.options) || {}
    var locations = meta.locations || []
    var cities = ((locations.filter(function (row) { return row.value === S.conn.province })[0] || {}).children) || []
    var isMarketing = S.conn.category === 'marketing'
    var node = h('div', { class: 'form-grid', style: 'margin:12px 0' },
      h('div', { class: 'field' },
        h('label', null, t('conn.province')),
        singleSelect([{ value: '', label: t('conn.allProvinces') }].concat(locations.map(function (row) { return { value: row.value, label: row.label } })), S.conn.province, function (value) {
          S.conn.province = value
          S.conn.city = ''
          S.conn.page = 1
          void loadConnections()
        })),
      h('div', { class: 'field' },
        h('label', null, t('conn.city')),
        singleSelect([{ value: '', label: t('conn.allCities') }].concat(cities.map(function (row) { return { value: row.value, label: row.label } })), S.conn.city, function (value) {
          S.conn.city = value
          S.conn.page = 1
          void loadConnections()
        })),
      isMarketing ? multiField(t('conn.platform'), dictionaryOptions(dictionaries.channels), S.conn.filters.channels, function (values) { S.conn.filters.channels = values; S.conn.page = 1; void loadConnections() }) : null,
      isMarketing ? multiField(t('conn.talentCategory'), dictionaryOptions(dictionaries.talentCategories), S.conn.filters.talentCategories, function (values) { S.conn.filters.talentCategories = values; S.conn.page = 1; void loadConnections() }) : null,
      isMarketing ? multiField(t('conn.talentType'), dictionaryOptions(dictionaries.talentTypes), S.conn.filters.talentTypes, function (values) { S.conn.filters.talentTypes = values; S.conn.page = 1; void loadConnections() }) : null,
      isMarketing ? multiField(t('conn.serviceScenario'), dictionaryOptions(dictionaries.serviceScenarios), S.conn.filters.serviceScenarios, function (values) { S.conn.filters.serviceScenarios = values; S.conn.page = 1; void loadConnections() }) : null,
      isMarketing ? multiField(t('conn.identityType'), dictionaryOptions(dictionaries.identityTypes), S.conn.filters.identityTypes, function (values) { S.conn.filters.identityTypes = values; S.conn.page = 1; void loadConnections() }) : null,
      isMarketing ? connectionNumberField(t('conn.followersRange'), S.conn.filters.minFollowers, S.conn.filters.maxFollowers, function (min, max) {
        S.conn.filters.minFollowers = min; S.conn.filters.maxFollowers = max; S.conn.page = 1; void loadConnections()
      }) : null,
      isMarketing ? h('div', { class: 'field' },
        h('label', null, t('conn.minScore')),
        singleSelect([{ value: '', label: t('conn.anyScore') }, { value: '3', label: '3.0+' }, { value: '4', label: '4.0+' }, { value: '4.5', label: '4.5+' }], S.conn.filters.minScore, function (value) {
          S.conn.filters.minScore = value; S.conn.page = 1; void loadConnections()
        })) : null,
      S.conn.category === 'community' ? multiField(t('conn.associationType'), dictionaryOptions(dictionaries.associationTypes), S.conn.filters.associationTypes, function (values) { S.conn.filters.associationTypes = values; S.conn.page = 1; void loadConnections() }) : null,
      S.conn.category === 'community' ? multiField(t('conn.businessCategory'), dictionaryOptions(dictionaries.marketCategories), S.conn.filters.categoryKeys, function (values) { S.conn.filters.categoryKeys = values; S.conn.page = 1; void loadConnections() }) : null,
      S.conn.category === 'community' ? connectionNumberField(t('conn.membersRange'), S.conn.filters.minMembers, S.conn.filters.maxMembers, function (min, max) {
        S.conn.filters.minMembers = min; S.conn.filters.maxMembers = max; S.conn.page = 1; void loadConnections()
      }) : null,
      h('div', { class: 'field' },
        h('label', null, t('conn.sort')),
        singleSelect([
          { value: 'latest', label: t('conn.sortLatest') },
          { value: 'followers', label: t('conn.sortFollowers') },
          { value: 'score', label: t('conn.sortScore') },
          { value: 'members', label: t('conn.sortMembers') }
        ], S.conn.filters.sort, function (value) {
          S.conn.filters.sort = value; S.conn.page = 1; void loadConnections()
        })),
      h('div', { class: 'field full' },
        h('div', { class: 'toolbar', style: 'margin:0' },
          h('button', { class: 'btn', disabled: S.conn.loading, onclick: clearConnectionFilters }, t('conn.clearFilters')))))
    // 筛选变化会立即触发列表请求；请求在途时整组控件禁用，避免重复触发。
    ;(node.querySelectorAll('select, input, button')).forEach(function (control) { control.disabled = Boolean(S.conn.loading) })
    return node
  }

  function dictionaryOptions (items) {
    return (items || []).map(function (item) { return { value: item.key, label: item.label } })
  }

  function multiField (label, options, value, onChange) {
    var select = h('select', {
      multiple: true,
      size: 4,
      onchange: function (event) {
        onChange(Array.from(event.target.selectedOptions).map(function (option) { return option.value }))
      }
    })
    ;(options || []).forEach(function (option) {
      var node = h('option', { value: option.value }, option.label)
      if ((value || []).indexOf(option.value) >= 0) node.selected = true
      select.appendChild(node)
    })
    return h('div', { class: 'field' }, h('label', null, label), select)
  }

  function connectionNumberField (label, minValue, maxValue, onChange) {
    var minInput = h('input', { type: 'number', min: 0, value: minValue, placeholder: t('conn.min'), onchange: function (event) { onChange(event.target.value, maxValue) } })
    var maxInput = h('input', { type: 'number', min: 0, value: maxValue, placeholder: t('conn.max'), onchange: function (event) { onChange(minValue, event.target.value) } })
    return h('div', { class: 'field' }, h('label', null, label), h('div', { class: 'toolbar', style: 'margin:0' }, minInput, maxInput))
  }

  function connectionResults () {
    var rows = S.conn.list || []
    if (!rows.length) return h('div', { class: 'notice' }, t('conn.noResults'))
    return table([
      {
        title: t('growth.name'),
        class: 'cell-wrap',
        render: function (row) {
          return h('div', null,
            h('div', { class: 'cell-strong' }, row.name),
            h('div', { class: 'muted' }, row.headline || row.description || row.category))
        }
      },
      { title: t('growth.platform'), render: function (row) { return row.channel || '—' } },
      {
        title: t('conn.metric'),
        render: function (row) {
          if (row.category === 'community' && row.memberCount) return t('conn.members', { count: row.memberCount })
          return row.followers ? t('conn.followers', { count: row.followers }) : '—'
        }
      },
      { title: t('conn.region'), render: function (row) { return [row.province, row.city].filter(Boolean).join(' · ') || '—' } },
      {
        title: t('common.actions'),
        class: 'actions-cell',
        render: function (row) {
          return h('div', { class: 'toolbar', style: 'margin:0' },
            h('button', { class: 'btn small primary', disabled: Boolean(S.conn.addingId), onclick: function () { void addConnectionCreator(row) } }, S.conn.addingId === row.id ? t('conn.adding') : t('conn.add')),
            h('button', { class: 'btn small', onclick: function () { void openConnectionDetail(row) } }, t('growth.detail')))
        }
      }
    ], rows)
  }

  function connectionPager () {
    var pageSize = S.conn.pageSize || 9
    var pages = Math.max(1, Math.ceil((S.conn.total || 0) / pageSize))
    var sizeSelect = singleSelect([{ value: '9', label: '9' }, { value: '18', label: '18' }, { value: '36', label: '36' }], String(pageSize), function (value) {
      S.conn.pageSize = Number(value) || 9
      S.conn.page = 1
      void loadConnections()
    })
    sizeSelect.disabled = Boolean(S.conn.loading)
    return h('div', { class: 'toolbar', style: 'margin-top:12px' },
      h('button', { class: 'btn', disabled: S.conn.loading || S.conn.page <= 1, onclick: function () { S.conn.page -= 1; void loadConnections() } }, t('conn.prev')),
      h('span', { class: 'muted' }, S.conn.loading ? t('conn.loading') : S.conn.page + ' / ' + pages),
      h('button', { class: 'btn', disabled: S.conn.loading || S.conn.page >= pages, onclick: function () { S.conn.page += 1; void loadConnections() } }, t('conn.next')),
      h('div', { class: 'spacer' }),
      h('span', { class: 'muted' }, t('conn.perPage')),
      sizeSelect)
  }

  async function reloadConnectionsMeta () {
    await loadConnectionsMeta()
    await loadConnections()
  }

  async function switchConnectionCategory (category) {
    if (S.conn.category === category) return
    S.conn.category = category
    S.conn.page = 1
    S.conn.list = null
    S.conn.total = 0
    // loadConnections 先置 loading 并立即 render，切换分类马上就能看到加载态。
    await loadConnections()
  }

  function clearConnectionFilters () {
    S.conn.keyword = ''
    S.conn.province = ''
    S.conn.city = ''
    S.conn.filters = {
      channels: [], talentCategories: [], talentTypes: [], serviceScenarios: [], identityTypes: [],
      associationTypes: [], categoryKeys: [], minFollowers: '', maxFollowers: '', minScore: '', minMembers: '', maxMembers: '', sort: 'latest'
    }
    S.conn.page = 1
    void loadConnections()
  }

  function loadConnectionsMeta () {
    if (S.conn.metaPending) return S.conn.metaPending
    var seq = ++S.conn.metaSeq
    S.conn.metaLoading = true
    var task = api('connections/meta').then(function (meta) {
      if (seq !== S.conn.metaSeq) return
      S.conn.meta = meta
    }, function (error) {
      if (seq !== S.conn.metaSeq) return
      S.conn.meta = { categories: [], dictionaries: { options: {}, issues: [] }, locations: [], platformKey: { configured: false }, error: error.message || String(error) }
    }).then(function () {
      if (seq !== S.conn.metaSeq) return
      S.conn.metaLoading = false
      S.conn.metaPending = null
      render()
    })
    S.conn.metaPending = task
    return task
  }

  async function loadConnections () {
    if (!S.conn.meta || !(S.conn.meta.platformKey && S.conn.meta.platformKey.configured)) {
      // 没有可查询的身份时不留下永久加载态。
      if (S.conn.loading) {
        S.conn.loading = false
        render()
      }
      return
    }
    // 请求序号守卫：晚返回的旧请求不得覆盖新结果。
    var seq = ++S.conn.seq
    S.conn.loading = true
    S.conn.error = ''
    render()
    var params = new URLSearchParams()
    params.set('category', S.conn.category)
    params.set('page', String(S.conn.page))
    params.set('pageSize', String(S.conn.pageSize))
    ;[['keyword', S.conn.keyword], ['province', S.conn.province], ['city', S.conn.city], ['sort', S.conn.filters.sort]].forEach(function (pair) {
      if (pair[1]) params.set(pair[0], pair[1])
    })
    var filters = S.conn.filters
    var arrays = S.conn.category === 'marketing'
      ? [['channel', filters.channels], ['talentCategory', filters.talentCategories], ['talentType', filters.talentTypes], ['serviceScenario', filters.serviceScenarios], ['identityType', filters.identityTypes]]
      : [['associationType', filters.associationTypes], ['categoryKey', filters.categoryKeys]]
    arrays.forEach(function (pair) {
      (pair[1] || []).forEach(function (value) { params.append(pair[0], value) })
    })
    var numbers = S.conn.category === 'marketing'
      ? [['minFollowers', filters.minFollowers], ['maxFollowers', filters.maxFollowers], ['minScore', filters.minScore]]
      : [['minMembers', filters.minMembers], ['maxMembers', filters.maxMembers]]
    numbers.forEach(function (pair) {
      if (pair[1] !== '' && pair[1] !== undefined && pair[1] !== null) params.set(pair[0], String(pair[1]))
    })
    try {
      var result = await api('connections?' + params.toString())
      if (seq !== S.conn.seq) return
      S.conn.list = result.list || []
      S.conn.total = result.total || 0
    } catch (error) {
      if (seq !== S.conn.seq) return
      S.conn.error = error.message || String(error)
      S.conn.list = []
      S.conn.total = 0
    } finally {
      if (seq === S.conn.seq) {
        S.conn.loading = false
        render()
      }
    }
  }

  async function addConnectionCreator (row) {
    // 同一资源在途时不再重复提交。
    if (S.conn.addingId) return
    S.conn.addingId = row.id
    render()
    try {
      var result = await api('connections/add', {
        resourceId: row.id,
        sourceType: row.sourceType,
        name: row.name,
        company: row.headline,
        channel: row.channel,
        category: (row.tags || [])[0] || '',
        followers: row.followers || 0,
        tags: (row.tags || []).join(','),
        description: row.description,
        headline: row.headline
      })
      await loadGrowth('KOL')
      if (result.warning) toast(t('conn.addedWithWarning', { message: result.warning }), 'warn')
      else toast(t('conn.added', { name: row.name }), 'ok')
    } catch (error) { reportError(t('common.error'), error) } finally {
      S.conn.addingId = ''
      render()
    }
  }

  async function openConnectionDetail (row) {
    pushDetail({ kind: 'connection', row: row, contact: null, error: '' })
    var page = S.detail
    try {
      var contact = await api('connections/contact?sourceType=' + encodeURIComponent(row.sourceType) + '&resourceId=' + encodeURIComponent(row.id))
      page.contact = contact
    } catch (error) {
      page.error = error.message || String(error)
    }
    // 页面可能已被返回关掉；只在它还开着时重绘。
    if (S.detail === page) render()
  }

  function connectionDetailPage (detail) {
    var row = detail.row
    var contact = detail.contact
    var body = contact
      ? h('div', { class: 'form-grid' },
        infoField('微信', contact.wechat),
        infoField(t('growth.phone'), contact.phone),
        infoField(t('growth.email'), contact.email),
        (!contact.wechat && !contact.phone && !contact.email) ? h('div', { class: 'notice' }, t('conn.noContact')) : null)
      : detail.error
        ? h('div', { class: 'notice warn' }, detail.error)
        : h('div', { class: 'notice' }, t('conn.contactLoading'))
    return h('div', { class: 'panel' },
      h('div', { class: 'form-grid' },
        infoField(t('growth.platform'), row.channel),
        infoField(t('growth.category'), (row.tags || []).join(' / ')),
        infoField(t('conn.region'), [row.province, row.city].filter(Boolean).join(' · ')),
        h('div', { class: 'field full' }, h('label', null, t('growth.notes')), h('div', { class: 'muted' }, row.description || row.headline || '—'))),
      body,
      h('div', { class: 'toolbar', style: 'margin-top:12px' },
        h('button', { class: 'btn primary', disabled: Boolean(S.conn.addingId), onclick: function () { void addConnectionCreator(row) } }, S.conn.addingId === row.id ? t('conn.adding') : t('conn.add')))
    )
  }

  async function importGoogleLeads (rows, type) {
    if (!rows || !rows.length) return
    var target = type || 'GOOGLE'
    try {
      var result = await api('lead/import', { type: target, leads: rows })
      await loadGrowth(target)
      toast(t('growth.imported', { created: result.created || 0, skipped: result.skipped || 0 }), 'ok')
      render()
    } catch (error) { reportError(t('common.error'), error) }
  }

  /**
   * 自媒体运营面板视图（素材库 / 文案提取与 AI 拆解）。
   *
   * 以脚本形式并入 marketing-app.js 的 IIFE：依赖同一作用域里的 S、h、api、t、
   * toast、reportError、downloadText、confirmDialog、openForm、render。
   * 样式只用 marketing-panel.css 已有的 class 体系。
   */

  function creatorState () { return S.creator }

  function creatorData () {
    var creator = creatorState()
    return creator.state || {
      presets: [],
      modelCatalog: { providers: [] },
      counts: { materials: 0, assets: 0, records: 0 },
      publishStatuses: [
        { value: 'draft', label: t('creator.status.draft') },
        { value: 'ready', label: t('creator.status.ready') },
        { value: 'published', label: t('creator.status.published') },
        { value: 'archived', label: t('creator.status.archived') }
      ],
      platforms: []
    }
  }

  /** ISO 时间 → datetime-local 输入框的值（按本机时区显示，提交时再转回 ISO）。 */
  function datetimeLocal (iso) {
    if (!iso) return ''
    var at = new Date(iso)
    if (isNaN(at.getTime())) return ''
    var pad = function (value) { return String(value).padStart(2, '0') }
    return at.getFullYear() + '-' + pad(at.getMonth() + 1) + '-' + pad(at.getDate()) + 'T' + pad(at.getHours()) + ':' + pad(at.getMinutes())
  }

  async function creatorBootstrap () {
    var creator = creatorState()
    try {
      creator.state = await api('creator/state')
      if (!creator.analyze.preset && creator.state.presets && creator.state.presets.length) {
        creator.analyze.preset = creator.state.presets[0].key
      }
    } catch (error) {
      reportError(t('common.error'), error)
    }
    await Promise.all([loadCreatorMaterials(), loadCreatorAssets(), loadCreatorRecords()])
  }

  function creatorQueryString () {
    var query = creatorState().query
    var parts = []
    ;['source', 'kind', 'from', 'to', 'keyword'].forEach(function (key) {
      if (query[key]) parts.push(key + '=' + encodeURIComponent(query[key]))
    })
    parts.push('page=' + query.page)
    parts.push('pageSize=' + query.pageSize)
    return parts.join('&')
  }

  async function loadCreatorMaterials () {
    var creator = creatorState()
    try {
      creator.page = await api('creator/materials?' + creatorQueryString())
    } catch (error) {
      reportError(t('common.error'), error)
    }
  }

  async function loadCreatorAssets () {
    var creator = creatorState()
    try {
      var result = await api('creator/assets')
      creator.assets = (result && result.items) || []
    } catch (error) {
      creator.assets = []
    }
  }

  async function creatorRefresh () {
    await Promise.all([loadCreatorMaterials(), loadCreatorAssets()])
    render()
  }

  // ── 发布台账 ────────────────────────────────────────────────────────────
  // 一条记录只保存平台 code/label、素材 id 与拆解结果 id；平台账号与
  // 发布地址仍由分发模块管理，这里只登记「发什么、发到哪、结果如何」。

  function creatorLedgerQueryString () {
    var query = creatorState().ledgerQuery
    var parts = []
    ;['status', 'platform', 'keyword'].forEach(function (key) {
      if (query[key]) parts.push(key + '=' + encodeURIComponent(query[key]))
    })
    parts.push('page=' + query.page)
    parts.push('pageSize=' + query.pageSize)
    return parts.join('&')
  }

  async function loadCreatorRecords () {
    var creator = creatorState()
    creator.ledgerError = ''
    try {
      var result = await api('creator/records?' + creatorLedgerQueryString())
      // 宿主旧版本可能还没有这个接口：响应不是分页结果时按「不支持」提示，不留白屏。
      if (!result || !Array.isArray(result.items)) throw new Error(t('creator.ledgerUnavailable'))
      creator.ledgerPage = result
    } catch (error) {
      // 列表失败保留可操作提示，不把整页打成白屏。
      creator.ledgerError = error && error.message ? error.message : String(error)
      creator.ledgerPage = { items: [], total: 0, page: 1, pages: 1 }
    }
  }

  async function creatorLedgerRefresh () {
    await loadCreatorRecords()
    render()
  }

  function creatorPlatformOptions (withAll) {
    var platforms = creatorData().platforms || []
    return (withAll ? [{ value: '', label: t('common.all') }] : []).concat(platforms.map(function (item) {
      return { value: item.code, label: item.label || item.code }
    }))
  }

  function creatorStatusOptions (withAll) {
    var statuses = creatorData().publishStatuses || []
    return (withAll ? [{ value: '', label: t('common.all') }] : []).concat(statuses.map(function (item) {
      return { value: item.value, label: t('creator.status.' + item.value) || item.label }
    }))
  }

  function creatorStatusBadge (status) {
    var tone = status === 'published' ? 'green' : status === 'ready' ? 'sky' : status === 'archived' ? 'gray' : 'orange'
    return badge(t('creator.status.' + status) || status, tone)
  }

  /** 记录详情：完整字段 + 编辑 / 删除 / 导出。 */
  function openCreatorRecord (id) {
    var creator = creatorState()
    creator.record = null
    creator.recordError = ''
    var root = document.getElementById('modal-root')
    clear(root)
    var body = h('div', null, h('div', { class: 'notice' }, t('creator.loading')))
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal', style: 'max-width:720px' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, t('creator.recordDetail')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: function () { clear(root) } }, t('common.close'))),
        body))
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) clear(root) })
    root.appendChild(backdrop)
    api('creator/record?id=' + id).then(function (detail) {
      creator.record = detail
      clear(body)
      body.appendChild(h('div', { class: 'form-grid' },
        infoField(t('creator.recordTitle'), detail.title),
        infoField(t('creator.platform'), detail.platform && (detail.platform.label || detail.platform.code) || t('common.none')),
        infoField(t('creator.status'), creatorStatusBadge(detail.status)),
        infoField(t('creator.plannedAt'), detail.plannedAt || t('common.none')),
        infoField(t('creator.materialRef'), detail.materialId ? '#' + detail.materialId + (detail.materialTitle ? ' ' + detail.materialTitle : '') : t('common.none')),
        infoField(t('creator.assetRef'), detail.assetId ? '#' + detail.assetId + (detail.assetTitle ? ' ' + detail.assetTitle : '') : t('common.none')),
        infoField(t('creator.publishUrl'), detail.url
          ? (safeHref(detail.url)
            ? h('a', { href: safeHref(detail.url), target: '_blank', rel: 'noreferrer noopener' }, detail.url)
            : h('span', { class: 'muted' }, detail.url))
          : t('common.none')),
        infoField(t('creator.updatedAt'), detail.updatedAt)))
      body.appendChild(h('div', { class: 'field full', style: 'margin-top:12px' },
        h('label', null, t('creator.summary')),
        h('div', { class: 'muted', style: 'white-space:pre-wrap' }, detail.summary || t('common.none'))))
      if (detail.note) {
        body.appendChild(h('div', { class: 'notice' }, t('creator.note') + '：' + detail.note))
      }
      body.appendChild(h('div', { class: 'toolbar', style: 'margin-top:12px' },
        h('button', { class: 'btn primary', onclick: function () { clear(root); openCreatorRecordForm(detail) } }, t('common.edit')),
        h('button', { class: 'btn danger', onclick: function () {
          confirmDialog(t('common.delete'), detail.title).then(function (ok) {
            if (!ok) return null
            return api('creator/record/delete', { id: detail.id }).then(function () { toast(t('creator.recordDeleted'), 'ok'); clear(root); return creatorLedgerRefresh() })
          }).catch(function (error) { reportError(t('common.error'), error) })
        } }, t('common.delete')),
        h('div', { class: 'spacer' }),
        ['md', 'txt', 'json', 'csv'].map(function (format) {
          return h('button', {
            class: 'btn small',
            onclick: function () {
              api('creator/record/export', { id: detail.id, format: format })
                .then(function (file) { downloadText(file.fileName, file.content, 'text/plain;charset=utf-8') })
                .catch(function (error) { reportError(t('common.error'), error) })
            }
          }, t('creator.export') + ' ' + format.toUpperCase())
        })))
    }).catch(function (error) {
      clear(body)
      creator.recordError = error && error.message ? error.message : String(error)
      body.appendChild(h('div', null,
        h('div', { class: 'notice error' }, creator.recordError),
        h('button', { class: 'btn', onclick: function () { openCreatorRecord(id) } }, t('common.retry'))))
    })
  }

  /** 新建 / 编辑一条发布记录。 */
  function openCreatorRecordForm (row) {
    var editing = row || null
    var platformOptions = creatorPlatformOptions(false)
    var current = editing && editing.platform ? editing.platform : null
    // 已用过的平台来自台账本身；平台清单随记录增长，不读分发模块的配置。
    // 旧记录里的平台若已不在清单中，仍保留为可选项，编辑时不丢平台。
    if (current && current.code && !platformOptions.some(function (item) { return item.value === current.code })) {
      platformOptions = platformOptions.concat([{ value: current.code, label: current.label || current.code }])
    }
    var formState = { plannedInput: null }
    var fields = [
      { name: 'title', label: t('creator.recordTitle'), value: editing ? editing.title : '', required: true },
      { name: 'platform', label: t('creator.platform'), type: 'select', value: current ? current.code : '', options: [{ value: '', label: t('common.none') }].concat(platformOptions) },
      { name: 'status', label: t('creator.status'), type: 'select', value: editing ? editing.status : 'draft', options: creatorStatusOptions(false) },
      { name: 'plannedAt', label: t('creator.plannedAt'), type: 'custom', render: function () {
        var input = h('input', { type: 'datetime-local' })
        if (editing && editing.plannedAt) input.value = datetimeLocal(editing.plannedAt)
        formState.plannedInput = input
        return input
      }, getter: function () { return formState.plannedInput ? formState.plannedInput.value : '' } },
      { name: 'url', label: t('creator.publishUrl'), value: editing ? editing.url : '', placeholder: 'https://' },
      { name: 'summary', label: t('creator.summary'), type: 'textarea', value: editing ? editing.summary : '', full: true },
      { name: 'note', label: t('creator.note'), type: 'textarea', value: editing ? editing.note : '', full: true }
    ]
    openForm({
      title: editing ? t('creator.recordEdit') : t('creator.recordNew'),
      fields: fields,
      submitText: t('common.save'),
      onSubmit: function (values) {
        var platform = platformOptions.filter(function (item) { return item.value === values.platform })[0]
        var payload = {
          title: values.title,
          platform: platform ? { code: platform.value, label: platform.label } : { code: '', label: '' },
          status: values.status,
          plannedAt: values.plannedAt,
          url: values.url,
          summary: values.summary,
          note: values.note
        }
        var request = editing
          ? api('creator/record/update', Object.assign({ id: editing.id }, payload))
          : api('creator/record/create', payload)
        return request.then(function () {
          toast(t('common.saved'), 'ok')
          return creatorLedgerRefresh()
        })
      }
    })
  }

  /** 一键导出当前筛选结果。 */
  function creatorExportRecords (format) {
    var query = creatorState().ledgerQuery
    api('creator/record/export', { format: format, status: query.status, platform: query.platform, keyword: query.keyword })
      .then(function (file) { downloadText(file.fileName, file.content, 'text/plain;charset=utf-8') })
      .catch(function (error) { reportError(t('common.error'), error) })
  }

  /** 发布台账：筛选条 + 分页表格 + 详情 + 导出；空态 / 加载 / 错误都可操作。 */
  function creatorLedgerShell () {
    var creator = creatorState()
    var page = creator.ledgerPage
    var query = creator.ledgerQuery
    var error = creator.ledgerError
    var exportButtons = ['md', 'txt', 'json', 'csv'].map(function (format) {
      return h('button', { class: 'btn small', disabled: !page || !page.total, onclick: function () { creatorExportRecords(format) } },
        t('creator.export') + ' ' + format.toUpperCase())
    })
    return h('main', { class: 'page' },
      h('section', { class: 'hero' },
        h('h2', { text: t('creator.ledgerTitle') }),
        h('p', { text: t('creator.ledgerHint') })),
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('creator.recordKeyword'),
          value: query.keyword,
          style: 'min-width:200px',
          onchange: function (event) { query.keyword = event.target.value.trim(); query.page = 1; void creatorLedgerRefresh() }
        }),
        singleSelect(creatorStatusOptions(true), query.status, function (value) { query.status = value; query.page = 1; void creatorLedgerRefresh() }),
        singleSelect(creatorPlatformOptions(true), query.platform, function (value) { query.platform = value; query.page = 1; void creatorLedgerRefresh() }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', disabled: !creator.assets.length, onclick: function () {
          if (!creator.assets.length) { toast(t('creator.noAssets'), 'error'); return }
          // 拆解结果放在「文案提取与 AI 拆解」页；这里直接列出最新的几条供选择。
          openForm({
            title: t('creator.draftFromAsset'),
            fields: [{
              name: 'assetId',
              label: t('creator.assets'),
              type: 'select',
              required: true,
              options: creator.assets.map(function (item) { return { value: String(item.id), label: item.title + ' · ' + (item.presetLabel || '') } })
            }],
            submitText: t('creator.draftFromAsset'),
            onSubmit: function (values) {
              var asset = creator.assets.filter(function (item) { return String(item.id) === String(values.assetId) })[0]
              if (!asset) throw new Error(t('creator.noAssets'))
              return api('creator/record/draft', { assetId: asset.id, title: asset.title }).then(function (row) {
                toast(t('creator.draftSaved'), 'ok')
                return creatorLedgerRefresh().then(function () { openCreatorRecord(row.id) })
              })
            }
          })
        } }, t('creator.draftFromAsset')),
        h('button', { class: 'btn primary', onclick: function () { openCreatorRecordForm(null) } }, '＋ ' + t('creator.recordNew'))),
      h('div', { class: 'toolbar', style: 'margin-top:8px' },
        h('span', { class: 'muted' }, t('creator.exportHint')),
        h('div', { class: 'spacer' }),
        exportButtons),
      error
        ? h('div', { class: 'notice error' },
          h('div', null, error),
          h('button', { class: 'btn small', style: 'margin-top:8px', onclick: function () { void creatorLedgerRefresh() } }, t('common.retry')))
        : !page
          ? h('div', { class: 'notice' }, t('common.loading'))
          : h('div', null,
            table([
              { title: t('creator.recordTitle'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.title), h('div', { class: 'muted' }, (row.platform && (row.platform.label || row.platform.code)) || t('common.none'))) } },
              { title: t('creator.status'), render: function (row) { return creatorStatusBadge(row.status) } },
              { title: t('creator.plannedAt'), render: function (row) { return row.plannedAt ? row.plannedAt.slice(0, 16).replace('T', ' ') : t('common.none') } },
              { title: t('creator.publishUrl'), render: function (row) { var href = safeHref(row.url); return href ? h('a', { href: href, target: '_blank', rel: 'noreferrer noopener' }, t('creator.openLink')) : (row.url ? h('span', { class: 'muted' }, row.url) : t('common.none')) } },
              { title: t('common.actions'), class: 'actions-cell', render: function (row) {
                return h('div', { class: 'toolbar' },
                  h('button', { class: 'btn small', onclick: function () { openCreatorRecord(row.id) } }, t('creator.recordDetail')))
              } }
            ], page.items),
            h('div', { class: 'toolbar', style: 'margin-top:12px' },
              h('span', { class: 'muted' }, t('creator.page', { page: page.page, pages: page.pages, total: page.total })),
              h('div', { class: 'spacer' }),
              h('button', {
                class: 'btn small', disabled: page.page <= 1,
                onclick: function () { query.page = page.page - 1; void creatorLedgerRefresh() }
              }, t('creator.prev')),
              h('button', {
                class: 'btn small', disabled: page.page >= page.pages,
                onclick: function () { query.page = page.page + 1; void creatorLedgerRefresh() }
              }, t('creator.next'))),
            page.items.length ? null : h('div', { class: 'empty' }, t('creator.ledgerEmpty')))
    )
  }

  /** 上传文件：面板只上传内容，不读本机任意路径。 */
  function openCreatorUpload () {
    var root = document.getElementById('modal-root')
    clear(root)
    var fileInput = h('input', { type: 'file' })
    var titleInput = h('input', { type: 'text', placeholder: t('creator.pasteTitle') })
    var errorBox = h('div', { class: 'notice error', style: 'display:none' })
    var submit = h('button', { class: 'btn primary' }, t('creator.upload'))
    var cancel = h('button', { class: 'btn' }, t('common.cancel'))
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal', style: 'max-width:560px' },
        h('h3', null, t('creator.upload')),
        errorBox,
        h('div', { class: 'form-grid' },
          h('div', { class: 'field full' }, h('label', null, t('creator.upload')), fileInput),
          h('div', { class: 'field full' }, h('label', null, t('creator.pasteTitle')), titleInput)),
        h('div', { class: 'modal-actions' }, cancel, submit))
    )
    function close () { clear(root) }
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) close() })
    cancel.addEventListener('click', close)
    submit.addEventListener('click', function () {
      var file = fileInput.files && fileInput.files[0]
      if (!file) { errorBox.textContent = t('creator.needSource'); errorBox.style.display = ''; return }
      submit.disabled = true
      var reader = new FileReader()
      reader.onerror = function () {
        submit.disabled = false
        errorBox.textContent = t('common.error')
        errorBox.style.display = ''
      }
      reader.onload = function () {
        var raw = String(reader.result || '')
        var data = raw.slice(raw.indexOf(',') + 1)
        api('creator/register', { name: file.name, mime: file.type || '', data: data, title: titleInput.value })
          .then(function () { close(); toast(t('common.created'), 'ok'); return creatorRefresh() })
          .catch(function (error) {
            submit.disabled = false
            errorBox.textContent = error && error.message ? error.message : String(error)
            errorBox.style.display = ''
          })
      }
      reader.readAsDataURL(file)
    })
    root.appendChild(backdrop)
    fileInput.focus()
  }

  /** 粘贴文案：直接作为一条文本素材登记。 */
  function openCreatorPaste () {
    openForm({
      title: t('creator.paste'),
      fields: [
        { name: 'title', label: t('creator.pasteTitle') },
        { name: 'text', label: t('creator.editText'), type: 'textarea', required: true }
      ],
      submitText: t('creator.paste'),
      onSubmit: async function (values) {
        await api('creator/register', { name: (values.title || t('creator.pasteTitle')) + '.txt', mime: 'text/plain', text: values.text, title: values.title })
        toast(t('common.created'), 'ok')
        await creatorRefresh()
      }
    })
  }

  function openCreatorMaterial (row) {
    var creator = creatorState()
    creator.preview = null
    var root = document.getElementById('modal-root')
    clear(root)
    var body = h('div', null, h('div', { class: 'notice' }, t('creator.loading')))
    var backdrop = h('div', { class: 'modal-backdrop' },
      h('div', { class: 'modal' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0' }, row.title),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: function () { clear(root) } }, t('common.close'))),
        body)
    )
    backdrop.addEventListener('click', function (event) { if (event.target === backdrop) clear(root) })
    root.appendChild(backdrop)
    api('creator/material?id=' + row.id).then(function (detail) {
      creator.preview = detail
      clear(body)
      body.appendChild(h('div', { class: 'form-grid' },
        infoField(t('creator.materials'), row.fileName),
        infoField(t('common.all'), ((detail.file && detail.file.bytes) || row.bytes || 0) + ' B')))
      if (detail.file && row.kind === 'image') {
        body.appendChild(h('img', {
          src: '/api/marketing/creator/file?id=' + row.id,
          alt: row.fileName,
          style: 'max-width:100%;border-radius:12px;margin:12px 0'
        }))
      } else if (detail.file && (row.kind === 'video' || row.kind === 'audio')) {
        body.appendChild(h(row.kind === 'video' ? 'video' : 'audio', {
          src: '/api/marketing/creator/file?id=' + row.id,
          controls: '',
          style: 'width:100%;margin:12px 0'
        }))
      } else if (!detail.file) {
        body.appendChild(h('div', { class: 'notice' }, t('creator.noFile')))
      }
      var textArea = h('textarea', { rows: '12' })
      textArea.value = detail.text || ''
      body.appendChild(h('div', { class: 'field full' },
        h('label', null, t('creator.editText')),
        textArea))
      body.appendChild(h('div', { class: 'toolbar', style: 'margin-top:12px' },
        h('button', {
          class: 'btn primary',
          onclick: function () {
            api('creator/text', { id: row.id, text: textArea.value })
              .then(function () { toast(t('creator.textSaved'), 'ok'); clear(root); return creatorRefresh() })
              .catch(function (error) { reportError(t('common.error'), error) })
          }
        }, t('common.save')),
        h('button', {
          class: 'btn',
          onclick: function () {
            api('creator/extract', { id: row.id })
              .then(function (result) { textArea.value = result.text || ''; toast(t('common.updated'), 'ok') })
              .catch(function (error) { reportError(t('common.error'), error) })
          }
        }, t('creator.extract')),
        h('button', {
          class: 'btn danger',
          onclick: function () {
            confirmDialog(t('common.delete'), t('creator.confirmDelete')).then(function (ok) {
              if (!ok) return
              api('creator/delete', { id: row.id })
                .then(function () { toast(t('creator.deleted'), 'ok'); clear(root); return creatorRefresh() })
                .catch(function (error) { reportError(t('common.error'), error) })
            })
          }
        }, t('common.delete')),
        h('div', { class: 'spacer' }),
        h('button', {
          class: 'btn',
          onclick: function () {
            creatorState().analyze.materialId = row.id
            creatorState().analyze.text = textArea.value
            clear(root)
            S.feature = 'creator-transcript'
            creatorState().view = 'transcript'
            render()
          }
        }, t('creator.analyzeTitle'))))
    }).catch(function (error) {
      clear(body)
      body.appendChild(h('div', { class: 'notice error' }, error.message || String(error)))
    })
  }

  /** 素材库：筛选条 + 分页表格 + 预览 / 删除。 */
  function creatorMaterialsShell () {
    var creator = creatorState()
    var page = creator.page
    var query = creator.query
    return h('main', { class: 'page' },
      h('section', { class: 'hero' },
        h('h2', { text: t('creator.libraryTitle') }),
        h('p', { text: t('creator.libraryHint') })),
      h('div', { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: t('creator.keyword'),
          value: query.keyword,
          style: 'min-width:200px',
          onchange: function (event) { query.keyword = event.target.value.trim(); query.page = 1; void creatorRefresh() }
        }),
        singleSelect([
          { value: '', label: t('common.all') },
          { value: 'UPLOAD', label: t('creator.upload') },
          { value: 'PROJECT', label: t('creator.source.project') },
          { value: 'CONTENT', label: t('creator.source.content') }
        ], query.source, function (value) { query.source = value; query.page = 1; void creatorRefresh() }),
        singleSelect([
          { value: '', label: t('common.all') },
          { value: 'video', label: t('creator.kind.video') },
          { value: 'audio', label: t('creator.kind.audio') },
          { value: 'image', label: t('creator.kind.image') },
          { value: 'text', label: t('creator.kind.text') },
          { value: 'document', label: t('creator.kind.document') }
        ], query.kind, function (value) { query.kind = value; query.page = 1; void creatorRefresh() }),
        h('input', { type: 'date', value: query.from, onchange: function (event) { query.from = event.target.value; query.page = 1; void creatorRefresh() } }),
        h('input', { type: 'date', value: query.to, onchange: function (event) { query.to = event.target.value; query.page = 1; void creatorRefresh() } }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', onclick: openCreatorPaste }, t('creator.paste')),
        h('button', { class: 'btn primary', onclick: openCreatorUpload }, '＋ ' + t('creator.upload'))),
      !page
        ? h('div', { class: 'notice' }, t('common.loading'))
        : h('div', null,
          table([
            { title: t('creator.materials'), render: function (row) { return h('div', null, h('div', { class: 'cell-strong' }, row.title), h('div', { class: 'muted' }, row.fileName)) } },
            { title: t('common.all'), render: function (row) { return badge(row.kind, 'sky') } },
            { title: t('nav.overview'), render: function (row) { return badge(row.textStatus === 'READY' ? t('creator.textStatus.ready') : row.textStatus === 'FAILED' ? t('creator.textStatus.failed') : t('creator.textStatus.none'), row.textStatus === 'READY' ? 'green' : row.textStatus === 'FAILED' ? 'red' : 'gray') } },
            { title: t('common.actions'), class: 'actions-cell', render: function (row) {
              return h('div', { class: 'toolbar' },
                h('button', { class: 'btn small', onclick: function () { openCreatorMaterial(row) } }, t('creator.preview')))
            } }
          ], page.items),
          h('div', { class: 'toolbar', style: 'margin-top:12px' },
            h('span', { class: 'muted' }, t('creator.page', { page: page.page, pages: page.pages, total: page.total })),
            h('div', { class: 'spacer' }),
            h('button', {
              class: 'btn small', disabled: page.page <= 1,
              onclick: function () { query.page = page.page - 1; void creatorRefresh() }
            }, t('creator.prev')),
            h('button', {
              class: 'btn small', disabled: page.page >= page.pages,
              onclick: function () { query.page = page.page + 1; void creatorRefresh() }
            }, t('creator.next'))),
          page.items.length ? null : h('div', { class: 'empty' }, t('creator.empty')))
    )
  }

  function creatorModelOptions () {
    var catalog = creatorData().modelCatalog || { providers: [] }
    var options = []
    ;(catalog.providers || []).forEach(function (provider) {
      ;(provider.models || []).forEach(function (model) {
        options.push({ value: provider.id + '::' + model.id, label: (provider.name || provider.id) + ' / ' + (model.name || model.id) })
      })
    })
    return options
  }

  /** 文案提取与 AI 拆解：选素材或粘贴文案 → 选模板 → 拆解 → 编辑 / 存资产 / 导出。 */
  function creatorTranscriptShell () {
    var creator = creatorState()
    var analyze = creator.analyze
    var presets = creatorData().presets || []
    var materialOptions = [{ value: '', label: t('common.none') }].concat(((creator.page && creator.page.items) || []).map(function (row) {
      return { value: String(row.id), label: row.title }
    }))
    var models = creatorModelOptions()
    var resultArea = h('textarea', { rows: '16' })
    resultArea.value = analyze.result || ''
    resultArea.addEventListener('input', function () { analyze.result = resultArea.value })
    var extraInput = h('input', { type: 'text', placeholder: t('creator.extra') })
    extraInput.value = analyze.extra || ''
    extraInput.addEventListener('input', function () { analyze.extra = extraInput.value })
    return h('main', { class: 'page' },
      h('section', { class: 'hero' },
        h('h2', { text: t('creator.analyzeTitle') }),
        h('p', { text: t('creator.analyzeHint') })),
      h('div', { class: 'panel' },
        h('div', { class: 'form-grid' },
          h('div', { class: 'field' },
            h('label', null, t('creator.pickMaterial')),
            singleSelect(materialOptions, analyze.materialId ? String(analyze.materialId) : '', function (value) { analyze.materialId = Number(value) || 0 })),
          h('div', { class: 'field' },
            h('label', null, t('creator.preset')),
            singleSelect(presets.map(function (item) { return { value: item.key, label: item.label } }), analyze.preset, function (value) { analyze.preset = value })),
          h('div', { class: 'field full' },
            h('label', null, t('creator.pasteHere')),
            (function () {
              var area = h('textarea', { rows: '6' })
              area.value = analyze.text || ''
              area.addEventListener('input', function () { analyze.text = area.value })
              return area
            })()),
          h('div', { class: 'field full' }, extraInput),
          h('div', { class: 'field' },
            h('label', null, t('creator.model')),
            models.length
              ? singleSelect([{ value: '', label: t('creator.modelMissing') }].concat(models), analyze.model, function (value) { analyze.model = value })
              : h('span', { class: 'muted' }, t('creator.modelMissing')))),
        h('div', { class: 'toolbar', style: 'margin-top:12px' },
          h('button', {
            class: 'btn primary',
            disabled: analyze.busy,
            onclick: function () {
              if (!analyze.text.trim() && !analyze.materialId) { toast(t('creator.needSource'), 'error'); return }
              analyze.busy = true
              render()
              api('creator/analyze', {
                materialId: analyze.materialId,
                text: analyze.text,
                preset: analyze.preset,
                extra: analyze.extra,
                model: analyze.model
              }).then(function (result) {
                analyze.result = result.result || ''
                toast(t('common.updated') + ' · ' + (result.model || ''), 'ok')
              }).catch(function (error) {
                reportError(t('common.error'), error)
              }).then(function () {
                analyze.busy = false
                render()
              })
            }
          }, analyze.busy ? t('creator.analyzing') : t('creator.analyze')))),
      h('div', { class: 'panel' },
        h('h3', null, t('creator.result')),
        resultArea,
        h('div', { class: 'toolbar', style: 'margin-top:12px' },
          h('button', {
            class: 'btn primary',
            disabled: analyze.saving || !analyze.result.trim(),
            onclick: function () {
              analyze.saving = true
              api('creator/asset/save', {
                materialId: analyze.materialId,
                preset: analyze.preset,
                sourceText: analyze.text,
                result: analyze.result,
                model: analyze.model
              }).then(function () { toast(t('creator.assetSaved'), 'ok'); return loadCreatorAssets() })
                .catch(function (error) { reportError(t('common.error'), error) })
                .then(function () { analyze.saving = false; render() })
            }
          }, t('creator.saveAsset')),
          ['txt', 'srt', 'md', 'json'].map(function (format) {
            return h('button', {
              class: 'btn small',
              onclick: function () {
                if (!analyze.result.trim()) { toast(t('creator.exportEmpty'), 'error'); return }
                api('creator/export', { format: format, text: analyze.result, title: analyze.preset || '文案' })
                  .then(function (file) { downloadText(file.fileName, file.content, 'text/plain;charset=utf-8') })
                  .catch(function (error) { reportError(t('common.error'), error) })
              }
            }, t('creator.export') + ' ' + format.toUpperCase())
          }))),
      h('div', { class: 'panel' },
        h('h3', null, t('creator.assets')),
        creator.assets.length
          ? table([
            { title: t('creator.assets'), render: function (row) { return h('span', { class: 'cell-strong' }, row.title) } },
            { title: t('creator.preset'), key: 'presetLabel' },
            { title: t('creator.model'), render: function (row) { return row.model || t('common.none') } },
            { title: t('common.actions'), class: 'actions-cell', render: function (row) {
              return h('div', { class: 'toolbar' },
                h('button', {
                  class: 'btn small',
                  onclick: function () {
                    analyze.result = row.result
                    analyze.text = row.sourceText
                    analyze.materialId = row.materialId
                    if (row.preset) analyze.preset = row.preset
                    render()
                  }
                }, t('common.edit')),
                h('button', {
                  class: 'btn small',
                  onclick: function () {
                    api('creator/record/draft', { assetId: row.id, title: row.title })
                      .then(function (record) {
                        toast(t('creator.draftSaved'), 'ok')
                        return loadCreatorRecords().then(function () { openCreatorRecord(record.id) })
                      })
                      .catch(function (error) { reportError(t('common.error'), error) })
                  }
                }, t('creator.draftFromAsset')),
                h('button', {
                  class: 'btn small danger',
                  onclick: function () {
                    confirmDialog(t('common.delete'), row.title).then(function (ok) {
                      if (!ok) return
                      return api('creator/asset/delete', { id: row.id }).then(function () { return loadCreatorAssets() })
                    }).then(function () { render() }).catch(function (error) { reportError(t('common.error'), error) })
                  }
                }, t('common.delete')))
            } }
          ], creator.assets)
          : h('div', { class: 'empty' }, t('creator.noAssets')))
    )
  }

  /**
   * 重绘前记录当前焦点（按 id）与光标位置，重绘后若存在同 id 元素则恢复焦点与光标。
   * 表单控件有稳定 id（field-<name>-<formId>），因此提交失败重绘后不会丢失输入焦点。
   */
  function captureFocus () {
    var active = document.activeElement
    if (!active || active === document.body || !active.id) return null
    var snapshot = { id: active.id, start: null, end: null }
    try {
      if (typeof active.selectionStart === 'number') {
        snapshot.start = active.selectionStart
        snapshot.end = active.selectionEnd
      }
    } catch (error) { /* 部分 input 类型不支持 selection */ }
    return snapshot
  }

  function restoreFocus (snapshot) {
    if (!snapshot || !snapshot.id) return
    var node = document.getElementById(snapshot.id)
    if (!node || typeof node.focus !== 'function') return
    try { node.focus({ preventScroll: true }) } catch (error) { node.focus() }
    if (snapshot.start !== null && snapshot.end !== null && typeof node.setSelectionRange === 'function') {
      try { node.setSelectionRange(snapshot.start, snapshot.end) } catch (error) { /* 不支持时忽略 */ }
    }
  }

  function render () {
    var focusSnapshot = captureFocus()
    applyTheme()
    document.title = t('title')
    clear(app)
    // 设置是独立页：只有顶栏与设置本体，不渲染工作台 / 项目工具条 / 功能页签。
    if (S.view === 'settings') {
      app.appendChild(header())
      app.appendChild(h('main', { class: 'page' },
        S.state ? settingsPageView() : h('div', { class: 'notice' }, t('common.loading'))))
      restoreFocus(focusSnapshot)
      return
    }
    app.appendChild(header())
    if (S.detail) app.appendChild(detailShell())
    else app.appendChild(S.view === 'feature' ? featureShell() : overview())
    restoreFocus(focusSnapshot)
  }

  function poll () {
    if (document.hidden || S.view !== 'geo') return
    var run = S.auto && S.auto.currentRun
    if (!run || (run.status !== 'PENDING' && run.status !== 'RUNNING')) return
    loadProject().then(function () {
      if (S.geoView === 'batchDetail') return loadObservations(S.batchId)
      return null
    }).then(function () { render() }).catch(function () {})
  }

  /** 插件外观：follow 跟随客户端，或由本插件设置强制浅/深。 */
  function applyTheme () {
    var effective = S.appearance === 'light' || S.appearance === 'dark'
      ? S.appearance
      : (S.hostTheme === 'light' ? 'light' : 'dark')
    document.documentElement.dataset.theme = effective
  }

  function aiModelOptions () {
    var catalog = (S.state && S.state.modelCatalog) || { providers: [] }
    var options = []
    ;(catalog.providers || []).forEach(function (provider) {
      ;(provider.models || []).forEach(function (model) {
        options.push({ value: provider.id + '::' + model.id, label: (provider.name || provider.id) + ' / ' + (model.name || model.id) })
      })
    })
    return options
  }

  /** 表单内模型选择字段：每个用到 AI 的工具在自己的提交表单里选模型。 */
  function modelField () {
    var options = aiModelOptions()
    return {
      name: 'model',
      label: t('ai.model'),
      type: 'select',
      value: S.aiModel,
      options: options.length ? options : [{ value: '', label: t('ai.modelMissing') }],
      hint: options.length ? t('ai.modelHint') : t('ai.modelMissing'),
      required: options.length > 0,
      full: true
    }
  }

  /** 记住本次选择的模型，作为下一个表单的默认值（同时写入本机记忆）。 */
  function pickedModel (values) {
    if (values && values.model) rememberAiModel(values.model)
    return S.aiModel
  }

  /** 非表单面板（列表页、详情弹层）里的内联模型选择器。 */
  function inlineModelSelect () {
    var options = aiModelOptions()
    if (!options.length) return h('span', { class: 'muted' }, t('ai.modelMissing'))
    return h('select', {
      onchange: function (event) { rememberAiModel(event.target.value) }
    }, options.map(function (option) {
      return h('option', { value: option.value, selected: option.value === S.aiModel }, option.label)
    }))
  }

  function ensureAiModel () {
    if (S.aiModel) return
    var settings = (S.state && S.state.settings) || {}
    var catalog = (S.state && S.state.modelCatalog) || {}
    var pick = settings.parserSelection || catalog.defaultSelection || null
    var options = aiModelOptions()
    // 先尝试本机记住的模型；不在当前模型目录中（例如模型已下线）时回落到默认并清掉过期记忆。
    var stored = readStored(AI_MODEL_KEY)
    if (stored) {
      if (options.some(function (option) { return option.value === stored })) {
        S.aiModel = stored
        return
      }
      writeStored(AI_MODEL_KEY, '')
    }
    if (pick && pick.provider && pick.model) {
      var value = pick.provider + '::' + pick.model
      if (options.some(function (option) { return option.value === value })) {
        S.aiModel = value
        return
      }
    }
    if (options[0]) S.aiModel = options[0].value
  }

  function setState (next) {
    S.state = next
    var settings = (next && next.settings) || {}
    S.appearance = settings.appearance === 'light' || settings.appearance === 'dark' ? settings.appearance : 'follow'
    ensureAiModel()
    applyTheme()
  }

  /**
   * 打开自媒体运营的一项：这些能力已迁往创作工作台，这里只显示迁移提示，不自动跳转。
   * 未知 view 返回 false，由调用方忽略。
   */
  function openSelfMediaView (view) {
    if (!MIGRATED_VIEWS[view]) return Promise.resolve(false)
    S.view = 'feature'
    S.migrated = view
    S.detail = null
    render()
    return Promise.resolve(true)
  }

  /** 迁移提示页：说明能力已迁走，并给出去创作工作台的按钮。 */
  function migratedShell () {
    return h('main', { class: 'page' },
      h('section', { class: 'hero' },
        h('h2', { text: t('migrated.title') }),
        h('p', { text: t('migrated.desc') })
      ),
      h('div', { class: 'notice' }, t('migrated.movedPage')),
      h('div', { class: 'panel' },
        h('p', { class: 'muted' }, t('migrated.hint')),
        h('div', { class: 'toolbar', style: 'margin-top:12px' },
          h('button', { class: 'btn primary', onclick: openCreationWorkbench }, t('migrated.open')),
          h('button', { class: 'btn', onclick: backToOverview }, t('common.back'))
        )
      )
    )
  }

  /**
   * 去创作工作台：awbotdsh-media 的面板挂在 /drama，与本面板同源。
   * 在当前面板内打开该页；没有可跳转的地址时提示用户从侧栏进入。
   */
  function openCreationWorkbench () {
    try {
      window.location.href = '/drama'
    } catch (error) {
      toast(t('migrated.openHint'), 'warn')
    }
  }

  /** 按技能 key 打开运行页；技能未加载时先拉技能库。 */
  async function openSkillByKey (key) {
    if (!S.skillsData) await loadSkills()
    var skill = ((S.skillsData && S.skillsData.skills) || []).find(function (item) { return item.key === key })
    if (!skill) return
    openSkillRun(skill)
  }

  window.addEventListener('message', function (event) {
    if (event.origin !== window.location.origin || event.source !== window.parent) return
    var data = event.data
    if (!data || typeof data !== 'object') return
    if (data.type === PROTOCOL.openMarketingView) {
      // view 只认已迁移的三项；其余（含缺省）忽略，不改变当前页面。
      if (MARKETING_VIEWS.indexOf(data.view) < 0) return
      S.view = 'feature'
      void openSelfMediaView(data.view)
      return
    }
    if (data.type === PROTOCOL.locale) {
      S.locale = data.locale === 'en' ? 'en' : 'zh'
      render()
      return
    }
    if (data.type === PROTOCOL.theme && (data.appearance === 'light' || data.appearance === 'dark')) {
      S.hostTheme = data.appearance
      applyTheme()
    }
  })

  try {
    window.parent.postMessage({ type: PROTOCOL.ready }, window.location.origin)
  } catch (error) {
    // 独立打开面板时没有父窗口
  }

  if (IS_SETTINGS) S.view = 'settings'
  // 深链：?feature=<id>（或 #feature）。
  // - distribution / wechat / social：能力已迁往创作工作台，只显示迁移提示，不跳转；
  // - skills（及旧别名）：技能已平铺在主页，回到主页；?skill=<key> 直接打开该技能运行页；
  // - nav 保持独立功能页（唯一的例外）；
  // - 不存在的 id 回落到主页，避免停在空壳页。
  var DEEP_LINK_FEATURE = IS_SETTINGS ? '' : rawRequestedFeature()
  var DEEP_LINK_SKILL = IS_SETTINGS ? '' : requestedSkill()
  if (DEEP_LINK_FEATURE && !MIGRATED_VIEWS[DEEP_LINK_FEATURE] && DEEP_LINK_FEATURE !== SKILLS_FEATURE_ID) S.feature = DEEP_LINK_FEATURE
  render()
  void loadState().then(function () {
    if (!DEEP_LINK_FEATURE) return
    if (MIGRATED_VIEWS[DEEP_LINK_FEATURE]) return openSelfMediaView(DEEP_LINK_FEATURE)
    if (DEEP_LINK_FEATURE === SKILLS_FEATURE_ID) {
      S.view = 'overview'
      render()
      if (DEEP_LINK_SKILL) return openSkillByKey(DEEP_LINK_SKILL)
      return null
    }
    if (!currentFeature()) { S.feature = 'geo'; return }
    return openFeature(DEEP_LINK_FEATURE)
  })
  setInterval(poll, 30000)
})()
