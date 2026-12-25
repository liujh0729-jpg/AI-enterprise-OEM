/**
 * 剪映风格首页（草稿管理）：参照剪映专业版 5.9.0 首页重绘。
 *
 * 布局与配色按参考截图取样：
 *   左侧栏 212px（底 #1b1b1c）：草稿箱·模板
 *   主区底 #121212：顶栏中部「返回创作首页」、右侧「AI Agent」「剪映自动化设置」、「开始创作」渐变按钮（青 #0a8383 → 品红 #9b0533）、
 *   草稿区（「草稿 (N)」+ 搜索/视图/最近删除 + 草稿卡片：封面 / 名称 / 大小 | 时长）。
 *   不再渲染剪映 logo、四张快捷卡片（视频翻译·图文成片·智能裁剪·创作脚本）、登录账户 / 我的云空间 / 热门活动、
 *   教程 / 反馈 / 窗口按钮。
 *
 * 模板子页（模板库 / 预设库）复用旧模板库渲染（DP.renderAipddCutLegacy），但旧库的「使用模板」
 * 在首页里不再进入旧制作表单，而是在捕获阶段被拦截，改为把模板信息拼成提示词交给宿主 AI Agent；
 * 模板子页顶部另有「创建模板」入口，进入旧库的创建模板表单。
 *
 * 页面只往 DP.state.automation 里读写 `jy` 命名空间，不碰旧模板库状态；
 * 草稿数据继续来自 /api/drama/aipddcut/library 的 drafts / trashed，动作走 /api/drama/aipddcut/drafts。
 * 交互动作以 data-jy="..." 标记，由本文件末尾的 DP.app 点击分派处理。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerView !== 'function') return

  /** 剪映界面图标：inline SVG，线宽 1.5，颜色继承 currentColor。 */
  var ICONS = {
    home: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1v-8.5Z"/></svg>',
    template: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M10 9.2v5.6l4.6-2.8L10 9.2Z" fill="currentColor" stroke="none"/></svg>',
    settings: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 19 7v5c0 4.2-2.8 7.4-7 8.5-4.2-1.1-7-4.3-7-8.5V7l7-3.5Z"/><circle cx="12" cy="11" r="2.3"/></svg>',
    plus: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    search: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>',
    viewGrid: '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.2"/><rect x="13" y="4" width="7" height="7" rx="1.2"/><rect x="4" y="13" width="7" height="7" rx="1.2"/><rect x="13" y="13" width="7" height="7" rx="1.2"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 7h15M9.5 7V5h5v2M6.5 7l.8 12.2a1 1 0 0 0 1 .8h7.4a1 1 0 0 0 1-.8L17.5 7"/><path d="M10 11v5M14 11v5"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 5-7 7 7 7"/></svg>',
    play: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5L7 4.5Z"/></svg>',
    more: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
    agent: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="7" width="16" height="11" rx="3"/><path d="M12 4v3M9 12.5h.01M15 12.5h.01M9.5 15.2c.7.6 1.5.9 2.5.9s1.8-.3 2.5-.9"/></svg>',
  }

  /** 首页状态放进 DP.state.automation.jy，避免和模板库的旧字段冲突。 */
  function jyState() {
    var auto = DP.state.automation
    if (!auto.jy) auto.jy = { nav: 'home', query: '', showDeleted: false, loaded: false, loading: false, view: 'grid' }
    if (!auto.jy.view) auto.jy.view = 'grid'
    return auto.jy
  }

  function t(key, params) { return DP.t(key, params || {}) }
  function esc(value) { return DP.esc(String(value == null ? '' : value)) }

  /** 草稿封面：有封面就显示图，没有就显示一个纯黑圆角块（与剪映默认封面一致）。 */
  function coverHtml(draft, sizeClass) {
    var cover = draft && draft.cover
      ? '<img src="/api/drama/aipddcut/draft/cover?id=' + encodeURIComponent(draft.id) +
        '&t=' + encodeURIComponent(draft.updatedAt || '') + '" alt="" loading="lazy" />'
      : ''
    return '<div class="' + (sizeClass || 'jy-draft-cover') + '">' + cover + '</div>'
  }

  /** 时长文本：00:06 这种 mm:ss（超过一小时显示 h:mm:ss）。 */
  function durationText(us) {
    var total = Math.max(0, Math.round((Number(us) || 0) / 1000000))
    var h = Math.floor(total / 3600)
    var m = Math.floor((total % 3600) / 60)
    var s = total % 60
    var pad = function (n) { return String(n).padStart(2, '0') }
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s)
  }

  /** 草稿大小：优先用后端返回的字节数；没有时按素材数粗略显示。 */
  function sizeText(draft) {
    var bytes = Number(draft && draft.sizeBytes)
    if (bytes > 0) {
      if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1) + 'G'
      if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + 'M'
      if (bytes >= 1024) return Math.round(bytes / 1024) + 'K'
      return bytes + 'B'
    }
    return String((draft && draft.materialCount) || 0) + ' 素材'
  }

  /** 侧栏导航项。 */
  function navItem(id, icon, label, extra) {
    var active = jyState().nav === id
    return '<button type="button" class="jy-nav-item' + (active ? ' is-active' : '') + '" data-jy="nav" data-nav="' + id + '">' +
      '<span class="jy-nav-icon">' + ICONS[icon] + '</span><span class="jy-nav-label">' + esc(label) + '</span>' +
      (extra || '') + '</button>'
  }

  function sidebarHtml() {
    var nav = jyState().nav
    return '<aside class="jy-sidebar">' +
      '<nav class="jy-nav" aria-label="' + esc(t('jy.brand')) + '">' +
      navItem('home', 'home', t('jy.nav.home')) +
      navItem('templates', 'template', t('jy.nav.templates')) +
      '</nav>' +
      '<div class="jy-sidebar-spacer"></div>' +
      (nav !== 'home' ? '<button type="button" class="jy-back-home" data-jy="nav" data-nav="home">' + ICONS.back + esc(t('jy.backHome')) + '</button>' : '') +
      '</aside>'
  }

  /** 当前视图是否在 AI Agent 右栏里（由宿主以 ?aiSurface=side 打开）。 */
  function aiSurfaceSide() {
    try { return new URLSearchParams(location.search).get('aiSurface') === 'side' } catch (error) { return false }
  }

  /** 顶栏 AI Agent 按钮：所有剪映外壳页面（草稿箱 / 模板 / 预设 / 设置）共用，点击打开右侧 AI Agent 三栏。 */
  function aiAgentButtonHtml() {
    var side = aiSurfaceSide()
    return '<button type="button" class="jy-topbar-btn jy-topbar-ai' + (side ? ' is-on' : '') + '" data-jy="ai-agent" aria-pressed="' + side + '"' +
      (side ? ' title="' + esc(t('nav.aiAgentOpened')) + '"' : '') + '>' +
      '<span class="jy-topbar-ico" aria-hidden="true">' + ICONS.agent + '</span>' + esc(t('jy.aiAgent')) + '</button>'
  }

  /** 顶栏：中部「返回创作首页」，右侧「AI Agent」「剪映自动化设置」。 */
  function topbarHtml() {
    return '<header class="jy-topbar">' +
      '<button type="button" class="jy-topbar-btn jy-topbar-backhome" data-jy="back-creation-home"><span class="jy-topbar-ico">' + ICONS.back + '</span>' + esc(t('jy.backToHome')) + '</button>' +
      '<div class="jy-topbar-actions">' +
      aiAgentButtonHtml() +
      '<button type="button" class="jy-topbar-btn" data-jy="settings"><span class="jy-topbar-ico">' + ICONS.settings + '</span>' + esc(t('jy.settingEntry')) + '</button>' +
      '</div></header>'
  }

  function homeMainHtml(library, auto) {
    var drafts = Array.isArray(library.drafts) ? library.drafts : []
    var trashed = Array.isArray(library.trashed) ? library.trashed : []
    var jy = jyState()
    var query = String(jy.query || '').trim().toLowerCase()
    var visible = drafts.filter(function (draft) {
      if (!query) return true
      return String(draft.name || '').toLowerCase().indexOf(query) >= 0
    })
    var draftTools = '<div class="jy-draft-tools">' +
      '<button type="button" class="jy-tool-btn' + (jy.showSearch ? ' is-on' : '') + '" data-jy="search-toggle" title="' + esc(t('jy.searchPlaceholder')) + '">' + ICONS.search + '</button>' +
      '<button type="button" class="jy-tool-btn' + (jy.view === 'list' ? ' is-on' : '') + '" data-jy="view-toggle" title="' + esc(jy.view === 'list' ? t('jy.viewGrid') : t('jy.viewList')) + '">' + ICONS.viewGrid + '<span class="jy-tool-caret">▾</span></button>' +
      '<button type="button" class="jy-tool-btn jy-tool-wide' + (jy.showDeleted ? ' is-on' : '') + '" data-jy="deleted-toggle">' + ICONS.trash + '<span>' + esc(t('jy.recentlyDeleted')) + '</span></button>' +
      '</div>'
    var searchRow = jy.showSearch
      ? '<div class="jy-search-row"><input class="jy-search-input" type="search" data-jy="search-input" value="' + esc(jy.query || '') +
        '" placeholder="' + esc(t('jy.searchPlaceholder')) + '" autocomplete="off" /></div>'
      : ''
    var deletedPanel = jy.showDeleted
      ? '<section class="jy-deleted">' +
        '<div class="jy-deleted-head"><strong>' + esc(t('jy.archiveTitle')) + '</strong><span class="jy-muted">' + trashed.length + '</span></div>' +
        (trashed.length === 0
          ? '<div class="jy-empty-small">' + esc(t('jy.deletedEmpty')) + '</div>'
          : '<div class="jy-deleted-list">' + trashed.map(function (item) {
            return '<div class="jy-deleted-item"><span class="jy-deleted-name" title="' + esc(item.name) + '">' + esc(item.name) + '</span>' +
              '<span class="jy-deleted-time">' + esc(DP.fmtDate(item.deletedAt)) + '</span>' +
              '<button type="button" class="jy-mini-btn" data-jy="restore" data-id="' + esc(item.id) + '">' + esc(t('jy.draftRestore')) + '</button>' +
              '<button type="button" class="jy-mini-btn is-danger" data-jy="purge" data-id="' + esc(item.id) + '" data-name="' + esc(item.name) + '">' + esc(t('jy.draftPermanentDelete')) + '</button></div>'
          }).join('') + '</div>') +
        '</section>'
      : ''
    var draftCards = draftCardsHtml(visible)
    var errors = auto.libraryErrors || {}
    var errorLine = (auto.libraryError || errors.drafts)
      ? '<div class="jy-error">' + esc(auto.libraryError || errors.drafts) + '</div>'
      : ''
    return '<main class="jy-main">' +
      topbarHtml() +
      '<div class="jy-main-body">' +
      '<button type="button" class="jy-create" data-jy="start">' +
      '<span class="jy-create-plus">' + ICONS.plus + '</span><span class="jy-create-label">' + esc(t('jy.createNow')) + '</span></button>' +
      errorLine +
      '<section class="jy-drafts">' +
      '<div class="jy-drafts-head"><h2 class="jy-drafts-title">' + esc(t('jy.draftsCount', { count: drafts.length })) + '</h2>' + draftTools + '</div>' +
      searchRow + deletedPanel +
      (auto.libraryLoading && drafts.length === 0 ? '<div class="jy-drafts-empty">' + esc(t('vc.loading')) + '</div>' : draftCards) +
      '</section>' +
      '</div></main>'
  }

  /** 剪映自动化设置（内嵌在剪映首页外壳里）：剪辑草稿目录与默认画幅。 */
  function settingsMainHtml() {
    var settings = (DP.state.data && DP.state.data.settings) || {}
    var aspects = ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9']
    var aspectOptions = aspects.map(function (value) {
      return '<option value="' + esc(value) + '"' + ((settings.aspectRatio || '9:16') === value ? ' selected' : '') + '>' + esc(value) + '</option>'
    }).join('')
    var body =
      '<div class="jy-settings">' +
      '<section class="jy-settings-group">' +
      '<h3 class="jy-settings-heading">' + esc(t('jy.settingsAipddCutTitle')) + '</h3>' +
      '<div class="jy-settings-row"><span class="jy-settings-label">' + esc(t('settings.aipddcutDir')) + '</span>' +
      '<div class="jy-settings-pick-row">' +
      '<input type="text" class="jy-settings-input" id="jy-set-aipddcut-dir" data-jy-field="aipddcutDir" value="' + esc(settings.aipddcutDir || '') +
      '" placeholder="' + esc(t('settings.aipddcutDirPlaceholder')) + '" />' +
      '<button type="button" class="jy-settings-pick" data-jy="pick-aipddcut-dir">' + esc(t('jy.pickFolder')) + '</button></div>' +
      '<span class="jy-settings-hint">' + esc(t('settings.aipddcutDirHint')) + '</span></div>' +
      '<label class="jy-settings-row"><span class="jy-settings-label">' + esc(t('jy.settingsDefaultAspect')) + '</span>' +
      '<select class="jy-settings-input" id="jy-set-aspect" data-jy-field="aspectRatio">' + aspectOptions + '</select>' +
      '<span class="jy-settings-hint">' + esc(t('jy.settingsDefaultAspectHint')) + '</span></label>' +
      '<div class="jy-settings-actions">' +
      '<button type="button" class="jy-settings-save" data-jy="save-settings">' + esc(t('settings.save')) + '</button>' +
      '<button type="button" class="jy-settings-link" data-jy="open-creation-settings">' + esc(t('jy.settingsMore')) + '</button>' +
      '</div>' +
      '</section>' +
      '</div>'
    return '<main class="jy-main">' + topbarHtml() +
      '<div class="jy-main-body"><div class="jy-sub-head"><h2 class="jy-sub-title">' + esc(t('jy.settingsTitle')) + '</h2></div>' + body + '</div></main>'
  }

  /** 模板 / 预设 / 设置子页：用同一套剪映外壳承载，正文复用旧模板库内容。 */
  function subMainHtml(library, auto) {
    var nav = jyState().nav
    if (nav === 'settings') return settingsMainHtml()
    var title = nav === 'templates' ? t('jy.templatesTitle') : t('jy.presetsTitle')
    var body = ''
    if (nav === 'templates' || nav === 'presets') {
      var tabs = [
        ['templates', 'jy.templatesTitle'],
        ['presets', 'jy.presetsTitle'],
        ['editor', 'jy.editorTitle']
      ]
      var legacyAvailable = typeof DP.renderAipddCutLegacy === 'function'
      // 模板子页里处于创建/制作模式（mode === 'create'/'featured'/'custom'）时，
      // DP.renderAipddCutLegacy 只返回库列表，因此这里直接渲染创建表单（与旧库 vcRenderWorkbench 一致）。
      var createMode = nav === 'templates' && (auto.mode === 'create' || auto.mode === 'featured' || auto.mode === 'custom')
      var legacy = createMode ? legacyCreateHtml() : (legacyAvailable ? DP.renderAipddCutLegacy(nav, library, auto) : '')
      // 模板库列表里旧库工具栏已有「创建模板」按钮；只有旧库缺失时才在子标签栏补一个，避免重复。
      var hasCreateBtn = legacy.indexOf('data-act="vc-template-create"') >= 0
      var createBtn = (nav === 'templates' && !createMode && !hasCreateBtn)
        ? '<button type="button" class="jy-subtab jy-subtab-create" data-jy="create-template">' + esc(t('vc.createTemplate')) + '</button>'
        : ''
      body = '<div class="jy-subtabs">' + tabs.map(function (item) {
        return '<button type="button" class="jy-subtab' + (nav === item[0] ? ' is-on' : '') + '" data-jy="nav" data-nav="' + item[0] + '">' + esc(t(item[1])) + '</button>'
      }).join('') + createBtn + '</div>'
      body += '<div class="jy-sub-body" data-jy-sub="' + esc(nav) + '">' + legacy + '</div>'
    }
    return '<main class="jy-main">' + topbarHtml() +
      '<div class="jy-main-body"><div class="jy-sub-head"><h2 class="jy-sub-title">' + esc(title) + '</h2></div>' + body + '</div></main>'
  }

  /** 草稿卡片（网格：封面 / 名称 / 「大小 | 时长」/ 悬停操作；列表：一行一项）。 */
  function draftCardsHtml(visible) {
    if (visible.length === 0) return '<div class="jy-drafts-empty">' + esc(t('jy.draftsEmpty')) + '</div>'
    var list = jyState().view === 'list'
    return '<div class="jy-draft-grid' + (list ? ' is-list' : '') + '">' + visible.map(function (draft) {
      return '<article class="jy-draft-card" data-id="' + esc(draft.id) + '">' +
        '<button type="button" class="jy-draft-cover-btn" data-jy="draft-open" data-id="' + esc(draft.id) + '" title="' + esc(draft.name) + '">' +
        coverHtml(draft, 'jy-draft-cover') +
        '<span class="jy-draft-play" aria-hidden="true">' + ICONS.play + '</span></button>' +
        '<div class="jy-draft-meta">' +
        '<button type="button" class="jy-draft-name" data-jy="draft-open" data-id="' + esc(draft.id) + '" title="' + esc(draft.name) + '">' + esc(draft.name) + '</button>' +
        '<div class="jy-draft-sub">' + esc(sizeText(draft)) + ' | ' + esc(durationText(draft.durationUs)) + '</div>' +
        '</div>' +
        '<div class="jy-draft-actions">' +
        '<button type="button" class="jy-mini-btn" data-jy="draft-rename" data-id="' + esc(draft.id) + '" data-name="' + esc(draft.name) + '">' + esc(t('jy.draftRename')) + '</button>' +
        '<button type="button" class="jy-mini-btn" data-jy="draft-duplicate" data-id="' + esc(draft.id) + '">' + esc(t('jy.draftDuplicate')) + '</button>' +
        '<button type="button" class="jy-mini-btn" data-jy="draft-install" data-id="' + esc(draft.id) + '">' + esc(t('jy.draftInstall')) + '</button>' +
        '<button type="button" class="jy-mini-btn is-danger" data-jy="draft-delete" data-id="' + esc(draft.id) + '" data-name="' + esc(draft.name) + '">' + esc(t('jy.draftDelete')) + '</button>' +
        '</div></article>'
    }).join('') + '</div>'
  }

  /** 整屏视图没有 page() 外壳，消息条在这里统一渲染；同一条消息只安排一次自动消失。 */
  var clearTimer = null
  var scheduledMessage = null

  function messageToastHtml() {
    var message = DP.state.message
    if (!message) return ''
    if (message !== scheduledMessage) {
      scheduledMessage = message
      clearTimeout(clearTimer)
      clearTimer = setTimeout(function () {
        if (DP.state.message !== message) return
        DP.state.message = null
        scheduledMessage = null
        // 面板 DOM 已被新的视图实例替换（旧沙箱 / 测试重开）时不再渲染，避免覆盖当前界面。
        if (!DP.app || !DP.app.isConnected) return
        if (DP.state.view === 'aipddcut-ai') DP.render()
      }, 3200)
    }
    return '<div class="jy-toast' + (message.kind === 'error' ? ' is-error' : '') + '" role="status">' + esc(DP.messageText(message)) + '</div>'
  }

  /** 整屏视图里显示一条提示（不依赖 page() 的 messageHtml）。 */
  function flash(kind, key, params) {
    DP.state.message = { kind: kind, key: key, params: params || {} }
    DP.render()
  }

  /** 整屏视图：侧栏 + 主区；剪辑界面是整屏（自带顶栏），不套首页侧栏。 */
  function renderHome(library, auto) {
    var jy = jyState()
    // 首次进入（含 URL 直达 ?view=aipddcut-ai）时拉一次草稿库；放在微任务里避免 render 期间递归重绘。
    if (!jy.loaded && !auto.libraryLoading) {
      jy.loaded = true
      setTimeout(function () {
        if (typeof DP.loadAipddCutLibrary === 'function') DP.loadAipddCutLibrary()
        if (typeof DP.loadAipddCutAutomations === 'function' && jy.nav === 'presets') DP.loadAipddCutAutomations()
      }, 0)
    }
    var nav = jy.nav
    if (nav === 'editor') {
      return '<div class="jy-ed-root" data-jy-nav="editor"><div class="sc-view-root" id="sc-view-root"></div>' + messageToastHtml() + '</div>'
    }
    var content = nav === 'home' ? homeMainHtml(library, auto) : subMainHtml(library, auto)
    return '<div class="jy-app" data-jy-nav="' + esc(nav) + '">' + sidebarHtml() + content + messageToastHtml() + '</div>'
  }

  /* ── 模板子页：使用模板交给 AI Agent，创建模板进入旧库创建表单 ───────── */

  /** 模板类型的中文标签：voiceover 口播讲解 / montage 素材混剪 / storyboard 图文分镜。 */
  function templateTypeLabel(type) {
    var key = 'vc.type.' + (type || 'voiceover')
    var label = DP.t(key)
    return label && label !== key ? label : t('vc.type.voiceover')
  }

  /** 从当前库中按 id 找模板：先找精选模板，再找自建模板。 */
  function findTemplate(id, custom) {
    var library = (DP.state.automation && DP.state.automation.library) || {}
    var list = custom ? (library.customTemplates || []) : (library.templates || [])
    for (var i = 0; i < list.length; i += 1) {
      if (list[i] && list[i].id === id) return list[i]
    }
    return null
  }

  /** 把模板字段拼成给 AI Agent 的可执行提示词（中文，逐行说明，便于 Agent 直接开工）。 */
  function buildTemplatePrompt(template, custom) {
    var name = String(template.name || '').trim() || (custom ? '我的模板' : '未命名模板')
    var type = String(template.type || template.style || 'voiceover')
    var typeLabel = templateTypeLabel(type)
    var aspect = String(template.aspect || '9:16')
    var duration = Number(template.targetDurationSec) || 30
    var intro = String(template.description || template.tagline || '').trim()
    var structure = Array.isArray(template.structure) ? template.structure : []
    var placeholders = Array.isArray(template.placeholders) ? template.placeholders : []
    var lines = []
    lines.push('请用「AI 剪映自动化」帮我按模板《' + name + '》制作一条视频。')
    lines.push('模板类型：' + typeLabel + '；画幅：' + aspect + '；目标时长：' + duration + ' 秒。')
    lines.push('模板简介：' + (intro || '无'))
    lines.push('模板结构：' + (structure.length > 0 ? structure.join(' → ') : '无'))
    lines.push('可替换元素：' + (placeholders.length > 0 ? placeholders.join('、') : '无'))
    if (custom) {
      var brief = String(template.brief || '').trim()
      if (brief) lines.push('模板口播稿/主题：' + brief)
      var mediaHint = String(template.mediaHint || '').trim()
      if (mediaHint) lines.push('素材提示：' + mediaHint)
    } else if (String(template.exampleBrief || '').trim()) {
      lines.push('示例主题：' + String(template.exampleBrief).trim())
    }
    lines.push('请先向我确认主题和文案，再调用相关工具（aipddcut_*）生成剪映草稿。')
    return lines.join('\n')
  }

  /** 交给 AI Agent；没有宿主（独立浏览器打开）时给出提示而不是静默失败。 */
  function askAi(prompt, title) {
    var asked = false
    if (typeof DP.askAi === 'function') asked = DP.askAi(prompt, title)
    if (asked) return true
    DP.notify('info', 'jy.aiNeedHost')
    return false
  }

  /** 模板子页里点击「使用模板」/「使用自建模板」：交给 AI Agent，不再进入旧制作表单。 */
  function useTemplateWithAi(button, custom) {
    var id = button.getAttribute('data-template') || ''
    var template = findTemplate(id, custom)
    if (!template) {
      DP.notify('info', 'jy.aiNeedHost')
      return
    }
    askAi(buildTemplatePrompt(template, custom), t('jy.aiTitle'))
  }

  /** 进入创建模板表单：与旧库 vc-template-create 的字段处理保持一致。 */
  function createTemplate() {
    var auto = DP.state.automation
    auto.mode = 'create'
    auto.tab = 'library'
    // 创建模板不复用上一轮选中的模板，避免 plan 仍带着旧的 templateId。
    auto.templateId = ''
    auto.customTemplateId = ''
    if (!auto.templateName) auto.templateName = ''
    jyState().nav = 'templates'
    DP.render()
  }

  /** 旧模板库的「创建模板」按钮在剪映子页里的行为：显式设置同一组状态并保持 nav='templates'。 */
  function useCreateTemplate() {
    createTemplate()
  }

  /**
   * 旧模板库在剪映子页里渲染「创建模板」表单（mode === 'create'）时：
   * DP.renderAipddCutLegacy 只返回库列表，不返回制作/创建表单，因此这里补渲染一份
   * 与旧库 vcRenderWorkbench 一致的创建表单，保证点击「创建模板」后真的进入表单。
   */
  function legacyCreateHtml() {
    var auto = DP.state.automation
    var type = auto.templateType || auto.style || 'voiceover'
    var coverKind = auto.templateCoverKind || ''
    var typeLabel = templateTypeLabel(type)
    var types = ['voiceover', 'storyboard', 'montage']
    return '<div class="panel">' +
      '<div class="toolbar"><div><h2>' + esc(t('vc.createTemplateTitle')) + '</h2>' +
      '<div class="hint">' + esc(t('vc.createTemplateHint')) + '</div></div>' +
      '<div class="actions"><button class="btn small" data-act="vc-back-library">← ' + esc(t('vc.backLibrary')) + '</button></div></div>' +
      '<div class="vcai-filters">' + types.map(function (item) {
        return '<button type="button" class="vcai-chip vcai-filter' + (type === item ? ' active' : '') + '" data-act="vc-template-type" data-type="' + item + '">' + esc(templateTypeLabel(item)) + '</button>'
      }).join('') + '</div>' +
      '<div class="field"><label>' + esc(t('vc.templateName')) + '</label>' +
      '<input id="vcai-template-name" value="' + esc(auto.templateName || '') + '" placeholder="' + esc(t('vc.templateNamePlaceholder')) + '" />' +
      '<div class="hint">' + esc(t('vc.templateNameHint')) + '</div></div>' +
      '<div class="field"><label>' + esc(t('vc.templateCover')) + '</label>' +
      '<div class="vcai-filters">' +
      [['', 'vc.templateCoverNone'], ['video', 'vc.templateCoverVideo'], ['image', 'vc.templateCoverImage']].map(function (item) {
        return '<button type="button" class="vcai-chip vcai-filter' + (coverKind === item[0] ? ' active' : '') + '" data-act="vc-template-cover-kind" data-kind="' + item[0] + '">' + esc(t(item[1])) + '</button>'
      }).join('') + '</div>' +
      (coverKind
        ? '<input id="vcai-cover-path" value="' + esc(auto.templateCoverPath || '') + '" placeholder="' + esc(t(coverKind === 'video' ? 'vc.templateCoverVideoPlaceholder' : 'vc.templateCoverImagePlaceholder')) + '" />' +
          '<div class="hint">' + esc(t('vc.templateCoverHint')) + '</div>'
        : '') + '</div>' +
      '<div class="form"><div class="field"><label>' + esc(t('auto.brief')) + '</label>' +
      '<textarea id="vcai-brief" class="tall" placeholder="' + esc(t('auto.briefPlaceholder')) + '">' + esc(auto.brief) + '</textarea></div>' +
      '<div class="field"><label>' + esc(t('auto.media')) + '</label>' +
      '<textarea id="vcai-media" placeholder="' + esc(t('auto.mediaPlaceholder')) + '">' + esc(auto.media) + '</textarea>' +
      '<div class="hint">' + esc(t('auto.mediaHint')) + '</div></div>' +
      '<div class="field"><label>' + esc(t('vc.templateSections')) + '</label>' +
      '<textarea id="vcai-sections" class="tall" placeholder="' + esc(t('vc.templateSectionsPlaceholder')) + '">' + esc(auto.templateSections || '') + '</textarea>' +
      '<div class="hint">' + esc(t('vc.templateSectionsHint')) + '</div></div>' +
      '<div class="row3"><div class="field"><label>' + esc(t('auto.aspect')) + '</label><select id="vcai-aspect">' +
      ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9'].map(function (value) {
        var selected = (auto.aspect || '9:16') === value
        return '<option value="' + value + '"' + (selected ? ' selected' : '') + '>' + value + '</option>'
      }).join('') + '</select></div>' +
      '<div class="field"><label>' + esc(t('auto.style')) + '</label><select id="vcai-style">' +
      ['voiceover', 'montage', 'storyboard'].map(function (value) {
        var selected = (auto.style || 'voiceover') === value
        return '<option value="' + value + '"' + (selected ? ' selected' : '') + '>' + esc(t('auto.style.' + value)) + '</option>'
      }).join('') + '</select></div>' +
      '<div class="field"><label>' + esc(t('auto.duration')) + '</label><input id="vcai-duration" type="number" min="5" max="1800" value="' + esc(auto.duration || '30') + '" /></div></div></div></div>'
  }

  /* ── 交互动作：data-jy="..." 的点击分派 ───────────────────────────── */

  function refreshLibrary() {
    if (typeof DP.loadAipddCutLibrary === 'function') return DP.loadAipddCutLibrary()
    DP.render()
    return Promise.resolve()
  }

  /** 先记下成功提示，再重新拉草稿库（拉取完成后统一重绘，列表与提示一起更新）。 */
  function refreshWithMessage(key, params) {
    DP.state.message = { kind: 'ok', key: key, params: params || {} }
    return refreshLibrary()
  }

  function openEditorNew() {
    window.EditorBridge = window.EditorBridge || {}
    window.EditorBridge.pending = { type: 'new' }
    jyState().nav = 'editor'
    DP.render()
  }

  function openDraftInEditor(id) {
    if (!id) return
    DP.api('/aipddcut/editor', { action: 'fromDraft', draftId: id }).then(function (data) {
      var record = data && data.document
      if (!record) { flash('error', 'jy.draftOpenFailed'); return }
      window.EditorBridge = window.EditorBridge || {}
      window.EditorBridge.pending = { type: 'open', document: record }
      jyState().nav = 'editor'
      DP.render()
    }).catch(function (error) { DP.setMessage('error', error.message || String(error)) })
  }

  function toggleDeleted() {
    var jy = jyState()
    jy.showDeleted = !jy.showDeleted
    DP.render()
  }

  function state() { return DP.state }

  var ACTIONS = {
    nav: function (button) {
      var nav = button.getAttribute('data-nav') || 'home'
      var jy = jyState()
      jy.nav = nav
      if (nav === 'templates') state().automation.tab = 'library'
      if (nav === 'presets') state().automation.tab = 'presets'
      // 「视频剪辑」子标签与「开始创作」一致：新建空文档进入剪辑界面。
      if (nav === 'editor') {
        openEditorNew()
        refreshLibrary()
        return
      }
      DP.render()
      if (nav === 'templates' || nav === 'presets') refreshLibrary()
    },
    start: function () { openEditorNew() },
    /** 打开宿主右侧的 AI Agent 三栏；独立浏览器里没有宿主时给出提示而不是静默失败。 */
    'ai-agent': function () {
      if (typeof DP.openAiSide === 'function' && DP.openAiSide('media-aipddcut', t('jy.aiTitle'))) return
      DP.notify('info', 'jy.aiNeedHost')
    },
    /** 顶栏「返回创作首页」：退出剪映整屏工作区，回到创作插件的首页。 */
    'back-creation-home': function () {
      DP.state.view = 'home'
      DP.state.currentId = ''
      DP.state.detail = null
      DP.state.message = null
      DP.render()
    },
    'create-template': createTemplate,
    'draft-open': function (button) { openDraftInEditor(button.getAttribute('data-id') || '') },
    'draft-rename': function (button) {
      var id = button.getAttribute('data-id') || ''
      var name = button.getAttribute('data-name') || ''
      var ask = typeof DP.prompt === 'function'
        ? DP.prompt(DP.t('vc.draftRenamePrompt'), name)
        : Promise.resolve(window.prompt ? window.prompt(DP.t('vc.draftRenamePrompt'), name) : null)
      ask.then(function (next) {
        if (next === null || next === undefined || String(next).trim() === '') return
        DP.api('/aipddcut/drafts', { action: 'rename', id: id, name: String(next).trim() }).then(function () {
          refreshLibrary()
        }).catch(function (error) { DP.setMessage('error', error.message || String(error)) })
      })
    },
    'draft-duplicate': function (button) {
      DP.api('/aipddcut/drafts', { action: 'duplicate', id: button.getAttribute('data-id') || '' }).then(function () {
        refreshWithMessage('vc.draftDuplicated')
      }).catch(function (error) { DP.setMessage('error', error.message || String(error)) })
    },
    'draft-delete': function (button) {
      var id = button.getAttribute('data-id') || ''
      var name = button.getAttribute('data-name') || id
      DP.confirm(DP.t('vc.draftDeleteConfirm', { name: name }), { confirmLabel: DP.t('jy.draftDelete') }).then(function (yes) {
        if (!yes) return
        DP.api('/aipddcut/drafts', { action: 'trash', id: id }).then(function () {
          refreshWithMessage('jy.draftDeleted')
        }).catch(function (error) { DP.setMessage('error', error.message || String(error)) })
      })
    },
    'draft-install': function (button) {
      DP.api('/aipddcut/drafts', { action: 'install', id: button.getAttribute('data-id') || '', overwrite: true }).then(function (data) {
        var installed = data && data.installed ? data.installed : null
        DP.notify('ok', 'vc.draftInstalled', { dir: (installed && installed.draftDir) || '' })
      }).catch(function (error) { DP.setMessage('error', error.message || String(error)) })
    },
    restore: function (button) {
      DP.api('/aipddcut/drafts', { action: 'restore', id: button.getAttribute('data-id') || '' }).then(function () {
        refreshWithMessage('jy.draftRestored')
      }).catch(function (error) { DP.setMessage('error', error.message || String(error)) })
    },
    purge: function (button) {
      var id = button.getAttribute('data-id') || ''
      var name = button.getAttribute('data-name') || id
      DP.confirm(DP.t('vc.draftDeleteConfirm', { name: name }), { confirmLabel: DP.t('jy.draftPermanentDelete') }).then(function (yes) {
        if (!yes) return
        DP.api('/aipddcut/drafts', { action: 'purge', id: id }).then(function () {
          refreshLibrary()
        }).catch(function (error) { DP.setMessage('error', error.message || String(error)) })
      })
    },
    'search-toggle': function () {
      var jy = jyState()
      jy.showSearch = !jy.showSearch
      if (!jy.showSearch) jy.query = ''
      DP.render()
      if (jy.showSearch) {
        var input = document.querySelector('[data-jy="search-input"]')
        if (input && input.focus) input.focus()
      }
    },
    'view-toggle': function () {
      var jy = jyState()
      jy.view = jy.view === 'list' ? 'grid' : 'list'
      DP.render()
    },
    'deleted-toggle': toggleDeleted,
    /** 剪辑草稿目录：用宿主原生文件夹选择器选目录并回填输入框（也可直接手动输入路径）。 */
    'pick-aipddcut-dir': function () {
      var input = document.getElementById('jy-set-aipddcut-dir')
      if (typeof DP.pickDirectory !== 'function') return
      DP.pickDirectory().then(function (picked) {
        if (!picked) return
        var current = document.getElementById('jy-set-aipddcut-dir') || input
        if (current) current.value = picked
      })
    },
    settings: function () {
      jyState().nav = 'settings'
      DP.render()
    },
    /** 保存剪映自动化设置（剪辑草稿目录、默认画幅）并刷新当前页。 */
    'save-settings': function () {
      var dirInput = document.getElementById('jy-set-aipddcut-dir')
      var aspectInput = document.getElementById('jy-set-aspect')
      var patch = {}
      if (dirInput) patch.aipddcutDir = String(dirInput.value || '').trim()
      if (aspectInput) patch.aspectRatio = String(aspectInput.value || '9:16')
      DP.api('/settings', patch).then(function (data) {
        var saved = data && data.settings
        if (saved && DP.state.data) DP.state.data.settings = Object.assign({}, DP.state.data.settings || {}, saved)
        DP.notify('ok', 'message.settingsSaved')
        if (typeof DP.loadAipddCutLibrary === 'function') DP.loadAipddCutLibrary()
      }).catch(function (error) {
        DP.setMessage('error', error && error.message ? error.message : String(error))
      })
    },
    /** 打开完整的「创作设置」页（所有插件设置项）。 */
    'open-creation-settings': function () {
      if (typeof DP.openSettings === 'function') DP.openSettings('production')
      else { DP.state.view = 'settings'; DP.render() }
    },
  }

  DP.JianyingActions = ACTIONS

  DP.app.addEventListener('click', function (event) {
    var button = event.target.closest('[data-jy]')
    if (!button) return
    var action = button.getAttribute('data-jy') || ''
    var handler = ACTIONS[action]
    if (handler) handler(button)
  })

  /**
   * 捕获阶段拦截旧模板库的按钮：仅当当前在剪映首页的模板/预设子页时生效。
   * - 「使用模板 / 使用自建模板」（vc-template-use / vc-custom-use）：改为调用 AI Agent，
   *   避免 events.js 的冒泡阶段委托进入旧制作表单。
   * - 「创建模板」（vc-template-create）：在剪映首页里进入创建表单（与 data-jy="create-template" 一致）。
   * - 「返回模板库」（vc-back-library）：退出创建/制作模式回到模板列表。
   */
  DP.app.addEventListener('click', function (event) {
    var target = event.target
    if (!target || typeof target.closest !== 'function') return
    var button = target.closest('[data-act="vc-template-use"], [data-act="vc-custom-use"], [data-act="vc-template-create"], [data-act="vc-back-library"]')
    if (!button || !DP.app.contains(button)) return
    var nav = jyState().nav
    if (nav !== 'templates' && nav !== 'presets') return
    var act = button.getAttribute('data-act') || ''
    if (act === 'vc-back-library') {
      if (nav !== 'templates') return
      event.preventDefault()
      event.stopPropagation()
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation()
      DP.state.automation.mode = ''
      DP.state.automation.tab = 'library'
      DP.render()
      return
    }
    if (act === 'vc-template-create') {
      if (nav !== 'templates') return
      event.preventDefault()
      event.stopPropagation()
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation()
      useCreateTemplate()
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation()
    useTemplateWithAi(button, act === 'vc-custom-use')
  }, true)

  DP.app.addEventListener('input', function (event) {
    var input = event.target.closest('[data-jy="search-input"]')
    if (!input) return
    var jy = jyState()
    jy.query = String(input.value || '')
    // 搜索时只刷新草稿网格，不重建输入框以免丢焦点。
    var grid = document.querySelector('.jy-drafts')
    if (!grid) return
    var drafts = (DP.state.automation.library && DP.state.automation.library.drafts) || []
    var query = jy.query.trim().toLowerCase()
    var visible = drafts.filter(function (draft) {
      return !query || String(draft.name || '').toLowerCase().indexOf(query) >= 0
    })
    var list = grid.querySelector('.jy-draft-grid, .jy-drafts-empty')
    if (list) list.outerHTML = draftCardsHtml(visible)
  })

  DP.JianyingUI = {
    render: renderHome,
    state: jyState,
    durationText: durationText,
    sizeText: sizeText,
    icons: ICONS,
    actions: ACTIONS,
    templatePrompt: buildTemplatePrompt,
  }
})()
