// 日常工作面板：工作台（招投标 / 多维表格）、标书向导与本地 / 云端多维表格浏览。
// 接口走 /api/intelligent-work/daily/*；以 window 命名空间挂到 app.js，保持单文件 IIFE 结构。
if (!(window as any).AwbotdshInsightDailyViews) (function () {
  'use strict'

  function install (kit: import('./types/kit.ts').PanelKit) {
    var h = kit.h
    var t = kit.t
    // 本域接口全部挂在 /api/intelligent-work/daily/* 下：统一补前缀，调用点只写动作名。
    var dailyPath = function (action: string) { return action.indexOf('daily/') === 0 ? action : 'daily/' + action }
    var api = function (action: string, body?: unknown) { return kit.api(dailyPath(action), body) }
    var apiGet = function (action: string, params?: Record<string, unknown>) { return kit.apiGet(dailyPath(action), params) }
    var table = kit.table
    var toast = kit.toast
    var reportError = kit.reportError
    var showModal = kit.showModal
    var formatTime = kit.formatTime
    var render = kit.render
    // AI 邮箱由宿主侧面板承载；宿主未接线时这张卡片不出现，避免点开空白。
    var openMail = kit.openMail
    /** 原生精修：把当前文档导出到会话工作区，交给宿主侧栏的 Office 原生预览打开。 */
    function openNativeOffice (what, id) {
      if (!window.confirm(t('daily.nativeOverwrite'))) return
      window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-office', what: what, id: id }, window.location.origin)
    }

    // 编程工作台的会话工作区：宿主把当前 Agent 会话 id 通过 postMessage 下发。
    var WS_SESSION_MESSAGE = 'awbotdsh-intelligent-work:session'
    var WS_NEED_SESSION_MESSAGE = 'awbotdsh-intelligent-work:need-session'
    function requestSession () {
      try {
        if (window.parent && window.parent !== window) window.parent.postMessage({ type: WS_NEED_SESSION_MESSAGE }, window.location.origin)
      } catch (error) { /* 独立打开面板时没有宿主，忽略。 */ }
    }
    window.addEventListener('message', function (event) {
      if (event.origin !== window.location.origin) return
      var data = event.data
      if (!data || data.type !== WS_SESSION_MESSAGE) return
      D.sessionId = typeof data.sessionId === 'string' ? data.sessionId : ''
      if (D.page === 'code') {
        void loadWorkspace(D.wsPath)
        if (D.wsFile) void loadWorkspaceFile(D.wsFile)
      }
    })
    requestSession()

    /** 生成状态的中文标签；未知状态按待生成显示。 */
    function statusLabel (status) {
      var known = ['pending', 'generating', 'done', 'failed']
      return t('status.' + (known.indexOf(status) >= 0 ? status : 'pending'))
    }

    function statusBadgeClass (status) {
      return status === 'done' ? 'green' : status === 'failed' ? 'red' : 'gray'
    }

    /** 长任务期间的统一提示，避免用户不知道按钮为什么变灰。 */
    function busyNotice () {
      return D.busy ? h('div', { class: 'notice' }, t('common.working')) : null
    }

    /** 重新渲染但保留页面滚动位置，避免保存一页后跳回顶部。 */
    function renderKeepScroll () {
      var container = document.getElementById('app')
      var top = container ? container.scrollTop : 0
      render()
      requestAnimationFrame(function () { if (container) container.scrollTop = top })
    }
    // 原型视图单独成脚本；缺失时卡片仍显示，但点开给出可行动提示。
    var prototypeViews = (window as any).AwbotdshInsightPrototypeViews
      ? (window as any).AwbotdshInsightPrototypeViews.install(kit)
      : null
    // 会议：独立脚本加载；缺失时卡片与入口不出现。
    var meetingViews = (window as any).AwbotdshInsightMeetingViews
      ? (window as any).AwbotdshInsightMeetingViews.install(kit)
      : null

    var D: any = {
      page: 'home',
      suiteTab: 'tender',
      sources: [],
      account: null,
      keyword: '',
      region: '',
      days: '',
      picked: [],
      searching: false,
      result: null,
      saveTarget: 'local',
      saveTableId: 0,
      saveTableName: '',
      saving: false,
      projects: null,
      project: null,
      sectionPrompt: {},
      pptProjects: null,
      pptProject: null,
      pptStyles: null,
      pptPrompt: {},
      wordProjects: null,
      wordProject: null,
      wordPrompt: {},
      wordContent: {},
      wordOpen: {},
      wordNewTitle: '',
      excelProjects: null,
      excelProject: null,
      excelSheet: '',
      excelInstruction: '',
      excelSummary: null,
      excelCell: '',
      pptOpen: {},
      tableTab: 'cloud',
      cloudTables: null,
      localTables: null,
      tableId: 0,
      tableRows: null,
      rowPage: 1,
      busy: false,
      error: '',
      codeProjects: null,
      codeProject: null,
      codeRuns: null,
      codeEnv: null,
      codeCapabilities: null,
      codePath: '',
      codeCommand: '',
      codeTimeoutMinutes: 120,
      codeBusy: false,
      codeLog: '',
      codeLogRunId: 0,
      codeArtifacts: null,
      codePackage: '',
      codeWechat: null,
      codeAndroid: null,
      codeWebShot: null,
      codeAndroidLogs: null,
      codeTemplates: null,
      codeNewTemplate: '',
      codeNewPath: '',
      codeNewName: '',
      codeCloneUrl: '',
      codeClonePath: '',
      codeCloneName: '',
      codeTaskPreset: 'fix',
      codeGit: null,
      codeGitDiff: '',
      codeScripts: null,
      codeScript: '',
      codeTapX: '',
      codeTapY: '',
      codeTypeText: '',
      codeTapText: '',
      codeWechatPage: '',
      codeTaskDetail: '',
      codeApkPath: '',
      codeMessage: '',
      sessionId: '',
      wsPath: '',
      wsEntries: null,
      wsFile: '',
      wsText: '',
      wsError: '',
      wsBusy: false,
      mindmaps: null,
      mapDoc: null,
      mapSheetId: '',
      mapSelected: '',
      mapSvg: '',
      mapSvgKey: '',
      mapSourceMode: 'outline',
      mapSourceText: '',
      mapBusy: false,
      mapHistory: [],
      mapHistoryIndex: 0,
      mapZoom: 1,
      mapTool: 'select',
      mapConnectFrom: '',
      mapSaving: false,
      mapSaveTimer: null,
      mapSaveStatus: '',
      flowcharts: null,
      flowDoc: null,
      flowSelected: '',
      flowSelectedEdge: '',
      flowSvg: '',
      flowSvgKey: '',
      flowTool: 'select',
      flowConnectFrom: '',
      flowBusy: false,
      flowHistory: [],
      flowHistoryIndex: 0,
      flowSourceOpen: false,
      flowSourceText: '',
      flowZoom: 1,
      flowSaving: false,
      flowSaveTimer: null,
      flowSaveStatus: '',
    }
    var codePollTimer: any = null
    var wsPollTimer: any = null
    var CODE_ENV_IDS = [
      'node', 'python', 'code-git', 'code-wechat-devtools', 'code-android-jdk',
      'code-android-sdk', 'code-android-emulator', 'code-flutter', 'chromium-render',
    ]
    // 单次运行最长时长（分钟）：与宿主 CodeService.startRun 的 timeoutMinutes 取值范围一致。
    var CODE_TIMEOUT_DEFAULT = 120
    var CODE_TIMEOUT_MIN = 1
    var CODE_TIMEOUT_MAX = 480

    /** 工具链显示名：优先语言文案，未收录的工具名原样显示。 */
    function codeEnvLabel (id) {
      if (CODE_ENV_IDS.indexOf(id) < 0) return id
      var key = 'daily.codeEnvName.' + id.replace('code-android-', '').replace('code-wechat-', '')
      var text = t(key)
      return text === key ? id : text
    }

    function stopCodePoll () {
      if (codePollTimer) {
        clearTimeout(codePollTimer)
        codePollTimer = null
      }
    }

    function go (page) {
      if (page === 'meeting' && meetingViews) {
        D.page = 'meeting'
        D.error = ''
        render()
        meetingViews.go('home')
        return
      }
      if (page === 'tender') { page = 'bid-suite'; D.suiteTab = 'tender' }
      if (page === 'bid') { page = 'bid-suite'; D.suiteTab = 'bid' }
      if (page === 'prototype') {
        D.page = 'prototype'
        D.error = ''
        if (prototypeViews) prototypeViews.go('prototype')
        else D.error = t('daily.protoScriptMissing')
        render()
        return
      }
      D.page = page
      D.error = ''
      if (page !== 'code') { stopCodePoll(); stopWorkspacePoll() }
      render()
      if (page === 'home') void loadMeta().then(function () { render() })
      if (page === 'bid-suite') void (D.suiteTab === 'bid' ? loadProjects() : loadTender())
      if (page === 'tables') void loadTables()
      if (page === 'ppt') void loadPpt()
      if (page === 'word') void loadWord()
      if (page === 'excel') void loadExcel()
      if (page === 'mindmap') void loadMindmaps()
      if (page === 'flowchart') void loadFlowcharts()
      if (page === 'code') {
        loadTemplates()
        void loadCode()
        requestSession()
        if (D.sessionId) void loadWorkspace(D.wsPath)
        scheduleWorkspacePoll()
      }
    }

    /** 错误提示条：可关闭；列表类页面额外给「重试」，重试即重跑当前页取数。 */
    function notice () {
      if (!D.error) return null
      var retryable = ['bid-suite', 'tables', 'ppt', 'word', 'excel', 'code', 'diagrams', 'mindmap', 'flowchart'].indexOf(D.page) >= 0
      return h('div', { class: 'notice error has-actions', role: 'alert' },
        h('div', { class: 'notice-text' }, D.error),
        h('div', { class: 'notice-actions' },
          retryable ? h('button', { class: 'btn small', onclick: function () { D.error = ''; go(D.page) } }, t('common.retry')) : null,
          h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: function () { D.error = ''; render() } }, '×')))
    }

    /** 表单字段：label 用 for 绑定控件 id。 */
    function field (label, id, control, opts?) {
      var options = opts || {}
      return h('div', { class: 'field' + (options.full ? ' full' : '') },
        h('label', { for: id }, label, options.required ? ' *' : null),
        control,
        options.hint ? h('div', { class: 'hint' }, options.hint) : null)
    }

    /** 统一空态：标题 + 说明 + 操作。 */
    function emptyState (title, opts?) {
      var options = opts || {}
      return h('div', { class: 'empty-state' },
        title ? h('h3', null, title) : null,
        options.desc ? h('p', { class: 'muted' }, options.desc) : null,
        (options.actions && options.actions.length) ? h('div', { class: 'actions' }, options.actions) : null)
    }

    var metaPromise: Promise<unknown> | null = null

    /** 账号与数据源目录：一次会话内缓存，增删来源后由 loadMeta 强制重取。 */
    function loadMeta () {
      if (metaPromise) return metaPromise
      metaPromise = Promise.all([
        apiGet('daily/state').then(function (state) {
          D.sources = (state && state.sources) || []
          D.account = (state && state.account) || null
          // 默认多选沿用设置页保存的启用集合；未保存时回退前两个内置源。
          if (!D.picked.length) {
            var enabled = (state && state.enabledSources) || []
            var valid = D.sources.map(function (source) { return source.key })
            D.picked = enabled.filter(function (key) { return valid.indexOf(key) >= 0 })
          }
        }),
        apiGet('daily/account').then(function (account) {
          if (account) D.account = account
        }).catch(function () {}),
      ]).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      })
      return metaPromise
    }

    /** 来源增删后清缓存重取。 */
    function reloadMeta () {
      metaPromise = null
      return loadMeta().then(function () { render() })
    }

    /* ------------------------------------------------ 工作台 */

    function workbench () {
      // 按用途分组：专业类 / 文档表格 / 开发 / 图示 / 沟通，卡片顺序与分组标题保持一致。
      var groups = [
        { title: t('daily.groupProfessional'), cards: [
          { tag: 'BID', title: t('daily.bidSuiteTitle'), desc: t('daily.bidSuiteDesc'), id: 'bid-suite' },
        ] },
        { title: t('daily.groupDocuments'), cards: [
          { tag: 'PPT', title: t('daily.pptTitle'), desc: t('daily.pptDesc'), id: 'ppt' },
          { tag: 'WORD', title: t('daily.wordTitle'), desc: t('daily.wordDesc'), id: 'word' },
          { tag: 'XLS', title: t('daily.excelTitle'), desc: t('daily.excelDesc'), id: 'excel' },
          { tag: 'TABLE', title: t('daily.tableTitle'), desc: t('daily.tableDesc'), id: 'tables' },
        ] },
        { title: t('daily.groupEfficiency'), cards: [
          { tag: 'CODE', title: t('daily.codeTitle'), desc: t('daily.codeDesc'), id: 'code' },
        ] },
        { title: t('daily.groupDesign'), cards: [
          { tag: 'PROTO', title: t('daily.protoTitle'), desc: t('daily.protoDesc'), id: 'prototype' },
          { tag: 'MAP', title: t('daily.diagramsTitle'), desc: t('daily.diagramsDesc'), id: 'diagrams' },
        ] },
        { title: t('daily.groupCommunication'), cards: (function () {
          var cards: any[] = []
          if (openMail) cards.push({ tag: 'MAIL', title: t('daily.mailCardTitle'), desc: t('daily.mailCardDesc'), id: 'mail' })
          // 会议脚本未加载时这张卡片不出现，避免点开空白。
          if (meetingViews) cards.push({ tag: 'MEET', title: t('daily.meetingCardTitle'), desc: t('daily.meetingCardDesc'), id: 'meeting' })
          return cards
        })() },
      ]
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          // 标题由顶栏 h1「日常工作」承担，这里只放说明与账号状态，避免 H1/H2 重复。
          h('p', null, t('daily.workbenchDesc')),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, D.account && D.account.connected ? t('daily.accountOn') : t('daily.accountOff')))),
        notice(),
        h('div', { class: 'card-groups' }, groups.filter(function (group) { return group.cards.length }).map(function (group) {
          return h('section', { class: 'card-group' },
            h('div', { class: 'group-head' },
              h('span', { class: 'group-title' }, group.title),
              h('span', { class: 'group-count' }, String(group.cards.length))),
            h('div', { class: 'feature-grid' }, group.cards.map(function (card) {
              return h('article', { class: 'feature-card' },
                h('div', { class: 'tagline' }, card.tag),
                h('h3', null, card.title),
                h('p', null, card.desc),
                h('div', { class: 'actions' },
                  h('button', { class: 'btn primary', onclick: function () { card.id === 'mail' && openMail ? openMail() : go(card.id) } }, t('home.open'))))
            })))
        })))
    }

    /* ------------------------------------------------ 招投标 */

    function loadTender () {
      return loadMeta().then(function () {
        if (!D.picked.length) D.picked = D.sources.slice(0, 2).map(function (source) { return source.key })
        render()
      })
    }

    function bidSuitePage () {
      var tab = D.suiteTab === 'bid' ? 'bid' : 'tender'
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.bidSuiteTitle')),
          h('p', null, t('daily.bidSuiteDesc'))),
        notice(),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn' + (tab === 'tender' ? ' primary' : ''), onclick: function () { switchSuiteTab('tender') } }, t('daily.suiteFind')),
          h('button', { class: 'btn' + (tab === 'bid' ? ' primary' : ''), onclick: function () { switchSuiteTab('bid') } }, t('daily.suiteBid'))),
        tab === 'bid' ? bidProjects() : tenderSearch())
    }

    function switchSuiteTab (tab) {
      if (D.suiteTab === tab) return
      D.suiteTab = tab
      D.error = ''
      render()
      if (tab === 'bid') void loadProjects()
      else void loadTender()
    }

    function sourceRow (source) {
      var on = D.picked.indexOf(source.key) >= 0
      var boxId = 'daily-src-' + String(source.key).replace(/[^a-zA-Z0-9_-]/g, '_')
      // 删除按钮放在 label 外：点删除不应顺带切换勾选。
      return h('div', { class: 'row-between' },
        h('label', { class: 'check-row', for: boxId, title: source.note || '' },
          h('input', {
            id: boxId,
            type: 'checkbox',
            checked: on,
            onchange: function (event) {
              if (event.target.checked) { if (D.picked.indexOf(source.key) < 0) D.picked.push(source.key) }
              else D.picked = D.picked.filter(function (key) { return key !== source.key })
            },
          }),
          h('span', null, source.name + (source.builtin ? '' : ' · ' + t('daily.custom'))),
          source.note ? h('span', { class: 'muted' }, source.note) : null),
        !source.builtin ? h('button', {
          class: 'btn small danger',
          onclick: function () {
            if (!window.confirm(t('daily.removeSourceConfirm', { name: source.name }))) return
            api('tender/source/remove', { key: source.key }).then(reloadMeta).catch(reportError)
          },
        }, t('common.delete')) : null)
    }

    function tenderSearch () {
      return h('div', null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.sourcesTitle')),
          h('div', { class: 'stack' }, D.sources.map(sourceRow)),
          h('div', { class: 'toolbar mt-10' },
            h('input', { type: 'text', placeholder: t('daily.customName'), id: 'daily-source-name', 'aria-label': t('daily.customName') }),
            h('input', { type: 'text', placeholder: 'https://', id: 'daily-source-url', 'aria-label': t('daily.sourceUrl') }),
            h('button', {
              class: 'btn',
              onclick: function () {
                var name = (document.getElementById('daily-source-name') as any).value
                var url = (document.getElementById('daily-source-url') as any).value
                api('tender/source/save', { name: name, url: url }).then(function () { toast(t('msg.saved'), 'ok'); return reloadMeta() }).catch(reportError)
              },
            }, t('daily.addSource')))),
        h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            h('input', { type: 'search', id: 'tender-keyword', placeholder: t('daily.keyword'), 'aria-label': t('daily.keyword'), value: D.keyword, onchange: function (event) { D.keyword = event.target.value } }),
            h('input', { type: 'text', id: 'tender-region', placeholder: t('daily.region'), 'aria-label': t('daily.region'), value: D.region, onchange: function (event) { D.region = event.target.value } }),
            h('input', { type: 'number', id: 'tender-days', placeholder: t('daily.days'), 'aria-label': t('daily.days'), value: D.days, class: 'w-110', onchange: function (event) { D.days = event.target.value } }),
            h('button', { class: 'btn primary', disabled: D.searching, onclick: runSearch }, D.searching ? t('common.loading') : t('daily.search'))),
          h('div', { class: 'muted' }, t('daily.picked', { count: D.picked.length }))),
        D.result ? tenderResult() : null)
    }

    function runSearch () {
      D.searching = true
      D.error = ''
      render()
      api('tender/search', { keyword: D.keyword, region: D.region, days: Number(D.days) || 0, sources: D.picked }).then(function (result) {
        D.result = result
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.searching = false
        render()
      })
    }

    function tenderResult () {
      var rows = (D.result && D.result.rows) || []
      var stats = (D.result && D.result.sources) || []
      var warnings = (D.result && D.result.warnings) || []
      var columns = [
        { title: t('daily.projectName'), render: function (row) { return row.sourceUrl ? h('a', { class: 'link', href: row.sourceUrl, target: '_blank', rel: 'noreferrer' }, row.projectName) : row.projectName } },
        { title: t('daily.purchaser'), key: 'purchaser' },
        { title: t('daily.colRegion'), key: 'region' },
        { title: t('daily.budget'), render: function (row) { return row.budget === null ? t('common.none') : row.budget + ' ' + t('daily.wan') } },
        { title: t('daily.deadline'), key: 'deadline' },
        { title: t('daily.source'), key: 'sourceName' },
      ]
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.resultTitle', { count: rows.length })),
        stats.map(function (stat) {
          return h('div', { class: 'muted' }, t('common.labelValue', { label: stat.name, value: t('daily.statLine', { pages: stat.pages, rows: stat.rows }) + (stat.error ? ' · ' + stat.error : '') }))
        }),
        warnings.length ? h('div', { class: 'notice warn' }, warnings.slice(0, 4).join(t('common.listSep'))) : null,
        table(columns, rows, t('daily.noRows')),
        rows.length ? h('div', { class: 'panel', style: 'margin-top:14px' },
          h('h3', null, t('daily.saveTitle')),
          h('div', { class: 'toolbar' },
            h('select', { id: 'tender-save-target', 'aria-label': t('daily.saveTarget'), onchange: function (event) { D.saveTarget = event.target.value } },
              h('option', { value: 'local', selected: D.saveTarget === 'local' }, t('daily.saveLocal')),
              h('option', { value: 'cloud', selected: D.saveTarget === 'cloud' }, t('daily.saveCloud'))),
            h('input', { type: 'number', id: 'tender-save-table', placeholder: t('daily.tableId'), 'aria-label': t('daily.tableId'), value: D.saveTableId || '', class: 'w-130', onchange: function (event) { D.saveTableId = Number(event.target.value) || 0 } }),
            h('input', { type: 'text', id: 'tender-save-name', placeholder: t('daily.tableName'), 'aria-label': t('daily.tableName'), value: D.saveTableName, onchange: function (event) { D.saveTableName = event.target.value } }),
            h('button', { class: 'btn primary', disabled: D.saving, onclick: saveTenderRows }, D.saving ? t('common.loading') : t('daily.saveRows'))),
          h('div', { class: 'muted' }, t('daily.saveHint'))) : null)
    }

    function saveTenderRows () {
      D.saving = true
      api('tender/save', {
        rows: D.result.rows,
        target: D.saveTarget,
        tableId: D.saveTableId,
        tableName: D.saveTableName,
      }).then(function (result) {
        toast(t('daily.savedRows', { created: result.created || 0, updated: result.updated || 0, skipped: result.skipped || 0 }), 'ok')
        if (D.saveTarget === 'cloud' && D.tableTab === 'cloud') D.cloudTables = null
        if (D.saveTarget === 'local' && D.tableTab === 'local') D.localTables = null
      }).catch(reportError).finally(function () {
        D.saving = false
        render()
      })
    }

    /* ------------------------------------------------ 标书项目 */

    function loadProjects () {
      return apiGet('daily/bid/projects').then(function (rows) {
        D.projects = rows || []
      }).catch(function (error) {
        D.projects = []
        D.error = error && error.message ? error.message : String(error)
      }).then(function () { render() })
    }

    function openProject (id) {
      D.page = 'bid-project'
      D.project = null
      D.error = ''
      render()
      apiGet('daily/bid/project', { id: id }).then(function (project) {
        D.project = project
        render()
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    function bidProjects () {
      var rows = D.projects || []
      var columns = [
        { title: t('daily.projectTitle'), render: function (row) { return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openProject(row.id) } }, row.title) } },
        { title: t('daily.progress'), render: function (row) { return (row.doneCount || 0) + ' / ' + (row.sectionCount || 0) } },
        { title: t('daily.confirmed'), render: function (row) { return row.outlineConfirmed ? t('daily.yes') : t('daily.no') } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row) {
          return h('button', { class: 'btn small danger', onclick: function () {
            if (!window.confirm(t('daily.deleteConfirm'))) return
            api('bid/project/remove', { id: row.id }).then(function () { return loadProjects() }).catch(reportError)
          } }, t('common.delete'))
        } },
      ]
      return h('div', null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.newProject')),
          field(t('daily.projectTitle'), 'bid-new-title', h('input', { type: 'text', id: 'bid-new-title' })),
          field(t('daily.tenderText'), 'bid-new-text',
            h('textarea', { id: 'bid-new-text', rows: 6, placeholder: t('daily.tenderTextHint') })),
          h('div', { class: 'row' },
            field(t('daily.targetMin'), 'bid-new-min', h('input', { type: 'number', id: 'bid-new-min', class: 'w-140' })),
            field(t('daily.targetMax'), 'bid-new-max', h('input', { type: 'number', id: 'bid-new-max', class: 'w-140' })),
            h('button', { class: 'btn primary', onclick: createProject }, t('daily.createProject')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.myProjects')),
          table(columns, rows, t('daily.noProjects'))))
    }

    function createProject () {
      var body = {
        title: (document.getElementById('bid-new-title') as any).value,
        tenderText: (document.getElementById('bid-new-text') as any).value,
        targetMin: Number((document.getElementById('bid-new-min') as any).value) || 0,
        targetMax: Number((document.getElementById('bid-new-max') as any).value) || 0,
      }
      api('bid/project/create', body).then(function (project) {
        toast(t('msg.saved'), 'ok')
        openProject(project.id)
      }).catch(reportError)
    }

    function bidProjectPage () {
      if (!D.project) return h('div', { class: 'page' }, notice(), h('div', { class: 'panel' }, t('common.loading')))
      var project = D.project
      var totalChars = project.sections.reduce(function (sum, section) { return sum + (section.content || '').length }, 0)
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, project.title),
          h('p', null, t('daily.projectMeta', { min: project.targetMin || '?', max: project.targetMax || '?', chars: totalChars })),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, project.outlineSource ? t('daily.outline' + (project.outlineSource === 'extracted' ? 'Extracted' : 'Generated')) : t('daily.outlineNone')),
            h('span', { class: 'pill' }, project.outlineConfirmed ? t('daily.confirmed') : t('daily.unconfirmed')))),
        notice(),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.step1')),
          h('div', { class: 'row' },
            field(t('daily.targetMin'), 'bid-outline-min', h('input', { type: 'number', id: 'bid-outline-min', value: project.targetMin || '', class: 'w-140' })),
            field(t('daily.targetMax'), 'bid-outline-max', h('input', { type: 'number', id: 'bid-outline-max', value: project.targetMax || '', class: 'w-140' })),
            h('button', { class: 'btn primary', disabled: D.busy, onclick: function () { runOutline(false) } }, t('daily.readOutline')),
            h('button', { class: 'btn', disabled: D.busy, onclick: function () { runOutline(true) } }, t('daily.genOutline')))),
        project.requirements ? h('div', { class: 'panel' }, h('h3', null, t('daily.requirements')), h('div', { class: 'excerpt' }, project.requirements)) : null,
        project.sections.length ? outlinePanel(project) : null)
    }

    function runOutline (forceGenerate) {
      D.busy = true
      D.error = ''
      render()
      api('bid/outline', {
        id: D.project.id,
        targetMin: Number((document.getElementById('bid-outline-min') as any).value) || 0,
        targetMax: Number((document.getElementById('bid-outline-max') as any).value) || 0,
        forceGenerate: forceGenerate,
      }).then(function (project) {
        D.project = project
        toast(t('daily.outlineReady'), 'ok')
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function outlinePanel (project) {
      var locked = project.outlineConfirmed
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.step2')),
        h('div', { class: 'muted' }, t('daily.outlineHint')),
        project.sections.map(function (section, index) {
          var promptValue = D.sectionPrompt[section.id] === undefined ? section.prompt : D.sectionPrompt[section.id]
          return h('div', { class: 'panel', style: 'margin-top:10px' },
            h('div', { class: 'row' },
              h('input', { type: 'text', value: section.title, style: 'flex:1', disabled: locked, 'aria-label': t('daily.sectionTitle'), onchange: function (event) { section.title = event.target.value } }),
              h('span', { class: 'badge ' + (section.status === 'done' ? 'green' : section.status === 'failed' ? 'red' : 'gray') }, section.status),
              h('input', { type: 'number', value: section.weight, title: t('daily.weight'), 'aria-label': t('daily.weight'), style: 'width:80px', disabled: locked, onchange: function (event) { section.weight = Number(event.target.value) || 1 } }),
              h('input', { type: 'number', value: section.targetChars || '', title: t('daily.targetChars'), 'aria-label': t('daily.targetChars'), style: 'width:110px', disabled: locked, onchange: function (event) { section.targetChars = Number(event.target.value) || 0 } }),
              h('button', { class: 'btn small', disabled: locked, onclick: function () { project.sections.splice(index, 1); render() } }, t('common.delete'))),
            field(t('daily.prompt'), 'bid-sec-' + section.id + '-prompt',
              h('textarea', { id: 'bid-sec-' + section.id + '-prompt', rows: 3, onchange: function (event) { D.sectionPrompt[section.id] = event.target.value } }, promptValue),
              { full: true }),
            h('div', { class: 'row' },
              field(t('daily.bindSkills'), 'bid-sec-' + section.id + '-skills',
                h('select', { id: 'bid-sec-' + section.id + '-skills', multiple: true, size: 3, onchange: function (event) { section.skills = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, skillOptions(section.skills))),
              field(t('daily.bindKnowledge'), 'bid-sec-' + section.id + '-knowledge',
                h('select', { id: 'bid-sec-' + section.id + '-knowledge', multiple: true, size: 3, onchange: function (event) { section.knowledge = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, projectOptions(section.knowledge)))),
            h('div', { class: 'row', style: 'margin-top:8px' },
              h('button', { class: 'btn small primary', disabled: locked || D.busy, onclick: function () { generateSection(section.id) } }, section.content ? t('daily.regen') : t('daily.generate')),
              section.content ? h('span', { class: 'muted' }, t('daily.chars', { count: section.content.length })) : null,
              section.error ? h('span', { class: 'badge red' }, section.error) : null),
            section.content ? h('div', { class: 'excerpt', style: 'margin-top:8px' }, section.content.slice(0, 1200)) : null)
        }),
        h('div', { class: 'toolbar', style: 'margin-top:14px' },
          locked
            ? h('button', { class: 'btn primary', disabled: D.busy, onclick: function () { generateAll() } }, t('daily.genAll'))
            : h('button', { class: 'btn primary', onclick: function () { confirmOutline(project) } }, t('daily.confirmOutline')),
          locked ? h('button', { class: 'btn', onclick: function () { downloadBid('markdown') } }, t('daily.exportMd')) : null,
          locked ? h('button', { class: 'btn', onclick: function () { downloadBid('word') } }, t('daily.exportWord')) : null))
    }

    function skillOptions (selected) {
      var skills = kit.skills ? kit.skills() : []
      if (!skills.length) return [h('option', { disabled: true }, t('daily.noSkills'))]
      return skills.map(function (skill) {
        return h('option', { value: skill.name, selected: (selected || []).indexOf(skill.name) >= 0 }, skill.name + (skill.description ? ' · ' + skill.description.slice(0, 40) : ''))
      })
    }

    function projectOptions (selected) {
      var projects = kit.knowledgeProjects ? kit.knowledgeProjects() : []
      if (!projects.length) return [h('option', { disabled: true }, t('daily.noKnowledge'))]
      return projects.map(function (project) {
        return h('option', { value: project.name, selected: (selected || []).indexOf(project.name) >= 0 }, project.name + ' (' + project.count + ')')
      })
    }

    function confirmOutline (project) {
      var sections = project.sections.map(function (section) {
        return D.sectionPrompt[section.id] === undefined ? section : Object.assign({}, section, { prompt: D.sectionPrompt[section.id] })
      })
      api('bid/outline/save', { id: project.id, sections: sections, confirm: true }).then(function (saved) {
        D.project = saved
        toast(t('daily.confirmed'), 'ok')
        render()
      }).catch(reportError)
    }

    function generateSection (sectionId) {
      D.busy = true
      render()
      api('bid/section/generate', { id: D.project.id, sectionId: sectionId, prompt: D.sectionPrompt[sectionId] }).then(function (project) {
        D.project = project
        toast(t('msg.saved'), 'ok')
      }).catch(function (error) {
        toast(t('common.labelValue', { label: t('common.error'), value: error && error.message ? error.message : String(error) }), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function generateAll () {
      D.busy = true
      render()
      api('bid/generate-all', { id: D.project.id }).then(function (result) {
        D.project = result.project || D.project
        var failures = (result && result.failures) || []
        toast(failures.length ? t('daily.genAllPartial', { count: failures.length }) : t('daily.genAllDone'), failures.length ? 'error' : 'ok')
      }).catch(function (error) {
        toast(t('common.labelValue', { label: t('common.error'), value: error && error.message ? error.message : String(error) }), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function downloadBid (format) {
      window.location.href = '/api/intelligent-work/daily/download?what=bid&id=' + D.project.id + '&format=' + format
    }

    /* ------------------------------------------------ 多维表格 */

    function loadTables () {
      if (!D.account || !D.account.connected) {
        return loadMeta().then(function () {
          return D.tableTab === 'cloud' && (!D.account || !D.account.connected) ? null : loadTableData()
        })
      }
      return loadTableData()
    }

    function loadTableData () {
      var target = D.tableTab === 'cloud'
        ? apiGet('daily/table/cloud').then(function (rows) { D.cloudTables = rows || [] })
        : apiGet('daily/table/local').then(function (rows) { D.localTables = rows || [] })
      return target.catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).then(function () { render() })
    }

    function tablesPage () {
      var connected = !!(D.account && D.account.connected)
      var tabs = [['cloud', t('daily.tabCloud')], ['local', t('daily.tabLocal')]]
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.tableTitle')),
          h('p', null, t('daily.tableDesc'))),
        notice(),
        h('div', { class: 'tabs' }, tabs.map(function (tab) {
          return h('button', {
            class: 'tab ' + (D.tableTab === tab[0] ? 'active' : ''),
            onclick: function () { D.tableTab = tab[0]; D.error = ''; D.tableId = 0; D.tableRows = null; render(); void loadTableData() },
          }, tab[1])
        })),
        D.tableTab === 'cloud' && !connected
          ? h('div', { class: 'notice warn' }, t('daily.cloudLoginHint'))
          : D.tableId ? tableView() : tableList())
    }

    function tableList () {
      var rows = (D.tableTab === 'cloud' ? D.cloudTables : D.localTables) || []
      var columns = [
        { title: t('daily.tableListName'), render: function (row) {
          return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openTable(row.id) } }, row.name)
        } },
        { title: t('daily.fieldCount'), render: function (row) { return (row.fields || []).length } },
        { title: t('daily.rowCount'), render: function (row) { return row.rowCount === undefined ? t('common.none') : row.rowCount } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
      ]
      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('input', { type: 'text', placeholder: t('daily.tableListName'), id: 'daily-table-name', 'aria-label': t('daily.tableListName') }),
          h('button', {
            class: 'btn primary',
            onclick: function () {
              var name = (document.getElementById('daily-table-name') as any).value
              var action = D.tableTab === 'cloud' ? 'table/cloud/create' : 'table/local/create'
              api(action, { name: name }).then(function (created) {
                toast(t('msg.saved'), 'ok')
                openTable(created && created.id)
              }).catch(reportError)
            },
          }, t('daily.newTable'))),
        table(columns, rows, t('daily.noTables')))
    }

    function openTable (id) {
      if (!id) return
      D.tableId = id
      D.rowPage = 1
      D.tableRows = null
      render()
      loadRows()
    }

    function loadRows () {
      var action = D.tableTab === 'cloud' ? 'daily/table/cloud/rows' : 'daily/table/local/rows'
      return apiGet(action, { id: D.tableId, page: D.rowPage, pageSize: 50 }).then(function (page) {
        D.tableRows = page
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).then(function () { render() })
    }

    function tableDetail () {
      var tables = (D.tableTab === 'cloud' ? D.cloudTables : D.localTables) || []
      return tables.filter(function (item) { return item.id === D.tableId })[0] || null
    }

    function tableView () {
      var detail = tableDetail()
      var fields = (detail && detail.fields) || []
      var rows = (D.tableRows && D.tableRows.list) || []
      var columns = fields.map(function (field) {
        return { title: field.name, render: function (row) {
          var value = row.data ? row.data[field.fieldKey] : undefined
          return value === undefined || value === null || value === '' ? t('common.none') : typeof value === 'object' ? JSON.stringify(value) : String(value)
        } }
      })
      columns.push({ title: t('common.actions'), render: function (row) {
        return h('span', null,
          h('button', { class: 'btn small', onclick: function () { editRow(fields, row) } }, t('common.edit')),
          h('button', { class: 'btn small danger', onclick: function () { removeRow(row.id) } }, t('common.delete')))
      } })
      var total = (D.tableRows && D.tableRows.total) || 0
      return h('div', null,
        h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn', onclick: function () { D.tableId = 0; D.tableRows = null; render() } }, '← ' + t('home.back')),
            h('h3', null, detail ? detail.name : t('daily.tableListName')),
            h('span', { class: 'spacer' }),
            h('button', { class: 'btn', onclick: function () { addRow(fields) } }, t('daily.addRow')),
            D.tableTab === 'local' ? h('button', { class: 'btn', onclick: function () { window.location.href = '/api/intelligent-work/daily/download?what=table&id=' + D.tableId } }, t('common.download')) : null)),
        h('div', { class: 'panel' },
          table(columns, rows, t('daily.noRows')),
          h('div', { class: 'toolbar mt-10' },
            h('button', { class: 'btn', disabled: D.rowPage <= 1, onclick: function () { D.rowPage = Math.max(1, D.rowPage - 1); loadRows() } }, t('intel.prev')),
            h('span', { class: 'muted' }, t('intel.page', { page: D.rowPage }) + ' · ' + total),
            h('button', { class: 'btn', disabled: rows.length < 50, onclick: function () { D.rowPage += 1; loadRows() } }, t('intel.next')))))
    }

    function rowForm (fields, initial, onConfirm) {
      var values = Object.assign({}, initial || {})
      var inputs = fields.map(function (item, index) {
        var inputId = 'row-field-' + index
        return field(item.name, inputId,
          h('input', { id: inputId, type: 'text', value: values[item.fieldKey] === undefined || values[item.fieldKey] === null ? '' : String(values[item.fieldKey]), onchange: function (event) { values[item.fieldKey] = event.target.value } }))
      })
      showModal(t('daily.rowEdit'), h('div', null, inputs.length ? inputs : h('div', { class: 'muted' }, t('daily.noFields'))), [
        { label: t('common.save'), kind: 'primary', onClick: function (close) { onConfirm(values).then(close) } },
      ])
    }

    function addRow (fields) {
      rowForm(fields, {}, function (values) {
        var action = D.tableTab === 'cloud' ? 'table/cloud/row/add' : 'table/local/row/add'
        return api(action, { id: D.tableId, data: values }).then(function () { toast(t('msg.saved'), 'ok'); return loadRows() }).catch(reportError)
      })
    }

    function editRow (fields, row) {
      rowForm(fields, row.data, function (values) {
        var action = D.tableTab === 'cloud' ? 'table/cloud/row/update' : 'table/local/row/update'
        return api(action, { id: D.tableId, rowId: row.id, data: values }).then(function () { toast(t('msg.saved'), 'ok'); return loadRows() }).catch(reportError)
      })
    }

    function removeRow (rowId) {
      if (!window.confirm(t('daily.rowDeleteConfirm'))) return
      var action = D.tableTab === 'cloud' ? 'table/cloud/row/remove' : 'table/local/row/remove'
      api(action, { id: D.tableId, rowId: rowId }).then(function () { return loadRows() }).catch(reportError)
    }

    /* ------------------------------------------------ 总调度 */

    /* ------------------------------------------------ 编程 */

    function bi (value) {
      if (!value) return ''
      var zh = navigator.language && navigator.language.toLowerCase().indexOf('zh') === 0
      return zh ? value.zh : value.en
    }

    function wsJoin (base, name) {
      return base ? base + '/' + name : name
    }

    function wsParent (path) {
      var index = (path || '').lastIndexOf('/')
      return index < 0 ? '' : path.slice(0, index)
    }

    /** 会话工作区的目录列表；sessionId 由宿主 postMessage 下发。 */
    function loadWorkspace (path) {
      if (!D.sessionId) {
        requestSession()
        return Promise.resolve()
      }
      D.wsBusy = true
      D.wsError = ''
      return api('workspace/list', { sessionId: D.sessionId, path: path || '' }).then(function (result) {
        D.wsPath = result && typeof result.path === 'string' ? result.path : (path || '')
        D.wsEntries = result && result.entries ? result.entries : []
        D.wsBusy = false
        renderKeepScroll()
      }).catch(function (error) {
        D.wsBusy = false
        D.wsError = error && error.message ? error.message : String(error)
        renderKeepScroll()
      })
    }

    /** 读取选中文件的一页文本；silent 刷新时只更新预览，不重建整页。 */
    function loadWorkspaceFile (path, silent?) {
      if (!D.sessionId || !path) return Promise.resolve()
      D.wsFile = path
      return api('workspace/read', { sessionId: D.sessionId, path: path, limit: 400 }).then(function (result) {
        var text = result && typeof result.text === 'string' ? result.text : ''
        var changed = text !== D.wsText
        D.wsText = text
        D.wsError = ''
        if (silent && !changed) return
        var preview = document.getElementById('code-ws-preview')
        if (silent && preview) { preview.textContent = text; return }
        renderKeepScroll()
      }).catch(function (error) {
        D.wsError = error && error.message ? error.message : String(error)
        if (!silent) renderKeepScroll()
      })
    }

    function workspacePanel () {
      var entries = D.wsEntries || []
      return h('div', { class: 'panel code-workspace' },
        h('div', { class: 'toolbar' },
          h('h3', null, t('daily.codeSessionTitle')),
          h('span', { class: 'muted' }, D.wsPath || '/'),
          h('span', { class: 'spacer' }),
          D.wsPath ? h('button', { class: 'btn small', onclick: function () { void loadWorkspace(wsParent(D.wsPath)) } }, t('daily.codeSessionUp')) : null,
          h('button', { class: 'btn small', disabled: D.wsBusy, onclick: function () { void loadWorkspace(D.wsPath) } }, t('daily.codeSessionRefresh'))),
        !D.sessionId
          ? h('p', { class: 'muted' }, t('daily.codeSessionNoSession'))
          : D.wsError
            ? h('div', { class: 'notice error' }, D.wsError)
            : h('div', { class: 'code-session-body' },
              h('div', { class: 'code-session-tree' },
                entries.length
                  ? entries.map(function (entry) {
                    var path = wsJoin(D.wsPath, entry.name)
                    return h('button', {
                      class: 'code-session-row' + (entry.type === 'directory' ? ' dir' : '') + (D.wsFile === path ? ' active' : ''),
                      onclick: function () {
                        if (entry.type === 'directory') void loadWorkspace(path)
                        else void loadWorkspaceFile(path)
                      },
                    },
                    h('span', null, (entry.type === 'directory' ? '▸ ' : '') + entry.name),
                    entry.size ? h('span', { class: 'muted' }, String(entry.size)) : null)
                  })
                  : h('p', { class: 'muted' }, t('daily.codeSessionEmpty'))),
              h('pre', { class: 'code-session-preview', id: 'code-ws-preview' }, D.wsText || (D.wsFile ? t('common.loading') : t('daily.codeSessionPick')))))
    }

    function scheduleWorkspacePoll () {
      if (wsPollTimer) clearTimeout(wsPollTimer)
      if (D.page !== 'code' || !D.sessionId) return
      wsPollTimer = setTimeout(function () {
        if (D.page !== 'code' || !D.sessionId) return
        if (D.wsFile) void loadWorkspaceFile(D.wsFile, true)
        scheduleWorkspacePoll()
      }, 3000)
    }

    function stopWorkspacePoll () {
      if (wsPollTimer) {
        clearTimeout(wsPollTimer)
        wsPollTimer = null
      }
    }

    function loadCode () {
      return apiGet('code/state').then(function (state) {
        D.codeProjects = (state && state.projects) || []
        D.codeRuns = (state && state.runs) || []
        D.codeEnv = (state && state.env) || []
        D.codeCapabilities = (state && state.capabilities) || null
        if (D.codeProject) {
          var found = D.codeProjects.filter(function (project) { return project.id === D.codeProject.id })[0]
          if (found) D.codeProject = found
        }
        D.codeMessage = ''
        render()
        scheduleCodePoll()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
        render()
      })
    }

    function loadTemplates () {
      if (D.codeTemplates) return
      apiGet('code/templates').then(function (items) {
        D.codeTemplates = items || []
        if (!D.codeNewTemplate && D.codeTemplates.length) D.codeNewTemplate = D.codeTemplates[0].id
        render()
      }).catch(function () {
        D.codeTemplates = []
      })
    }

    function pollCode () {
      if (D.page !== 'code') return
      var running = (D.codeRuns || []).some(function (run) { return run.status === 'running' })
      if (!running) return
      codePollTimer = setTimeout(function () {
        apiGet('code/state').then(function (state) {
          D.codeProjects = (state && state.projects) || []
          D.codeRuns = (state && state.runs) || []
          D.codeEnv = (state && state.env) || []
          D.codeCapabilities = (state && state.capabilities) || null
          render()
          scheduleCodePoll()
        }).catch(function () { scheduleCodePoll() })
      }, 2000)
    }

    function scheduleCodePoll () {
      stopCodePoll()
      pollCode()
    }

    function openCodeProject () {
      var input = document.getElementById('code-path') as HTMLInputElement | null
      var path = input && input.value ? input.value.trim() : D.codePath
      if (!path) { toast(t('daily.codePathRequired'), 'error'); return }
      D.codeBusy = true
      D.codeMessage = ''
      render()
      api('code/project/open', { path: path }).then(function (project) {
        D.codeProject = project
        D.codePath = ''
        D.codeLog = ''
        toast(t('daily.codeOpened'), 'ok')
        return loadCode()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function selectCodeProject (project) {
      D.codeProject = project
      D.codeLog = ''
      D.codeLogRunId = 0
      D.codeArtifacts = null
      D.codePackage = ''
      D.codeWechat = null
      D.codeAndroid = null
      D.codeGit = null
      D.codeGitDiff = ''
      D.codeScripts = null
      D.codeScript = ''
      D.codeMessage = ''
      render()
      loadArtifacts(project)
      loadGit(project)
      loadScripts(project)
    }

    function removeCodeProject (project) {
      if (!window.confirm(t('daily.codeRemoveConfirm', { name: project.name }))) return
      D.codeBusy = true
      render()
      api('code/project/remove', { id: project.id }).then(function () {
        if (D.codeProject && D.codeProject.id === project.id) D.codeProject = null
        return loadCode()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    /** 自定义命令的单次最长运行时长；输入为空时回到默认 120 分钟。 */
    function codeTimeoutMinutes () {
      var raw = String(D.codeTimeoutMinutes === null || D.codeTimeoutMinutes === undefined ? '' : D.codeTimeoutMinutes).trim()
      if (!raw) return CODE_TIMEOUT_DEFAULT
      return Math.floor(Number(raw))
    }

    /**
     * 与服务端判定保持一致：模板预设命令与工程已知脚本直接启动，其余属于自定义命令，
     * 需要用户二次确认后才带 confirm: true。
     */
    function isKnownCodeCommand (project, command) {
      var normalize = function (value) { return String(value || '').trim().replace(/\s+/g, ' ') }
      var normalized = normalize(command)
      if (!normalized) return false
      var presets = (project && project.scripts) || {}
      var known = Object.keys(presets).map(function (name) { return normalize(presets[name]) }).filter(Boolean)
      var scripts = D.codeScripts || []
      for (var index = 0; index < scripts.length; index += 1) {
        var item = scripts[index]
        if (item && item.command) known.push(normalize(item.command))
      }
      return known.some(function (candidate) {
        if (normalized === candidate) return true
        // 已知脚本后追加参数仍算已知，但出现 shell 组合、重定向或命令替换时不算。
        return normalized.indexOf(candidate + ' ') === 0 && !/[;&|<>`$()\n\r]/.test(normalized.slice(candidate.length))
      })
    }

    function runCode (kind) {
      var project = D.codeProject
      if (!project) return
      var custom = kind === 'custom'
      var command = custom ? D.codeCommand.trim() : ((project.scripts || {})[kind] || '')
      if (!command) { toast(t('daily.codeNoCommand'), 'error'); return }
      var timeoutMinutes = CODE_TIMEOUT_DEFAULT
      if (custom) {
        timeoutMinutes = codeTimeoutMinutes()
        if (!isFinite(timeoutMinutes) || timeoutMinutes < CODE_TIMEOUT_MIN || timeoutMinutes > CODE_TIMEOUT_MAX) {
          toast(t('daily.codeTimeoutInvalid', { min: CODE_TIMEOUT_MIN, max: CODE_TIMEOUT_MAX }), 'error')
          return
        }
      }
      // 自定义命令先二次确认；已知脚本与模板预设命令直接启动（服务端同样放行）。
      var needsConfirm = custom && !isKnownCodeCommand(project, command)
      if (needsConfirm && !window.confirm(t('daily.codeRunConfirm', { command: command }))) return
      D.codeBusy = true
      D.codeMessage = ''
      render()
      var body: Record<string, unknown> = { projectId: project.id, kind: kind, command: command }
      // 自定义命令与脚本运行都带上单次最长运行时长；模板预设命令沿用服务端默认值。
      if (custom) body.timeoutMinutes = timeoutMinutes
      if (needsConfirm) body.confirm = true
      api('code/run/start', body).then(function (run) {
        D.codeLogRunId = run.id
        toast(t('daily.codeStarted', { id: run.id }), 'ok')
        return loadCode()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function stopCodeRun (run) {
      D.codeBusy = true
      render()
      api('code/run/stop', { runId: run.id }).then(function () {
        toast(t('daily.codeStopped'), 'ok')
        return loadCode()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function showCodeLog (run) {
      apiGet('code/run/log', { id: run.id, tail: 120 }).then(function (result) {
        D.codeLog = (result && result.text) || ''
        D.codeLogRunId = run.id
        render()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
        render()
      })
    }

    function screenshotRun (run) {
      D.codeBusy = true
      D.codeMessage = t('daily.codeWebShooting')
      render()
      api('code/web/screenshot', { runId: run.id }).then(function (result) {
        D.codeWebShot = result || null
        toast(t('daily.codeWebShotDone'), 'ok')
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function openProjectFolder (project) {
      api('code/open-folder', { projectId: project.id }).then(function () {
        toast(t('daily.codeOpenedFolder'), 'ok')
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
        render()
      })
    }

    function revealArtifact (project, item) {
      api('code/reveal', { projectId: project.id, path: item.path }).then(function () {
        toast(t('daily.codeRevealed'), 'ok')
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
        render()
      })
    }

    function loadAndroidLogs (project) {
      D.codeBusy = true
      D.codeMessage = t('daily.codeAndroidLogsLoading')
      render()
      api('code/android/logs', { projectId: project.id, lines: 200 }).then(function (result) {
        D.codeAndroidLogs = result || null
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function tapTextAndroid (project) {
      var text = D.codeTapText.trim()
      if (!text) { toast(t('daily.codeAndroidTapTextHint'), 'error'); return }
      D.codeBusy = true
      D.codeMessage = ''
      render()
      api('code/android/tap-text', { projectId: project.id, text: text }).then(function (result) {
        D.codeAndroid = result || null
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function scrollAndroid (project, direction) {
      D.codeBusy = true
      D.codeMessage = ''
      render()
      api('code/android/scroll', { projectId: project.id, direction: direction }).then(function (result) {
        D.codeAndroid = result || null
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function copyText (value) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(value).then(function () { toast(t('daily.codeCopied'), 'ok') }).catch(function () { toast(value, 'ok') })
      } else {
        toast(value, 'ok')
      }
    }

    function artifactUrl (path) {
      return path ? '/api/intelligent-work/daily/code-artifact?path=' + encodeURIComponent(path) : ''
    }

    function loadArtifacts (project) {
      if (!project) return
      apiGet('code/artifacts', { projectId: project.id }).then(function (items) {
        D.codeArtifacts = items || []
        render()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
        render()
      })
    }

    function loadGit (project) {
      if (!project) return
      apiGet('code/git', { projectId: project.id }).then(function (state) {
        D.codeGit = state || null
        render()
      }).catch(function (error) {
        D.codeGit = { repo: false, branch: '', head: '', changes: [], error: error && error.message ? error.message : String(error) }
        render()
      })
    }

    function loadScripts (project) {
      if (!project) return
      apiGet('code/scripts', { projectId: project.id }).then(function (items) {
        D.codeScripts = items || []
        if (!D.codeScript && D.codeScripts.length) D.codeScript = D.codeScripts[0].name
        render()
      }).catch(function () {
        D.codeScripts = []
      })
    }

    function loadGitDiff (project) {
      apiGet('code/git/diff', { projectId: project.id }).then(function (result) {
        D.codeGitDiff = (result && result.stat) || ''
        render()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
        render()
      })
    }

    function runSelectedScript () {
      var found = (D.codeScripts || []).filter(function (item) { return item.name === D.codeScript })[0]
      if (!found) { toast(t('daily.codeNoScripts'), 'error'); return }
      D.codeCommand = found.command
      runCode('custom')
    }

    function initGit (project) {
      D.codeBusy = true
      D.codeMessage = ''
      render()
      api('code/git/init', { projectId: project.id }).then(function (state) {
        D.codeGit = state || null
        toast(t('daily.codeGitInitialized'), 'ok')
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function createCodeProject () {
      var template = D.codeNewTemplate
      var path = D.codeNewPath.trim()
      if (!template) { toast(t('daily.codeTemplateRequired'), 'error'); return }
      if (!path) { toast(t('daily.codePathRequired'), 'error'); return }
      D.codeBusy = true
      D.codeMessage = ''
      render()
      api('code/project/create', { template: template, path: path, name: D.codeNewName.trim() }).then(function (result) {
        D.codeProject = result && result.project ? result.project : null
        D.codeNewPath = ''
        D.codeNewName = ''
        toast(t('daily.codeCreated'), 'ok')
        return loadCode()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function cloneCodeProject () {
      var url = D.codeCloneUrl.trim()
      var path = D.codeClonePath.trim()
      if (!url) { toast(t('daily.codeCloneUrlRequired'), 'error'); return }
      if (!path) { toast(t('daily.codePathRequired'), 'error'); return }
      D.codeBusy = true
      D.codeMessage = t('daily.codeCloning')
      render()
      api('code/project/clone', { url: url, path: path, name: D.codeCloneName.trim() }).then(function (result) {
        D.codeProject = result && result.project ? result.project : null
        D.codeCloneUrl = ''
        D.codeClonePath = ''
        D.codeCloneName = ''
        toast(t('daily.codeCloned'), 'ok')
        return loadCode()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function renameCodeProject (project) {
      var next = window.prompt(t('daily.codeRenamePrompt', { name: project.name }), project.name)
      if (next === null) return
      var name = next.trim()
      if (!name) { toast(t('daily.codeNameRequired'), 'error'); return }
      D.codeBusy = true
      render()
      api('code/project/rename', { id: project.id, name: name }).then(function (updated) {
        D.codeProject = updated
        toast(t('daily.codeRenamed'), 'ok')
        return loadCode()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function packageCode (project) {
      D.codeBusy = true
      D.codeMessage = ''
      render()
      api('code/package', { projectId: project.id }).then(function (result) {
        D.codePackage = (result && result.path) || ''
        toast(t('daily.codePackaged'), 'ok')
        return loadArtifacts(project)
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function openWechat (project) {
      D.codeBusy = true
      D.codeMessage = t('daily.codeWechatOpening')
      render()
      api('code/wechat/open', { projectId: project.id }).then(function (result) {
        D.codeWechat = { page: '', screenshot: '', errors: [] }
        if (result && result.project) D.codeProject = result.project
        toast(t('daily.codeWechatOpened'), 'ok')
        return loadCode()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function lookWechat (project) {
      D.codeBusy = true
      D.codeMessage = t('daily.codeWechatLooking')
      render()
      api('code/wechat/look', { projectId: project.id, page: D.codeWechatPage.trim() }).then(function (result) {
        D.codeWechat = result || null
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function lookAndroid (project) {
      D.codeBusy = true
      D.codeMessage = t('daily.codeAndroidLooking')
      render()
      api('code/android/look', { projectId: project.id }).then(function (result) {
        D.codeAndroid = result || null
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function openAndroid (project) {
      D.codeBusy = true
      D.codeMessage = t('daily.codeAndroidOpening')
      render()
      api('code/android/open', { projectId: project.id, apkPath: D.codeApkPath.trim() }).then(function (result) {
        D.codeAndroid = result || null
        toast(t('daily.codeAndroidPackage', { pkg: (result && result.packageName) || '' }), 'ok')
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function tapAndroid (project) {
      var x = Number(D.codeTapX)
      var y = Number(D.codeTapY)
      if (!Number.isFinite(x) || !Number.isFinite(y)) { toast(t('daily.codeAndroidCoords'), 'error'); return }
      D.codeBusy = true
      D.codeMessage = ''
      render()
      api('code/android/tap', { projectId: project.id, x: x, y: y }).then(function (result) {
        D.codeAndroid = result || null
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function typeAndroid (project) {
      var text = D.codeTypeText.trim()
      if (!text) { toast(t('daily.codeAndroidTypeHint'), 'error'); return }
      D.codeBusy = true
      D.codeMessage = ''
      render()
      api('code/android/type', { projectId: project.id, text: text }).then(function (result) {
        D.codeAndroid = result || null
        D.codeTypeText = ''
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function keyAndroid (project, key) {
      D.codeBusy = true
      D.codeMessage = ''
      render()
      api('code/android/key', { projectId: project.id, key: key }).then(function (result) {
        D.codeAndroid = result || null
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function refreshCodeEnv () {
      D.codeBusy = true
      render()
      api('code/toolchain/scan').then(function (items) {
        D.codeEnv = items || []
        toast(t('daily.codeEnvRefreshed'), 'ok')
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function installCodeEnv (item) {
      var label = codeEnvLabel(item.id)
      var installId = item.installable
      if (!installId) return
      if (!window.confirm(t('daily.codeInstallConfirm', { name: label }))) return
      D.codeBusy = true
      D.codeMessage = t('daily.codeInstalling', { name: label })
      render()
      api('code/toolchain/install', { id: installId, confirm: true }).then(function () {
        toast(t('daily.codeInstalled', { name: label }), 'ok')
        return loadCode()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function copyCodePrompt (project) {
      var preset = D.codeTaskPreset || 'fix'
      var taskKey = 'daily.codeTask' + preset.charAt(0).toUpperCase() + preset.slice(1)
      var detail = D.codeTaskDetail.trim()
      var prompt = t('daily.codePrompt', { name: project.name, path: project.path }) + t(taskKey) + (detail ? '\n\n' + detail : '')
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(prompt).then(function () { toast(t('daily.codePromptCopied'), 'ok') }).catch(function () { toast(prompt, 'ok') })
      } else {
        toast(prompt, 'ok')
      }
    }

    function codeDetails (title, content, open) {
      var attrs: Record<string, unknown> = { class: 'code-section' }
      if (open) attrs.open = true
      return h('details', attrs, h('summary', null, title), h('div', { class: 'code-section-body' }, content))
    }

    function codeProjectRow (project) {
      return h('div', { class: 'code-project-row' },
        h('div', { class: 'code-project-main' },
          h('strong', null, project.name),
          h('div', { class: 'muted code-path', title: project.path }, project.path),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, project.kind),
            project.packageManager ? h('span', { class: 'pill' }, project.packageManager) : null)),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn small primary', disabled: D.codeBusy, onclick: function () { selectCodeProject(project) } }, t('daily.codeSelect')),
          h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { openProjectFolder(project) } }, t('daily.codeOpenFolder'))))
    }

    function codeTaskPanel (project) {
      return h('div', { class: 'panel code-ai-task' },
        h('div', { class: 'code-task-head' },
          h('strong', null, t('daily.codeAskAi')),
          h('span', { class: 'muted' }, t('daily.codeTaskHint'))),
        h('div', { class: 'toolbar' },
          field(t('daily.codeTaskType'), 'code-task-preset',
            h('select', { id: 'code-task-preset', onchange: function (event) { D.codeTaskPreset = event.target.value } },
              ['fix', 'feature', 'test', 'ui', 'explain'].map(function (id) {
                return h('option', { value: id, selected: D.codeTaskPreset === id }, t('daily.codeTask' + id.charAt(0).toUpperCase() + id.slice(1)))
              }))),
          field(t('daily.codeTaskDetail'), 'code-task-detail',
            h('input', {
              type: 'text',
              id: 'code-task-detail',
              placeholder: t('daily.codeTaskDetail'),
              value: D.codeTaskDetail,
              class: 'grow-input',
              onchange: function (event) { D.codeTaskDetail = event.target.value },
            })),
          h('button', { class: 'btn primary', disabled: D.codeBusy, onclick: function () { copyCodePrompt(project) } }, t('daily.codeCopyTask'))))
    }

    function codeScriptsPanel (project) {
      return h('div', null,
        (D.codeScripts && D.codeScripts.length) ? h('div', { class: 'toolbar' },
          field(t('daily.codeScripts'), 'code-script',
            h('select', { id: 'code-script', onchange: function (event) { D.codeScript = event.target.value } },
              D.codeScripts.map(function (item) {
                return h('option', { value: item.name, selected: D.codeScript === item.name }, item.name)
              }))),
          h('button', { class: 'btn', disabled: D.codeBusy, onclick: runSelectedScript }, t('daily.codeRunScript'))) : null,
        h('div', { class: 'toolbar mt-10' },
          field(t('daily.codeCustomCommand'), 'code-command',
            h('input', {
              type: 'text',
              id: 'code-command',
              placeholder: t('daily.codeCustomPlaceholder'),
              value: D.codeCommand,
              class: 'grow-input',
              onchange: function (event) { D.codeCommand = event.target.value },
            })),
          field(t('daily.codeTimeoutLabel'), 'code-timeout',
            h('input', {
              type: 'number',
              id: 'code-timeout',
              min: String(CODE_TIMEOUT_MIN),
              max: String(CODE_TIMEOUT_MAX),
              step: '1',
              placeholder: String(CODE_TIMEOUT_DEFAULT),
              'aria-label': t('daily.codeTimeoutLabel'),
              value: D.codeTimeoutMinutes,
              class: 'w-80',
              onchange: function (event) { D.codeTimeoutMinutes = event.target.value },
            }),
            { hint: t('daily.codeTimeoutHint') }),
          h('button', { class: 'btn', disabled: D.codeBusy, onclick: function () { runCode('custom') } }, t('daily.codeRunCustom'))),
        (project.customCommands && project.customCommands.length) ? h('div', { class: 'toolbar mt-6' },
          project.customCommands.map(function (cmd) {
            return h('button', {
              class: 'btn small',
              title: cmd,
              onclick: function () { D.codeCommand = cmd; render() },
            }, cmd.length > 36 ? cmd.slice(0, 34) + '…' : cmd)
          })) : null,
        !(D.codeScripts && D.codeScripts.length) && project.kind !== 'miniprogram'
          ? h('div', { class: 'muted' }, t('daily.codeNoPreset'))
          : null)
    }

    function codeWechatPanel (project) {
      return h('div', { class: 'code-device-block' },
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn primary', disabled: D.codeBusy, onclick: function () { openWechat(project) } }, t('daily.codeWechatOpen')),
          field(t('daily.codeWechatPageLabel'), 'code-wechat-page',
            h('input', {
              type: 'text',
              id: 'code-wechat-page',
              placeholder: t('daily.codeWechatPageHint'),
              value: D.codeWechatPage,
              class: 'grow-input',
              onchange: function (event) { D.codeWechatPage = event.target.value },
            })),
          h('button', { class: 'btn', disabled: D.codeBusy, onclick: function () { lookWechat(project) } }, t('daily.codeWechatLook'))),
        h('div', { class: 'muted mt-6' }, t('daily.codeMiniprogramHint')),
        D.codeWechat ? h('div', { class: 'code-result' },
          h('div', { class: 'muted' }, t('daily.codeWechatPage', { page: D.codeWechat.page || '-' })),
          h('div', { class: 'muted' }, t('daily.codeWechatShot', { path: D.codeWechat.screenshot || '-' })),
          D.codeWechat.screenshot ? h('img', { src: artifactUrl(D.codeWechat.screenshot), alt: t('daily.codeWechatShotAlt'), class: 'code-shot' }) : null,
          (D.codeWechat.errors && D.codeWechat.errors.length)
            ? h('pre', { class: 'code-pre short' }, D.codeWechat.errors.join('\n'))
            : h('div', { class: 'muted' }, t('daily.codeWechatNoErrors'))) : null)
    }

    function codeAndroidPanel (project) {
      var hasApk = (D.codeArtifacts || []).some(function (item) { return item.kind === 'apk' })
      return h('div', { class: 'code-device-block' },
        h('div', { class: 'code-device-group' },
          h('div', { class: 'code-device-title' }, t('daily.codeAndroidGroupDevice')),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn', disabled: D.codeBusy, onclick: function () { lookAndroid(project) } }, t('daily.codeAndroidLook')),
            h('input', {
              type: 'text',
              id: 'code-apk-path',
              placeholder: t('daily.codeAndroidApkPath'),
              'aria-label': t('daily.codeAndroidApkPath'),
              value: D.codeApkPath,
              class: 'grow-input',
              onchange: function (event) { D.codeApkPath = event.target.value },
            }),
            h('button', { class: 'btn primary', disabled: D.codeBusy || (!D.codeApkPath.trim() && !hasApk), onclick: function () { openAndroid(project) } }, t('daily.codeAndroidOpen')))),
        D.codeAndroid ? h('div', { class: 'code-result' },
          h('div', { class: 'muted' }, t('daily.codeAndroidSerial', { serial: D.codeAndroid.serial || '-' }) + (D.codeAndroid.packageName ? ' · ' + D.codeAndroid.packageName : '')),
          h('div', { class: 'muted' }, t('daily.codeWechatShot', { path: D.codeAndroid.screenshot || '-' })),
          D.codeAndroid.screenshot ? h('img', { src: artifactUrl(D.codeAndroid.screenshot), alt: t('daily.codeAndroidShotAlt'), class: 'code-shot' }) : null,
          (D.codeAndroid.ui && D.codeAndroid.ui.length)
            ? h('pre', { class: 'code-pre tall' }, D.codeAndroid.ui.join('\n'))
            : h('div', { class: 'muted' }, t('daily.codeAndroidNoUi')),
          (D.codeAndroid.crash && D.codeAndroid.crash.length)
            ? h('div', null, h('div', { class: 'muted' }, t('daily.codeAndroidCrash')), h('pre', { class: 'code-pre short' }, D.codeAndroid.crash.join('\n')))
            : null,
          h('div', { class: 'code-device-group' },
            h('div', { class: 'code-device-title' }, t('daily.codeAndroidGroupTap')),
            h('div', { class: 'toolbar' },
              h('input', { type: 'number', id: 'code-tap-x', placeholder: 'x', 'aria-label': t('daily.codeAndroidX'), value: D.codeTapX, class: 'w-80', onchange: function (event) { D.codeTapX = event.target.value } }),
              h('input', { type: 'number', id: 'code-tap-y', placeholder: 'y', 'aria-label': t('daily.codeAndroidY'), value: D.codeTapY, class: 'w-80', onchange: function (event) { D.codeTapY = event.target.value } }),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { tapAndroid(project) } }, t('daily.codeAndroidTap')),
              h('input', {
                type: 'text',
                id: 'code-tap-text',
                placeholder: t('daily.codeAndroidTapTextHint'),
                'aria-label': t('daily.codeAndroidTapTextHint'),
                value: D.codeTapText,
                class: 'grow-input',
                onchange: function (event) { D.codeTapText = event.target.value },
              }),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { tapTextAndroid(project) } }, t('daily.codeAndroidTapText')))),
          h('div', { class: 'code-device-group' },
            h('div', { class: 'code-device-title' }, t('daily.codeAndroidGroupType')),
            h('div', { class: 'toolbar' },
              h('input', {
                type: 'text',
                id: 'code-type-text',
                placeholder: t('daily.codeAndroidTypeHint'),
                'aria-label': t('daily.codeAndroidTypeHint'),
                value: D.codeTypeText,
                class: 'grow-input',
                onchange: function (event) { D.codeTypeText = event.target.value },
              }),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { typeAndroid(project) } }, t('daily.codeAndroidType')))),
          h('div', { class: 'code-device-group' },
            h('div', { class: 'code-device-title' }, t('daily.codeAndroidGroupKeys')),
            h('div', { class: 'toolbar' },
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { keyAndroid(project, 'back') } }, t('daily.codeAndroidBack')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { keyAndroid(project, 'home') } }, t('daily.codeAndroidHome')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { keyAndroid(project, 'enter') } }, t('daily.codeAndroidEnter')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { scrollAndroid(project, 'up') } }, t('daily.codeAndroidScrollUp')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { scrollAndroid(project, 'down') } }, t('daily.codeAndroidScrollDown')))),
          h('div', { class: 'code-device-group' },
            h('div', { class: 'code-device-title' }, t('daily.codeAndroidGroupLogs')),
            h('div', { class: 'toolbar' },
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { loadAndroidLogs(project) } }, t('daily.codeAndroidLogs'))),
            (D.codeAndroidLogs && D.codeAndroidLogs.lines && D.codeAndroidLogs.lines.length)
              ? h('pre', { class: 'code-pre tall' }, D.codeAndroidLogs.lines.join('\n'))
              : (D.codeAndroidLogs ? h('div', { class: 'muted' }, t('daily.codeAndroidLogsEmpty')) : null))) : null)
    }

    function codeGitPanel (project) {
      return h('div', null,
        (D.codeGit && D.codeGit.repo)
          ? h('div', null,
            h('div', { class: 'muted' }, t('daily.codeGitBranch', { branch: D.codeGit.branch || '-' }) + ' · ' + t('daily.codeGitHead', { head: D.codeGit.head || '-' })),
            (D.codeGit.changes && D.codeGit.changes.length)
              ? h('div', null, D.codeGit.changes.slice(0, 20).map(function (change) {
                return h('div', { class: 'muted' }, change.status + ' ' + change.path)
              }))
              : h('div', { class: 'muted' }, t('daily.codeGitEmpty')),
            h('div', { class: 'toolbar', style: 'margin-top:8px' },
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { loadGit(project) } }, t('daily.codeGitRefresh')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { loadGitDiff(project) } }, t('daily.codeGitDiff'))),
            h('pre', { style: 'white-space:pre-wrap;max-height:180px;overflow:auto;font-size:12px;margin-top:6px' }, D.codeGitDiff || t('daily.codeGitDiffEmpty')))
          : h('div', null,
            (D.codeGit && D.codeGit.error)
              ? h('div', { class: 'notice error has-actions', role: 'alert' },
                h('div', { class: 'notice-text' }, D.codeGit.error),
                h('div', { class: 'notice-actions' },
                  h('button', { class: 'btn small', onclick: function () { loadGit(project) } }, t('common.retry'))))
              : h('div', { class: 'muted' }, t('daily.codeGitNoRepo')),
            h('button', { class: 'btn small primary mt-8', disabled: D.codeBusy, onclick: function () { initGit(project) } }, t('daily.codeGitInit'))))
    }

    function codeArtifactsPanel (project) {
      return h('div', null,
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', disabled: D.codeBusy, onclick: function () { loadArtifacts(project) } }, t('daily.codeArtifacts')),
          h('button', { class: 'btn', disabled: D.codeBusy, onclick: function () { packageCode(project) } }, t('daily.codePackage'))),
        D.codePackage ? h('div', { class: 'notice ok' }, t('daily.codePackagePath') + ' ' + D.codePackage) : null,
        (D.codeArtifacts || []).length
          ? h('div', null, D.codeArtifacts.map(function (item) {
            return h('div', { class: 'code-artifact-row' },
              h('div', { style: 'min-width:0' },
                h('strong', null, item.name),
                h('div', { class: 'muted code-path', title: item.path }, item.path + ' · ' + Math.max(1, Math.round(item.size / 1024)) + ' KB'),
                /(\.png|\.jpe?g|\.webp)$/i.test(item.name)
                  ? h('img', { src: artifactUrl(item.path), alt: item.name, style: 'max-height:90px;max-width:100%;border-radius:6px;margin-top:6px' })
                  : null),
              h('div', { class: 'toolbar' },
                h('button', { class: 'btn small', onclick: function () { copyText(item.path) } }, t('daily.codeCopyPath')),
                h('button', { class: 'btn small', onclick: function () { revealArtifact(project, item) } }, t('daily.codeReveal'))))
          }))
          : h('div', { class: 'muted' }, t('daily.codeNoArtifacts')))
    }

    function codeDevicePanel (project) {
      if (project.kind === 'miniprogram') return codeWechatPanel(project)
      if (project.kind === 'android' || project.kind === 'flutter') return codeAndroidPanel(project)
      return null
    }

    function codeProjectPanel (project) {
      var scripts = project.scripts || {}
      var primary = ['install', 'dev', 'build', 'test'].filter(function (kind) { return Boolean(scripts[kind]) }).map(function (kind) {
        return h('button', {
          class: 'btn ' + (kind === 'dev' ? 'primary' : ''),
          disabled: D.codeBusy,
          onclick: function () { runCode(kind) },
        }, t('daily.codeRun' + kind.charAt(0).toUpperCase() + kind.slice(1)))
      })
      var device = codeDevicePanel(project)
      return h('div', null,
        h('div', { class: 'panel code-project-head' },
          h('div', { class: 'code-project-top' },
            h('div', { class: 'code-project-title' },
              h('h3', null, project.name),
              h('div', { class: 'muted code-path', title: project.path }, project.path),
              h('div', { class: 'meta' },
                h('span', { class: 'pill' }, project.kind),
                project.packageManager ? h('span', { class: 'pill' }, project.packageManager) : null,
                (D.codeGit && D.codeGit.repo && D.codeGit.branch) ? h('span', { class: 'pill' }, D.codeGit.branch) : null)),
            h('div', { class: 'toolbar code-project-actions' },
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { D.codeProject = null; render() } }, t('daily.codeBackProjects')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { openProjectFolder(project) } }, t('daily.codeOpenFolder')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { renameCodeProject(project) } }, t('daily.codeRename')),
              h('button', { class: 'btn small danger', disabled: D.codeBusy, onclick: function () { removeCodeProject(project) } }, t('common.delete')))),
          primary.length ? h('div', { class: 'toolbar code-primary-actions' }, primary) : null),
        codeTaskPanel(project),
        codeDetails(t('daily.codeRuns'), codeRunsPanel(project), true),
        codeDetails(t('daily.codeScriptsSection'), codeScriptsPanel(project), false),
        device ? codeDetails(t('daily.codeDevices'), device, true) : null,
        codeDetails(t('daily.codeGit'), codeGitPanel(project), false),
        codeDetails(t('daily.codeArtifactsSection'), codeArtifactsPanel(project), false),
        codeDetails(t('daily.codeEnv'), codeEnvPanel(), false))
    }

    function codeRunsPanel (project) {
      var runs = (D.codeRuns || []).filter(function (run) { return run.projectId === project.id }).slice(0, 10)
      return h('div', null,
        runs.length ? h('div', null, runs.map(function (run) {
          var port = run.port ? h('a', { class: 'link', href: 'http://127.0.0.1:' + run.port, target: '_blank', rel: 'noreferrer' }, t('daily.codePreviewPort', { port: run.port })) : null
          return h('div', { class: 'row-between code-list-row' },
            h('div', null,
              h('strong', null, '#' + run.id + ' ' + run.kind),
              h('div', { class: 'muted' }, run.command)),
            h('div', { class: 'toolbar' },
              h('span', { class: 'pill' }, t('daily.codeRunStatus' + run.status.charAt(0).toUpperCase() + run.status.slice(1))),
              port,
              run.port ? h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { screenshotRun(run) } }, t('daily.codeWebScreenshot')) : null,
              h('button', { class: 'btn small', onclick: function () { showCodeLog(run) } }, t('daily.codeLog')),
              run.status === 'running' ? h('button', { class: 'btn small danger', disabled: D.codeBusy, onclick: function () { stopCodeRun(run) } }, t('daily.codeStop')) : null))
        })) : h('p', { class: 'muted' }, t('daily.codeNoRuns')),
        D.codeWebShot ? h('div', { class: 'panel mt-10' },
          h('div', { class: 'muted' }, D.codeWebShot.url || ''),
          h('img', { src: artifactUrl(D.codeWebShot.screenshot), alt: t('daily.codeWebShotAlt'), class: 'code-shot' })) : null,
        D.codeLog ? h('div', null,
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn small', onclick: function () { copyText(D.codeLog) } }, t('daily.codeCopyLog'))),
          h('pre', { class: 'code-pre tall' }, D.codeLog)) : null)
    }

    function codeEnvPanel () {
      var items = D.codeEnv || []
      return h('div', null,
        h('p', { class: 'muted' }, t('daily.codeEnvHint')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn small', disabled: D.codeBusy, onclick: refreshCodeEnv }, t('daily.codeEnvRefresh'))),
        items.length ? h('div', null, items.map(function (item) {
          var label = codeEnvLabel(item.id)
          var actions: any[] = []
          if (item.installable && item.status !== 'ok') {
            actions.push(h('button', { class: 'btn small primary', disabled: D.codeBusy, onclick: function () { installCodeEnv(item) } }, t('daily.codeInstall')))
          }
          if (item.updateUrl) {
            actions.push(h('a', { class: 'link', href: item.updateUrl, target: '_blank', rel: 'noreferrer' }, t('daily.codeDownload')))
          }
          return h('div', { class: 'row-between code-list-row' },
            h('div', null,
              h('span', { class: 'pill' }, t('daily.codeEnvStatus' + item.status.charAt(0).toUpperCase() + item.status.slice(1))),
              ' ' + label + (item.version ? ' ' + item.version : ''),
              item.hint ? h('div', { class: 'muted' }, bi(item.hint)) : null),
            h('div', { class: 'toolbar' }, actions))
        })) : h('p', { class: 'muted' }, t('daily.codeEnvMissing')))
    }

    /** 工程入口分块：打开已有 / 新建 / 克隆，各自一块，避免一排控件混在一起。 */
    function codeHubBlock (title, controls, hint) {
      return h('section', { class: 'code-hub-block' },
        h('h4', { class: 'code-hub-title' }, title),
        hint ? h('p', { class: 'code-hub-hint' }, hint) : null,
        controls)
    }

    function codeProjectHub () {
      var projects = D.codeProjects || []
      var templates = D.codeTemplates || []
      return h('div', { class: 'panel code-hub' },
        codeHubBlock(t('daily.codeOpenExisting'),
          h('div', { class: 'toolbar' },
            field(t('daily.codePath'), 'code-path', h('input', {
              type: 'text',
              id: 'code-path',
              placeholder: t('daily.codePathPlaceholder'),
              value: D.codePath,
              class: 'grow-input',
              onchange: function (event) { D.codePath = event.target.value },
            })),
            h('button', { class: 'btn primary', disabled: D.codeBusy, onclick: openCodeProject }, t('daily.codeOpen')),
            h('button', { class: 'btn', disabled: D.codeBusy, onclick: function () { D.codePath = ''; loadCode() } }, t('daily.codeRefresh'))),
          t('daily.codeOpenExistingHint')),
        templates.length ? codeHubBlock(t('daily.codeNewProjectTitle'),
          h('div', { class: 'toolbar' },
            field(t('daily.codeTemplate'), 'code-new-template', h('select', { id: 'code-new-template', onchange: function (event) { D.codeNewTemplate = event.target.value } },
              templates.map(function (item) {
                return h('option', { value: item.id, selected: D.codeNewTemplate === item.id }, item.name)
              }))),
            field(t('daily.codeNewPath'), 'code-new-path', h('input', {
              type: 'text',
              id: 'code-new-path',
              placeholder: t('daily.codeNewPath'),
              value: D.codeNewPath,
              class: 'grow-input',
              onchange: function (event) { D.codeNewPath = event.target.value },
            })),
            field(t('daily.codeNewName'), 'code-new-name', h('input', {
              type: 'text',
              id: 'code-new-name',
              placeholder: t('daily.codeNewName'),
              value: D.codeNewName,
              onchange: function (event) { D.codeNewName = event.target.value },
            })),
            h('button', { class: 'btn primary', disabled: D.codeBusy, onclick: createCodeProject }, t('daily.codeCreate'))),
          t('daily.codeNewHint')) : null,
        codeHubBlock(t('daily.codeClone'),
          h('div', { class: 'toolbar' },
            field(t('daily.codeCloneUrl'), 'code-clone-url', h('input', {
              type: 'text',
              id: 'code-clone-url',
              placeholder: t('daily.codeCloneUrl'),
              value: D.codeCloneUrl,
              class: 'grow-input',
              onchange: function (event) { D.codeCloneUrl = event.target.value },
            })),
            field(t('daily.codeClonePath'), 'code-clone-path', h('input', {
              type: 'text',
              id: 'code-clone-path',
              placeholder: t('daily.codeNewPath'),
              value: D.codeClonePath,
              class: 'grow-input',
              onchange: function (event) { D.codeClonePath = event.target.value },
            })),
            field(t('daily.codeNewName'), 'code-clone-name', h('input', {
              type: 'text',
              id: 'code-clone-name',
              placeholder: t('daily.codeNewName'),
              value: D.codeCloneName,
              onchange: function (event) { D.codeCloneName = event.target.value },
            })),
            h('button', { class: 'btn', disabled: D.codeBusy, onclick: cloneCodeProject }, t('daily.codeClone'))),
          t('daily.codeCloneHint')),
        h('div', { class: 'code-list-title' }, t('daily.codeProjects')),
        projects.length ? h('div', { class: 'code-project-list' }, projects.map(codeProjectRow)) : h('p', { class: 'muted' }, t('daily.codeNoProjects')))
    }

    function codePage () {
      var caps = D.codeCapabilities || {}
      return h('div', { class: 'page code-page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.codeWorkbench')),
          h('p', null, t('daily.codeDesc')),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, caps.shell ? t('daily.codeShellOn') : t('daily.codeShellOff')),
            h('span', { class: 'pill' }, caps.env ? t('daily.codeEnvOn') : t('daily.codeEnvOff')))),
        D.codeMessage ? h('div', { class: 'notice warn code-notice' }, D.codeMessage,
          h('button', { class: 'btn small', onclick: function () { D.codeMessage = ''; render() } }, '×')) : null,
        D.codeBusy ? h('div', { class: 'notice code-busy' }, t('daily.codeWorking')) : null,
        workspacePanel(),
        D.codeProject
          ? codeProjectPanel(D.codeProject)
          : h('div', null,
            codeProjectHub(),
            codeDetails(t('daily.codeEnv'), codeEnvPanel(), false)))
    }

    /* ------------------------------------------------ 思维导图 */

    var MAP_STRUCTURES = [
      ['mindmap', 'daily.mindmapStructure.mindmap'],
      ['logic-right', 'daily.mindmapStructure.logicRight'],
      ['logic-left', 'daily.mindmapStructure.logicLeft'],
      ['org-down', 'daily.mindmapStructure.orgDown'],
      ['org-up', 'daily.mindmapStructure.orgUp'],
      ['tree-right', 'daily.mindmapStructure.treeRight'],
      ['tree-left', 'daily.mindmapStructure.treeLeft'],
      ['brace-right', 'daily.mindmapStructure.brace'],
      ['timeline-vertical', 'daily.mindmapStructure.timelineV'],
      ['timeline-horizontal', 'daily.mindmapStructure.timelineH'],
      ['fishbone-left', 'daily.mindmapStructure.fishbone'],
      ['unbalanced', 'daily.mindmapStructure.unbalanced'],
    ]
    var MAP_THEMES = ['dawn', 'classic', 'forest', 'ocean', 'mono', 'dark']

    function structureLabel (value) {
      for (var i = 0; i < MAP_STRUCTURES.length; i += 1) {
        if (MAP_STRUCTURES[i][0] === value) return t(MAP_STRUCTURES[i][1])
      }
      return t('daily.mindmapStructure.logic')
    }

    function mapNodeCount (doc) {
      var count = 0
      function walk (node) {
        count += 1
        ;(node.children || []).forEach(walk)
        ;(node.detached || []).forEach(walk)
        ;(node.callouts || []).forEach(walk)
      }
      ;(doc.sheets || []).forEach(function (sheet) { walk(sheet.root) })
      return count
    }

    function findMapNode (doc, id) {
      var found: any = null
      function walk (node) {
        if (!node || found) return
        if (node.id === id) { found = node; return }
        ;(node.children || []).forEach(walk)
        ;(node.detached || []).forEach(walk)
        ;(node.callouts || []).forEach(walk)
      }
      ;(doc.sheets || []).forEach(function (sheet) { walk(sheet.root) })
      return found
    }

    function findMapParent (doc, id) {
      var found: any = null
      function walk (node, parent) {
        if (!node || found) return
        if (node.id === id) { found = parent; return }
        ;(node.children || []).forEach(function (child) { walk(child, node) })
        ;(node.detached || []).forEach(function (child) { walk(child, node) })
        ;(node.callouts || []).forEach(function (child) { walk(child, node) })
      }
      ;(doc.sheets || []).forEach(function (sheet) { walk(sheet.root, null) })
      return found
    }

    function currentSheet () {
      if (!D.mapDoc) return null
      for (var i = 0; i < D.mapDoc.sheets.length; i += 1) {
        if (D.mapDoc.sheets[i].id === D.mapSheetId) return D.mapDoc.sheets[i]
      }
      return D.mapDoc.sheets[0] || null
    }

    function loadMindmaps () {
      return apiGet('mindmap/list').then(function (list) {
        D.mindmaps = list || []
        render()
      }).catch(reportError)
    }

    function paintMapSvg () {
      var box = document.getElementById('mm-canvas')
      if (!box) return
      box.innerHTML = D.mapSvg || ''
      var svg = box.querySelector('svg')
      if (svg) {
        var width = Number(svg.getAttribute('width')) || 0
        if (width > 0) {
          svg.style.width = (width * D.mapZoom) + 'px'
          svg.style.maxWidth = 'none'
          svg.style.height = 'auto'
        }
      }
    }

    function loadMapSvg (force) {
      if (!D.mapDoc) return Promise.resolve()
      var key = D.mapDoc.id + ':' + D.mapSheetId + ':' + D.mapDoc.revision
      if (!force && D.mapSvg && D.mapSvgKey === key) { paintMapSvg(); return Promise.resolve() }
      return apiGet('mindmap/svg', { id: D.mapDoc.id, sheet: D.mapSheetId }).then(function (res) {
        D.mapSvg = (res && res.svg) || ''
        D.mapSvgKey = key
        paintMapSvg()
      }).catch(reportError)
    }

    function syncMapSource () {
      if (!D.mapDoc) return Promise.resolve()
      if (D.mapSourceMode === 'json') {
        D.mapSourceText = JSON.stringify(D.mapDoc, null, 2)
        var textarea = document.getElementById('mm-source')
        if (textarea) (textarea as any).value = D.mapSourceText
        return Promise.resolve()
      }
      return apiGet('mindmap/outline', { id: D.mapDoc.id, sheet: D.mapSheetId }).then(function (res) {
        D.mapSourceText = (res && res.body) || ''
        var area = document.getElementById('mm-source')
        if (area) (area as any).value = D.mapSourceText
      }).catch(reportError)
    }

    function pushMapHistory (doc) {
      D.mapHistory = D.mapHistory.slice(0, D.mapHistoryIndex + 1)
      D.mapHistory.push(doc)
      D.mapHistoryIndex = D.mapHistory.length - 1
    }

    function adoptMapDoc (doc, push?, selectId?) {
      D.mapDoc = doc
      if (push) pushMapHistory(doc)
      var sheet = currentSheet()
      if (!sheet) { D.mapSheetId = doc.sheets[0] ? doc.sheets[0].id : ''; sheet = currentSheet() }
      if (selectId) D.mapSelected = selectId
      else if (sheet && !findMapNode(doc, D.mapSelected)) D.mapSelected = sheet.root.id
      render()
      return loadMapSvg(true).then(function () { return syncMapSource() })
    }

    function openMap (id) {
      D.mapBusy = true
      D.error = ''
      render()
      return Promise.all([
        apiGet('mindmap/get', { id: id }),
        apiGet('mindmap/outline', { id: id }),
      ]).then(function (results) {
        var doc = results[0]
        var outline = results[1]
        D.mapDoc = doc
        D.mapSheetId = doc.sheets[0] ? doc.sheets[0].id : ''
        D.mapSelected = doc.sheets[0] ? doc.sheets[0].root.id : ''
        D.mapHistory = [doc]
        D.mapHistoryIndex = 0
        D.mapZoom = 1
        D.mapTool = 'select'
        D.mapConnectFrom = ''
        D.mapSaveStatus = t('daily.saveSaved')
        D.mapSourceMode = 'outline'
        D.mapSourceText = (outline && outline.body) || ''
        D.page = 'mindmap-editor'
        D.mapBusy = false
        render()
        return loadMapSvg(true)
      }).catch(function (error) {
        D.mapBusy = false
        reportError(error)
      })
    }

    /** 自动保存状态：只存 key（可选时间），文案在渲染时按当前语言解析。 */
    function saveStatusText (key, time?) {
      return time ? t(key, { time: time }) : t(key)
    }

    function setMapSaveStatus (key, time?) {
      D.mapSaveStatus = saveStatusText(key, time)
      var el = document.getElementById('mm-save-status')
      if (el) el.textContent = D.mapSaveStatus
    }

    function scheduleMapAutosave () {
      if (!D.mapDoc || !D.mapSelected) return
      if (D.mapSaveTimer) clearTimeout(D.mapSaveTimer)
      setMapSaveStatus('daily.saveUnsaved')
      D.mapSaveTimer = setTimeout(function () {
        D.mapSaveTimer = null
        void applyInspector(true)
      }, 900)
    }

    function applyMapOps (ops, doneText?, options?) {
      if (!D.mapDoc) return Promise.resolve()
      var before = D.mapDoc
      var silent = !!(options && options.silent)
      if (silent) {
        D.mapSaving = true
        setMapSaveStatus('daily.saveSaving')
      } else {
        D.mapBusy = true
        render()
      }
      return api('mindmap/apply', {
        id: before.id,
        ops: ops,
        expectedRevision: before.revision,
        sheet: D.mapSheetId,
      }).then(function (doc) {
        D.mapSaving = false
        if (!silent) D.mapBusy = false
        toast(doneText || t('daily.mindmapUpdated'), 'ok')
        setMapSaveStatus('daily.saveSavedAt', new Date().toLocaleTimeString())
        if (silent) {
          D.mapDoc = doc
          pushMapHistory(doc)
          if (options && options.selectId) D.mapSelected = options.selectId
          void loadMapSvg(true).then(syncMapSource)
          return doc
        }
        return adoptMapDoc(doc, true, options && options.selectId)
      }).catch(function (error) {
        D.mapSaving = false
        D.mapBusy = false
        setMapSaveStatus('daily.saveFailed')
        reportError(error)
      })
    }

    function applyInspector (silent?) {
      if (!D.mapDoc || !D.mapSelected) return
      var value = function (id) { var el = document.getElementById(id); return el ? (el as any).value : '' }
      var checked = function (id) { var el = document.getElementById(id); return el ? !!(el as any).checked : false }
      var patch = {
        text: value('mm-text'),
        note: value('mm-note'),
        href: value('mm-href'),
        labels: String(value('mm-labels')).split(',').map(function (item) { return item.trim() }).filter(Boolean),
        markers: String(value('mm-markers')).split(',').map(function (item) { return item.trim() }).filter(Boolean),
        width: Number(value('mm-width')) || 0,
        collapsed: checked('mm-collapsed'),
      }
      return applyMapOps([{ op: 'update', id: D.mapSelected, patch: patch }], t('daily.mindmapUpdated'), { silent: !!silent })
    }

    function addMapChild () {
      if (!D.mapSelected) return
      return applyMapOps([{ op: 'add', parentId: D.mapSelected, node: { text: t('daily.mindmapNewNode') } }], t('msg.saved'))
    }

    function addMapSibling () {
      if (!D.mapDoc || !D.mapSelected) return
      var parent = findMapParent(D.mapDoc, D.mapSelected)
      if (!parent) return addMapChild()
      return applyMapOps([{ op: 'add', parentId: parent.id, node: { text: t('daily.mindmapNewNode') } }], t('msg.saved'))
    }

    function removeMapNode () {
      if (!D.mapDoc || !D.mapSelected) return
      var sheet = currentSheet()
      if (sheet && sheet.root.id === D.mapSelected) { toast(t('daily.mindmapNoSelection'), 'warn'); return }
      return applyMapOps([{ op: 'remove', id: D.mapSelected }], t('msg.saved'))
    }

    function toggleMapCollapse () {
      if (!D.mapDoc || !D.mapSelected) return
      var node = findMapNode(D.mapDoc, D.mapSelected)
      if (!node) return
      return applyMapOps([{ op: 'update', id: node.id, patch: { collapsed: !node.collapsed } }], t('daily.mindmapUpdated'))
    }

    function undoMap () {
      if (!D.mapDoc || D.mapHistoryIndex <= 0) return
      var target = D.mapHistory[D.mapHistoryIndex - 1]
      return api('mindmap/replace', { id: D.mapDoc.id, doc: target, expectedRevision: D.mapDoc.revision }).then(function (doc) {
        D.mapHistoryIndex -= 1
        D.mapHistory[D.mapHistoryIndex] = doc
        return adoptMapDoc(doc, false)
      }).catch(reportError)
    }

    function redoMap () {
      if (!D.mapDoc || D.mapHistoryIndex >= D.mapHistory.length - 1) return
      var target = D.mapHistory[D.mapHistoryIndex + 1]
      return api('mindmap/replace', { id: D.mapDoc.id, doc: target, expectedRevision: D.mapDoc.revision }).then(function (doc) {
        D.mapHistoryIndex += 1
        D.mapHistory[D.mapHistoryIndex] = doc
        return adoptMapDoc(doc, false)
      }).catch(reportError)
    }

    function applyMapSource () {
      if (!D.mapDoc) return
      var area = document.getElementById('mm-source')
      var source = area ? (area as any).value : D.mapSourceText
      D.mapBusy = true
      render()
      var request = D.mapSourceMode === 'json'
        ? Promise.resolve().then(function () { return JSON.parse(source) }).then(function (doc) {
          return api('mindmap/replace', { id: D.mapDoc.id, doc: doc, expectedRevision: D.mapDoc.revision })
        })
        : api('mindmap/outline/save', { id: D.mapDoc.id, outline: source, expectedRevision: D.mapDoc.revision, sheet: D.mapSheetId })
      return request.then(function (doc) {
        D.mapBusy = false
        toast(t('daily.mindmapUpdated'), 'ok')
        return adoptMapDoc(doc, true)
      }).catch(function (error) {
        D.mapBusy = false
        reportError(error)
      })
    }

    function downloadBlob (blob, filename) {
      var url = URL.createObjectURL(blob)
      var anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(function () { URL.revokeObjectURL(url) }, 2000)
    }

    function exportRasterClient (format) {
      if (!D.mapDoc) return
      apiGet('mindmap/svg', { id: D.mapDoc.id, sheet: D.mapSheetId }).then(function (res) {
        var svg = res && res.svg ? res.svg : ''
        if (!svg) throw new Error(t('daily.mindmapImportFailed'))
        var blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
        var url = URL.createObjectURL(blob)
        var image = new Image()
        image.onload = function () {
          var scale = 2
          var width = Math.max(1, Math.round((image.naturalWidth || 800) * scale))
          var height = Math.max(1, Math.round((image.naturalHeight || 600) * scale))
          var canvas = document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          var ctx = canvas.getContext('2d')
          if (!ctx) { URL.revokeObjectURL(url); reportError(new Error(t('daily.mapCanvasUnsupported'))); return }
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, width, height)
          ctx.drawImage(image, 0, 0, width, height)
          URL.revokeObjectURL(url)
          canvas.toBlob(function (data) {
            if (!data) { reportError(new Error(t('daily.mapExportFailed'))); return }
            var name = (D.mapDoc.title || 'mindmap').replace(/[\\/:*?"<>|]/g, '_')
            downloadBlob(data, name + '.' + format)
          }, format === 'jpg' ? 'image/jpeg' : 'image/png', 0.92)
        }
        image.onerror = function () {
          URL.revokeObjectURL(url)
          reportError(new Error(t('daily.mapSvgFailed')))
        }
        image.src = url
      }).catch(reportError)
    }

    /** 导出格式收进弹窗：画布工具栏只留一个入口。 */
    function exportMapDialog () {
      if (!D.mapDoc) return
      var format = 'md'
      var formats = ['md', 'svg', 'png', 'jpg', 'pdf', 'xmind']
      showModal(t('daily.mindmapExport'), h('div', { class: 'panel' },
        field(t('daily.mindmapExportFormat'), 'mm-export-format',
          h('select', { id: 'mm-export-format', onchange: function (event) { format = event.target.value } },
            formats.map(function (item) { return h('option', { value: item }, t('daily.mindmapExport.' + item)) }))),
      ), [
        { label: t('common.cancel'), kind: 'ghost' },
        { label: t('daily.mindmapExport'), kind: 'primary', onClick: function (close) { close(); exportMap(format) } },
      ])
    }

    function exportMap (format) {
      if (!D.mapDoc) return
      if (format === 'png' || format === 'jpg') { exportRasterClient(format); return }
      var url = '/api/intelligent-work/daily/download?what=mindmap&id=' + encodeURIComponent(D.mapDoc.id)
        + '&format=' + encodeURIComponent(format)
        + '&sheet=' + encodeURIComponent(D.mapSheetId)
      var anchor = document.createElement('a')
      anchor.href = url
      anchor.download = ''
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    }

    function importMapFile (input) {
      var file = input.files && input.files[0]
      if (!file) return
      if (file.size > 50 * 1024 * 1024) { toast(t('daily.mindmapImportFailed'), 'error'); return }
      var reader = new FileReader()
      reader.onload = function () {
        var data = String(reader.result || '')
        var comma = data.indexOf(',')
        var base64 = comma >= 0 ? data.slice(comma + 1) : data
        api('mindmap/import', { base64: base64, title: file.name.replace(/\.xmind$/iu, '') }).then(function (doc) {
          toast(t('daily.mindmapUpdated'), 'ok')
          return openMap(doc.id)
        }).catch(function (error) {
          D.error = error && error.message ? error.message : t('daily.mindmapImportFailed')
          D.mapBusy = false
          render()
        })
      }
      reader.readAsDataURL(file)
    }

    function newMapDialog () {
      var titleInput = h('input', { type: 'text', placeholder: t('daily.mindmapNewTitle'), value: t('daily.mindmapTitle') })
      var select = h('select', null, MAP_STRUCTURES.map(function (item) {
        return h('option', { value: item[0] }, t(item[1]))
      }))
      var dialog = showModal(t('daily.mindmapNew'), h('div', { class: 'panel' },
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapNewTitle')), titleInput),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapStructure')), select),
      ), [{
        label: t('daily.mindmapNew'),
        kind: 'primary',
        onClick: function (close) {
          api('mindmap/create', { title: titleInput.value, structure: select.value }).then(function (doc) {
            close()
            return openMap(doc.id)
          }).catch(reportError)
        },
      }])
      return dialog
    }

    function mapTreeRows (doc, node, depth, rows) {
      rows.push(h('button', {
        class: 'mm-tree-row' + (node.id === D.mapSelected ? ' active' : ''),
        style: 'padding-left:' + (6 + depth * 14) + 'px',
        onclick: function () {
          if (D.mapTool === 'connect') { mapConnect(node.id); return }
          D.mapSelected = node.id
          D.mapTool = 'select'
          render()
        },
        ondblclick: function (event) { event.stopPropagation(); renameMapNode(node) },
      },
      h('span', { class: 'mm-tree-text' }, node.text || t('daily.mindmapUntitled')),
      (node.children && node.children.length) ? h('span', { class: 'muted' }, String(node.children.length)) : null))
      ;(node.children || []).forEach(function (child) { mapTreeRows(doc, child, depth + 1, rows) })
    }

    function mindmapPage () {
      var list = D.mindmaps
      var importInput = h('input', {
        type: 'file',
        accept: '.xmind',
        style: 'display:none',
        id: 'mm-import',
        onchange: function (event) { importMapFile(event.target) },
      })
      var cards = (list || []).map(function (item) {
        return h('article', { class: 'feature-card mm-card' },
          item.hasThumbnail
            ? h('img', { class: 'mm-thumb', src: '/api/intelligent-work/daily/mindmap/asset?id=' + encodeURIComponent(item.id) + '&name=thumbnail.svg', alt: item.title })
            : h('div', { class: 'mm-thumb mm-thumb-empty' }, 'MAP'),
          h('h3', null, item.title),
          h('p', { class: 'muted' }, t('daily.mindmapSheetCount', { count: item.sheetCount }) + ' · ' + t('daily.mindmapNodeCountLabel', { count: item.nodeCount })),
          h('div', { class: 'actions' },
            h('button', { class: 'btn primary', onclick: function () { void openMap(item.id) } }, t('daily.mindmapOpen')),
            h('button', { class: 'btn small', onclick: function () { var a = document.createElement('a'); a.href = '/api/intelligent-work/daily/download?what=mindmap&id=' + encodeURIComponent(item.id) + '&format=md'; document.body.appendChild(a); a.click(); a.remove() } }, 'MD'),
            h('button', { class: 'btn small', onclick: function () { var a = document.createElement('a'); a.href = '/api/intelligent-work/daily/download?what=mindmap&id=' + encodeURIComponent(item.id) + '&format=xmind'; document.body.appendChild(a); a.click(); a.remove() } }, 'XMind'),
            h('button', {
              class: 'btn small danger',
              onclick: function () {
                if (!window.confirm(t('daily.mindmapDeleteConfirm'))) return
                api('mindmap/remove', { id: item.id }).then(loadMindmaps).catch(reportError)
              },
            }, t('daily.mindmapDelete'))))
      })
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.mindmapTitle')),
          h('p', null, t('daily.mindmapDesc')),
          h('div', { class: 'toolbar', style: 'margin-top:16px' },
            h('button', { class: 'btn primary', onclick: newMapDialog }, t('daily.mindmapNew')),
            h('button', { class: 'btn', onclick: function () { var input = document.getElementById('mm-import'); if (input) (input as any).click() } }, t('daily.mindmapImport')),
            importInput)),
        notice(),
        list === null
          ? h('div', { class: 'panel' }, t('common.loading'))
          : (cards.length
            ? h('div', { class: 'feature-grid' }, cards)
            : h('div', { class: 'panel' }, emptyState(t('daily.mindmapEmpty'), { actions: [
              h('button', { class: 'btn primary', onclick: newMapDialog }, t('daily.mindmapNew')),
              h('button', { class: 'btn', onclick: function () { var input = document.getElementById('mm-import'); if (input) (input as any).click() } }, t('daily.mindmapImport')),
            ] }))))
    }

    function renameMapNode (node) {
      if (!node) return
      var input = h('input', { type: 'text', value: node.text || '' })
      return showModal(t('daily.mindmapText'), h('div', { class: 'panel' },
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapText')), input),
      ), [{
        label: t('daily.mindmapApply'),
        kind: 'primary',
        onClick: function (close) {
          close()
          void applyMapOps([{ op: 'update', id: node.id, patch: { text: input.value } }], t('daily.mindmapUpdated'))
        },
      }])
    }

    function addMapBoundary () {
      if (!D.mapSelected) return
      var input = h('input', { type: 'text', value: t('daily.mindmapBoundary') })
      return showModal(t('daily.mindmapBoundary'), h('div', { class: 'panel' },
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapText')), input),
      ), [{
        label: t('daily.mindmapApply'),
        kind: 'primary',
        onClick: function (close) {
          close()
          void applyMapOps([{ op: 'addBoundary', id: D.mapSelected, text: input.value }], t('daily.mindmapUpdated'))
        },
      }])
    }

    function addMapSummary () {
      if (!D.mapSelected) return
      var input = h('input', { type: 'text', value: t('daily.mindmapSummary') })
      return showModal(t('daily.mindmapSummary'), h('div', { class: 'panel' },
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapText')), input),
      ), [{
        label: t('daily.mindmapApply'),
        kind: 'primary',
        onClick: function (close) {
          close()
          void applyMapOps([{ op: 'addSummary', id: D.mapSelected, text: input.value }], t('daily.mindmapUpdated'))
        },
      }])
    }

    function mapConnect (id) {
      if (!D.mapConnectFrom) {
        D.mapConnectFrom = id
        D.mapSelected = id
        toast(t('daily.mindmapConnectHint'), 'ok')
        render()
        return
      }
      if (D.mapConnectFrom === id) {
        D.mapConnectFrom = ''
        render()
        return
      }
      var from = D.mapConnectFrom
      D.mapConnectFrom = ''
      D.mapTool = 'select'
      void applyMapOps([{ op: 'addRelationship', from: from, to: id }], t('daily.mindmapUpdated'))
    }

    function switchMapSheet (id) {
      if (!D.mapDoc || id === D.mapSheetId) return
      D.mapSheetId = id
      var sheet = currentSheet()
      D.mapSelected = sheet ? sheet.root.id : ''
      D.mapTool = 'select'
      D.mapConnectFrom = ''
      D.mapSvg = ''
      render()
      void loadMapSvg(true).then(syncMapSource)
    }

    function addMapSheet () {
      if (!D.mapDoc) return
      var input = h('input', { type: 'text', value: 'Sheet ' + (D.mapDoc.sheets.length + 1) })
      return showModal(t('daily.mindmapNewSheet'), h('div', { class: 'panel' },
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapSheetTitle')), input),
      ), [{
        label: t('daily.mindmapNewSheet'),
        kind: 'primary',
        onClick: function (close) {
          close()
          D.mapBusy = true
          render()
          api('mindmap/apply', {
            id: D.mapDoc.id,
            ops: [{ op: 'addSheet', title: input.value }],
            expectedRevision: D.mapDoc.revision,
            sheet: D.mapSheetId,
          }).then(function (doc) {
            var last = doc.sheets[doc.sheets.length - 1]
            D.mapBusy = false
            D.mapSheetId = last ? last.id : D.mapSheetId
            D.mapSelected = last ? last.root.id : ''
            D.page = 'mindmap-editor'
            render()
            return loadMapSvg(true).then(syncMapSource)
          }).catch(function (error) {
            D.mapBusy = false
            reportError(error)
          })
        },
      }])
    }

    function removeMapSheet () {
      if (!D.mapDoc || D.mapDoc.sheets.length <= 1) return
      var sheet = currentSheet()
      if (!sheet) return
      if (!window.confirm(t('daily.mindmapRemoveSheetConfirm'))) return
      D.mapBusy = true
      render()
      api('mindmap/apply', {
        id: D.mapDoc.id,
        ops: [{ op: 'removeSheet', sheetId: sheet.id }],
        expectedRevision: D.mapDoc.revision,
        sheet: sheet.id,
      }).then(function (doc) {
        D.mapBusy = false
        D.mapSheetId = doc.sheets[0] ? doc.sheets[0].id : ''
        D.mapSelected = doc.sheets[0] ? doc.sheets[0].root.id : ''
        render()
        return loadMapSvg(true).then(syncMapSource)
      }).catch(function (error) {
        D.mapBusy = false
        reportError(error)
      })
    }

    function renameMapSheet (sheet) {
      if (!sheet) return
      var input = h('input', { type: 'text', value: sheet.title })
      return showModal(t('daily.mindmapSheetTitle'), h('div', { class: 'panel' },
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapSheetTitle')), input),
      ), [{
        label: t('daily.mindmapApply'),
        kind: 'primary',
        onClick: function (close) {
          close()
          void applyMapOps([{ op: 'renameSheet', sheetId: sheet.id, title: input.value }], t('daily.mindmapUpdated'))
        },
      }])
    }

    function mindmapEditorPage () {
      var doc = D.mapDoc
      if (!doc) return h('div', { class: 'page' }, h('div', { class: 'panel' }, D.mapBusy ? t('common.loading') : t('daily.mindmapEmpty')))
      var sheet = currentSheet()
      var node = D.mapSelected ? findMapNode(doc, D.mapSelected) : null
      var treeRows: any[] = []
      if (sheet) mapTreeRows(doc, sheet.root, 0, treeRows)
      var canvas = h('div', { class: 'mm-canvas', id: 'mm-canvas' })
      canvas.innerHTML = D.mapSvg || ''
      var canvasSvg = canvas.querySelector('svg')
      if (canvasSvg) {
        var natural = Number(canvasSvg.getAttribute('width')) || 0
        if (natural > 0) {
          canvasSvg.style.width = (natural * D.mapZoom) + 'px'
          canvasSvg.style.maxWidth = 'none'
          canvasSvg.style.height = 'auto'
        }
      }
      canvas.addEventListener('click', function (event) {
        var target = event.target as any
        var holder = target && target.closest ? target.closest('[data-id]') : null
        if (holder) {
          var id = holder.getAttribute('data-id')
          if (D.mapTool === 'connect') { mapConnect(id); return }
          D.mapSelected = id
          D.mapTool = 'select'
          D.mapConnectFrom = ''
          render()
        }
      })
      var inspector = node ? h('div', { class: 'mm-inspector' },
        h('h3', null, t('daily.mindmapNode')),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapText')), h('textarea', { id: 'mm-text', rows: 3, oninput: scheduleMapAutosave }, node.text || '')),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapNote')), h('textarea', { id: 'mm-note', rows: 4, oninput: scheduleMapAutosave }, node.note || '')),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapHref')), h('input', { id: 'mm-href', type: 'text', value: node.href || '', oninput: scheduleMapAutosave })),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapLabels')), h('input', { id: 'mm-labels', type: 'text', value: (node.labels || []).join(', '), oninput: scheduleMapAutosave })),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapMarkers')), h('input', { id: 'mm-markers', type: 'text', value: (node.markers || []).join(', '), oninput: scheduleMapAutosave })),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapWidth')), h('input', { id: 'mm-width', type: 'number', value: node.width || '', oninput: scheduleMapAutosave })),
        h('label', { class: 'row' }, h('input', { id: 'mm-collapsed', type: 'checkbox', checked: !!node.collapsed, onchange: scheduleMapAutosave }), h('span', null, t('daily.mindmapCollapse'))),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn primary', disabled: D.mapBusy, onclick: function () { void applyInspector(false) } }, t('daily.mindmapApply')),
          h('button', { class: 'btn small', onclick: addMapChild }, t('daily.mindmapAddChild')),
          h('button', { class: 'btn small', onclick: addMapSibling }, t('daily.mindmapAddSibling')),
          h('button', { class: 'btn small' + (D.mapTool === 'connect' ? ' primary' : ''), onclick: function () { D.mapTool = 'connect'; D.mapConnectFrom = ''; render() } }, t('daily.mindmapConnect')),
          h('button', { class: 'btn small', onclick: addMapBoundary }, t('daily.mindmapBoundary')),
          h('button', { class: 'btn small', onclick: addMapSummary }, t('daily.mindmapSummary')),
          h('button', { class: 'btn small danger', onclick: removeMapNode }, t('daily.mindmapDelete'))))
        : h('div', { class: 'mm-inspector muted' }, t('daily.mindmapNoSelection'))
      var source = h('textarea', { id: 'mm-source', rows: 12, spellcheck: 'false' }, D.mapSourceMode === 'json' ? JSON.stringify(doc, null, 2) : D.mapSourceText)
      return h('div', { class: 'page mm-editor-page' },
        h('section', { class: 'hero' },
          h('h2', null, doc.title),
          h('p', null, structureLabel(sheet ? sheet.structure : 'logic-right') + ' · ' + t('daily.mindmapNodeCountLabel', { count: mapNodeCount({ sheets: sheet ? [sheet] : doc.sheets }) }) + ' · rev ' + doc.revision),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, t('daily.mindmapSheets', { count: doc.sheets.length })),
            h('span', { class: 'pill', id: 'mm-save-status' }, D.mapSaveStatus || t('daily.saveSaved'))),
          h('div', { class: 'toolbar mm-sheet-tabs' }, doc.sheets.map(function (item) {
            return h('button', {
              class: 'btn small' + (item.id === D.mapSheetId ? ' primary' : ''),
              onclick: function () { switchMapSheet(item.id) },
              ondblclick: function (event) { event.stopPropagation(); renameMapSheet(item) },
            }, item.title)
          }), h('button', { class: 'btn small', onclick: addMapSheet }, '+ ' + t('daily.mindmapNewSheet')),
          doc.sheets.length > 1 ? h('button', { class: 'btn small danger', onclick: removeMapSheet }, t('daily.mindmapRemoveSheet')) : null),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn small', disabled: D.mapBusy || D.mapHistoryIndex <= 0, onclick: undoMap }, t('daily.mindmapUndo')),
            h('button', { class: 'btn small', disabled: D.mapBusy || D.mapHistoryIndex >= D.mapHistory.length - 1, onclick: redoMap }, t('daily.mindmapRedo')),
            h('select', {
              id: 'mm-structure',
              'aria-label': t('daily.mindmapStructure'),
              value: sheet ? sheet.structure : 'logic-right',
              onchange: function (event) { void applyMapOps([{ op: 'setStructure', structure: event.target.value }]) },
            }, MAP_STRUCTURES.map(function (item) { return h('option', { value: item[0], selected: sheet && sheet.structure === item[0] }, t(item[1])) })),
            h('select', {
              id: 'mm-theme',
              'aria-label': t('daily.mindmapTheme'),
              value: sheet ? sheet.theme : 'dawn',
              onchange: function (event) { void applyMapOps([{ op: 'setTheme', theme: event.target.value }]) },
            }, MAP_THEMES.map(function (item) { return h('option', { value: item, selected: sheet && sheet.theme === item }, t('daily.mindmapTheme.' + item)) })),
            h('button', { class: 'btn small', onclick: function () { D.mapZoom = Math.min(3, D.mapZoom + 0.2); paintMapSvg() } }, '+'),
            h('button', { class: 'btn small', onclick: function () { D.mapZoom = Math.max(0.4, D.mapZoom - 0.2); paintMapSvg() } }, '-'),
            h('button', { class: 'btn small', onclick: function () { D.mapZoom = 1; paintMapSvg() } }, t('daily.flowchartZoomFit')),
            h('button', { class: 'btn small', disabled: !doc, onclick: exportMapDialog }, t('daily.mindmapExport')))),
        notice(),
        D.mapTool === 'connect' ? h('p', { class: 'muted' }, t('daily.mindmapConnectHint')) : null,
        h('div', { class: 'mm-editor' },
          h('aside', { class: 'mm-tree' }, h('div', { class: 'mm-pane-title' }, t('daily.mindmapOutline')), treeRows),
          h('div', { class: 'mm-canvas-wrap' }, canvas),
          inspector),
        h('section', { class: 'panel mm-source-panel' },
          h('div', { class: 'toolbar' },
            h('strong', null, t('daily.mindmapSource')),
            h('button', { class: 'btn small' + (D.mapSourceMode === 'outline' ? ' primary' : ''), onclick: function () { D.mapSourceMode = 'outline'; void syncMapSource().then(render) } }, t('daily.mindmapOutline')),
            h('button', { class: 'btn small' + (D.mapSourceMode === 'json' ? ' primary' : ''), onclick: function () { D.mapSourceMode = 'json'; void syncMapSource().then(render) } }, t('daily.mindmapJson')),
            h('button', { class: 'btn primary', disabled: D.mapBusy, onclick: applyMapSource }, t('daily.mindmapApply'))),
          h('p', { class: 'muted' }, t('daily.mindmapSourceHint')),
          source))
    }

    /* ------------------------------------------------ 流程图 */

    var FLOW_SHAPES = [
      ['start', 'daily.flowShape.start'],
      ['end', 'daily.flowShape.end'],
      ['process', 'daily.flowShape.process'],
      ['decision', 'daily.flowShape.decision'],
      ['io', 'daily.flowShape.io'],
      ['document', 'daily.flowShape.document'],
      ['database', 'daily.flowShape.database'],
      ['connector', 'daily.flowShape.connector'],
      ['note', 'daily.flowShape.note'],
      ['text', 'daily.flowShape.text'],
    ]

    function flowShapeLabel (shape) {
      for (var i = 0; i < FLOW_SHAPES.length; i += 1) {
        if (FLOW_SHAPES[i][0] === shape) return t(FLOW_SHAPES[i][1])
      }
      return t('daily.flowShape.process')
    }

    function flowNodeOf (doc, id) {
      if (!doc) return null
      for (var i = 0; i < doc.nodes.length; i += 1) {
        if (doc.nodes[i].id === id) return doc.nodes[i]
      }
      return null
    }

    function flowEdgeOf (doc, id) {
      if (!doc) return null
      for (var i = 0; i < doc.edges.length; i += 1) {
        if (doc.edges[i].id === id) return doc.edges[i]
      }
      return null
    }

    function diagramsPage () {
      var cards = [
        { tag: 'MIND', title: t('daily.mindmapTitle'), desc: t('daily.mindmapDesc'), id: 'mindmap' },
        { tag: 'FLOW', title: t('daily.flowchartTitle'), desc: t('daily.flowchartDesc'), id: 'flowchart' },
      ]
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.diagramsTitle')),
          h('p', null, t('daily.diagramsHubDesc'))),
        h('div', { class: 'feature-grid' }, cards.map(function (card) {
          return h('article', { class: 'feature-card' },
            h('div', { class: 'tagline' }, card.tag),
            h('h3', null, card.title),
            h('p', null, card.desc),
            h('div', { class: 'actions' },
              h('button', { class: 'btn primary', onclick: function () { go(card.id) } }, t('home.open'))))
        })))
    }

    function loadFlowcharts () {
      return apiGet('flowchart/list').then(function (list) {
        D.flowcharts = list || []
        render()
      }).catch(reportError)
    }

    function paintFlowSvg () {
      var box = document.getElementById('fc-canvas')
      if (!box) return
      box.innerHTML = D.flowSvg || ''
      var svg = box.querySelector('svg')
      if (svg) {
        var width = Number(svg.getAttribute('width')) || 0
        if (width > 0) {
          svg.style.width = (width * D.flowZoom) + 'px'
          svg.style.height = 'auto'
        }
      }
      attachFlowResizeHandle(box)
    }

    function loadFlowSvg (force) {
      if (!D.flowDoc) return Promise.resolve()
      var key = D.flowDoc.id + ':' + D.flowDoc.revision
      if (!force && D.flowSvg && D.flowSvgKey === key) { paintFlowSvg(); return Promise.resolve() }
      return apiGet('flowchart/svg', { id: D.flowDoc.id }).then(function (res) {
        D.flowSvg = (res && res.svg) || ''
        D.flowSvgKey = key
        paintFlowSvg()
      }).catch(reportError)
    }

    function syncFlowSource () {
      D.flowSourceText = D.flowDoc ? JSON.stringify(D.flowDoc, null, 2) : ''
      var area = document.getElementById('fc-source')
      if (area) (area as any).value = D.flowSourceText
    }

    function pushFlowHistory (doc) {
      D.flowHistory = D.flowHistory.slice(0, D.flowHistoryIndex + 1)
      D.flowHistory.push(doc)
      D.flowHistoryIndex = D.flowHistory.length - 1
    }

    function adoptFlowDoc (doc, push?, selectId?) {
      D.flowDoc = doc
      if (push) pushFlowHistory(doc)
      if (selectId) D.flowSelected = selectId
      else if (!flowNodeOf(doc, D.flowSelected) && !flowEdgeOf(doc, D.flowSelectedEdge)) {
        D.flowSelected = doc.nodes[0] ? doc.nodes[0].id : ''
        D.flowSelectedEdge = ''
      }
      render()
      return loadFlowSvg(true).then(function () { syncFlowSource() })
    }

    function openFlowchart (id) {
      D.flowBusy = true
      D.error = ''
      render()
      return apiGet('flowchart/get', { id: id }).then(function (doc) {
        D.flowDoc = doc
        D.flowSelected = doc.nodes[0] ? doc.nodes[0].id : ''
        D.flowSelectedEdge = ''
        D.flowTool = 'select'
        D.flowConnectFrom = ''
        D.flowZoom = 1
        D.flowSaveStatus = saveStatusText('daily.saveSaved')
        D.flowHistory = [doc]
        D.flowHistoryIndex = 0
        D.page = 'flowchart-editor'
        D.flowBusy = false
        render()
        return loadFlowSvg(true).then(syncFlowSource)
      }).catch(function (error) {
        D.flowBusy = false
        reportError(error)
      })
    }

    function setFlowSaveStatus (key, time?) {
      D.flowSaveStatus = saveStatusText(key, time)
      var el = document.getElementById('fc-save-status')
      if (el) el.textContent = D.flowSaveStatus
    }

    function scheduleFlowAutosave () {
      if (!D.flowDoc || (!D.flowSelected && !D.flowSelectedEdge)) return
      if (D.flowSaveTimer) clearTimeout(D.flowSaveTimer)
      setFlowSaveStatus('daily.saveUnsaved')
      D.flowSaveTimer = setTimeout(function () {
        D.flowSaveTimer = null
        if (D.flowSelectedEdge) void flowApplyEdgeInspector(true)
        else void flowApplyNodeInspector(true)
      }, 900)
    }

    function applyFlowOps (ops, doneText?, options?) {
      if (!D.flowDoc) return Promise.resolve()
      var before = D.flowDoc
      var silent = !!(options && options.silent)
      if (silent) {
        D.flowSaving = true
        setFlowSaveStatus('daily.saveSaving')
      } else {
        D.flowBusy = true
        render()
      }
      return api('flowchart/apply', { id: before.id, ops: ops, expectedRevision: before.revision }).then(function (doc) {
        D.flowSaving = false
        if (!silent) D.flowBusy = false
        toast(doneText || t('daily.flowchartUpdated'), 'ok')
        setFlowSaveStatus('daily.saveSavedAt', new Date().toLocaleTimeString())
        if (silent) {
          D.flowDoc = doc
          pushFlowHistory(doc)
          if (options && options.selectId) D.flowSelected = options.selectId
          void loadFlowSvg(true).then(syncFlowSource)
          return doc
        }
        return adoptFlowDoc(doc, true, options && options.selectId)
      }).catch(function (error) {
        D.flowSaving = false
        D.flowBusy = false
        setFlowSaveStatus('daily.saveFailed')
        reportError(error)
      })
    }

    function flowchartPage () {
      var list = D.flowcharts
      var cards = (list || []).map(function (item) {
        return h('article', { class: 'feature-card mm-card' },
          item.hasThumbnail
            ? h('img', { class: 'mm-thumb', src: '/api/intelligent-work/daily/flowchart/asset?id=' + encodeURIComponent(item.id) + '&name=thumbnail.svg', alt: item.title })
            : h('div', { class: 'mm-thumb mm-thumb-empty' }, 'FLOW'),
          h('h3', null, item.title),
          h('p', { class: 'muted' }, t('daily.flowchartNodeCount', { count: item.nodeCount }) + ' · ' + t('daily.flowchartEdgeCount', { count: item.edgeCount })),
          h('div', { class: 'actions' },
            h('button', { class: 'btn primary', onclick: function () { void openFlowchart(item.id) } }, t('daily.flowchartOpen')),
            h('button', { class: 'btn small', onclick: function () { exportFlow(item.id, 'svg') } }, 'SVG'),
            h('button', { class: 'btn small', onclick: function () { exportFlow(item.id, 'png') } }, 'PNG'),
            h('button', {
              class: 'btn small danger',
              onclick: function () {
                if (!window.confirm(t('daily.flowchartDeleteConfirm'))) return
                api('flowchart/remove', { id: item.id }).then(loadFlowcharts).catch(reportError)
              },
            }, t('daily.flowchartDelete'))))
      })
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.flowchartTitle')),
          h('p', null, t('daily.flowchartDesc')),
          h('div', { class: 'toolbar', style: 'margin-top:16px' },
            h('button', { class: 'btn primary', onclick: newFlowDialog }, t('daily.flowchartNew')))),
        notice(),
        list === null
          ? h('div', { class: 'panel' }, t('common.loading'))
          : (cards.length
            ? h('div', { class: 'feature-grid' }, cards)
            : h('div', { class: 'panel' }, emptyState(t('daily.flowchartEmpty'), { actions: [
              h('button', { class: 'btn primary', onclick: newFlowDialog }, t('daily.flowchartNew')),
            ] }))))
    }

    function newFlowDialog () {
      var titleInput = h('input', { type: 'text', placeholder: t('daily.flowchartNewTitle'), value: t('daily.flowchartTitle') })
      var template = h('select', null,
        h('option', { value: 'basic' }, t('daily.flowchartTemplateBasic')),
        h('option', { value: 'blank' }, t('daily.flowchartTemplateBlank')),
        h('option', { value: 'approval' }, t('daily.flowchartTemplateApproval')))
      return showModal(t('daily.flowchartNew'), h('div', { class: 'panel' },
        h('label', { class: 'field' }, h('span', null, t('daily.flowchartNewTitle')), titleInput),
        h('label', { class: 'field' }, h('span', null, t('daily.flowchartShape')), template),
      ), [{
        label: t('daily.flowchartNew'),
        kind: 'primary',
        onClick: function (close) {
          api('flowchart/create', { title: titleInput.value, template: template.value }).then(function (doc) {
            close()
            return openFlowchart(doc.id)
          }).catch(reportError)
        },
      }])
    }

    function flowCanvasPoint (event, svg) {
      if (!svg) return { x: 0, y: 0 }
      var point = svg.createSVGPoint()
      point.x = event.clientX
      point.y = event.clientY
      var matrix = svg.getScreenCTM()
      if (!matrix) return { x: 0, y: 0 }
      var mapped = point.matrixTransform(matrix.inverse())
      return { x: mapped.x, y: mapped.y }
    }

    function flowDefaultSize (shape) {
      if (shape === 'start' || shape === 'end') return [160, 56]
      if (shape === 'decision') return [180, 110]
      if (shape === 'connector') return [64, 64]
      if (shape === 'text') return [200, 48]
      if (shape === 'note') return [180, 100]
      if (shape === 'database') return [150, 100]
      return [170, 76]
    }

    function flowAddNodeAt (x, y, shape) {
      var size = flowDefaultSize(shape)
      D.flowTool = 'select'
      return applyFlowOps([{
        op: 'addNode',
        node: {
          shape: shape,
          x: Math.max(0, Math.round(x)),
          y: Math.max(0, Math.round(y)),
          w: size[0],
          h: size[1],
          text: flowShapeLabel(shape),
        },
      }], t('daily.flowchartUpdated'))
    }

    function flowConnect (id) {
      if (!D.flowConnectFrom) {
        D.flowConnectFrom = id
        D.flowSelected = id
        D.flowSelectedEdge = ''
        toast(t('daily.flowchartConnectHint'), 'ok')
        render()
        return
      }
      if (D.flowConnectFrom === id) {
        D.flowConnectFrom = ''
        render()
        return
      }
      var from = D.flowConnectFrom
      D.flowConnectFrom = ''
      D.flowTool = 'select'
      return applyFlowOps([{
        op: 'addEdge',
        edge: { from: from, to: id, router: 'orthogonal', arrowEnd: true },
      }], t('daily.flowchartUpdated'))
    }

    function flowRemoveSelected () {
      if (!D.flowDoc) return
      if (D.flowSelectedEdge) return applyFlowOps([{ op: 'removeEdge', id: D.flowSelectedEdge }], t('daily.flowchartUpdated'))
      if (!D.flowSelected) return
      return applyFlowOps([{ op: 'removeNode', id: D.flowSelected }], t('daily.flowchartUpdated'))
    }

    function flowDuplicateSelected () {
      if (!D.flowDoc || !D.flowSelected) return
      var node = flowNodeOf(D.flowDoc, D.flowSelected)
      if (!node) return
      return applyFlowOps([{
        op: 'addNode',
        node: {
          shape: node.shape,
          x: node.x + 28,
          y: node.y + 28,
          w: node.w,
          h: node.h,
          text: node.text,
          ...(node.fill ? { fill: node.fill } : {}),
          ...(node.stroke ? { stroke: node.stroke } : {}),
          ...(node.textColor ? { textColor: node.textColor } : {}),
          ...(node.fontSize ? { fontSize: node.fontSize } : {}),
        },
      }], t('daily.flowchartUpdated'))
    }

    function flowApplyNodeInspector (silent?) {
      if (!D.flowDoc || !D.flowSelected) return
      var value = function (id) { var el = document.getElementById(id); return el ? (el as any).value : '' }
      var patch = {
        shape: value('fc-shape'),
        text: value('fc-text'),
        x: Number(value('fc-x')) || 0,
        y: Number(value('fc-y')) || 0,
        w: Number(value('fc-w')) || 100,
        h: Number(value('fc-h')) || 60,
        fill: value('fc-fill'),
        stroke: value('fc-stroke'),
        textColor: value('fc-textcolor'),
        note: value('fc-note'),
        link: value('fc-link'),
      }
      return applyFlowOps([{ op: 'updateNode', id: D.flowSelected, patch: patch }], t('daily.flowchartUpdated'), { silent: !!silent })
    }

    function flowApplyEdgeInspector (silent?) {
      if (!D.flowDoc || !D.flowSelectedEdge) return
      var value = function (id) { var el = document.getElementById(id); return el ? (el as any).value : '' }
      var checked = function (id) { var el = document.getElementById(id); return el ? !!(el as any).checked : false }
      return applyFlowOps([{
        op: 'updateEdge',
        id: D.flowSelectedEdge,
        patch: {
          label: value('fc-label'),
          fromPort: value('fc-from-port'),
          toPort: value('fc-to-port'),
          router: value('fc-router'),
          dashed: checked('fc-dashed'),
          arrowStart: checked('fc-arrow-start'),
          arrowEnd: checked('fc-arrow-end'),
        },
      }], t('daily.flowchartUpdated'), { silent: !!silent })
    }

    function flowUndo () {
      if (!D.flowDoc || D.flowHistoryIndex <= 0) return
      var target = D.flowHistory[D.flowHistoryIndex - 1]
      return api('flowchart/replace', { id: D.flowDoc.id, doc: target, expectedRevision: D.flowDoc.revision }).then(function (doc) {
        D.flowHistoryIndex -= 1
        D.flowHistory[D.flowHistoryIndex] = doc
        return adoptFlowDoc(doc, false, D.flowSelected)
      }).catch(reportError)
    }

    function flowRedo () {
      if (!D.flowDoc || D.flowHistoryIndex >= D.flowHistory.length - 1) return
      var target = D.flowHistory[D.flowHistoryIndex + 1]
      return api('flowchart/replace', { id: D.flowDoc.id, doc: target, expectedRevision: D.flowDoc.revision }).then(function (doc) {
        D.flowHistoryIndex += 1
        D.flowHistory[D.flowHistoryIndex] = doc
        return adoptFlowDoc(doc, false, D.flowSelected)
      }).catch(reportError)
    }

    function flowSourceApply () {
      if (!D.flowDoc) return
      var area = document.getElementById('fc-source')
      var source = area ? (area as any).value : D.flowSourceText
      D.flowBusy = true
      render()
      return Promise.resolve().then(function () { return JSON.parse(source) }).then(function (doc) {
        return api('flowchart/replace', { id: D.flowDoc.id, doc: doc, expectedRevision: D.flowDoc.revision })
      }).then(function (doc) {
        D.flowBusy = false
        toast(t('daily.flowchartUpdated'), 'ok')
        return adoptFlowDoc(doc, true, '')
      }).catch(function (error) {
        D.flowBusy = false
        reportError(error)
      })
    }

    function exportFlowRasterClient (id, format) {
      apiGet('flowchart/svg', { id: id }).then(function (res) {
        var svg = res && res.svg ? res.svg : ''
        if (!svg) throw new Error(t('daily.flowchartExport'))
        var blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
        var url = URL.createObjectURL(blob)
        var image = new Image()
        image.onload = function () {
          var scale = 2
          var width = Math.max(1, Math.round((image.naturalWidth || 1000) * scale))
          var height = Math.max(1, Math.round((image.naturalHeight || 700) * scale))
          var canvas = document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          var ctx = canvas.getContext('2d')
          if (!ctx) { URL.revokeObjectURL(url); reportError(new Error(t('daily.mapCanvasUnsupported'))); return }
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, width, height)
          ctx.drawImage(image, 0, 0, width, height)
          URL.revokeObjectURL(url)
          canvas.toBlob(function (data) {
            if (!data) { reportError(new Error(t('daily.flowchartExport'))); return }
            var name = (D.flowDoc ? D.flowDoc.title : 'flowchart').replace(/[\\/:*?"<>|]/g, '_')
            downloadBlob(data, name + '.' + format)
          }, format === 'jpg' ? 'image/jpeg' : 'image/png', 0.92)
        }
        image.onerror = function () {
          URL.revokeObjectURL(url)
          reportError(new Error(t('daily.mapSvgFailed')))
        }
        image.src = url
      }).catch(reportError)
    }

    function exportFlow (id, format) {
      if (format === 'png' || format === 'jpg') { exportFlowRasterClient(id, format); return }
      var anchor = document.createElement('a')
      anchor.href = '/api/intelligent-work/daily/download?what=flowchart&id=' + encodeURIComponent(id) + '&format=' + encodeURIComponent(format)
      anchor.download = ''
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
    }

    function bindFlowCanvas (box) {
      var suppressClick = false
      var drag: any = null
      box.addEventListener('click', function (event) {
        if (suppressClick) { suppressClick = false; return }
        var svg = box.querySelector('svg')
        if (!svg) return
        var target = event.target as any
        var nodeEl = target && target.closest ? target.closest('[data-flow-node]') : null
        if (nodeEl) {
          var id = nodeEl.getAttribute('data-flow-node')
          if (D.flowTool === 'connect') { void flowConnect(id); return }
          D.flowSelected = id
          D.flowSelectedEdge = ''
          D.flowTool = 'select'
          render()
          return
        }
        var edgeEl = target && target.closest ? target.closest('[data-flow-edge]') : null
        if (edgeEl) {
          D.flowSelectedEdge = edgeEl.getAttribute('data-flow-edge')
          D.flowSelected = ''
          render()
          return
        }
        if (D.flowTool !== 'select' && D.flowTool !== 'connect') {
          var point = flowCanvasPoint(event, svg)
          void flowAddNodeAt(point.x, point.y, D.flowTool)
          return
        }
        D.flowSelected = ''
        D.flowSelectedEdge = ''
        render()
      })
      box.addEventListener('pointerdown', function (event) {
        var target = event.target as any
        var nodeEl = target && target.closest ? target.closest('[data-flow-node]') : null
        if (!nodeEl || D.flowBusy) return
        var svg = box.querySelector('svg')
        var id = nodeEl.getAttribute('data-flow-node')
        var node = flowNodeOf(D.flowDoc, id)
        if (!svg || !node) return
        drag = { id: id, node: node, group: nodeEl, start: flowCanvasPoint(event, svg), moved: false }
        try { nodeEl.setPointerCapture(event.pointerId) } catch (error) {}
      })
      box.addEventListener('pointermove', function (event) {
        if (!drag) return
        var svg = box.querySelector('svg')
        if (!svg) return
        var point = flowCanvasPoint(event, svg)
        var dx = point.x - drag.start.x
        var dy = point.y - drag.start.y
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
          drag.moved = true
          suppressClick = true
        }
        if (drag.moved) drag.group.setAttribute('transform', 'translate(' + dx + ' ' + dy + ')')
      })
      box.addEventListener('pointerup', function (event) {
        if (!drag) return
        var moved = drag
        drag = null
        if (!moved.moved) return
        var svg = box.querySelector('svg')
        if (!svg) return
        var point = flowCanvasPoint(event, svg)
        var x = Math.max(0, Math.round(moved.node.x + point.x - moved.start.x))
        var y = Math.max(0, Math.round(moved.node.y + point.y - moved.start.y))
        D.flowSelected = moved.id
        D.flowSelectedEdge = ''
        void applyFlowOps([{ op: 'moveNode', id: moved.id, x: x, y: y }], t('daily.flowchartUpdated'))
      })
    }

    function attachFlowResizeHandle (canvas) {
      if (!canvas) return
      var old = canvas.querySelector('.fc-resize-handle')
      if (old) old.remove()
      if (!D.flowDoc || !D.flowSelected || D.flowSelectedEdge) return
      var node = flowNodeOf(D.flowDoc, D.flowSelected)
      if (!node) return
      canvas.style.position = 'relative'
      var zoom = Math.max(0.1, D.flowZoom)
      var handle = h('div', { class: 'fc-resize-handle', title: t('daily.flowchartResize') })
      var placeHandle = function (w, h) {
        handle.style.left = (12 + (node.x + w) * zoom - 6) + 'px'
        handle.style.top = (12 + (node.y + h) * zoom - 6) + 'px'
      }
      placeHandle(node.w, node.h)
      var resizeState: any = null
      handle.addEventListener('pointerdown', function (event) {
        event.preventDefault()
        event.stopPropagation()
        resizeState = { sx: event.clientX, sy: event.clientY, w: node.w, h: node.h }
        try { handle.setPointerCapture(event.pointerId) } catch (error) {}
      })
      handle.addEventListener('pointermove', function (event) {
        if (!resizeState) return
        var w = Math.max(40, Math.round(resizeState.w + (event.clientX - resizeState.sx) / zoom))
        var h = Math.max(30, Math.round(resizeState.h + (event.clientY - resizeState.sy) / zoom))
        resizeState.w = w
        resizeState.h = h
        placeHandle(w, h)
      })
      handle.addEventListener('pointerup', function () {
        if (!resizeState) return
        var w = resizeState.w
        var h = resizeState.h
        resizeState = null
        void applyFlowOps([{ op: 'updateNode', id: node.id, patch: { w: w, h: h } }], t('daily.flowchartUpdated'))
      })
      handle.addEventListener('click', function (event) { event.stopPropagation() })
      canvas.appendChild(handle)
    }

    function flowchartEditorPage () {
      var doc = D.flowDoc
      if (!doc) return h('div', { class: 'page' }, h('div', { class: 'panel' }, D.flowBusy ? t('common.loading') : t('daily.flowchartEmpty')))
      var node = flowNodeOf(doc, D.flowSelected)
      var edge = flowEdgeOf(doc, D.flowSelectedEdge)
      var canvas = h('div', { class: 'mm-canvas fc-canvas', id: 'fc-canvas' })
      canvas.innerHTML = D.flowSvg || ''
      var svg = canvas.querySelector('svg')
      if (svg) {
        var natural = Number(svg.getAttribute('width')) || 0
        if (natural > 0) { svg.style.width = (natural * D.flowZoom) + 'px'; svg.style.height = 'auto' }
      }
      bindFlowCanvas(canvas)
      attachFlowResizeHandle(canvas)
      var inspector = node ? h('div', { class: 'mm-inspector' },
        h('h3', null, t('daily.flowchartNode')),
        h('label', { class: 'field' }, h('span', null, t('daily.flowchartText')), h('textarea', { id: 'fc-text', rows: 3, oninput: scheduleFlowAutosave }, node.text || '')),
        h('label', { class: 'field' }, h('span', null, t('daily.flowchartShape')), h('select', { id: 'fc-shape', onchange: scheduleFlowAutosave }, FLOW_SHAPES.map(function (item) {
          return h('option', { value: item[0], selected: node.shape === item[0] }, t(item[1]))
        }))),
        h('div', { class: 'field-row' },
          h('label', { class: 'field' }, h('span', null, t('daily.flowchartX')), h('input', { id: 'fc-x', type: 'number', value: Math.round(node.x), oninput: scheduleFlowAutosave })),
          h('label', { class: 'field' }, h('span', null, t('daily.flowchartY')), h('input', { id: 'fc-y', type: 'number', value: Math.round(node.y), oninput: scheduleFlowAutosave }))),
        h('div', { class: 'field-row' },
          h('label', { class: 'field' }, h('span', null, t('daily.flowchartW')), h('input', { id: 'fc-w', type: 'number', value: Math.round(node.w), oninput: scheduleFlowAutosave })),
          h('label', { class: 'field' }, h('span', null, t('daily.flowchartH')), h('input', { id: 'fc-h', type: 'number', value: Math.round(node.h), oninput: scheduleFlowAutosave }))),
        h('div', { class: 'field-row' },
          h('label', { class: 'field' }, h('span', null, t('daily.flowchartFill')), h('input', { id: 'fc-fill', type: 'color', value: node.fill || '#ffffff', oninput: scheduleFlowAutosave })),
          h('label', { class: 'field' }, h('span', null, t('daily.flowchartStroke')), h('input', { id: 'fc-stroke', type: 'color', value: node.stroke || '#3d4b63', oninput: scheduleFlowAutosave })),
          h('label', { class: 'field' }, h('span', null, t('daily.flowchartTextColor')), h('input', { id: 'fc-textcolor', type: 'color', value: node.textColor || '#1f2329', oninput: scheduleFlowAutosave }))),
        h('label', { class: 'field' }, h('span', null, t('daily.flowchartNote')), h('textarea', { id: 'fc-note', rows: 3, oninput: scheduleFlowAutosave }, node.note || '')),
        h('label', { class: 'field' }, h('span', null, t('daily.flowchartLink')), h('input', { id: 'fc-link', type: 'text', value: node.link || '', oninput: scheduleFlowAutosave })),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn primary', disabled: D.flowBusy, onclick: function () { void flowApplyNodeInspector(false) } }, t('daily.flowchartApply')),
          h('button', { class: 'btn small', onclick: flowDuplicateSelected }, t('daily.flowchartDuplicate')),
          h('button', { class: 'btn small danger', onclick: flowRemoveSelected }, t('daily.flowchartDelete'))))
        : edge ? h('div', { class: 'mm-inspector' },
          h('h3', null, t('daily.flowchartEdge')),
          h('p', { class: 'muted' }, edge.from + ' → ' + edge.to),
          h('label', { class: 'field' }, h('span', null, t('daily.flowchartLabel')), h('input', { id: 'fc-label', type: 'text', value: edge.label || '', oninput: scheduleFlowAutosave })),
          h('div', { class: 'field-row' },
            h('label', { class: 'field' }, h('span', null, t('daily.flowchartFromPort')), h('select', { id: 'fc-from-port', onchange: scheduleFlowAutosave }, ['', 'left', 'right', 'top', 'bottom'].map(function (value) { return h('option', { value: value, selected: (edge.fromPort || '') === value }, value ? t('daily.flowPort.' + value) : t('daily.flowchartAuto')) }))),
            h('label', { class: 'field' }, h('span', null, t('daily.flowchartToPort')), h('select', { id: 'fc-to-port', onchange: scheduleFlowAutosave }, ['', 'left', 'right', 'top', 'bottom'].map(function (value) { return h('option', { value: value, selected: (edge.toPort || '') === value }, value ? t('daily.flowPort.' + value) : t('daily.flowchartAuto')) })))),
          h('label', { class: 'field' }, h('span', null, t('daily.flowchartRouter')), h('select', { id: 'fc-router', onchange: scheduleFlowAutosave },
            ['orthogonal', 'straight', 'curve'].map(function (value) {
              return h('option', { value: value, selected: edge.router === value }, t(value === 'orthogonal' ? 'daily.flowchartOrthogonal' : value === 'straight' ? 'daily.flowchartStraight' : 'daily.flowchartCurve'))
            }))),
          h('label', { class: 'row' }, h('input', { id: 'fc-dashed', type: 'checkbox', checked: !!edge.dashed, onchange: scheduleFlowAutosave }), h('span', null, t('daily.flowchartDashed'))),
          h('label', { class: 'row' }, h('input', { id: 'fc-arrow-start', type: 'checkbox', checked: !!edge.arrowStart, onchange: scheduleFlowAutosave }), h('span', null, t('daily.flowchartArrowStart'))),
          h('label', { class: 'row' }, h('input', { id: 'fc-arrow-end', type: 'checkbox', checked: edge.arrowEnd !== false, onchange: scheduleFlowAutosave }), h('span', null, t('daily.flowchartArrowEnd'))),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn primary', disabled: D.flowBusy, onclick: function () { void flowApplyEdgeInspector(false) } }, t('daily.flowchartApply')),
            h('button', { class: 'btn small danger', onclick: flowRemoveSelected }, t('daily.flowchartDelete'))))
          : h('div', { class: 'mm-inspector muted' }, t('daily.flowchartNoSelection'))
      var source = h('textarea', { id: 'fc-source', rows: 12, spellcheck: 'false' }, D.flowSourceText || JSON.stringify(doc, null, 2))
      return h('div', { class: 'page mm-editor-page' },
        h('section', { class: 'hero' },
          h('h2', null, doc.title),
          h('p', null, t('daily.flowchartNodeCount', { count: doc.nodes.length }) + ' · ' + t('daily.flowchartEdgeCount', { count: doc.edges.length }) + ' · rev ' + doc.revision),
          h('div', { class: 'meta' }, h('span', { class: 'pill', id: 'fc-save-status' }, D.flowSaveStatus)),
          h('div', { class: 'toolbar fc-toolbar' },
            h('button', { class: 'btn small' + (D.flowTool === 'select' ? ' primary' : ''), onclick: function () { D.flowTool = 'select'; D.flowConnectFrom = ''; render() } }, t('daily.flowchartSelect')),
            h('button', { class: 'btn small' + (D.flowTool === 'connect' ? ' primary' : ''), onclick: function () { D.flowTool = 'connect'; D.flowConnectFrom = ''; render() } }, t('daily.flowchartConnect')),
            h('span', { class: 'fc-palette' }, FLOW_SHAPES.map(function (item) {
              return h('button', {
                class: 'btn small' + (D.flowTool === item[0] ? ' primary' : ''),
                onclick: function () { D.flowTool = item[0]; D.flowConnectFrom = ''; render() },
              }, t(item[1]))
            })),
            h('button', { class: 'btn small', disabled: D.flowBusy || D.flowHistoryIndex <= 0, onclick: flowUndo }, t('daily.flowchartUndo')),
            h('button', { class: 'btn small', disabled: D.flowBusy || D.flowHistoryIndex >= D.flowHistory.length - 1, onclick: flowRedo }, t('daily.flowchartRedo')),
            h('button', { class: 'btn small', onclick: function () { D.flowZoom = Math.min(3, D.flowZoom + 0.2); render() } }, '+'),
            h('button', { class: 'btn small', onclick: function () { D.flowZoom = Math.max(0.4, D.flowZoom - 0.2); render() } }, '-'),
            h('button', { class: 'btn small', onclick: function () { D.flowZoom = 1; render() } }, t('daily.flowchartZoomFit')),
            h('button', { class: 'btn small danger', onclick: flowRemoveSelected }, t('daily.flowchartDelete')),
            h('button', { class: 'btn small', onclick: function () { exportFlow(doc.id, 'json') } }, 'JSON'),
            h('button', { class: 'btn small', onclick: function () { exportFlow(doc.id, 'svg') } }, 'SVG'),
            h('button', { class: 'btn small', onclick: function () { exportFlow(doc.id, 'png') } }, 'PNG'),
            h('button', { class: 'btn small', onclick: function () { exportFlow(doc.id, 'jpg') } }, 'JPG'),
            h('button', { class: 'btn small', onclick: function () { exportFlow(doc.id, 'pdf') } }, 'PDF'))),
        notice(),
        D.flowTool === 'connect' ? h('p', { class: 'muted' }, t('daily.flowchartConnectHint')) : null,
        h('div', { class: 'mm-editor fc-editor' },
          h('div', { class: 'mm-canvas-wrap fc-canvas-wrap' }, canvas),
          inspector),
        h('section', { class: 'panel mm-source-panel' },
          h('div', { class: 'toolbar' },
            h('strong', null, t('daily.flowchartSource')),
            h('button', { class: 'btn primary', disabled: D.flowBusy, onclick: flowSourceApply }, t('daily.flowchartApply'))),
          h('p', { class: 'muted' }, t('daily.flowchartSourceHint')),
          source))
    }

    function page () {
      if (D.page === 'meeting' && meetingViews) return meetingViews.page()
      if (D.page === 'prototype') return prototypeViews ? prototypeViews.page() : h('div', { class: 'notice error' }, t('daily.protoScriptMissing'))
      if (D.page === 'bid-suite') return bidSuitePage()
      if (D.page === 'tables') return tablesPage()
      if (D.page === 'bid-project') return bidProjectPage()
      if (D.page === 'ppt') return pptPage()
      if (D.page === 'ppt-project') return pptProjectPage()
      if (D.page === 'word') return wordPage()
      if (D.page === 'word-project') return wordProjectPage()
      if (D.page === 'excel') return excelPage()
      if (D.page === 'excel-project') return excelProjectPage()
      if (D.page === 'code') return codePage()
      if (D.page === 'diagrams') return diagramsPage()
      if (D.page === 'mindmap') return mindmapPage()
      if (D.page === 'mindmap-editor') return mindmapEditorPage()
      if (D.page === 'flowchart') return flowchartPage()
      if (D.page === 'flowchart-editor') return flowchartEditorPage()
      return workbench()
    }

    /* ------------------------------------------------ AI Word */

    function loadWord () {
      return apiGet('daily/word/projects').then(function (rows) {
        D.wordProjects = Array.isArray(rows) ? rows : []
      }).catch(function (error) {
        D.wordProjects = []
        D.error = error && error.message ? error.message : String(error)
      }).then(render)
    }

    function openWordProject (id) {
      D.page = 'word-project'
      D.wordProject = null
      D.error = ''
      render()
      apiGet('daily/word/project', { id: id }).then(function (project) {
        D.wordProject = project
        render()
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    function wordPage () {
      var rows = D.wordProjects || []
      var columns = [
        { title: t('daily.projectTitle'), render: function (row) { return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openWordProject(row.id) } }, row.title) } },
        { title: t('daily.wordProgress'), render: function (row) { return (row.doneCount || 0) + ' / ' + (row.sectionCount || 0) } },
        { title: t('daily.confirmed'), render: function (row) { return row.outlineConfirmed ? t('daily.yes') : t('daily.no') } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row) {
          return h('button', { class: 'btn small danger', onclick: function () {
            if (!window.confirm(t('daily.wordDeleteConfirm'))) return
            api('word/project/remove', { id: row.id }).then(loadWord).catch(reportError)
          } }, t('common.delete'))
        } },
      ]
      return h('div', { class: 'page' },
        h('section', { class: 'hero' }, h('h2', null, t('daily.wordTitle')), h('p', null, t('daily.wordDesc'))),
        notice(),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.wordNew')),
          field(t('daily.projectTitle'), 'word-new-title', h('input', { id: 'word-new-title', type: 'text' })),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('daily.wordSource')),
            h('textarea', { id: 'word-new-source', rows: 6, placeholder: t('daily.wordSourceHint') })),
          h('div', { class: 'row' },
            field(t('daily.targetMin'), 'word-new-min', h('input', { id: 'word-new-min', type: 'number', class: 'w-140' })),
            field(t('daily.targetMax'), 'word-new-max', h('input', { id: 'word-new-max', type: 'number', class: 'w-140' })),
            h('button', { class: 'btn primary', onclick: createWordProject }, t('daily.createProject')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.wordMyProjects')),
          table(columns, rows, t('daily.wordNoProjects'))))
    }

    function createWordProject () {
      api('word/project/create', {
        title: (document.getElementById('word-new-title') as any).value,
        sourceText: (document.getElementById('word-new-source') as any).value,
        targetMin: Number((document.getElementById('word-new-min') as any).value) || 0,
        targetMax: Number((document.getElementById('word-new-max') as any).value) || 0,
      }).then(function (project) {
        toast(t('msg.saved'), 'ok')
        openWordProject(project.id)
      }).catch(reportError)
    }

    function wordProjectPage () {
      if (!D.wordProject) return h('div', { class: 'page' }, notice(), h('div', { class: 'panel' }, t('common.loading')))
      var project = D.wordProject
      var totalChars = project.sections.reduce(function (sum, section) { return sum + (section.content || '').length }, 0)
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, project.title),
          h('p', null, t('daily.projectMeta', { min: project.targetMin || '?', max: project.targetMax || '?', chars: totalChars })),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, project.outlineSource === 'extracted' ? t('daily.outlineFromSource') : project.outlineSource ? t('daily.outlineGenerated') : t('daily.outlineNone')),
            h('span', { class: 'pill' }, project.outlineConfirmed ? t('daily.confirmed') : t('daily.unconfirmed')))),
        notice(),
        busyNotice(),
        h('div', { class: 'muted', style: 'margin-bottom:8px' }, t('daily.manualAiHint')),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.wordStep1')),
          h('div', { class: 'row' },
            field(t('daily.targetMin'), 'word-outline-min', h('input', { id: 'word-outline-min', type: 'number', value: project.targetMin || '', class: 'w-140' })),
            field(t('daily.targetMax'), 'word-outline-max', h('input', { id: 'word-outline-max', type: 'number', value: project.targetMax || '', class: 'w-140' })),
            h('button', { class: 'btn primary', disabled: D.busy, onclick: function () { runWordOutline(false) } }, t('daily.readSourceOutline')),
            h('button', { class: 'btn', disabled: D.busy, onclick: function () { runWordOutline(true) } }, t('daily.genOutline')))),
        project.requirements ? h('div', { class: 'panel' }, h('h3', null, t('daily.requirements')), h('div', { class: 'excerpt' }, project.requirements)) : null,
        project.sections.length ? wordSectionList(project) : null)
    }

    function runWordOutline (forceGenerate) {
      D.busy = true
      D.error = ''
      renderKeepScroll()
      api('word/outline', {
        id: D.wordProject.id,
        targetMin: Number((document.getElementById('word-outline-min') as any).value) || 0,
        targetMax: Number((document.getElementById('word-outline-max') as any).value) || 0,
        forceGenerate: forceGenerate,
      }).then(function (project) {
        D.wordProject = project
        D.wordContent = {}
        D.wordOpen = {}
        toast(t('daily.outlineReady'), 'ok')
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.busy = false
        renderKeepScroll()
      })
    }

    function wordSectionList (project) {
      var locked = project.outlineConfirmed
      var done = project.sections.filter(function (section) { return section.status === 'done' }).length
      var allOpen = project.sections.length > 0 && project.sections.every(function (section) { return D.wordOpen[section.id] === true })
      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0;flex:1' }, t('daily.wordStep2')),
          h('span', { class: 'muted' }, done + ' / ' + project.sections.length),
          h('button', {
            class: 'btn small',
            onclick: function () {
              project.sections.forEach(function (section) { D.wordOpen[section.id] = !allOpen })
              renderKeepScroll()
            },
          }, allOpen ? t('common.collapseAll') : t('common.expandAll'))),
        h('div', { class: 'muted' }, t('daily.wordOutlineHint')),
        project.sections.map(function (section) { return wordSectionRow(project, section) }),
        h('div', { class: 'toolbar sticky-actions' },
          h('input', {
            type: 'text', id: 'word-new-section', value: D.wordNewTitle,
            placeholder: t('daily.wordNewSectionPlaceholder'), style: 'width:200px',
            onchange: function (event) { D.wordNewTitle = event.target.value },
          }),
          h('button', { class: 'btn', onclick: addWordSection }, t('daily.wordAddSection')),
          h('button', { class: 'btn primary', onclick: function () { saveWordOutline(project, !locked) } }, locked ? t('common.save') : t('daily.confirmOutline')),
          locked ? h('button', { class: 'btn primary', disabled: D.busy, onclick: generateAllWord }, t('daily.genAll')) : null,
          locked ? h('button', { class: 'btn', onclick: function () { downloadWord('markdown') } }, t('daily.exportMd')) : null,
          locked ? h('button', { class: 'btn', onclick: function () { downloadWord('word') } }, t('daily.exportWord')) : null,
          locked ? h('button', { class: 'btn', onclick: function () { openNativeOffice('word', project.id) } }, t('daily.nativeOpen')) : null,
          D.busy ? h('span', { class: 'muted' }, t('common.working')) : null),
        locked ? h('div', { class: 'muted' }, t('daily.nativeHint')) : null)
    }

    function wordSectionRow (project, section) {
      var open = D.wordOpen[section.id] === true
      var promptValue = D.wordPrompt[section.id] === undefined ? section.prompt : D.wordPrompt[section.id]
      var contentValue = D.wordContent[section.id] === undefined ? section.content : D.wordContent[section.id]
      return h('div', { class: 'panel slide-card', style: 'margin-top:10px' },
        h('div', { class: 'row slide-head' },
          h('span', { class: 'badge ' + statusBadgeClass(section.status) }, statusLabel(section.status)),
          h('input', { type: 'text', value: section.title, style: 'flex:1', 'aria-label': t('daily.sectionTitle'), onchange: function (event) { section.title = event.target.value } }),
          section.content ? h('span', { class: 'muted' }, t('daily.chars', { count: section.content.length })) : null,
          h('button', {
            class: 'btn small primary',
            title: project.outlineConfirmed ? '' : t('daily.confirmFirst'),
            disabled: !project.outlineConfirmed || D.busy,
            onclick: function () { generateWordSection(section.id) },
          }, section.content ? t('daily.regen') : t('daily.generate')),
          h('button', { class: 'btn small', onclick: function () { D.wordOpen[section.id] = !open; renderKeepScroll() } }, open ? t('common.collapse') : t('common.expand')),
          h('button', { class: 'btn small danger', onclick: function () { removeWordSection(section.id) } }, t('common.delete'))),
        open ? h('div', { class: 'slide-detail' },
          h('div', { class: 'row' },
            h('input', { type: 'number', value: section.level, title: 'level', style: 'width:64px', onchange: function (event) { section.level = Number(event.target.value) || 1 } }),
            h('input', { type: 'number', value: section.targetChars || '', title: t('daily.targetChars'), style: 'width:110px', onchange: function (event) { section.targetChars = Number(event.target.value) || 0 } }),
            h('button', { class: 'btn small', title: t('daily.moveUp'), 'aria-label': t('daily.moveUp'), onclick: function () { moveWordSection(section.id, 'up') } }, '↑'),
            h('button', { class: 'btn small', title: t('daily.moveDown'), 'aria-label': t('daily.moveDown'), onclick: function () { moveWordSection(section.id, 'down') } }, '↓')),
          h('label', { class: 'field mt-8' }, h('span', { class: 'field-label' }, t('daily.prompt')),
            h('textarea', { rows: 3, onchange: function (event) { D.wordPrompt[section.id] = event.target.value } }, promptValue)),
          h('div', { class: 'row' },
            h('label', { class: 'field flex-1' }, h('span', { class: 'field-label' }, t('daily.bindSkills')),
              h('select', { multiple: true, size: 3, onchange: function (event) { section.skills = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, skillOptions(section.skills))),
            h('label', { class: 'field flex-1' }, h('span', { class: 'field-label' }, t('daily.bindKnowledge')),
              h('select', { multiple: true, size: 3, onchange: function (event) { section.knowledge = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, projectOptions(section.knowledge)))),
          section.error ? h('div', { class: 'badge red mt-8' }, section.error) : null,
          h('label', { class: 'field mt-8' }, h('span', { class: 'field-label' }, t('daily.wordSectionContent')),
            h('textarea', { rows: 8, onchange: function (event) { D.wordContent[section.id] = event.target.value } }, contentValue)),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn small', onclick: function () { saveWordSection(section) } }, t('daily.wordSaveContent')))) : null)
    }

    function saveWordOutline (project, confirm) {
      var sections = project.sections.map(function (section) {
        return Object.assign({}, section, { prompt: D.wordPrompt[section.id] === undefined ? section.prompt : D.wordPrompt[section.id] })
      })
      var pending = project.sections.filter(function (section) { return D.wordContent[section.id] !== undefined })
      var chain = pending.reduce(function (promise, section) {
        return promise.then(function () {
          return api('word/section/update', { id: project.id, sectionId: section.id, content: D.wordContent[section.id] })
        })
      }, Promise.resolve())
      chain.then(function () {
        return api('word/outline/save', { id: project.id, sections: sections, confirm: confirm })
      }).then(function (saved) {
        D.wordProject = saved
        D.wordContent = {}
        toast(confirm ? t('daily.confirmed') : t('msg.saved'), 'ok')
        renderKeepScroll()
      }).catch(reportError)
    }

    function generateWordSection (sectionId) {
      D.busy = true
      renderKeepScroll()
      api('word/section/generate', { id: D.wordProject.id, sectionId: sectionId, prompt: D.wordPrompt[sectionId] }).then(function (project) {
        D.wordProject = project
        D.wordOpen[sectionId] = true
        delete D.wordContent[sectionId]
      }).catch(function (error) {
        toast(t('common.labelValue', { label: t('common.error'), value: error && error.message ? error.message : String(error) }), 'error')
      }).finally(function () {
        D.busy = false
        renderKeepScroll()
      })
    }

    function generateAllWord () {
      D.busy = true
      renderKeepScroll()
      api('word/generate-all', { id: D.wordProject.id }).then(function (result) {
        D.wordProject = result.project || D.wordProject
        D.wordContent = {}
        var first = D.wordProject.sections[0]
        if (first) D.wordOpen[first.id] = true
        var failures = (result && result.failures) || []
        toast(failures.length ? t('daily.genAllPartial', { count: failures.length }) : t('daily.genAllDone'), failures.length ? 'error' : 'ok')
      }).catch(function (error) {
        toast(t('common.labelValue', { label: t('common.error'), value: error && error.message ? error.message : String(error) }), 'error')
      }).finally(function () {
        D.busy = false
        renderKeepScroll()
      })
    }

    function saveWordSection (section) {
      var content = D.wordContent[section.id] === undefined ? section.content : D.wordContent[section.id]
      api('word/section/update', { id: D.wordProject.id, sectionId: section.id, content: content }).then(function (project) {
        D.wordProject = project
        delete D.wordContent[section.id]
        toast(t('daily.wordContentSaved'), 'ok')
        renderKeepScroll()
      }).catch(reportError)
    }

    function addWordSection () {
      var input = document.getElementById('word-new-section') as any
      var title = String((input && input.value) || D.wordNewTitle || '').trim()
      if (!title) {
        if (input) input.focus()
        return
      }
      D.wordNewTitle = ''
      api('word/section/add', { id: D.wordProject.id, title: title }).then(function (project) {
        D.wordProject = project
        var last = project.sections[project.sections.length - 1]
        if (last) D.wordOpen[last.id] = true
        renderKeepScroll()
      }).catch(reportError)
    }

    function removeWordSection (sectionId) {
      api('word/section/remove', { id: D.wordProject.id, sectionId: sectionId }).then(function (project) {
        D.wordProject = project
        renderKeepScroll()
      }).catch(reportError)
    }

    function moveWordSection (sectionId, direction) {
      api('word/section/move', { id: D.wordProject.id, sectionId: sectionId, direction: direction }).then(function (project) {
        D.wordProject = project
        renderKeepScroll()
      }).catch(reportError)
    }

    function downloadWord (format) {
      window.location.href = '/api/intelligent-work/daily/download?what=word&id=' + D.wordProject.id + '&format=' + format
    }

    /* ------------------------------------------------ AI Excel */

    function loadExcel () {
      return apiGet('daily/excel/projects').then(function (rows) {
        D.excelProjects = Array.isArray(rows) ? rows : []
      }).catch(function (error) {
        D.excelProjects = []
        D.error = error && error.message ? error.message : String(error)
      }).then(render)
    }

    function openExcelProject (id) {
      D.page = 'excel-project'
      D.excelProject = null
      D.excelSheet = ''
      D.excelInstruction = ''
      D.excelSummary = null
      D.excelCell = ''
      D.error = ''
      render()
      apiGet('daily/excel/project', { id: id }).then(function (project) {
        D.excelProject = project
        D.excelSheet = project.sheets.length ? project.sheets[0].name : ''
        render()
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    function excelPage () {
      var rows = D.excelProjects || []
      var columns = [
        { title: t('daily.projectTitle'), render: function (row) { return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openExcelProject(row.id) } }, row.title) } },
        { title: t('daily.excelSheet'), render: function (row) { return String(row.sheetCount || 0) } },
        { title: t('daily.rowCount'), render: function (row) { return String(row.rowCount || 0) } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row) {
          return h('button', { class: 'btn small danger', onclick: function () {
            if (!window.confirm(t('daily.excelDeleteConfirm'))) return
            api('excel/project/remove', { id: row.id }).then(loadExcel).catch(reportError)
          } }, t('common.delete'))
        } },
      ]
      return h('div', { class: 'page' },
        h('section', { class: 'hero' }, h('h2', null, t('daily.excelTitle')), h('p', null, t('daily.excelDesc'))),
        notice(),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.excelImport')),
          h('div', { class: 'muted' }, t('daily.excelImportHint')),
          h('div', { class: 'row', style: 'margin-top:8px' },
            h('input', { type: 'file', accept: '.xlsx,.xls', class: 'file-input-hidden', id: 'excel-file', 'aria-label': t('daily.excelImport'), onchange: uploadExcel }))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.excelMyProjects')),
          table(columns, rows, t('daily.excelNoProjects'))))
    }

    function uploadExcel (event) {
      var input = event.target as HTMLInputElement
      var file = input.files && input.files[0]
      if (!file) return
      D.busy = true
      D.error = ''
      render()
      fetch('/api/intelligent-work/daily/excel/import-upload?filename=' + encodeURIComponent(file.name), {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: file,
      }).then(function (response) {
        return response.json().then(function (data) {
          if (!response.ok) throw new Error(data && data.error ? String(data.error) : 'HTTP ' + response.status)
          return data
        })
      }).then(function (project) {
        D.busy = false
        toast(t('msg.saved'), 'ok')
        openExcelProject(project.id)
      }).catch(function (error) {
        D.busy = false
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    function excelProjectPage () {
      if (!D.excelProject) return h('div', { class: 'page' }, notice(), h('div', { class: 'panel' }, t('common.loading')))
      var project = D.excelProject
      var sheetName = D.excelSheet || (project.sheets[0] && project.sheets[0].name) || ''
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, project.title),
          h('p', null, project.sourceName || ''),
          h('div', { class: 'meta' }, h('span', { class: 'pill' }, t('daily.excelSheet') + ' ' + project.sheets.length))),
        notice(),
        busyNotice(),
        h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            project.sheets.map(function (sheet) {
              return h('button', { class: 'btn small' + (sheet.name === sheetName ? ' primary' : ''), onclick: function () { D.excelSheet = sheet.name; D.excelCell = ''; render() } }, sheet.name)
            })),
          excelCellBar(project, sheetName),
          excelGrid(project),
          h('div', { class: 'muted', style: 'margin-top:6px' }, t('daily.excelManualHint')),
          h('div', { class: 'muted' }, t('daily.excelGridHint'))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.excelInstruction')),
          h('div', { class: 'muted' }, t('daily.excelInstructionHint')),
          h('textarea', { rows: 3, id: 'excel-instruction', value: D.excelInstruction, onchange: function (event) { D.excelInstruction = event.target.value } }),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn', disabled: D.busy, onclick: function () { applyExcel(true) } }, t('daily.excelPreview')),
            h('button', { class: 'btn primary', disabled: D.busy, onclick: function () { applyExcel(false) } }, t('daily.excelApply')))),
        D.excelSummary && D.excelSummary.length ? h('div', { class: 'panel' },
          h('h3', null, t('daily.excelSummary')),
          h('div', { class: 'excerpt' }, D.excelSummary.join('\n'))) : null,
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', onclick: function () { recalculateExcel() } }, t('daily.excelRecalc')),
          h('button', { class: 'btn', onclick: function () { downloadExcel('xlsx') } }, t('daily.excelExport')),
          h('button', { class: 'btn', onclick: function () { downloadExcel('csv') } }, t('daily.excelExportCsv')),
          h('button', { class: 'btn primary', onclick: function () { openNativeOffice('excel', project.id) } }, t('daily.nativeOpen')),
          D.busy ? h('span', { class: 'muted' }, t('common.working')) : null),
        h('div', { class: 'muted' }, t('daily.nativeHint')))
    }

    function excelCellAt (sheet, ref) {
      var match = /^([A-Z]+)([0-9]+)$/.exec(String(ref || '').toUpperCase())
      if (!match || !sheet) return null
      var column = 0
      for (var index = 0; index < match[1].length; index += 1) column = column * 26 + (match[1].charCodeAt(index) - 64)
      var row = Number(match[2])
      if (column < 1 || row < 1) return null
      return (sheet.rows[row - 1] || [])[column - 1] || null
    }

    function excelCellValue (cell) {
      if (!cell) return ''
      if (cell.formula) return '=' + cell.formula
      if (cell.value === null || cell.value === undefined) return ''
      return String(cell.value)
    }

    function excelCellBar (project, sheetName) {
      var sheet = project.sheets.filter(function (item) { return item.name === sheetName })[0] || project.sheets[0]
      var ref = D.excelCell || ''
      var value = excelCellValue(ref ? excelCellAt(sheet, ref) : null)
      return h('div', { class: 'row', style: 'margin:8px 0' },
        h('input', { type: 'text', id: 'excel-cell-ref', value: ref, placeholder: 'A1', style: 'width:84px', onchange: function (event) { D.excelCell = String(event.target.value || '').toUpperCase() } }),
        h('input', {
          type: 'text', id: 'excel-cell-value', value: value, placeholder: t('daily.excelCellHint'), style: 'flex:1',
          onkeydown: function (event) { if (event.key === 'Enter') { event.preventDefault(); saveExcelCell() } },
        }),
        h('button', { class: 'btn primary', onclick: saveExcelCell }, t('daily.excelCellApply')))
    }

    function saveExcelCell () {
      var ref = String((document.getElementById('excel-cell-ref') as any).value || '').trim().toUpperCase()
      var value = (document.getElementById('excel-cell-value') as any).value
      if (!ref) return
      D.excelCell = ref
      api('excel/project/cell', { id: D.excelProject.id, sheet: D.excelSheet, cell: ref, value: value }).then(function (project) {
        D.excelProject = project
        D.excelCell = excelMoveDown(ref)
        toast(t('daily.excelCellSaved'), 'ok')
        rerenderExcelSelection()
      }).catch(reportError)
    }

    /** 写入后回到下一行，保持连续录入节奏。 */
    function excelMoveDown (ref) {
      var match = /^([A-Z]+)([0-9]+)$/.exec(String(ref || '').toUpperCase())
      if (!match) return ref
      var column = 0
      for (var index = 0; index < match[1].length; index += 1) column = column * 26 + (match[1].charCodeAt(index) - 64)
      return excelColumnName(column) + String(Number(match[2]) + 1)
    }

    function excelColumnName (index) {
      var name = ''
      while (index > 0) {
        var remainder = (index - 1) % 26
        name = String.fromCharCode(65 + remainder) + name
        index = Math.floor((index - 1) / 26)
      }
      return name
    }

    function excelGrid (project) {
      var sheet = project.sheets.filter(function (item) { return item.name === D.excelSheet })[0] || project.sheets[0]
      if (!sheet) return h('div', { class: 'empty' }, t('daily.noFields'))
      var columns = Math.min(26, Math.max(1, sheet.rows.reduce(function (max, row) { return Math.max(max, row.length) }, 0)))
      var rows = Math.min(200, Math.max(1, sheet.rows.length))
      var header = [h('th', null, '')]
      for (var column = 1; column <= columns; column += 1) header.push(h('th', null, excelColumnName(column)))
      var body: any[] = []
      for (var index = 0; index < rows; index += 1) {
        var cells = [h('th', null, String(index + 1))]
        for (var columnIndex = 0; columnIndex < columns; columnIndex += 1) {
          var cell = (sheet.rows[index] || [])[columnIndex]
          var text = ''
          if (cell) {
            if (cell.formula && (cell.value === null || cell.value === undefined || cell.value === '')) text = '=' + cell.formula
            else if (cell.value !== null && cell.value !== undefined) text = String(cell.value)
          }
          var ref = excelColumnName(columnIndex + 1) + String(index + 1)
          var selected = ref === D.excelCell
          cells.push(h('td', {
            class: (cell && cell.formula ? 'formula ' : '') + (selected ? 'selected' : ''),
            title: cell && cell.formula ? '=' + cell.formula : '',
            onclick: (function (target) {
              return function () {
                D.excelCell = target
                rerenderExcelSelection()
              }
            })(ref),
          }, text))
        }
        body.push(h('tr', null, cells))
      }
      return h('div', { class: 'excel-grid-wrap', id: 'excel-grid', tabindex: 0, onkeydown: excelGridKeydown },
        h('table', { class: 'excel-grid' },
          h('thead', null, h('tr', null, header)),
          h('tbody', null, body)))
    }

    /** 方向键移动选中单元格；Enter 下移，Tab 右移，F2 聚焦公式栏。 */
    function excelGridKeydown (event) {
      var match = /^([A-Z]+)([0-9]+)$/.exec(String(D.excelCell || 'A1').toUpperCase())
      if (!match) return
      var column = 0
      for (var index = 0; index < match[1].length; index += 1) column = column * 26 + (match[1].charCodeAt(index) - 64)
      var row = Number(match[2])
      var moved = false
      if (event.key === 'F2') {
        event.preventDefault()
        var input = document.getElementById('excel-cell-value') as any
        if (input) input.focus()
        return
      }
      if (event.key === 'ArrowUp') { row = Math.max(1, row - 1); moved = true }
      else if (event.key === 'ArrowDown' || event.key === 'Enter') { row += 1; moved = true }
      else if (event.key === 'ArrowLeft') { column = Math.max(1, column - 1); moved = true }
      else if (event.key === 'ArrowRight' || (event.key === 'Tab' && !event.shiftKey)) { column += 1; moved = true }
      else if (event.key === 'Tab' && event.shiftKey) { column = Math.max(1, column - 1); moved = true }
      if (!moved) return
      event.preventDefault()
      D.excelCell = excelColumnName(column) + String(row)
      rerenderExcelSelection()
    }

    /** 重新渲染表格但保留滚动位置和网格焦点，避免选单元格时跳回顶部。 */
    function rerenderExcelSelection () {
      var grid = document.getElementById('excel-grid') as any
      var top = grid ? grid.scrollTop : 0
      var left = grid ? grid.scrollLeft : 0
      var app = document.getElementById('app')
      var pageTop = app ? app.scrollTop : 0
      render()
      requestAnimationFrame(function () {
        if (app) app.scrollTop = pageTop
        var next = document.getElementById('excel-grid') as any
        if (!next) return
        next.scrollTop = top
        next.scrollLeft = left
        next.focus()
      })
    }

    function applyExcel (dryRun) {
      var instruction = (document.getElementById('excel-instruction') as any).value
      if (!instruction || !String(instruction).trim()) return
      D.busy = true
      D.error = ''
      renderKeepScroll()
      api('excel/project/apply', { id: D.excelProject.id, instruction: instruction, sheet: D.excelSheet, dryRun: dryRun }).then(function (result) {
        if (!dryRun) D.excelProject = result.project
        D.excelSummary = Array.isArray(result.summary) ? result.summary : []
        toast(dryRun ? t('daily.excelPreviewDone') : t('daily.excelApplied'), 'ok')
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.busy = false
        renderKeepScroll()
      })
    }

    function downloadExcel (format) {
      var query = '/api/intelligent-work/daily/download?what=excel&id=' + D.excelProject.id + '&format=' + format
      if (format === 'csv' && D.excelSheet) query += '&sheet=' + encodeURIComponent(D.excelSheet)
      window.location.href = query
    }

    function recalculateExcel () {
      D.busy = true
      D.error = ''
      renderKeepScroll()
      api('excel/project/recalculate', { id: D.excelProject.id }).then(function (project) {
        D.excelProject = project
        toast(t('daily.excelRecalcDone'), 'ok')
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.busy = false
        renderKeepScroll()
      })
    }

    /* ------------------------------------------------ AI PPT */

    function loadPpt () {
      var tasks = [
        apiGet('daily/ppt/projects').then(function (rows) { D.pptProjects = Array.isArray(rows) ? rows : [] }).catch(function (error) {
          D.pptProjects = []
          D.error = error && error.message ? error.message : String(error)
        }),
      ]
      if (!D.pptStyles) {
        tasks.push(apiGet('daily/ppt/styles').then(function (rows) { D.pptStyles = Array.isArray(rows) ? rows : [] }).catch(function () {}))
      }
      return Promise.all(tasks).then(function () { render() })
    }

    function openPptProject (id) {
      D.page = 'ppt-project'
      D.pptProject = null
      D.error = ''
      render()
      apiGet('daily/ppt/project', { id: id }).then(function (project) {
        D.pptProject = project
        render()
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    function pptPage () {
      var rows = D.pptProjects || []
      var styles = D.pptStyles || []
      var columns = [
        { title: t('daily.pptProjectTitle'), render: function (row) { return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openPptProject(row.id) } }, row.title) } },
        { title: t('daily.pptStyle'), render: function (row) { return row.styleName || row.styleId } },
        { title: t('daily.progress'), render: function (row) { return (row.doneCount || 0) + ' / ' + (row.slideCount || 0) } },
        { title: t('daily.confirmed'), render: function (row) { return row.outlineConfirmed ? t('daily.yes') : t('daily.no') } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row) {
          return h('button', { class: 'btn small danger', onclick: function () {
            if (!window.confirm(t('daily.pptDeleteConfirm'))) return
            api('ppt/project/remove', { id: row.id }).then(loadPpt).catch(reportError)
          } }, t('common.delete'))
        } },
      ]
      return h('div', { class: 'page' },
        h('section', { class: 'hero' }, h('h2', null, t('daily.pptTitle')), h('p', null, t('daily.pptDesc'))),
        notice(),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.pptNewProject')),
          field(t('daily.pptProjectTitle'), 'ppt-new-title', h('input', { id: 'ppt-new-title', type: 'text' })),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('daily.pptSource')),
            h('textarea', { id: 'ppt-new-source', rows: 6, placeholder: t('daily.pptSourceHint') })),
          h('div', { class: 'row' },
            h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('daily.pptStyle')),
              h('select', { id: 'ppt-new-style' }, styles.map(function (styleItem) {
                return h('option', { value: styleItem.id }, styleItem.name + ' · ' + styleItem.desc)
              }))),
            field(t('daily.pptPages'), 'ppt-new-pages', h('input', { id: 'ppt-new-pages', type: 'number', class: 'w-130' })),
            h('button', { class: 'btn primary', onclick: createPptProject }, t('daily.createProject')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.pptMyProjects')),
          table(columns, rows, t('daily.pptNoProjects'))))
    }

    function createPptProject () {
      api('ppt/project/create', {
        title: (document.getElementById('ppt-new-title') as any).value,
        sourceText: (document.getElementById('ppt-new-source') as any).value,
        styleId: (document.getElementById('ppt-new-style') as any).value,
        pageTarget: Number((document.getElementById('ppt-new-pages') as any).value) || 0,
      }).then(function (project) {
        toast(t('msg.saved'), 'ok')
        openPptProject(project.id)
      }).catch(reportError)
    }

    function pptProjectPage () {
      if (!D.pptProject) return h('div', { class: 'page' }, notice(), h('div', { class: 'panel' }, t('common.loading')))
      var project = D.pptProject
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, project.title),
          h('p', null, t('daily.pptMeta', { pages: project.slides.length, audience: project.audience || t('common.none') })),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, pptStyleName(project.styleId)),
            h('span', { class: 'pill' }, project.outlineConfirmed ? t('daily.confirmed') : t('daily.unconfirmed')))),
        notice(),
        busyNotice(),
        h('div', { class: 'muted', style: 'margin-bottom:8px' }, t('daily.manualAiHint')),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.pptStep1')),
          h('div', { class: 'row' },
            field(t('daily.pptPages'), 'ppt-outline-pages', h('input', { id: 'ppt-outline-pages', type: 'number', value: project.pageTarget || '', class: 'w-130' })),
            h('button', { class: 'btn primary', disabled: D.busy, onclick: function () { runPptOutline() } }, t('daily.readSourceOutline')))),
        project.slides.length ? pptOutlinePanel(project) : null)
    }

    function pptStyleName (id) {
      var found = (D.pptStyles || []).filter(function (styleItem) { return styleItem.id === id })[0]
      return found ? found.name : id
    }

    function runPptOutline () {
      D.busy = true
      D.error = ''
      render()
      api('ppt/outline', { id: D.pptProject.id, pageTarget: Number((document.getElementById('ppt-outline-pages') as any).value) || 0 }).then(function (project) {
        D.pptProject = project
        toast(t('daily.outlineReady'), 'ok')
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function pptBulletItems (bullets) {
      return (bullets || []).map(function (bullet) {
        return typeof bullet === 'string' ? { text: bullet, level: 0 } : { text: bullet.text, level: bullet.level === 1 ? 1 : 0 }
      })
    }

    function pptPreviewColumn (column) {
      var items = pptBulletItems(column && column.bullets)
      return h('div', { class: 'ppt-slide-column' },
        column && column.heading ? h('div', { class: 'ppt-slide-column-heading' }, column.heading) : null,
        h('ul', { class: 'ppt-slide-bullets' }, items.map(function (item) {
          return h('li', { class: item.level ? 'level1' : '' }, item.text)
        })))
    }

    function pptSlidePreview (project, slide, index) {
      var styles = D.pptStyles || []
      var style = styles.filter(function (item) { return item.id === project.styleId })[0] || styles[0] || {}
      var colors = style.colors || {}
      var fonts = style.fonts || {}
      var content = slide.content || { title: slide.title, subtitle: slide.intent }
      var bullets = pptBulletItems(content.bullets)
      var kind = slide.kind || (content.left || content.right ? 'two-column' : bullets.length ? 'content' : 'cover')
      var accent = colors.accent || colors.primary || '#5ba0ff'
      var body = null
      if (kind === 'two-column') body = h('div', { class: 'ppt-slide-columns' }, pptPreviewColumn(content.left), pptPreviewColumn(content.right))
      else if (bullets.length) body = h('ul', { class: 'ppt-slide-bullets' }, bullets.map(function (item) {
        return h('li', { class: item.level ? 'level1' : '' }, item.text)
      }))
      var subtitle = content.subtitle || (kind === 'cover' || kind === 'section' ? (slide.intent || '') : '')
      return h('div', {
        class: 'ppt-slide-preview ' + kind,
        style: 'background:' + (colors.background || '#14151d') + ';color:' + (colors.text || '#e8eaf0') + ';',
      },
      h('div', { class: 'ppt-slide-inner' },
        h('div', { class: 'ppt-slide-kicker', style: 'color:' + accent },
          String(index + 1).padStart(2, '0') + ' · ' + (style.name || kind)),
        h('div', { class: 'ppt-slide-accent', style: 'background:' + accent }),
        h('div', { class: 'ppt-slide-title', style: 'font-family:' + (fonts.heading || 'inherit') }, content.title || slide.title),
        subtitle ? h('div', { class: 'ppt-slide-subtitle' }, subtitle) : null,
        body))
    }

    function pptOutlinePanel (project) {
      var locked = project.outlineConfirmed
      var done = project.slides.filter(function (slide) { return slide.status === 'done' }).length
      var allOpen = project.slides.length > 0 && project.slides.every(function (slide) { return D.pptOpen[slide.id] === true })
      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', { style: 'margin:0;flex:1' }, t('daily.pptStep2')),
          h('span', { class: 'muted' }, done + ' / ' + project.slides.length),
          h('button', {
            class: 'btn small',
            onclick: function () {
              project.slides.forEach(function (slide) { D.pptOpen[slide.id] = !allOpen })
              renderKeepScroll()
            },
          }, allOpen ? t('common.collapseAll') : t('common.expandAll'))),
        h('div', { class: 'muted' }, t('daily.pptOutlineHint')),
        project.slides.map(function (slide, index) { return pptSlideRow(project, slide, index, locked) }),
        h('div', { class: 'toolbar sticky-actions' },
          h('button', { class: 'btn', onclick: addPptSlide }, t('daily.pptAddSlide')),
          locked
            ? h('button', { class: 'btn primary', disabled: D.busy, onclick: generateAllPpt }, t('daily.pptGenAll'))
            : h('button', { class: 'btn primary', onclick: function () { confirmPptOutline(project) } }, t('daily.confirmOutline')),
          locked ? h('button', { class: 'btn', onclick: function () { downloadPpt('pptx') } }, t('daily.exportPptx')) : null,
          locked ? h('button', { class: 'btn', onclick: function () { downloadPpt('markdown') } }, t('daily.exportMd')) : null,
          locked ? h('button', { class: 'btn', onclick: function () { openNativeOffice('ppt', project.id) } }, t('daily.nativeOpen')) : null,
          D.busy ? h('span', { class: 'muted' }, t('common.working')) : null),
        locked ? h('div', { class: 'muted' }, t('daily.nativeHint')) : null)
    }

    function pptSlideRow (project, slide, index, locked) {
      var open = D.pptOpen[slide.id] === true
      var promptValue = D.pptPrompt[slide.id] === undefined ? slide.prompt : D.pptPrompt[slide.id]
      var bulletCount = slide.content ? pptBulletItems(slide.content.bullets).length : 0
      return h('div', { class: 'panel slide-card', style: 'margin-top:10px' },
        h('div', { class: 'row slide-head' },
          h('span', { class: 'badge gray' }, String(index + 1)),
          h('div', { class: 'slide-head-main' },
            h('strong', { class: 'ellipsis' }, slide.title, null),
            h('span', { class: 'muted' },
              t('daily.kind.' + slide.kind) + ' · ' + statusLabel(slide.status) + (bulletCount ? ' · ' + t('daily.bulletCount', { count: bulletCount }) : ''))),
          h('button', {
            class: 'btn small primary',
            title: locked ? '' : t('daily.confirmFirst'),
            disabled: !locked || D.busy,
            onclick: function () { generatePptSlide(slide.id) },
          }, slide.content ? t('daily.regen') : t('daily.generate')),
          h('button', { class: 'btn small', title: t('daily.moveUp'), 'aria-label': t('daily.moveUp'), onclick: function () { movePptSlide(slide.id, 'up') } }, '↑'),
          h('button', { class: 'btn small', title: t('daily.moveDown'), 'aria-label': t('daily.moveDown'), onclick: function () { movePptSlide(slide.id, 'down') } }, '↓'),
          h('button', { class: 'btn small', onclick: function () { D.pptOpen[slide.id] = !open; renderKeepScroll() } }, open ? t('common.collapse') : t('common.expand')),
          h('button', { class: 'btn small danger', onclick: function () { removePptSlide(slide.id) } }, t('common.delete'))),
        open ? h('div', { class: 'slide-detail' },
          pptSlidePreview(project, slide, index),
          h('div', { class: 'row' },
            h('input', { type: 'text', value: slide.title, style: 'flex:1', disabled: locked, onchange: function (event) { slide.title = event.target.value } }),
            h('select', { disabled: locked, onchange: function (event) { slide.kind = event.target.value } },
              ['cover', 'section', 'content', 'two-column'].map(function (kind) {
                return h('option', { value: kind, selected: slide.kind === kind }, t('daily.kind.' + kind))
              })),
            h('span', { class: 'badge ' + statusBadgeClass(slide.status) }, statusLabel(slide.status))),
          h('label', { class: 'field mt-8' }, h('span', { class: 'field-label' }, t('daily.slideIntent')),
            h('input', { type: 'text', value: slide.intent, disabled: locked, onchange: function (event) { slide.intent = event.target.value } })),
          h('label', { class: 'field mt-8' }, h('span', { class: 'field-label' }, t('daily.prompt')),
            h('textarea', { rows: 2, onchange: function (event) { D.pptPrompt[slide.id] = event.target.value } }, promptValue)),
          h('div', { class: 'row' },
            h('label', { class: 'field flex-1' }, h('span', { class: 'field-label' }, t('daily.bindSkills')),
              h('select', { multiple: true, size: 3, onchange: function (event) { slide.skills = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, skillOptions(slide.skills))),
            h('label', { class: 'field flex-1' }, h('span', { class: 'field-label' }, t('daily.bindKnowledge')),
              h('select', { multiple: true, size: 3, onchange: function (event) { slide.knowledge = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, projectOptions(slide.knowledge)))),
          slide.error ? h('div', { class: 'badge red mt-8' }, slide.error) : null,
          slide.content ? pptContentEditor(slide) : null) : null)
    }

    function confirmPptOutline (project) {
      var slides = project.slides.map(function (slide) {
        return D.pptPrompt[slide.id] === undefined ? slide : Object.assign({}, slide, { prompt: D.pptPrompt[slide.id] })
      })
      api('ppt/outline/save', { id: project.id, slides: slides, confirm: true }).then(function (saved) {
        D.pptProject = saved
        toast(t('daily.confirmed'), 'ok')
        render()
      }).catch(reportError)
    }

    function generatePptSlide (slideId) {
      D.busy = true
      renderKeepScroll()
      api('ppt/slide/generate', { id: D.pptProject.id, slideId: slideId, prompt: D.pptPrompt[slideId] }).then(function (project) {
        D.pptProject = project
        D.pptOpen[slideId] = true
      }).catch(function (error) {
        toast(t('common.labelValue', { label: t('common.error'), value: error && error.message ? error.message : String(error) }), 'error')
      }).finally(function () {
        D.busy = false
        renderKeepScroll()
      })
    }

    function generateAllPpt () {
      D.busy = true
      renderKeepScroll()
      api('ppt/generate-all', { id: D.pptProject.id }).then(function (result) {
        D.pptProject = result.project || D.pptProject
        var first = D.pptProject.slides[0]
        if (first) D.pptOpen[first.id] = true
        var failures = (result && result.failures) || []
        toast(failures.length ? t('daily.genAllPartial', { count: failures.length }) : t('daily.genAllDone'), failures.length ? 'error' : 'ok')
      }).catch(function (error) {
        toast(t('common.labelValue', { label: t('common.error'), value: error && error.message ? error.message : String(error) }), 'error')
      }).finally(function () {
        D.busy = false
        renderKeepScroll()
      })
    }

    function addPptSlide () {
      api('ppt/slide/add', { id: D.pptProject.id }).then(function (project) {
        D.pptProject = project
        var last = project.slides[project.slides.length - 1]
        if (last) D.pptOpen[last.id] = true
        renderKeepScroll()
      }).catch(reportError)
    }

    function removePptSlide (slideId) {
      api('ppt/slide/remove', { id: D.pptProject.id, slideId: slideId }).then(function (project) {
        D.pptProject = project
        renderKeepScroll()
      }).catch(reportError)
    }

    function movePptSlide (slideId, direction) {
      api('ppt/slide/move', { id: D.pptProject.id, slideId: slideId, direction: direction }).then(function (project) {
        D.pptProject = project
        renderKeepScroll()
      }).catch(reportError)
    }

    function pptBulletText (bullets) {
      return (bullets || []).map(function (bullet) {
        return typeof bullet === 'string' ? bullet : (bullet.level ? '  ' + bullet.text : bullet.text)
      }).join('\n')
    }

    function parsePptBullets (text) {
      return String(text || '').split('\n').map(function (line) { return line.replace(/\s+$/, '') }).filter(function (line) { return line.trim() }).map(function (line) {
        var match = /^(\s+)(.*)$/.exec(line)
        return match ? { text: match[2], level: 1 } : line.trim()
      })
    }

    function pptContentEditor (slide) {
      var content = slide.content || { title: slide.title }
      var left = content.left || {}
      var right = content.right || {}
      var isTwo = slide.kind === 'two-column' || content.left || content.right
      return h('div', { class: 'panel', style: 'margin-top:8px' },
        h('h4', null, t('daily.pptEditPage')),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('daily.projectTitle')),
          h('input', { type: 'text', id: 'ppt-edit-title-' + slide.id, value: content.title || slide.title })),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('daily.pptSubtitle')),
          h('input', { type: 'text', id: 'ppt-edit-subtitle-' + slide.id, value: content.subtitle || '' })),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('daily.pptBullets')),
          h('textarea', { rows: 5, id: 'ppt-edit-bullets-' + slide.id }, pptBulletText(content.bullets))),
        isTwo ? h('div', { class: 'row' },
          h('label', { class: 'field flex-1' }, h('span', { class: 'field-label' }, t('daily.pptLeft')),
            h('input', { type: 'text', id: 'ppt-edit-left-h-' + slide.id, value: left.heading || '', placeholder: t('daily.pptLeftHeading') }),
            h('textarea', { rows: 4, id: 'ppt-edit-left-' + slide.id }, pptBulletText(left.bullets))),
          h('label', { class: 'field flex-1' }, h('span', { class: 'field-label' }, t('daily.pptRight')),
            h('input', { type: 'text', id: 'ppt-edit-right-h-' + slide.id, value: right.heading || '', placeholder: t('daily.pptRightHeading') }),
            h('textarea', { rows: 4, id: 'ppt-edit-right-' + slide.id }, pptBulletText(right.bullets)))) : null,
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('daily.pptNotes')),
          h('textarea', { rows: 3, id: 'ppt-edit-notes-' + slide.id }, content.notes || '')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn small primary', disabled: D.busy, onclick: function () { savePptSlideContent(slide) } }, t('daily.pptSavePage'))))
    }

    function savePptSlideContent (slide) {
      var read = function (id) { return (document.getElementById(id) as any).value }
      var content = slide.content || {}
      var isTwo = slide.kind === 'two-column' || content.left || content.right
      var patch: any = {
        title: read('ppt-edit-title-' + slide.id),
        subtitle: read('ppt-edit-subtitle-' + slide.id),
        bullets: parsePptBullets(read('ppt-edit-bullets-' + slide.id)),
        notes: read('ppt-edit-notes-' + slide.id),
      }
      if (isTwo) {
        patch.left = { heading: read('ppt-edit-left-h-' + slide.id), bullets: parsePptBullets(read('ppt-edit-left-' + slide.id)) }
        patch.right = { heading: read('ppt-edit-right-h-' + slide.id), bullets: parsePptBullets(read('ppt-edit-right-' + slide.id)) }
      }
      D.busy = true
      renderKeepScroll()
      api('ppt/slide/update', Object.assign({ id: D.pptProject.id, slideId: slide.id }, patch)).then(function (project) {
        D.pptProject = project
        toast(t('daily.pptPageSaved'), 'ok')
      }).catch(function (error) {
        toast(t('common.labelValue', { label: t('common.error'), value: error && error.message ? error.message : String(error) }), 'error')
      }).finally(function () {
        D.busy = false
        renderKeepScroll()
      })
    }

    function downloadPpt (format) {
      window.location.href = '/api/intelligent-work/daily/download?what=ppt&id=' + D.pptProject.id + '&format=' + format
    }

    /** 二级页先退回本域首页；已在本域一级页时返回 false，交给 app 回工具首页。 */
    function back () {
      if (D.page === 'meeting' && meetingViews) {
        if (meetingViews.back()) return true
        D.page = 'home'
        render()
        return true
      }
      if (D.page === 'prototype') {
        if (prototypeViews && prototypeViews.back()) return true
        D.page = 'home'
        render()
        return true
      }
      if (D.page === 'bid-project') { D.project = null; D.suiteTab = 'bid'; go('bid-suite'); return true }
      if (D.page === 'ppt-project') { D.pptProject = null; go('ppt'); return true }
      if (D.page === 'word-project') { D.wordProject = null; go('word'); return true }
      if (D.page === 'excel-project') { D.excelProject = null; go('excel'); return true }
      if (D.page === 'mindmap-editor') { D.mapDoc = null; D.mapSvg = ''; D.page = 'mindmap'; void loadMindmaps(); return true }
      if (D.page === 'flowchart-editor') { D.flowDoc = null; D.flowSvg = ''; D.page = 'flowchart'; void loadFlowcharts(); return true }
      if (D.page === 'mindmap' || D.page === 'flowchart') { D.page = 'diagrams'; render(); return true }
      if (D.page === 'tables' && D.tableId) { D.tableId = 0; D.tableRows = null; render(); return true }
      if (D.page === 'code') { D.page = 'home'; stopCodePoll(); stopWorkspacePoll(); render(); return true }
      if (D.page === 'bid-suite' || D.page === 'tables' || D.page === 'ppt' || D.page === 'word' || D.page === 'excel' || D.page === 'mindmap') { D.page = 'home'; render(); return true }
      return false
    }

    function isEditingTarget (target) {
      if (!target || !target.tagName) return false
      var tag = String(target.tagName).toLowerCase()
      return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable === true
    }

    if (!(window as any).__awbotdshDailyKeys) {
      ;(window as any).__awbotdshDailyKeys = true
      window.addEventListener('keydown', function (event) {
        var editing = isEditingTarget(event.target)
        var meta = event.ctrlKey || event.metaKey
        if (D.page === 'mindmap-editor') {
          if (meta && event.key.toLowerCase() === 's') {
            event.preventDefault()
            var sourceArea = document.getElementById('mm-source')
            if (event.target === sourceArea) void applyMapSource()
            else void applyInspector(false)
            return
          }
          if (editing) return
          if (meta && event.key.toLowerCase() === 'z') { event.preventDefault(); void (event.shiftKey ? redoMap() : undoMap()); return }
          if (meta && event.key.toLowerCase() === 'y') { event.preventDefault(); void redoMap(); return }
          if (meta && event.key === '0') { event.preventDefault(); D.mapZoom = 1; paintMapSvg(); return }
          if (event.key === 'Tab') { event.preventDefault(); void addMapChild(); return }
          if (event.key === 'Enter') { event.preventDefault(); void addMapSibling(); return }
          if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); void removeMapNode(); return }
          if (event.key === 'F2') {
            event.preventDefault()
            var text = document.getElementById('mm-text') as HTMLInputElement | null
            if (text) { text.focus(); text.select() }
            return
          }
          if (event.key === ' ') { event.preventDefault(); void toggleMapCollapse(); return }
          return
        }
        if (D.page === 'flowchart-editor') {
          if (meta && event.key.toLowerCase() === 's') {
            event.preventDefault()
            if (D.flowSelectedEdge) void flowApplyEdgeInspector()
            else void flowApplyNodeInspector()
            return
          }
          if (editing) return
          if (meta && event.key.toLowerCase() === 'z') { event.preventDefault(); void (event.shiftKey ? flowRedo() : flowUndo()); return }
          if (meta && event.key.toLowerCase() === 'y') { event.preventDefault(); void flowRedo(); return }
          if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); void flowRemoveSelected(); return }
          if (event.key === 'Escape') {
            D.flowTool = 'select'
            D.flowConnectFrom = ''
            render()
          }
        }
      })
    }

    return { page: page, go: go, back: back, atHome: function () { return D.page === 'home' }, loadMeta: loadMeta }
  }

  ;(window as any).AwbotdshInsightDailyViews = { install: install }
})()

