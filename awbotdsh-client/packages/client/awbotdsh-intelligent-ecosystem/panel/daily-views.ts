// 日常工作面板：工作台（招投标 / 多维表格）、标书向导与本地 / 云端多维表格浏览。
// 接口走 /api/intelligent-work/daily/*；以 window 命名空间挂到 app.js，保持单文件 IIFE 结构。
if (!(window as any).AwbotdshInsightDailyViews) (function () {
  'use strict'

  function install (kit: import('./types/kit.ts').PanelKit) {
    var h = kit.h
    var t = kit.t
    // 画布内容区左上内边距，与 panel.css 里 .mm-canvas 的 padding 保持一致。
    var FLOW_CANVAS_PAD = 12
    // 本域接口全部挂在 /api/intelligent-work/daily/* 下：统一补前缀，调用点只写动作名。
    var dailyPath = function (action: string) { return action.indexOf('daily/') === 0 ? action : 'daily/' + action }
    var api = function (action: string, body?: unknown) { return kit.api(dailyPath(action), body) }
    var apiGet = function (action: string, params?: Record<string, unknown>) { return kit.apiGet(dailyPath(action), params) }
    var table = kit.table
    var toast = kit.toast
    var reportError = kit.reportError
    var showModal = kit.showModal
    var confirmDialog = kit.confirmDialog
    var formatTime = kit.formatTime
    var render = kit.render
    // AI 邮箱由宿主侧面板承载；宿主未接线时这张卡片不出现，避免点开空白。
    var openMail = kit.openMail
    /** 原生精修：把当前文档导出到会话工作区，交给宿主侧栏的 Office 原生预览打开。 */
    async function openNativeOffice (what, id) {
      if (!(await confirmDialog(t('daily.nativeOverwrite'), { confirmLabel: t('common.actionOverwrite') }))) return
      window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-office', what: what, id: id }, window.location.origin)
    }

    /** 平台绑定状态：宿主通过消息回填；未收到前按未绑定处理（不臆造账号）。 */
    var linkStatus = { bound: false, baseUrl: '', username: '' }
    /** 宿主目录选择器的待决请求：面板发 pick-directory，宿主回 pick-directory-result。 */
    var pendingPickDirectory: { resolve: (value: string | null) => void } | null = null
    /** 宿主的当前工作区与会话状态：工程对齐提示与会话空态据此显示。 */
    var agentContext = { workspacePath: '', workspaceId: '', sessionId: '', sessionTitle: '', ready: false }
    window.addEventListener('message', function (event) {
      if (event.origin !== window.location.origin) return
      var data = event.data
      if (!data || typeof data !== 'object') return
      if (data.type === 'awbotdsh-intelligent-work:link-status') {
        linkStatus = { bound: data.bound === true, baseUrl: String(data.baseUrl || ''), username: String(data.username || '') }
        render()
        return
      }
      if (data.type === 'awbotdsh-intelligent-work:pick-directory-result') {
        var pending = pendingPickDirectory
        pendingPickDirectory = null
        if (pending) pending.resolve(typeof data.path === 'string' && data.path ? data.path : null)
        return
      }
      if (data.type === 'awbotdsh-intelligent-work:agent-context') {
        agentContext = {
          workspacePath: String(data.workspacePath || ''),
          workspaceId: String(data.workspaceId || ''),
          sessionId: String(data.sessionId || ''),
          sessionTitle: String(data.sessionTitle || ''),
          ready: true,
        }
        renderKeepScroll()
        // 左栏 Agent 会话 / 工作区变了：中栏、右栏都跟随到匹配的工程（同一工程由宿主广播）。
        if (agentContext.workspacePath) void syncProjectToAgentWorkspace()
        return
      }
      // Agent 产物默认打开：宿主带着文件路径请求在对应编辑器里打开。
      if (data.type === 'awbotdsh-intelligent-work:open-document') {
        var what = data.what === 'ppt' ? 'ppt' : data.what === 'excel' ? 'excel' : 'word'
        var editor = what === 'ppt' ? pptEditor : what === 'excel' ? excelEditor : wordEditor
        if (!editor || typeof editor.openFile !== 'function') {
          D.error = t('daily.openUnsupported')
          D.page = what === 'ppt' ? 'ppt' : what === 'excel' ? 'excel' : 'word'
          render()
          return
        }
        D.page = what === 'ppt' ? 'ppt-project' : what === 'excel' ? 'excel-project' : 'word-project'
        render()
        editor.openFile({ path: String(data.path || ''), sessionId: String(data.sessionId || '') })
      }
      // 宿主把指定 id 的文档打开到右栏「AI 处理」页面（在编辑器里点 AI 后自动打开当前文档）。
      if (data.type === 'awbotdsh-intelligent-work:open-document-in-side') {
        var sideWhat = data.what === 'ppt' ? 'ppt' : data.what === 'excel' ? 'excel' : data.what === 'word' ? 'word' : String(data.what || '')
        var sideRawId = data.id
        var sideId = Number(sideRawId) || 0
        if (!sideId && typeof sideRawId !== 'string') return
        if (sideWhat !== 'word' && sideWhat !== 'excel' && sideWhat !== 'ppt') {
          // 其它类型（pdf / 思维导图 / 流程图 / 原型 / 图片）：走统一 openDocument 路由。
          if (artifactPreview && typeof artifactPreview.openArtifact === 'function') artifactPreview.openArtifact(sideWhat, sideRawId)
          return
        }
        var sideEditor = sideWhat === 'ppt' ? pptEditor : sideWhat === 'excel' ? excelEditor : wordEditor
        if (!sideId || !sideEditor) return
        D.error = ''
        D.page = sideWhat === 'ppt' ? 'ppt-project' : sideWhat === 'excel' ? 'excel-project' : 'word-project'
        render()
        if (typeof sideEditor.openById === 'function') sideEditor.openById(sideId)
      }
      // 宿主通知：Agent 改完文档后让编辑器立刻重新取数（3 秒轮询仍作为兜底）。
      if (data.type === 'awbotdsh-intelligent-work:refresh-document') {
        if (D.page === 'word-project' && D.doc && wordEditor && typeof wordEditor.openById === 'function') wordEditor.openById(D.doc.id)
        else if (D.page === 'excel-project' && D.book && excelEditor && typeof excelEditor.openById === 'function') excelEditor.openById(D.book.id)
        else if (D.page === 'ppt-project' && D.deck && pptEditor && typeof pptEditor.openById === 'function') pptEditor.openById(D.deck.id)
      }
    })

    function requestLinkStatus () {
      try {
        if (window.parent && window.parent !== window) window.parent.postMessage({ type: 'awbotdsh-intelligent-work:need-link-status' }, window.location.origin)
      } catch (error) { /* 独立打开面板时没有宿主。 */ }
    }

    /** 打开「设置 → 设备绑定」：宿主把设置面板切到 account 分区。 */
    function openDeviceBinding () {
      window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-settings', sectionId: 'account' }, window.location.origin)
    }

    /**
     * 用宿主的原生目录选择器选一个文件夹；独立打开面板（没有宿主）时退回 null，
     * 调用方仍可手动输入路径。
     * @returns 选中的绝对路径，或 null（取消 / 不可用）。
     */
    function pickDirectory (): Promise<string | null> {
      return new Promise(function (resolve) {
        try {
          if (!window.parent || window.parent === window) { resolve(null); return }
          pendingPickDirectory = { resolve: resolve }
          window.parent.postMessage({ type: 'awbotdsh-intelligent-work:pick-directory' }, window.location.origin)
          setTimeout(function () {
            if (pendingPickDirectory && pendingPickDirectory.resolve === resolve) {
              pendingPickDirectory = null
              resolve(null)
            }
          }, 120000)
        } catch (error) {
          pendingPickDirectory = null
          resolve(null)
        }
      })
    }

    /**
     * 让宿主为工程目录准备一个工作区：同路径已有工作区就复用，否则新建。
     * @param path - 工程目录绝对路径。
     * @param openSession - 是否同时打开（或复用）该工作区的会话。
     */
    function ensureAgentWorkspace (path: string, openSession: boolean) {
      try {
        window.parent.postMessage({ type: 'awbotdsh-intelligent-work:ensure-workspace', path: path, openSession: openSession }, window.location.origin)
      } catch (error) { /* 没有宿主时只影响工作区联动。 */ }
    }

    /** 切到工程对应的工作区并打开会话。 */
    function switchToAgentWorkspace () {
      var path = D.codeProject && D.codeProject.path ? D.codeProject.path : ''
      if (!path) { toast(t('daily.codePathRequired'), 'error'); return }
      ensureAgentWorkspace(path, true)
    }

    /** 在当前工作区里新开一个会话。 */
    function openAgentSession () {
      try {
        window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-session' }, window.location.origin)
      } catch (error) { /* 同上。 */ }
    }

    /** 比较两个路径是否同一目录（忽略分隔符、大小写与末尾斜杠）。 */
    function samePath (a, b) {
      var norm = function (value) { return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() }
      var left = norm(a)
      var right = norm(b)
      return left !== '' && left === right
    }

    /** 工程与当前 Agent 工作区是否对齐；没有工程或还没收到宿主状态时返回 null。 */
    function workspaceAligned () {
      if (!D.codeProject || !agentContext.ready || !agentContext.workspacePath) return null
      return samePath(D.codeProject.path, agentContext.workspacePath)
    }

    /** 目录字段：输入框 + 「选择文件夹」按钮，选择后写回输入框与状态。 */
    function directoryField (label, id, value, apply, hint?) {
      return field(label, id, h('div', { class: 'toolbar code-dir-field' },
        h('input', {
          type: 'text',
          id: id,
          placeholder: t('daily.codePathPlaceholder'),
          value: value,
          class: 'grow-input',
          onchange: function (event) { apply(event.target.value) },
        }),
        h('button', {
          class: 'btn',
          onclick: function () {
            void pickDirectory().then(function (picked) {
              if (!picked) return
              apply(picked)
              var input = document.getElementById(id) as HTMLInputElement | null
              if (input) input.value = picked
            })
          },
        }, t('daily.codePickFolder'))), hint ? { hint: hint } : undefined)
    }

    /** 同步当前文档到平台数字资产：先写会话工作区，再由平台上传接口入库。 */
    function syncDocumentAsset (what, id) {
      if (!linkStatus.bound) {
        openDeviceBinding()
        return
      }
      if (!D.sessionId) {
        requestSession()
        D.error = t('daily.syncNeedSession')
        render()
        return
      }
      D.busy = true
      renderKeepScroll()
      kit.api('sync-asset', { sessionId: D.sessionId, what: what, id: id }).then(function (result) {
        var url = result && result.url ? String(result.url) : ''
        toast(url ? t('daily.syncDone') + ' ' + url : t('daily.syncDone'), 'ok')
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.busy = false
        renderKeepScroll()
      })
    }

    // 编程工作台的会话工作区：宿主把当前 Agent 会话 id 通过 postMessage 下发。
    var WS_SESSION_MESSAGE = 'awbotdsh-intelligent-work:session'
    var WS_NEED_SESSION_MESSAGE = 'awbotdsh-intelligent-work:need-session'
    var INSERT_MESSAGE = 'awbotdsh-intelligent-work:insert-reference'
    /** 上一次收到的会话 id：三栏工作台每次请求会先清空再回填，只有真正变化时才重载。 */
    var lastSessionId = ''
    function requestSession () {
      try {
        if (window.parent && window.parent !== window) window.parent.postMessage({ type: WS_NEED_SESSION_MESSAGE }, window.location.origin)
      } catch (error) { /* 独立打开面板时没有宿主，忽略。 */ }
    }
    window.addEventListener('message', function (event) {
      if (event.origin !== window.location.origin) return
      var data = event.data
      if (data && data.type === 'awbotdsh-intelligent-work:open-page') {
        // 三栏工作台的中栏要直接落到「编程」页。
        go(data.page === 'code' ? 'code' : 'home')
        return
      }
      if (!data || data.type !== WS_SESSION_MESSAGE) return
      D.sessionId = typeof data.sessionId === 'string' ? data.sessionId : ''
      // 会话 id 变了（含三栏工作台每次请求时清空再回填）就重新加载工作区。
      if (D.sessionId && D.sessionId !== lastSessionId) {
        lastSessionId = D.sessionId
        if (D.page === 'code') {
          void loadWorkspace(D.wsPath)
          if (D.wsFile) void loadWorkspaceFile(D.wsFile)
        }
      }
    })

    /** 联动：把点中的文件告诉宿主（三栏工作台会把它作为 @引用 插进对话输入框）。 */
    function notifyFilePicked (path) {
      try {
        var target = D.codeProject && D.codeProject.path ? D.codeProject.path.replace(/\\/g, '/') + '/' + path : path
        window.parent.postMessage({ type: INSERT_MESSAGE, path: target }, window.location.origin)
      } catch (error) {
        // 独立打开面板时没有宿主。
      }
    }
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
    // 三件套编辑器：各自成脚本，任何一个缺失只影响它自己，旧的表单页兜底。
    var wordEditor = (window as any).AwbotdshInsightWordEditor
      ? (window as any).AwbotdshInsightWordEditor.install(kit)
      : null
    var excelEditor = (window as any).AwbotdshInsightExcelEditor
      ? (window as any).AwbotdshInsightExcelEditor.install(kit)
      : null
    var pptEditor = (window as any).AwbotdshInsightPptEditor
      ? (window as any).AwbotdshInsightPptEditor.install(kit)
      : null
    // 产物工作台 / 统一预览器：独立脚本，缺失时页面给出提示，其余工具照常。
    var artifactPreview = (window as any).AwbotdshInsightArtifactPreview
      ? (window as any).AwbotdshInsightArtifactPreview.install(kit)
      : null
    // 创作域（设置与项目）：独立脚本，缺失时页面给出提示。
    var creationViews = (window as any).AwbotdshInsightCreationViews
      ? (window as any).AwbotdshInsightCreationViews.install(kit)
      : null

    var D: any = {
      page: 'home',
      suiteTab: 'overview',
      sources: [],
      account: null,
      keyword: '',
      region: '',
      days: '',
      picked: [],
      searching: false,
      result: null,
      matchProfile: { name: '', business: '', region: '', minBudget: '', maxBudget: '', qualifications: '' },
      matchResult: null,
      matching: false,
      reviews: null,
      reviewProject: null,
      reviewBusy: false,
      reviewDiff: null,
      bidPrefill: null,
      profileRecords: '',
      profileResult: null,
      awardCompany: '',
      awardResult: null,
      subscriptions: null,
      briefing: null,
      briefingBusy: false,
      saveTarget: 'local',
      saveTableId: 0,
      saveTableName: '',
      saving: false,
      projects: null,
      project: null,
      sectionPrompt: {},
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
      codeUseUx: true,
      codeUsePrinciples: true,
      codeSkills: null,
      codePlans: null,
      codeSkillId: '',
      codePlanId: 0,
      codeVerifyCmd: {},
      codePlanBusy: false,
      codePlanTitle: '',
      codePlanGoal: '',
      codePlanText: '',
      codePlanMode: 'inline',
      codeApkPath: '',
      codeMessage: '',
      codeOpen: {},
      codeMenuOpen: false,
      codeTab: 'workspace',
      codeHubTab: 'open',
      codeEnvOpen: false,
      codeProjectPath: '',
      codeProjectName: '',
      codeIos: null,
      // 随手记：列表、筛选（关键词 / 标签 / 是否含归档）、正在编辑的草稿与附件。
      memoState: null,
      memoKeyword: '',
      memoTag: '',
      memoArchived: false,
      memoDraft: null,
      // 演示画布：列表、当前打开的演示、帧草稿（新增/编辑弹层）。
      presDecks: null,
      presDeck: null,
      presFrameDraft: null,
      // Git 工作树：列表（null 未加载）、新建表单与忙碌标记。
      codeWorktrees: null,
      worktreeName: '',
      worktreeLocation: 'in_repo',
      worktreeCustomDir: '',
      worktreeForce: false,
      codeLogFilter: '',
      codeLogFollow: true,
      codePreviewRunId: 0,
      codePreviewUrl: '',
      codeAutoPreview: true,
      // API/UI 测试框架：用例文件列表、当前编辑的用例、最近一次运行与运行记录。
      apiTests: null,
      apiTestPath: 'demo.json',
      apiTestText: '',
      apiTestBusy: false,
      apiTestMessage: '',
      apiTestRun: null,
      apiTestRuns: null,
      codeReverse: null,
      codeReverseOpen: false,
      codeReverseLoading: false,
      codeReverseBusy: false,
      codeReverseError: '',
      codeReverseTarget: '',
      codeReverseQuestion: '',
      codeReverseMode: 'auto',
      codeReversePrompt: '',
      wsFileFilter: '',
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
      mapSelectedIds: [],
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
      mapSearch: '',
      mapPanX: 0,
      mapPanY: 0,
      mapRenameId: '',
      mapRenameText: '',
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
      flowSelectedIds: [],
      flowPanX: 0,
      flowPanY: 0,
      flowRenameId: '',
      flowRenameText: '',
      flowRenameKind: '',
      flowDrawFrom: null,
      // 流程图画布的剪贴板：只存节点副本，粘贴时偏移并重新生成 id。
      flowClipboard: [],
      flowSearchQuery: '',
      flowSearchIndex: 0,
      flowSearchMatches: [],
      // AI 科研：项目列表与详情、页签、文献勾选与各页签的输入缓存；全部挂在 D 上，不建模块级单例。
      researchProjects: null,
      researchProject: null,
      researchTab: 'topic',
      researchBusy: false,
      researchError: '',
      researchQuery: '',
      researchLitResults: null,
      researchLitIds: [],
      researchSectionPrompt: {},
      researchFocusQuery: false,
      // 全能格式转换：批量队列里每一项 { name, from, to, status, error, outputs }。
      convertTarget: '',
      convertQueue: [],
      convertBusy: false,
      convertCatalog: null,
      // AI PDF：文档库、当前打开的文档、页选择与文本预览。
      pdfDocs: null,
      pdfId: 0,
      pdfPages: [],
      pdfText: null,
      pdfBusy: false,
      pdfMergeIds: [],
      pdfImporting: false,
      pdfSortMode: 'booklet',
      pdfNupCols: 2,
      pdfNupRows: 2,
      pdfPaper: 'A4',
      pdfScaleFactor: 1,
      pdfInfo: null,
      pdfExtra: null,
      pdfHits: null,
      pdfCompare: null,
      pdfLabels: null,
    }
    var codePollTimer: any = null
    var wsPollTimer: any = null
    var CODE_ENV_IDS = [
      'node', 'python', 'code-git', 'code-wechat-devtools', 'code-android-jdk',
      'code-android-sdk', 'code-android-emulator', 'code-flutter', 'chromium-render',
      // 熔炼功能依赖的环境：OCR、页面栅格化、图像导出（缺失时功能报可行动错误）。
      'ffmpeg', 'tesseract', 'pdf-canvas', 'image-raster',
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
      if (page === 'bid-suite' && !D.suiteTab) D.suiteTab = 'overview'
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
      // 进入文档 / 表格 / 演示页时刷新一次平台绑定摘要，编辑器据此决定是否引导绑定。
      if (page === 'word' || page === 'excel' || page === 'ppt') requestLinkStatus()
      if (page !== 'code') { stopCodePoll(); stopWorkspacePoll() }
      render()
      if (page === 'home') void loadMeta().then(function () { render() })
      if (page === 'bid-suite') {
        if (D.suiteTab === 'bid') void loadProjects()
        else if (D.suiteTab === 'review') { void loadTenderReviews(); void loadProjects() }
        else if (D.suiteTab === 'subscribe') void loadSubscriptions()
        else if (D.suiteTab === 'overview') { void loadTenderReviews(); void loadProjects(); void loadTender() }
        else void loadTender()
      }
      if (page === 'creation' && creationViews) void creationViews.load()
      if (page === 'research') void loadResearchProjects()
      if (page === 'memos') void loadMemos()
      if (page === 'presentations') void loadPresentations()
      if (page === 'tables') void loadTables()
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
      var retryable = ['bid-suite', 'tables', 'ppt', 'word', 'excel', 'code', 'diagrams', 'mindmap', 'flowchart', 'research', 'research-project'].indexOf(D.page) >= 0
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
        { title: t('daily.groupDocuments'), cards: [
          { tag: 'ART', title: t('daily.artifactsTitle'), desc: t('daily.artifactsDesc'), id: 'artifacts' },
          { tag: 'CREATE', title: t('daily.creationTitle'), desc: t('daily.creationDesc'), id: 'creation' },
          { tag: 'WORD', title: t('daily.wordTitle'), desc: t('daily.wordDesc'), id: 'word' },
          { tag: 'PPT', title: t('daily.pptTitle'), desc: t('daily.pptDesc'), id: 'ppt' },
          { tag: 'XLS', title: t('daily.excelTitle'), desc: t('daily.excelDesc'), id: 'excel' },
          { tag: 'PDF', title: t('daily.pdfTitle'), desc: t('daily.pdfDesc'), id: 'pdf' },
          { tag: 'TABLE', title: t('daily.tableTitle'), desc: t('daily.tableDesc'), id: 'tables' },
          { tag: 'CONV', title: t('daily.convertTitle'), desc: t('daily.convertDesc'), id: 'convert' },
        ] },
        { title: t('daily.groupEfficiency'), cards: [
          { tag: 'CODE', title: t('daily.codeTitle'), desc: t('daily.codeDesc'), id: 'code' },
        ] },
        { title: t('daily.groupDesign'), cards: [
          { tag: 'PROTO', title: t('daily.protoTitle'), desc: t('daily.protoDesc'), id: 'prototype' },
          { tag: 'MIND', title: t('daily.mindmapTitle'), desc: t('daily.mindmapDesc'), id: 'mindmap' },
          { tag: 'FLOW', title: t('daily.flowchartTitle'), desc: t('daily.flowchartDesc'), id: 'flowchart' },
        ] },
        { title: t('daily.groupCommunication'), cards: (function () {
          var cards: any[] = []
          if (openMail) cards.push({ tag: 'MAIL', title: t('daily.mailCardTitle'), desc: t('daily.mailCardDesc'), id: 'mail' })
          // 会议脚本未加载时这张卡片不出现，避免点开空白。
          if (meetingViews) cards.push({ tag: 'MEET', title: t('daily.meetingCardTitle'), desc: t('daily.meetingCardDesc'), id: 'meeting' })
          cards.push({ tag: 'MEMO', title: t('daily.memoTitle'), desc: t('daily.memoDesc'), id: 'memos' })
          cards.push({ tag: 'PRES', title: t('daily.presTitle'), desc: t('daily.presDesc'), id: 'presentations' })
          return cards
        })() },
        // 专业类（招投标 / 标书）放在最后：它是低频的重头业务，先给常用工具让位。
        { title: t('daily.groupProfessional'), cards: [
          { tag: 'BID', title: t('daily.bidSuiteTitle'), desc: t('daily.bidSuiteDesc'), id: 'bid-suite' },
          { tag: 'RSCH', title: t('daily.researchTitle'), desc: t('daily.researchDesc'), id: 'research' },
        ] },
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

    // 招投标四步：找项目 → 企业匹配 → 招标解析 → 做标书；工作台概览是入口，页签可自由跳转。
    var SUITE_STEPS = [['tender', 'daily.suiteFind'], ['match', 'daily.suiteMatch'], ['review', 'daily.suiteReview'], ['subscribe', 'daily.suiteSubscribe'], ['bid', 'daily.suiteBid']]

    function bidSuitePage () {
      var view = D.suiteTab === 'overview' || !D.suiteTab ? 'overview' : D.suiteTab
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.bidSuiteTitle')),
          h('p', null, t('daily.bidSuiteDesc'))),
        notice(),
        view === 'overview' ? bidOverview()
          : h('div', null,
            h('div', { class: 'toolbar' },
              h('button', { class: 'btn', onclick: function () { switchSuiteTab('overview') } }, t('daily.suiteBack')),
              h('span', { class: 'badge gray' }, t('daily.suiteLane' + (view === 'review' || view === 'bid' || view === 'subscribe' ? 'Bid' : 'Find'))),
              SUITE_STEPS.map(function (item) {
                return h('button', { class: 'btn small' + (view === item[0] ? ' primary' : ''), onclick: function () { switchSuiteTab(item[0]) } }, t(item[1]))
              })),
            view === 'bid' ? bidProjects()
              : view === 'review' ? tenderReviews()
                : view === 'subscribe' ? subscriptionsPage()
                  : tenderSearch(view === 'match')))
    }

    /** 工作台概览：两条业务路径按步骤递进，每步显示当前状态与下一步动作。 */
    function bidOverview () {
      var findRows = (D.result && D.result.rows && D.result.rows.length) || 0
      var matched = D.matchResult ? D.matchResult.rows.length : 0
      var reviews = D.reviews || []
      var reviewList = Array.isArray(reviews) ? reviews : []
      var analyzed = reviewList.filter(function (row) { return row.hasReview }).length
      var fatal = reviewList.reduce(function (sum, row) { return sum + (row.fatalCount || 0) }, 0)
      var projects = D.projects || []
      var projectList = Array.isArray(projects) ? projects : []
      var outlined = projectList.filter(function (row) { return row.outlineConfirmed }).length
      function step (no, title, desc, state, action, goTo) {
        return h('div', { class: 'panel', style: 'margin-top:10px' },
          h('div', { class: 'row-between' },
            h('div', null,
              h('h3', { style: 'margin:0' }, no + ' · ' + title),
              h('div', { class: 'muted' }, desc)),
            h('div', { class: 'row' },
              h('span', { class: 'badge ' + state.tone }, state.text),
              h('button', { class: 'btn small primary', onclick: goTo }, action))))
      }
      return h('div', null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.laneFindTitle')),
          h('div', { class: 'muted' }, t('daily.laneFindDesc')),
          step('1', t('daily.stepSearch'), t('daily.stepSearchDesc'),
            findRows ? { tone: 'green', text: t('daily.countRows', { count: findRows }) } : { tone: 'gray', text: t('daily.notStarted') },
            findRows ? t('daily.continue') : t('daily.start'), function () { switchSuiteTab('tender') }),
          step('2', t('daily.stepMatch'), t('daily.stepMatchDesc'),
            matched ? { tone: 'green', text: t('daily.countRows', { count: matched }) } : { tone: 'gray', text: t('daily.notStarted') },
            matched ? t('daily.continue') : t('daily.start'), function () { switchSuiteTab('match') }),
          step('3', t('daily.stepToBid'), t('daily.stepToBidDesc'),
            { tone: 'sky', text: t('daily.openLane') }, t('daily.goBid'), function () { switchSuiteTab('review') })),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.laneBidTitle')),
          h('div', { class: 'muted' }, t('daily.laneBidDesc')),
          step('1', t('daily.stepParse'), t('daily.stepParseDesc'),
            analyzed ? { tone: fatal ? 'orange' : 'green', text: t('daily.countAnalyzed', { count: analyzed, fatal: fatal }) } : { tone: 'gray', text: t('daily.notStarted') },
            analyzed ? t('daily.continue') : t('daily.start'), function () { switchSuiteTab('review') }),
          step('2', t('daily.stepOutline'), t('daily.stepOutlineDesc'),
            outlined ? { tone: 'green', text: t('daily.countOutline', { count: outlined }) } : { tone: 'gray', text: t('daily.notStarted') },
            outlined ? t('daily.continue') : t('daily.start'), function () { switchSuiteTab('bid') })))
    }

    function switchSuiteTab (tab) {
      if (D.suiteTab === tab) return
      D.suiteTab = tab
      D.error = ''
      render()
      if (tab === 'bid') void loadProjects()
      else if (tab === 'review') { void loadTenderReviews(); void loadProjects() }
      else if (tab === 'subscribe') void loadSubscriptions()
      else if (tab === 'overview') { void loadTenderReviews(); void loadProjects(); void loadTender() }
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
          onclick: async function () {
            if (!(await confirmDialog(t('daily.removeSourceConfirm', { name: source.name }), { confirmLabel: t('common.delete') }))) return
            api('tender/source/remove', { key: source.key }).then(reloadMeta).catch(reportError)
          },
        }, t('common.delete')) : null)
    }

    function tenderSearch (alwaysMatch?) {
      var showMatch = alwaysMatch || (D.result && D.result.rows && D.result.rows.length)
      return h('div', null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 1, title: t('daily.sourcesTitle') })),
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
          h('h3', null, t('daily.stepHeading', { no: 2, title: t('daily.searchTitle') })),
          h('div', { class: 'toolbar' },
            h('input', { type: 'search', id: 'tender-keyword', placeholder: t('daily.keyword'), 'aria-label': t('daily.keyword'), value: D.keyword, onchange: function (event) { D.keyword = event.target.value } }),
            h('input', { type: 'text', id: 'tender-region', placeholder: t('daily.region'), 'aria-label': t('daily.region'), value: D.region, onchange: function (event) { D.region = event.target.value } }),
            h('input', { type: 'number', id: 'tender-days', placeholder: t('daily.days'), 'aria-label': t('daily.days'), value: D.days, class: 'w-110', onchange: function (event) { D.days = event.target.value } }),
            h('button', { class: 'btn primary', disabled: D.searching, onclick: runSearch }, D.searching ? t('common.loading') : t('daily.search'))),
          h('div', { class: 'muted' }, t('daily.picked', { count: D.picked.length }))),
        D.result ? tenderResult() : null,
        showMatch ? matchPanel() : null)
    }

    /** 企业匹配：对已检索到的行按企业信息打分排序，纯规则、可解释。 */
    function matchPanel () {
      var profile = D.matchProfile
      function update (key) { return function (event) { profile[key] = event.target.value } }
      var rows = D.matchResult ? D.matchResult.rows : []
      var columns = [
        { title: t('daily.fitScore'), render: function (row) { return h('span', { class: 'badge ' + (row.fitScore >= 70 ? 'green' : row.fitScore >= 40 ? 'gray' : 'red') }, String(row.fitScore)) } },
        { title: t('daily.projectName'), render: function (row) { return row.sourceUrl ? h('a', { class: 'link', href: row.sourceUrl, target: '_blank', rel: 'noreferrer' }, row.projectName) : row.projectName } },
        { title: t('daily.colRegion'), key: 'region' },
        { title: t('daily.budget'), render: function (row) { return row.budget === null ? t('common.none') : row.budget + ' ' + t('daily.wan') } },
        { title: t('daily.matchReasons'), render: function (row) { return (row.reasons || []).join('；') || t('common.none') } },
        { title: t('daily.toVerify'), render: function (row) { return (row.toVerify || []).join('；') || t('common.none') } },
      ]
      return h('div', { class: 'panel', style: 'margin-top:14px' },
        h('h3', null, t('daily.stepHeading', { no: 3, title: t('daily.matchTitle') })),
        h('div', { class: 'muted' }, t('daily.matchHint')),
        h('div', { class: 'row' },
          field(t('daily.companyName'), 'match-name', h('input', { type: 'text', id: 'match-name', value: profile.name, onchange: update('name') })),
          field(t('daily.business'), 'match-business', h('input', { type: 'text', id: 'match-business', value: profile.business, onchange: update('business') })),
          field(t('daily.colRegion'), 'match-region', h('input', { type: 'text', id: 'match-region', value: profile.region, onchange: update('region') }))),
        h('div', { class: 'row' },
          field(t('daily.minBudget'), 'match-min', h('input', { type: 'number', id: 'match-min', value: profile.minBudget, class: 'w-140', onchange: update('minBudget') })),
          field(t('daily.maxBudget'), 'match-max', h('input', { type: 'number', id: 'match-max', value: profile.maxBudget, class: 'w-140', onchange: update('maxBudget') })),
          field(t('daily.qualifications'), 'match-qual', h('input', { type: 'text', id: 'match-qual', value: profile.qualifications, onchange: update('qualifications') })),
          h('button', { class: 'btn primary', disabled: D.matching, onclick: runMatch }, D.matching ? t('common.loading') : t('daily.runMatch'))),
        h('details', { style: 'margin-top:10px' },
          h('summary', { class: 'muted' }, t('daily.inferTitle')),
          h('div', { class: 'muted' }, t('daily.inferHint')),
          field(t('daily.inferRecords'), 'profile-records',
            h('textarea', { id: 'profile-records', rows: 3, placeholder: t('daily.inferRecordsHint'), onchange: function (event) { D.profileRecords = event.target.value } }, D.profileRecords),
            { full: true }),
          h('div', { class: 'row' },
            h('button', { class: 'btn small', onclick: runInferProfile }, t('daily.inferRun')),
            D.result && D.result.rows && D.result.rows.length
              ? h('button', { class: 'btn small', onclick: function () {
                D.profileRecords = D.result.rows.map(function (item) {
                  return [item.projectName, item.category, item.region, item.budget === null ? '' : item.budget].join('|')
                }).join('\n')
                render()
              } }, t('daily.inferFromRows'))
              : null),
          D.profileResult ? h('div', { style: 'margin-top:8px' },
            h('div', { class: 'muted' }, t('daily.inferProfile') + '：' + JSON.stringify(D.profileResult.profile)),
            D.profileResult.evidence.map(function (line) { return h('div', { class: 'muted' }, '· ' + line) }),
            D.profileResult.caveats.map(function (line) { return h('div', { class: 'muted' }, '⚠ ' + line) })) : null),
        h('details', { style: 'margin-top:10px' },
          h('summary', { class: 'muted' }, t('daily.awardTitle')),
          h('div', { class: 'row' },
            field(t('daily.companyName'), 'award-company', h('input', { type: 'text', id: 'award-company', value: D.awardCompany, onchange: function (event) { D.awardCompany = event.target.value } })),
            h('button', { class: 'btn small', onclick: runAwardOverview }, t('daily.awardRun'))),
          D.awardResult ? awardOverviewView(D.awardResult) : null),
        D.matchResult ? table(columns, rows, t('daily.noRows')) : null,
        D.matchResult ? h('div', { class: 'row', style: 'margin-top:10px' },
          h('button', { class: 'btn small primary', onclick: function () { switchSuiteTab('review') } }, t('daily.nextParse'))) : null)
    }

    /** 企业中标画像：汇总 + 分年份/地区/行业/金额段的分布条。 */
    function awardOverviewView(result) {
      function bar (title, pairs, key) {
        var max = pairs.reduce(function (top, item) { return Math.max(top, item[key]) }, 1)
        return h('div', { style: 'margin-top:8px' },
          h('div', { class: 'badge gray' }, title),
          pairs.slice(0, 8).map(function (item) {
            var value = item[key]
            return h('div', { class: 'row-between' },
              h('span', { class: 'muted' }, item.name || item.band),
              h('span', null,
                h('span', { style: 'display:inline-block;height:6px;border-radius:3px;background:var(--in-blue);width:' + Math.round(value / max * 120) + 'px;margin-right:6px' }),
                h('span', { class: 'muted' }, String(value))))
          }))
      }
      return h('div', { style: 'margin-top:8px' },
        h('div', { class: 'muted' }, t('daily.awardSummary', { company: result.company, total: result.total, amount: result.totalAmount })),
        bar(t('daily.awardByYear'), Object.keys(result.byYear).sort().map(function (year) { return { name: year, count: result.byYear[year] } }), 'count'),
        bar(t('daily.awardByRegion'), result.byRegion, 'count'),
        bar(t('daily.awardByCategory'), result.byCategory, 'count'),
        bar(t('daily.awardByAmount'), result.byAmount, 'count'))
    }

    function runInferProfile () {
      var records = String(D.profileRecords || '').split(/\n+/).map(function (line) {
        var parts = line.split(/[|｜,，\t]/).map(function (item) { return item.trim() })
        return { projectName: parts[0] || '', category: parts[1] || '', region: parts[2] || '', amount: Number(parts[3]) || 0 }
      }).filter(function (record) { return record.projectName })
      api('tender/profile/infer', { name: D.matchProfile.name, records: records }).then(function (result) {
        D.profileResult = result
        var profile = result.profile || {}
        if (profile.business) D.matchProfile.business = profile.business
        if (profile.region) D.matchProfile.region = profile.region
        if (profile.minBudget) D.matchProfile.minBudget = profile.minBudget
        if (profile.maxBudget) D.matchProfile.maxBudget = profile.maxBudget
        toast(t('daily.inferApplied'), 'ok')
        render()
      }).catch(reportError)
    }

    function runAwardOverview () {
      api('tender/company/overview', { company: D.awardCompany, rows: (D.result && D.result.rows) || [] }).then(function (result) {
        D.awardResult = result
        render()
      }).catch(reportError)
    }

    function runMatch () {
      D.matching = true
      render()
      var profile = D.matchProfile
      api('tender/match', {
        rows: (D.result && D.result.rows) || [],
        name: profile.name,
        business: profile.business,
        region: profile.region,
        qualifications: profile.qualifications,
        minBudget: Number(profile.minBudget) || 0,
        maxBudget: Number(profile.maxBudget) || 0,
      }).then(function (result) {
        D.matchResult = result
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.matching = false
        render()
      })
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

    /** 从检索行建招标解析项目：有来源链接就抓取正文导入，否则退回收拢行内已知字段。 */
    function reviewFromRow (row) {
      if (row.sourceUrl) {
        api('tender/review/import', { title: row.projectName || '', url: row.sourceUrl }).then(function (project) {
          toast(t('msg.saved'), 'ok')
          openTenderReview(project.id)
        }).catch(function (error) {
          // 抓取失败不阻断：提示原因后仍允许用行内字段手工建项目。
          toast(t('common.labelValue', { label: t('common.error'), value: error && error.message ? error.message : String(error) }), 'error')
        })
        return
      }
      createReviewFromFields(row)
    }

    function createReviewFromFields (row) {
      var lines = [
        '项目名称：' + (row.projectName || ''),
        row.purchaser ? '采购人：' + row.purchaser : '',
        row.agency ? '代理机构：' + row.agency : '',
        row.region ? '地区：' + row.region : '',
        row.budget === null || row.budget === undefined ? '' : '预算：' + row.budget + ' 万元',
        row.announceAt ? '发布时间：' + row.announceAt : '',
        row.deadline ? '截止时间：' + row.deadline : '',
        row.sourceUrl ? '来源：' + row.sourceUrl : '',
        '',
        '摘要：',
        row.summary || '',
      ].filter(function (line) { return line !== '' })
      api('tender/review/create', { title: row.projectName || t('daily.newTenderReview'), tenderText: lines.join('\n') }).then(function (project) {
        toast(t('msg.saved'), 'ok')
        openTenderReview(project.id)
      }).catch(reportError)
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
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'row' },
            row.sourceUrl ? h('a', { class: 'btn small', href: row.sourceUrl, target: '_blank', rel: 'noreferrer' }, t('daily.verifySource')) : null,
            h('button', { class: 'btn small', onclick: function () { reviewFromRow(row) } }, t('daily.parseRow')))
        } },
      ]
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.resultTitle', { count: rows.length })),
        stats.map(function (stat) {
          return h('div', { class: 'muted' }, t('common.labelValue', { label: stat.name, value: t('daily.statLine', { pages: stat.pages, rows: stat.rows }) + (stat.error ? ' · ' + stat.error : '') }))
        }),
        warnings.length ? h('div', { class: 'notice warn' }, warnings.slice(0, 4).join(t('common.listSep'))) : null,
        table(columns, rows, t('daily.noRows')),
        rows.length ? h('div', { class: 'row', style: 'margin-top:10px' },
          h('button', { class: 'btn small primary', onclick: function () { D.suiteTab = 'match'; render() } }, t('daily.nextMatch')),
          h('button', { class: 'btn small', onclick: function () { switchSuiteTab('review') } }, t('daily.nextParse'))) : null,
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
        { title: t('daily.bidReviewTitle'), render: function (row) {
          if (!row.reviewScore && row.reviewScore !== 0) return h('span', { class: 'badge gray' }, t('daily.noReview'))
          return h('span', { class: 'badge ' + (row.reviewScore >= 80 ? 'green' : row.reviewScore >= 60 ? 'gray' : 'red') }, t('daily.score', { score: row.reviewScore }))
        } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row) {
          return h('button', { class: 'btn small danger', onclick: async function () {
            if (!(await confirmDialog(t('daily.deleteConfirm'), { confirmLabel: t('common.delete') }))) return
            api('bid/project/remove', { id: row.id }).then(function () { return loadProjects() }).catch(reportError)
          } }, t('common.delete'))
        } },
      ]
      return h('div', null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 1, title: t('daily.newProject') })),
          D.bidPrefill ? h('div', { class: 'notice' }, t('daily.prefillHint', { title: D.bidPrefill.title }) + (D.bidPrefill.requirements ? ' ' + t('daily.prefillRequirements') : '')) : null,
          field(t('daily.projectTitle'), 'bid-new-title', h('input', { type: 'text', id: 'bid-new-title', value: D.bidPrefill ? D.bidPrefill.title : '' })),
          field(t('daily.tenderText'), 'bid-new-text',
            h('textarea', { id: 'bid-new-text', rows: 6, placeholder: t('daily.tenderTextHint') }, D.bidPrefill ? D.bidPrefill.tenderText : '')),
          h('div', { class: 'row' },
            field(t('daily.targetMin'), 'bid-new-min', h('input', { type: 'number', id: 'bid-new-min', class: 'w-140' })),
            field(t('daily.targetMax'), 'bid-new-max', h('input', { type: 'number', id: 'bid-new-max', class: 'w-140' })),
            h('button', { class: 'btn primary', onclick: createProject }, t('daily.createProject')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 2, title: t('daily.myProjects') })),
          table(columns, rows, t('daily.noProjects'))))
    }

    function createProject () {
      var body = {
        title: (document.getElementById('bid-new-title') as any).value,
        tenderText: (document.getElementById('bid-new-text') as any).value,
        targetMin: Number((document.getElementById('bid-new-min') as any).value) || 0,
        targetMax: Number((document.getElementById('bid-new-max') as any).value) || 0,
        requirements: D.bidPrefill ? D.bidPrefill.requirements || '' : '',
      }
      api('bid/project/create', body).then(function (project) {
        D.bidPrefill = null
        toast(t('msg.saved'), 'ok')
        openProject(project.id)
      }).catch(reportError)
    }

    /** 把招标解析的成果带进新建标书表单：预填可编辑字段与已解析的招标要点，不直接创建项目。 */
    function prefillBidFromReview () {
      var project = D.reviewProject
      if (!project) return
      var review = project.review
      var requirements = review
        ? [
          review.scoring ? '评分办法：' + review.scoring : '',
          review.requirements && review.requirements.length
            ? '要求清单：\n' + review.requirements.map(function (item) { return '[' + item.level + '][' + item.category + '] ' + item.text }).join('\n')
            : '',
        ].filter(Boolean).join('\n\n')
        : ''
      D.bidPrefill = { title: project.title, tenderText: project.tenderText || '', requirements: requirements }
      switchSuiteTab('bid')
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
          h('h3', null, t('daily.stepHeading', { no: 1, title: t('daily.step1') })),
          h('div', { class: 'row' },
            field(t('daily.targetMin'), 'bid-outline-min', h('input', { type: 'number', id: 'bid-outline-min', value: project.targetMin || '', class: 'w-140' })),
            field(t('daily.targetMax'), 'bid-outline-max', h('input', { type: 'number', id: 'bid-outline-max', value: project.targetMax || '', class: 'w-140' })),
            h('button', { class: 'btn primary', disabled: D.busy, onclick: function () { runOutline(false) } }, t('daily.readOutline')),
            h('button', { class: 'btn', disabled: D.busy, onclick: function () { runOutline(true) } }, t('daily.genOutline')))),
        project.requirements ? h('div', { class: 'panel' }, h('h3', null, t('daily.requirements')), h('div', { class: 'excerpt' }, project.requirements)) : null,
        project.sections.length ? outlinePanel(project) : null,
        project.sections.length ? bidReviewPanel(project) : null)
    }

    /** 标书质量审查：对已生成章节做合规 / 查重 / 核对，展示得分与问题，并可导出报告。 */
    function bidReviewPanel (project) {
      var review = project.review
      var columns = [
        { title: t('daily.severity'), render: function (row) { return h('span', { class: 'badge ' + (row.severity === '致命' ? 'red' : row.severity === '严重' ? 'gray' : 'green') }, row.severity) } },
        { title: t('daily.findingKind'), key: 'kind' },
        { title: t('daily.findingLocation'), key: 'location' },
        { title: t('daily.findingDetail'), key: 'detail' },
        { title: t('daily.findingSuggestion'), key: 'suggestion' },
      ]
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.stepHeading', { no: 3, title: t('daily.bidReviewTitle') })),
        h('div', { class: 'muted' }, t('daily.bidReviewHint')),
        h('div', { class: 'row', style: 'margin-top:8px' },
          h('button', { class: 'btn primary', disabled: D.busy, onclick: runBidReview }, D.busy ? t('common.loading') : (review ? t('daily.reanalyze') : t('daily.runBidReview'))),
          review ? h('button', { class: 'btn', onclick: function () { window.location.href = '/api/intelligent-work/daily/download?what=bid-review&id=' + project.id + '&format=markdown' } }, t('daily.exportMd')) : null,
          review ? h('button', { class: 'btn', onclick: function () { window.location.href = '/api/intelligent-work/daily/download?what=bid-review&id=' + project.id + '&format=word' } }, t('daily.exportWord')) : null,
          review ? h('span', { class: 'pill' }, t('daily.score', { score: review.score })) : null),
        review && review.dimensions && review.dimensions.length
          ? h('div', { style: 'margin-top:8px' }, review.dimensions.map(function (item) {
            return h('div', { class: 'muted' }, item.name + '：' + item.score + (item.note ? ' · ' + item.note : ''))
          }))
          : null,
        review ? table(columns, review.issues || [], t('daily.noFindings')) : null,
        review && review.conclusion ? h('div', { class: 'excerpt', style: 'margin-top:8px' }, review.conclusion) : null)
    }

    function runBidReview () {
      D.busy = true
      render()
      api('bid/review', { id: D.project.id }).then(function (project) {
        D.project = project
        toast(t('daily.reviewReady'), 'ok')
      }).catch(function (error) {
        toast(t('common.labelValue', { label: t('common.error'), value: error && error.message ? error.message : String(error) }), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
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
        h('h3', null, t('daily.stepHeading', { no: 2, title: t('daily.step2') })),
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

    /* ------------------------------------------------ 招标解析审查 */

    function loadTenderReviews () {
      return apiGet('daily/tender/reviews').then(function (rows) {
        D.reviews = rows || []
      }).catch(function (error) {
        D.reviews = []
        D.error = error && error.message ? error.message : String(error)
      }).then(function () { render() })
    }

    function openTenderReview (id) {
      D.page = 'tender-review'
      D.reviewProject = null
      D.reviewDiff = null
      D.error = ''
      render()
      apiGet('daily/tender/review', { id: id }).then(function (project) {
        D.reviewProject = project
        render()
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    function tenderReviews () {
      var rows = D.reviews || []
      var columns = [
        { title: t('daily.projectTitle'), render: function (row) { return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openTenderReview(row.id) } }, row.title) } },
        { title: t('daily.hasReview'), render: function (row) { return row.hasReview ? t('daily.yes') : t('daily.no') } },
        { title: t('daily.requirementsTitle'), key: 'requirementCount' },
        { title: t('daily.findingCount'), render: function (row) { return String(row.findingCount || 0) + (row.fatalCount ? '（' + t('daily.fatalCount', { count: row.fatalCount }) + '）' : '') } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row) {
          return h('button', { class: 'btn small danger', onclick: async function () {
            if (!(await confirmDialog(t('daily.deleteConfirm'), { confirmLabel: t('common.delete') }))) return
            api('tender/review/remove', { id: row.id }).then(function () { return loadTenderReviews() }).catch(reportError)
          } }, t('common.delete'))
        } },
      ]
      return h('div', null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 1, title: t('daily.newTenderReview') })),
          h('div', { class: 'muted' }, t('daily.analyzeHint')),
          field(t('daily.projectTitle'), 'trev-new-title', h('input', { type: 'text', id: 'trev-new-title' })),
          field(t('daily.tenderText'), 'trev-new-text',
            h('textarea', { id: 'trev-new-text', rows: 6, placeholder: t('daily.tenderTextHint') })),
          h('div', { class: 'row' },
            h('button', { class: 'btn primary', onclick: createTenderReview }, t('daily.createTenderReview')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 2, title: t('daily.myTenderReviews') })),
          table(columns, rows, t('daily.noTenderReviews')),
          rows.length ? h('div', { class: 'row', style: 'margin-top:10px' },
            h('button', { class: 'btn small', onclick: function () { switchSuiteTab('bid') } }, t('daily.nextBid'))) : null))
    }

    function createTenderReview () {
      api('tender/review/create', {
        title: (document.getElementById('trev-new-title') as any).value,
        tenderText: (document.getElementById('trev-new-text') as any).value,
      }).then(function (project) {
        toast(t('msg.saved'), 'ok')
        openTenderReview(project.id)
      }).catch(reportError)
    }

    function tenderReviewPage () {
      if (!D.reviewProject) return h('div', { class: 'page' }, notice(), h('div', { class: 'panel' }, t('common.loading')))
      var project = D.reviewProject
      var review = project.review
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, project.title),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, review ? t('daily.hasReview') : t('daily.noReview')),
            project.previousReview ? h('span', { class: 'pill' }, t('daily.hasPrevious')) : null,
            project.model ? h('span', { class: 'pill' }, project.model) : null)),
        notice(),
        h('div', { class: 'panel' },
          h('div', { class: 'row' },
            h('button', { class: 'btn primary', disabled: D.reviewBusy, onclick: runTenderAnalyze }, D.reviewBusy ? t('common.loading') : (review ? t('daily.reanalyze') : t('daily.analyzeTender'))),
            review && project.previousReview ? h('button', { class: 'btn', onclick: function () { loadReviewDiff(project.id) } }, t('daily.diffTitle')) : null,
            review ? h('button', { class: 'btn', onclick: function () { window.location.href = '/api/intelligent-work/daily/download?what=tender-review&id=' + project.id + '&format=markdown' } }, t('daily.exportMd')) : null,
            review ? h('button', { class: 'btn', onclick: function () { window.location.href = '/api/intelligent-work/daily/download?what=tender-review&id=' + project.id + '&format=word' } }, t('daily.exportWord')) : null)),
        D.reviewDiff ? reviewDiffView(D.reviewDiff) : null,
        review ? tenderReviewResult(review) : h('div', { class: 'panel' }, h('div', { class: 'muted' }, t('daily.analyzeHint'))))
    }

    function loadReviewDiff (id) {
      apiGet('daily/tender/review/diff', { id: id }).then(function (diff) {
        D.reviewDiff = diff
        render()
      }).catch(reportError)
    }

    /** 解析前后对比：只显示有变化的项，没有变化就明确说没有。 */
    function reviewDiffView (diff) {
      function list (title, delta) {
        if (!delta.added.length && !delta.removed.length) return null
        return h('div', { style: 'margin-top:8px' },
          h('div', { class: 'badge gray' }, title),
          delta.added.map(function (item) { return h('div', { class: 'muted' }, '+ ' + item) }),
          delta.removed.map(function (item) { return h('div', { class: 'muted' }, '− ' + item) }))
      }
      var blocks = [
        list(t('daily.diffRequirements'), diff.requirements),
        list(t('daily.diffFindings'), diff.findings),
        diff.scoringChanged ? h('div', { class: 'muted', style: 'margin-top:8px' }, '± ' + t('daily.scoringTitle')) : null,
        diff.timelineChanged ? h('div', { class: 'muted', style: 'margin-top:8px' }, '± ' + t('daily.timelineTitle')) : null,
      ].filter(Boolean)
      return h('div', { class: 'panel' },
        h('div', { class: 'row-between' },
          h('h3', { style: 'margin:0' }, t('daily.diffTitle')),
          h('button', { class: 'btn small ghost', onclick: function () { D.reviewDiff = null; render() } }, t('common.close'))),
        blocks.length ? blocks : h('div', { class: 'muted' }, t('daily.diffNone')))
    }

    function runTenderAnalyze () {
      D.reviewBusy = true
      render()
      api('tender/review/analyze', { id: D.reviewProject.id }).then(function (project) {
        D.reviewProject = project
        toast(t('daily.reviewReady'), 'ok')
      }).catch(function (error) {
        toast(t('common.labelValue', { label: t('common.error'), value: error && error.message ? error.message : String(error) }), 'error')
      }).finally(function () {
        D.reviewBusy = false
        render()
      })
    }

    function tenderReviewResult (review) {
      var basics = Object.keys(review.basics || {}).map(function (key) {
        return h('div', { class: 'muted' }, key + '：' + review.basics[key])
      })
      var groups = {}
      ;(review.requirements || []).forEach(function (item) {
        (groups[item.category] = groups[item.category] || []).push(item)
      })
      var columns = [
        { title: t('daily.severity'), render: function (row) { return h('span', { class: 'badge ' + (row.severity === '致命' ? 'red' : row.severity === '严重' ? 'gray' : 'green') }, row.severity) } },
        { title: t('daily.findingKind'), key: 'kind' },
        { title: t('daily.findingLocation'), key: 'location' },
        { title: t('daily.findingDetail'), key: 'detail' },
        { title: t('daily.findingSuggestion'), key: 'suggestion' },
      ]
      return h('div', null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 1, title: t('daily.basicInfo') })),
          basics.length ? basics : h('div', { class: 'muted' }, t('common.none'))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 2, title: t('daily.scoringTitle') })),
          h('div', { class: 'excerpt' }, review.scoring || t('common.none')),
          h('h3', { style: 'margin-top:12px' }, t('daily.timelineTitle')),
          h('div', { class: 'excerpt' }, review.timeline || t('common.none'))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 3, title: t('daily.requirementsTitle') })),
          Object.keys(groups).length
            ? Object.keys(groups).map(function (category) {
              return h('div', { style: 'margin-top:8px' },
                h('div', { class: 'badge gray' }, category),
                groups[category].map(function (item) { return h('div', { class: 'muted' }, '[' + item.level + '] ' + item.text) }))
            })
            : h('div', { class: 'muted' }, t('common.none'))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 4, title: t('daily.findingsTitle') })),
          table(columns, review.findings || [], t('daily.noFindings'))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 5, title: t('daily.conclusionTitle') })),
          h('div', { class: 'excerpt' }, review.conclusion || t('common.none')),
          h('div', { class: 'row', style: 'margin-top:10px' },
            h('button', { class: 'btn small primary', onclick: prefillBidFromReview }, t('daily.nextBid')))))
    }

    /* ------------------------------------------------ 标讯订阅与日报 */

    function loadSubscriptions () {
      return apiGet('daily/tender/subscriptions').then(function (rows) {
        D.subscriptions = rows || []
      }).catch(function (error) {
        D.subscriptions = []
        D.error = error && error.message ? error.message : String(error)
      }).then(function () { render() })
    }

    function subscriptionsPage () {
      var rows = Array.isArray(D.subscriptions) ? D.subscriptions : []
      var columns = [
        { title: t('daily.subName'), key: 'name' },
        { title: t('daily.keyword'), key: 'keyword' },
        { title: t('daily.colRegion'), key: 'region' },
        { title: t('daily.subLastRun'), render: function (row) { return (row.lastRunAt ? formatTime(row.lastRunAt) : t('common.none')) + ' · ' + (row.lastCount || 0) } },
        { title: t('daily.subCron'), render: function (row) { return (row.cron || t('common.none')) + (row.jobId ? ' · ' + t('daily.subAttached') : '') } },
        { title: t('daily.subEnabled'), render: function (row) {
          return h('input', { type: 'checkbox', checked: row.enabled, 'aria-label': t('daily.subEnabled'), onchange: function (event) { toggleSubscription(row, event.target.checked) } })
        } },
        { title: t('common.actions'), render: function (row) {
          return h('div', { class: 'row' },
            h('button', { class: 'btn small primary', disabled: D.briefingBusy, onclick: function () { runSubscription(row.id) } }, t('daily.subRun')),
            row.cron ? h('button', { class: 'btn small', onclick: function () { scheduleSubscription(row.id) } }, t('daily.subSchedule')) : null,
            h('button', { class: 'btn small danger', onclick: async function () {
              if (!(await confirmDialog(t('daily.deleteConfirm'), { confirmLabel: t('common.delete') }))) return
              api('tender/subscription/remove', { id: row.id }).then(function () { return loadSubscriptions() }).catch(reportError)
            } }, t('common.delete')))
        } },
      ]
      return h('div', null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 1, title: t('daily.subNew') })),
          h('div', { class: 'muted' }, t('daily.subHint')),
          h('div', { class: 'row' },
            field(t('daily.subName'), 'sub-name', h('input', { type: 'text', id: 'sub-name', value: D.keyword || '' })),
            field(t('daily.keyword'), 'sub-keyword', h('input', { type: 'search', id: 'sub-keyword', value: D.keyword || '' })),
            field(t('daily.colRegion'), 'sub-region', h('input', { type: 'text', id: 'sub-region', value: D.region || '' }))),
          h('div', { class: 'row' },
            field(t('daily.days'), 'sub-days', h('input', { type: 'number', id: 'sub-days', value: D.days || '', class: 'w-110' })),
            field(t('daily.minBudget'), 'sub-min', h('input', { type: 'number', id: 'sub-min', class: 'w-140' })),
            field(t('daily.subCron'), 'sub-cron', h('input', { type: 'text', id: 'sub-cron', placeholder: '0 9 * * *' })),
            h('button', { class: 'btn primary', onclick: saveSubscription }, t('daily.subSave')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.stepHeading', { no: 2, title: t('daily.subMine') })),
          table(columns, rows, t('daily.subEmpty')),
          D.briefing ? h('div', { class: 'panel', style: 'margin-top:12px' },
            h('div', { class: 'row-between' },
              h('h3', { style: 'margin:0' }, t('daily.subBriefing')),
              h('button', { class: 'btn small', onclick: function () { copyText(D.briefing.briefing) } }, t('daily.copyBriefing'))),
            h('div', { class: 'excerpt', style: 'max-height:320px;margin-top:8px' }, D.briefing.briefing)) : null))
    }

    function saveSubscription () {
      api('tender/subscription/save', {
        name: (document.getElementById('sub-name') as any).value,
        keyword: (document.getElementById('sub-keyword') as any).value,
        region: (document.getElementById('sub-region') as any).value,
        days: Number((document.getElementById('sub-days') as any).value) || 0,
        minBudget: Number((document.getElementById('sub-min') as any).value) || 0,
        cron: (document.getElementById('sub-cron') as any).value,
        sources: D.picked,
      }).then(function () { toast(t('msg.saved'), 'ok'); return loadSubscriptions() }).catch(reportError)
    }

    function runSubscription (id) {
      D.briefingBusy = true
      render()
      api('tender/subscription/run', { id: id }).then(function (result) {
        D.briefing = result
        toast(t('daily.subBriefingReady', { count: (result.rows || []).length }), 'ok')
        return loadSubscriptions()
      }).catch(reportError).finally(function () {
        D.briefingBusy = false
        render()
      })
    }

    function scheduleSubscription (id) {
      api('tender/subscription/schedule', { id: id }).then(function (result) {
        toast(t('daily.subScheduled', { id: result.jobId }), 'ok')
        return loadSubscriptions()
      }).catch(reportError)
    }

    function toggleSubscription (row, enabled) {
      api('tender/subscription/save', { id: row.id, keyword: row.keyword, name: row.name, region: row.region, days: row.days, minBudget: row.minBudget, cron: row.cron, sources: row.sources, enabled: enabled })
        .then(function () { return loadSubscriptions() })
        .catch(reportError)
    }

    /** 复制文本到剪贴板：优先 clipboard API，旧环境退回临时 textarea。 */
    function copyText (value) {
      var text = String(value || '')
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { toast(t('common.copied'), 'ok') }).catch(function () { fallback() })
      } else fallback()
      function fallback () {
        var area = document.createElement('textarea')
        area.value = text
        document.body.appendChild(area)
        area.select()
        try { document.execCommand('copy'); toast(t('common.copied'), 'ok') } catch { toast(t('common.error'), 'error') }
        document.body.removeChild(area)
      }
    }

    /* ------------------------------------------------ AI 科研 */

    // 详情页签：[键, 文案键]；顺序与界面一致。
    var RESEARCH_TABS = [
      ['topic', 'daily.researchTabTopic'],
      ['literature', 'daily.researchTabLiterature'],
      ['experiment', 'daily.researchTabExperiment'],
      ['paper', 'daily.researchTabPaper'],
      ['review', 'daily.researchTabReview'],
      ['archive', 'daily.researchTabArchive'],
    ]

    function researchError (error) {
      D.researchError = error && error.message ? error.message : String(error)
    }

    /** 长任务包装：按钮禁用 + 提示条；完成后统一重绘，失败把错误留在页面上。 */
    function researchRun (promise) {
      D.researchBusy = true
      D.researchError = ''
      renderKeepScroll()
      return promise.then(function (result) {
        toast(t('msg.saved'), 'ok')
        return result
      }).catch(function (error) {
        researchError(error)
        toast(t('common.error') + ': ' + (error && error.message ? error.message : String(error)), 'error')
      }).finally(function () {
        D.researchBusy = false
        renderKeepScroll()
      })
    }

    function loadResearchProjects () {
      return apiGet('research/projects').then(function (rows) {
        D.researchProjects = rows || []
      }).catch(function (error) {
        D.researchProjects = []
        D.error = error && error.message ? error.message : String(error)
      }).then(function () { render() })
    }

    function openResearchProject (id) {
      D.page = 'research-project'
      D.researchProject = null
      D.researchTab = 'topic'
      D.error = ''
      D.researchError = ''
      D.researchLitResults = null
      D.researchLitIds = []
      D.researchSectionPrompt = {}
      render()
      loadResearchProject(id)
    }

    function loadResearchProject (id?) {
      var target = id || (D.researchProject && D.researchProject.id)
      if (!target) return Promise.resolve()
      return apiGet('research/project', { id: target }).then(function (project) {
        D.researchProject = project
        render()
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    function researchInputValue (id) {
      var node = document.getElementById(id) as any
      return node ? node.value : ''
    }

    function researchProjectsPage () {
      var rows = D.researchProjects || []
      var columns = [
        { title: t('daily.researchProjectTitle'), render: function (row) { return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openResearchProject(row.id) } }, row.title) } },
        { title: t('daily.researchField'), render: function (row) { return row.field || t('common.none') } },
        { title: t('daily.researchKind'), render: function (row) { return row.kind || t('common.none') } },
        { title: t('daily.progress'), render: function (row) { return (row.doneCount || 0) + ' / ' + (row.sectionCount || 0) } },
        { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row) {
          return h('button', { class: 'btn small', onclick: function () { openResearchProject(row.id) } }, t('home.open'))
        } },
      ]
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.researchTitle')),
          h('p', null, t('daily.researchDesc'))),
        notice(),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.researchNew')),
          h('div', { class: 'form-grid' },
            field(t('daily.researchProjectTitle'), 'research-new-title', h('input', { type: 'text', id: 'research-new-title' }), { required: true }),
            field(t('daily.researchField'), 'research-new-field', h('input', { type: 'text', id: 'research-new-field', placeholder: t('daily.researchFieldHint') })),
            field(t('daily.researchKind'), 'research-new-kind', h('select', { id: 'research-new-kind' },
              h('option', { value: 'paper' }, t('daily.researchKindPaper')),
              h('option', { value: 'review' }, t('daily.researchKindReview')),
              h('option', { value: 'patent' }, t('daily.researchKindPatent')),
              h('option', { value: 'report' }, t('daily.researchKindReport')))),
            field(t('daily.researchGoal'), 'research-new-goal', h('textarea', { id: 'research-new-goal', rows: 3, placeholder: t('daily.researchGoalHint') }), { full: true }),
            field(t('daily.researchSeed'), 'research-new-seed', h('textarea', { id: 'research-new-seed', rows: 3, placeholder: t('daily.researchSeedHint') }), { full: true })),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn primary', disabled: D.researchBusy, onclick: createResearchProject }, D.researchBusy ? t('common.loading') : t('daily.researchCreate')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.researchMyProjects')),
          table(columns, rows, t('daily.researchNoProjects'))))
    }

    function createResearchProject () {
      var title = researchInputValue('research-new-title')
      if (!String(title).trim()) {
        D.error = t('daily.researchTitleRequired')
        renderKeepScroll()
        return
      }
      var body = {
        title: title,
        field: researchInputValue('research-new-field'),
        kind: researchInputValue('research-new-kind'),
        goal: researchInputValue('research-new-goal'),
        seed: researchInputValue('research-new-seed'),
      }
      researchRun(api('research/project/create', body)).then(function (project) {
        if (project && project.id) openResearchProject(project.id)
      })
    }

    /** 项目基本信息（课题页签）：可改标题、领域、研究目标与种子材料。 */
    function researchTopicTab (project) {
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.researchTabTopic')),
        h('div', { class: 'form-grid' },
          field(t('daily.researchProjectTitle'), 'research-edit-title', h('input', { type: 'text', id: 'research-edit-title', value: project.title || '' }), { required: true }),
          field(t('daily.researchField'), 'research-edit-field', h('input', { type: 'text', id: 'research-edit-field', value: project.field || '' })),
          field(t('daily.researchGoal'), 'research-edit-goal', h('textarea', { id: 'research-edit-goal', rows: 4 }, project.goal || ''), { full: true }),
          field(t('daily.researchSeed'), 'research-edit-seed', h('textarea', { id: 'research-edit-seed', rows: 4 }, project.seed || ''), { full: true })),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn primary', disabled: D.researchBusy, onclick: function () { saveResearchProject(project.id) } }, t('common.save')),
          h('button', { class: 'btn danger', disabled: D.researchBusy, onclick: async function () {
            if (!(await confirmDialog(t('daily.researchDeleteConfirm'), { confirmLabel: t('common.delete') }))) return
            researchRun(api('research/project/remove', { id: project.id })).then(function () { go('research') })
          } }, t('common.delete'))))
    }

    function saveResearchProject (id) {
      researchRun(api('research/project/update', {
        id: id,
        title: researchInputValue('research-edit-title'),
        field: researchInputValue('research-edit-field'),
        goal: researchInputValue('research-edit-goal'),
        seed: researchInputValue('research-edit-seed'),
      })).then(function (project) {
        D.researchProject = project || D.researchProject
        renderKeepScroll()
      })
    }

    /** 文献页签：关键词检索（接口未收录时退回本地筛选）+ 结果表（勾选、标题链接、来源、摘要）。 */
    function researchLiteratureTab (project) {
      var all = project.literature || []
      var keyword = String(D.researchQuery || '').trim().toLowerCase()
      var rows = keyword && !D.researchLitResults
        ? all.filter(function (item) {
          return String(item.title || '').toLowerCase().indexOf(keyword) >= 0
            || String(item.source || '').toLowerCase().indexOf(keyword) >= 0
            || String(item.abstract || '').toLowerCase().indexOf(keyword) >= 0
        })
        : (D.researchLitResults || all)
      var columns = [
        { title: '', render: function (row) {
          var picked = D.researchLitIds.indexOf(row.id) >= 0
          return h('input', {
            type: 'checkbox',
            checked: picked,
            'aria-label': t('daily.researchPick'),
            onchange: function (event) {
              var id = row.id
              if (event.target.checked) { if (D.researchLitIds.indexOf(id) < 0) D.researchLitIds.push(id) }
              else D.researchLitIds = D.researchLitIds.filter(function (item) { return item !== id })
            },
          })
        } },
        { title: t('daily.researchLitTitle'), render: function (row) {
          return row.url
            ? h('a', { class: 'link', href: row.url, target: '_blank', rel: 'noreferrer' }, row.title)
            : row.title
        } },
        { title: t('daily.source'), render: function (row) { return row.source || t('common.none') } },
        { title: t('daily.researchLitAbstract'), render: function (row) {
          var text = row.abstract || ''
          return h('span', { class: 'muted', title: text }, text.length > 160 ? text.slice(0, 160) + '…' : text)
        } },
      ]
      return h('div', null,
        h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            h('input', {
              type: 'search',
              id: 'research-lit-query',
              placeholder: t('daily.researchLitSearch'),
              'aria-label': t('daily.researchLitSearch'),
              value: D.researchQuery || '',
              onchange: function (event) { D.researchQuery = event.target.value },
              onkeydown: function (event) { if (event.key === 'Enter') searchResearchLiterature(project.id) },
            }),
            h('button', { class: 'btn', disabled: D.researchBusy, onclick: function () { searchResearchLiterature(project.id) } }, t('common.search')),
            h('button', {
              class: 'btn primary',
              disabled: D.researchBusy || !D.researchLitIds.length,
              onclick: function () { pickResearchLiterature(project.id) },
            }, t('daily.researchPickInto', { count: D.researchLitIds.length }))),
          table(columns, rows, t('daily.researchLitEmpty')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.researchLitAdded')),
          (project.pickedLiterature || []).length
            ? h('ul', null, (project.pickedLiterature || []).map(function (item) { return h('li', null, item.title || item.id) }))
            : h('div', { class: 'muted' }, t('daily.researchLitNone')))
    }

    /** 检索：优先调接口；接口未就绪时保留本地筛选结果并把错误写进页面。 */
    function searchResearchLiterature (id) {
      D.researchLitResults = null
      D.researchBusy = true
      D.researchError = ''
      renderKeepScroll()
      apiGet('research/literature', { id: id, query: D.researchQuery || '' }).then(function (result) {
        D.researchLitResults = (result && result.items) || result || []
      }).catch(function (error) {
        researchError(error)
      }).finally(function () {
        D.researchBusy = false
        renderKeepScroll()
      })
    }

    function pickResearchLiterature (id) {
      if (!D.researchLitIds.length) return
      researchRun(api('research/literature/pick', { id: id, ids: D.researchLitIds })).then(function (project) {
        if (project && project.id) { D.researchProject = project; D.researchLitIds = [] }
        renderKeepScroll()
      })
    }

    /** 实验页签：标题与计划输入、生成脚本、运行、状态徽标、日志与产物。 */
    function researchExperimentTab (project) {
      var experiment = project.experiment || {}
      var status = experiment.status || 'pending'
      var statusText = experiment.statusLabel || statusLabel(status)
      return h('div', null,
        h('div', { class: 'panel' },
          h('h3', null, t('daily.researchTabExperiment')),
          h('div', { class: 'form-grid' },
            field(t('daily.researchExpTitle'), 'research-exp-title', h('input', { type: 'text', id: 'research-exp-title', value: experiment.title || '' }), { full: true }),
            field(t('daily.researchExpPlan'), 'research-exp-plan', h('textarea', { id: 'research-exp-plan', rows: 5 }, experiment.plan || ''), { full: true })),
          h('div', { class: 'toolbar' },
            h('span', { class: 'badge ' + statusBadgeClass(status) }, t('daily.researchExpStatus') + '：' + statusText),
            h('button', { class: 'btn', disabled: D.researchBusy, onclick: function () { planResearchExperiment(project.id) } }, t('daily.researchExpPlanBtn')),
            h('button', { class: 'btn primary', disabled: D.researchBusy || status === 'generating', onclick: function () { runResearchExperiment(project.id) } }, t('daily.researchExpRun')))),
        experiment.script ? h('div', { class: 'panel' },
          h('h3', null, t('daily.researchExpScript')),
          h('div', { class: 'excerpt' }, experiment.script)) : null,
        experiment.log ? h('div', { class: 'panel' },
          h('h3', null, t('daily.researchExpLog')),
          h('pre', { class: 'excerpt' }, experiment.log)) : null,
        (experiment.artifacts || []).length ? h('div', { class: 'panel' },
          h('h3', null, t('daily.researchExpArtifacts')),
          h('ul', null, experiment.artifacts.map(function (item) {
            return h('li', null, typeof item === 'string' ? item : (item.name || item.path || JSON.stringify(item)))
          }))) : null)
    }

    function planResearchExperiment (id) {
      researchRun(api('research/experiment/plan', {
        id: id,
        title: researchInputValue('research-exp-title'),
        plan: researchInputValue('research-exp-plan'),
      })).then(function (project) {
        if (project && project.id) D.researchProject = project
        renderKeepScroll()
      })
    }

    function runResearchExperiment (id) {
      researchRun(api('research/experiment/run', { id: id })).then(function (project) {
        if (project && project.id) D.researchProject = project
        renderKeepScroll()
      })
    }

    /** 论文页：与标书同构的可编辑大纲、确认、逐节生成、全部生成与导出。 */
    function researchPaperTab (project) {
      var locked = !!project.outlineConfirmed
      var sections = project.sections || []
      return h('div', null,
        h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            h('h3', null, t('daily.researchTabPaper')),
            h('span', { class: 'spacer' }),
            h('button', { class: 'btn primary', disabled: D.researchBusy, onclick: function () { generateResearchOutline(project.id) } }, sections.length ? t('daily.researchOutlineRefresh') : t('daily.researchOutlineGen'))),
          h('div', { class: 'muted' }, t('daily.researchOutlineHint')),
          !sections.length ? emptyState(t('daily.researchOutlineEmpty'), { desc: t('daily.researchOutlineEmptyDesc') }) : null,
          sections.map(function (section, index) {
            return researchSectionRow(project, section, index, locked)
          }),
          sections.length ? h('div', { class: 'toolbar', style: 'margin-top:14px' },
            locked
              ? h('button', { class: 'btn primary', disabled: D.researchBusy, onclick: function () { generateAllResearchSections(project.id) } }, t('daily.genAll'))
              : h('button', { class: 'btn primary', disabled: D.researchBusy, onclick: function () { confirmResearchOutline(project) } }, t('daily.confirmOutline')),
            locked ? h('button', { class: 'btn', onclick: function () { downloadResearch(project.id, 'markdown') } }, t('daily.exportMd')) : null,
            locked ? h('button', { class: 'btn', onclick: function () { downloadResearch(project.id, 'tex') } }, t('daily.researchExportTex')) : null,
            locked ? h('button', { class: 'btn', onclick: function () { downloadResearch(project.id, 'word') } }, t('daily.exportWord')) : null) : null))
    }

    /** 大纲里的一节：标题、权重、目标字数、提示词、技能与知识库绑定、生成按钮与正文摘要。 */
    function researchSectionRow (project, section, index, locked) {
      var promptValue = D.researchSectionPrompt[section.id] === undefined ? section.prompt : D.researchSectionPrompt[section.id]
      var inputId = 'research-sec-' + section.id
      return h('div', { class: 'panel', style: 'margin-top:10px' },
        h('div', { class: 'row' },
          h('input', { type: 'text', value: section.title, style: 'flex:1', disabled: locked, 'aria-label': t('daily.researchSectionTitle'), onchange: function (event) { section.title = event.target.value } }),
          h('span', { class: 'badge ' + statusBadgeClass(section.status) }, statusLabel(section.status)),
          h('input', { type: 'number', value: section.weight, title: t('daily.weight'), 'aria-label': t('daily.weight'), style: 'width:80px', disabled: locked, onchange: function (event) { section.weight = Number(event.target.value) || 1 } }),
          h('input', { type: 'number', value: section.targetChars || '', title: t('daily.targetChars'), 'aria-label': t('daily.targetChars'), style: 'width:110px', disabled: locked, onchange: function (event) { section.targetChars = Number(event.target.value) || 0 } }),
          h('button', { class: 'btn small', disabled: locked, onclick: function () { project.sections.splice(index, 1); renderKeepScroll() } }, t('common.delete'))),
        field(t('daily.prompt'), inputId + '-prompt',
          h('textarea', { id: inputId + '-prompt', rows: 3, onchange: function (event) { D.researchSectionPrompt[section.id] = event.target.value } }, promptValue),
          { full: true }),
        h('div', { class: 'row' },
          field(t('daily.bindSkills'), inputId + '-skills',
            h('select', { id: inputId + '-skills', multiple: true, size: 3, onchange: function (event) { section.skills = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, skillOptions(section.skills))),
          field(t('daily.bindKnowledge'), inputId + '-knowledge',
            h('select', { id: inputId + '-knowledge', multiple: true, size: 3, onchange: function (event) { section.knowledge = Array.from((event.target as HTMLSelectElement).selectedOptions).map(function (option) { return option.value }) } }, projectOptions(section.knowledge)))),
        h('div', { class: 'row', style: 'margin-top:8px' },
          h('button', { class: 'btn small primary', disabled: locked || D.researchBusy, onclick: function () { generateResearchSection(project.id, section.id) } }, section.content ? t('daily.regen') : t('daily.generate')),
          section.content ? h('span', { class: 'muted' }, t('daily.chars', { count: section.content.length })) : null,
          section.error ? h('span', { class: 'badge red' }, section.error) : null),
        section.content ? h('div', { class: 'excerpt', style: 'margin-top:8px' }, section.content.slice(0, 1200)) : null)
    }

    function generateResearchOutline (id) {
      researchRun(api('research/outline', { id: id })).then(function (project) {
        D.researchProject = project || D.researchProject
        renderKeepScroll()
      })
    }

    function confirmResearchOutline (project) {
      var sections = (project.sections || []).map(function (section) {
        return D.researchSectionPrompt[section.id] === undefined ? section : Object.assign({}, section, { prompt: D.researchSectionPrompt[section.id] })
      })
      researchRun(api('research/outline/save', { id: project.id, sections: sections, confirm: true })).then(function (saved) {
        D.researchProject = saved || D.researchProject
        renderKeepScroll()
      })
    }

    function generateResearchSection (id, sectionId) {
      researchRun(api('research/section/generate', { id: id, sectionId: sectionId, prompt: D.researchSectionPrompt[sectionId] })).then(function (project) {
        D.researchProject = project || D.researchProject
        renderKeepScroll()
      })
    }

    function generateAllResearchSections (id) {
      researchRun(api('research/generate-all', { id: id })).then(function (result) {
        D.researchProject = (result && result.project) || D.researchProject
        var failures = (result && result.failures) || []
        toast(failures.length ? t('daily.genAllPartial', { count: failures.length }) : t('daily.genAllDone'), failures.length ? 'error' : 'ok')
        renderKeepScroll()
      })
    }

    function downloadResearch (id, format) {
      window.location.href = '/api/intelligent-work/daily/download?what=research&id=' + id + '&format=' + format
    }

    /** 评审页签：发起评审、总分与逐项结论。 */
    function researchReviewTab (project) {
      var review = project.review || null
      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h3', null, t('daily.researchTabReview')),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn primary', disabled: D.researchBusy, onclick: function () { runResearchReview(project.id) } }, review ? t('daily.researchReviewAgain') : t('daily.researchReviewRun'))),
        !review
          ? emptyState(t('daily.researchReviewEmpty'), { desc: t('daily.researchReviewEmptyDesc') })
          : h('div', null,
            h('div', { class: 'meta' }, h('span', { class: 'badge sky' }, t('daily.researchScore') + '：' + (review.score === undefined || review.score === null ? t('common.none') : review.score))),
            h('div', { class: 'muted', style: 'margin-top:8px' }, review.summary || ''),
            h('div', { class: 'stack', style: 'margin-top:10px' }, (review.items || []).map(function (item) {
              return h('div', { class: 'row-between' },
                h('div', null,
                  h('strong', null, item.title || item.name || ''),
                  h('div', { class: 'muted' }, item.comment || item.detail || '')),
                h('span', { class: 'badge ' + (item.pass === false ? 'red' : 'green') }, item.score === undefined ? (item.pass === false ? t('daily.researchReviewFail') : t('daily.researchReviewPass')) : String(item.score)))
            }))))
    }

    function runResearchReview (id) {
      researchRun(api('research/review', { id: id })).then(function (project) {
        D.researchProject = project || D.researchProject
        renderKeepScroll()
      })
    }

    /** 成果页签：归档并显示返回的目录路径。 */
    function researchArchiveTab (project) {
      var archive = project.archive || null
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.researchTabArchive')),
        h('p', { class: 'muted' }, t('daily.researchArchiveHint')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn primary', disabled: D.researchBusy, onclick: function () { archiveResearch(project.id) } }, archive ? t('daily.researchArchiveAgain') : t('daily.researchArchive'))),
        archive
          ? h('div', { class: 'kv-row', style: 'margin-top:10px' },
            h('div', { class: 'muted' }, t('daily.researchArchivePath')),
            h('div', null, h('code', null, archive.path || archive.dir || String(archive))))
          : emptyState(t('daily.researchArchiveEmpty'), { desc: t('daily.researchArchiveEmptyDesc') }))
    }

    function archiveResearch (id) {
      researchRun(api('research/archive', { id: id })).then(function (project) {
        D.researchProject = project || D.researchProject
        renderKeepScroll()
      })
    }

    function researchProjectPage () {
      if (!D.researchProject) return h('div', { class: 'page' }, notice(), h('div', { class: 'panel' }, t('common.loading')))
      var project = D.researchProject
      var tab = RESEARCH_TABS.some(function (item) { return item[0] === D.researchTab }) ? D.researchTab : 'topic'
      var body = tab === 'literature' ? researchLiteratureTab(project)
        : tab === 'experiment' ? researchExperimentTab(project)
          : tab === 'paper' ? researchPaperTab(project)
            : tab === 'review' ? researchReviewTab(project)
              : tab === 'archive' ? researchArchiveTab(project)
                : researchTopicTab(project)
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, project.title),
          h('p', null, project.field || t('daily.researchDesc')),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, project.kind || t('daily.researchKindPaper')),
            h('span', { class: 'pill' }, project.outlineConfirmed ? t('daily.confirmed') : t('daily.unconfirmed')))),
        notice(),
        D.researchError ? h('div', { class: 'notice error has-actions', role: 'alert' },
          h('div', { class: 'notice-text' }, D.researchError),
          h('div', { class: 'notice-actions' },
            h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: function () { D.researchError = ''; render() } }, '×'))) : null,
        D.researchBusy ? h('div', { class: 'notice' }, t('common.working')) : null,
        h('div', { class: 'tabs' }, RESEARCH_TABS.map(function (item) {
          return h('button', {
            class: 'tab ' + (item[0] === tab ? 'active' : ''),
            'aria-selected': item[0] === tab ? 'true' : 'false',
            onclick: function () { D.researchTab = item[0]; D.researchError = ''; D.researchFocusQuery = item[0] === 'literature'; renderKeepScroll() },
          }, t(item[1]))
        })),
        body)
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

    /* ------------------------------------------------ 随手记 */

    /** 拉取随手记列表；筛选条件交给后端前先清空旧数据，避免闪出过期结果。 */
    function loadMemos () {
      return apiGet('memos/state').then(function (state) {
        D.memoState = state || { memos: [], tags: [], total: 0, archived: 0 }
        render()
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    /** 保存（新建或更新）：成功后回到列表并刷新；失败保留草稿与错误提示。 */
    function saveMemo (draft) {
      var body: any = { content: draft.content, visibility: draft.visibility }
      if (draft.id) {
        body.id = draft.id
        body.pinned = draft.pinned
        body.archived = draft.archived
        body.attachmentIds = draft.attachments.map(function (file) { return file.id })
        api('memos/update', body).then(closeMemoDraft).catch(function (error) { toast(error && error.message ? error.message : String(error), 'error') })
      } else {
        body.pinned = draft.pinned
        body.attachmentIds = draft.attachments.map(function (file) { return file.id })
        api('memos/create', body).then(closeMemoDraft).catch(function (error) { toast(error && error.message ? error.message : String(error), 'error') })
      }
    }

    function closeMemoDraft () {
      D.memoDraft = null
      void loadMemos()
    }

    function startMemo (memo?) {
      D.memoDraft = memo
        ? { id: memo.id, content: memo.content, visibility: memo.visibility, pinned: memo.pinned, archived: memo.archived, attachments: (memo.attachments || []).slice() }
        : { id: 0, content: '', visibility: 'PRIVATE', pinned: false, archived: false, attachments: [] }
      render()
    }

    /** 附件：读成本地文件再转 base64 上传，成功后把返回的附件记录挂到草稿上。 */
    function addMemoAttachment (draft) {
      var input = document.createElement('input')
      input.type = 'file'
      input.multiple = true
      input.onchange = function () {
        var files = Array.prototype.slice.call(input.files || [])
        files.reduce(function (chain, file) {
          return chain.then(function () {
            return new Promise(function (resolve) {
              var reader = new FileReader()
              reader.onload = function () {
                var dataUrl = String(reader.result || '')
                api('memos/attachment/add', { name: file.name, mime: file.type, base64: dataUrl }).then(function (attachment) {
                  draft.attachments = draft.attachments.concat([attachment]).slice(0, 20)
                  render()
                }).catch(function (error) { toast(error && error.message ? error.message : String(error), 'error') }).then(resolve)
              }
              reader.readAsDataURL(file)
            })
          })
        }, Promise.resolve())
      }
      input.click()
    }

    function memoDraftPage () {
      var draft = D.memoDraft
      var area = h('textarea', {
        id: 'memo-content', rows: 8, placeholder: t('daily.memoPlaceholder'), class: 'grow-input',
        oninput: function (event) { draft.content = event.target.value },
      })
      area.value = draft.content || ''
      return h('div', { class: 'page' },
        h('section', { class: 'hero' }, h('h2', null, draft.id ? t('daily.memoEdit') : t('daily.memoNew')), h('p', null, t('daily.memoHint'))),
        h('div', { class: 'panel' },
          h('div', { class: 'field full' }, h('label', { for: 'memo-content' }, t('daily.memoContent')), area),
          draft.attachments.length
            ? h('div', { class: 'asset-list' }, draft.attachments.map(function (file) {
              return h('span', { class: 'chip', title: file.name }, file.name + ' (' + Math.round((file.size || 0) / 1024) + ' KB)')
            }))
            : null,
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn', onclick: function () { addMemoAttachment(draft) } }, t('daily.memoAttach')),
            h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: draft.pinned, onchange: function (event) { draft.pinned = event.target.checked } }), t('daily.memoPin')),
            draft.id ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: draft.archived, onchange: function (event) { draft.archived = event.target.checked } }), t('daily.memoArchive')) : null,
            h('select', { onchange: function (event) { draft.visibility = event.target.value }, 'aria-label': t('daily.memoVisibility') },
              [['PRIVATE', t('daily.memoPrivate')], ['PROTECTED', t('daily.memoProtected')], ['PUBLIC', t('daily.memoPublic')]].map(function (item) {
                return h('option', { value: item[0], selected: draft.visibility === item[0] }, item[1])
              }))),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn primary', onclick: function () { saveMemo(draft) } }, t('daily.memoSave')),
            h('button', { class: 'btn', onclick: function () { D.memoDraft = null; render() } }, t('common.cancel')))),
      )
    }

    function memosPage () {
      if (D.memoDraft) return memoDraftPage()
      var state = D.memoState || { memos: [], tags: [], total: 0, archived: 0 }
      var keyword = D.memoKeyword.trim().toLowerCase()
      var memos = (state.memos || []).filter(function (memo) {
        if (D.memoArchived ? !memo.archived : memo.archived) return false
        if (D.memoTag && (memo.tags || []).indexOf(D.memoTag) < 0) return false
        return !keyword || String(memo.content || '').toLowerCase().indexOf(keyword) >= 0
      }).sort(function (left, right) { return (right.pinned ? 1 : 0) - (left.pinned ? 1 : 0) })
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('div', { class: 'asset-hero-head' }, h('h2', null, t('daily.memoTitle'))),
          h('p', null, t('daily.memoDesc'))),
        notice(),
        h('div', { class: 'toolbar' },
          h('input', { type: 'search', placeholder: t('daily.memoSearch'), value: D.memoKeyword, class: 'grow-input', onchange: function (event) { D.memoKeyword = event.target.value; render() } }),
          h('button', { class: 'btn primary', onclick: function () { startMemo() } }, t('daily.memoNew')),
          h('button', { class: 'btn' + (D.memoArchived ? ' primary' : ''), onclick: function () { D.memoArchived = !D.memoArchived; render() } }, t('daily.memoArchivedTab') + (state.archived ? ' (' + state.archived + ')' : ''))),
        (state.tags || []).length
          ? h('div', { class: 'toolbar' }, h('button', { class: 'btn small' + (D.memoTag ? '' : ' primary'), onclick: function () { D.memoTag = ''; render() } }, t('daily.memoAllTags')),
            state.tags.map(function (entry) {
              return h('button', { class: 'btn small' + (D.memoTag === entry.tag ? ' primary' : ''), onclick: function () { D.memoTag = D.memoTag === entry.tag ? '' : entry.tag; render() } }, '#' + entry.tag + ' ' + entry.count)
            }))
          : null,
        memos.length
          ? h('div', { class: 'memo-list' }, memos.map(function (memo) {
            return h('article', { class: 'panel memo-card' },
              h('div', { class: 'row-between' },
                h('div', { class: 'muted' }, '#' + memo.id + ' · ' + memo.name + ' · ' + memo.createdAt.slice(0, 16).replace('T', ' ') + (memo.pinned ? ' · ' + t('daily.memoPinned') : '') + (memo.archived ? ' · ' + t('daily.memoArchived') : '')),
                h('div', { class: 'toolbar' },
                  h('button', { class: 'btn small', onclick: function () { startMemo(memo) } }, t('common.edit')),
                  h('button', { class: 'btn small', onclick: function () {
                    api('memos/update', { id: memo.id, pinned: !memo.pinned }).then(loadMemos).catch(function (error) { toast(String(error && error.message || error), 'error') })
                  } }, memo.pinned ? t('daily.memoUnpin') : t('daily.memoPin')),
                  h('button', { class: 'btn small', onclick: function () {
                    api('memos/update', { id: memo.id, archived: !memo.archived }).then(loadMemos).catch(function (error) { toast(String(error && error.message || error), 'error') })
                  } }, memo.archived ? t('daily.memoUnarchive') : t('daily.memoArchive')),
                  h('button', { class: 'btn small danger', onclick: async function () {
                    if (!(await confirmDialog(t('daily.memoRemoveConfirm', { id: memo.id }), { confirmLabel: t('common.delete') }))) return
                    api('memos/remove', { id: memo.id }).then(loadMemos).catch(function (error) { toast(String(error && error.message || error), 'error') })
                  } }, t('common.delete')))),
              h('div', { class: 'memo-content' }, memo.content),
              (memo.tags || []).length ? h('div', { class: 'muted' }, memo.tags.map(function (tag) { return '#' + tag }).join(' ')) : null,
              (memo.attachments || []).length
                ? h('div', { class: 'asset-list' }, memo.attachments.map(function (file) { return h('a', { class: 'chip', href: file.url, target: '_blank', rel: 'noreferrer' }, file.name) }))
                : null,
              (memo.reactions || []).length
                ? h('div', { class: 'toolbar' }, memo.reactions.map(function (reaction) {
                  return h('button', { class: 'btn small' + (reaction.reacted ? ' primary' : ''), onclick: function () {
                    api('memos/reaction', { id: memo.id, emoji: reaction.emoji }).then(loadMemos).catch(function (error) { toast(String(error && error.message || error), 'error') })
                  } }, reaction.emoji + ' ' + reaction.count)
                }))
                : null,
              h('div', { class: 'toolbar' }, ['👍', '❤️', '🎉'].map(function (emoji) {
                return h('button', { class: 'btn small ghost', 'aria-label': emoji, onclick: function () {
                  api('memos/reaction', { id: memo.id, emoji: emoji }).then(loadMemos).catch(function (error) { toast(String(error && error.message || error), 'error') })
                } }, emoji)
              })))
          }))
          : emptyState(D.memoArchived ? t('daily.memoArchivedEmpty') : t('daily.memoEmpty'), {
            desc: t('daily.memoEmptyDesc'),
            actions: [h('button', { class: 'btn primary', onclick: function () { startMemo() } }, t('daily.memoNew'))],
          }),
      )
    }

    /* ------------------------------------------------ 演示画布 */

    function loadPresentations () {
      return apiGet('presentation/list').then(function (decks) {
        D.presDecks = decks || []
        render()
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    function openPresentation (id) {
      if (!id) { D.presDeck = null; render(); return }
      apiGet('presentation/get', { id: id }).then(function (deck) {
        D.presDeck = deck || null
        D.presFrameDraft = null
        render()
      }).catch(function (error) {
        D.error = error && error.message ? error.message : String(error)
        render()
      })
    }

    /** 演示画布放映/预览地址：直接打开后端返回的自包含 HTML。 */
    function presentationUrl (id, frameId?) {
      return '/api/intelligent-work/daily/presentation/present?id=' + encodeURIComponent(String(id)) + (frameId ? '&frame=' + encodeURIComponent(frameId) : '')
    }

    /** 帧来源的简短描述：类型 + 关键定位字段。 */
    function frameSourceLabel (source) {
      if (!source) return t('common.none')
      if (source.kind === 'ppt-slide') return t('daily.presSrcPpt') + ' #' + source.deckId + '/' + source.slideId
      if (source.kind === 'table-view') return t('daily.presSrcTable') + ' #' + source.tableId
      if (source.kind === 'markdown') return t('daily.presSrcMarkdown') + ' · ' + String(source.markdown || '').slice(0, 24)
      if (source.kind === 'html') return t('daily.presSrcHtml') + ' ' + source.prototypeId + (source.pageId ? '/' + source.pageId : '')
      if (source.kind === 'mindmap') return t('daily.presSrcMindmap') + ' ' + source.mindmapId
      if (source.kind === 'embed') return t('daily.presSrcEmbed') + ' ' + source.url
      return t('common.none')
    }

    /** 弹层里编辑一帧：来源类型 + 对应定位字段 + 版式/隐藏。 */
    function openFrameDraft (frame?) {
      D.presFrameDraft = frame
        ? JSON.parse(JSON.stringify(frame))
        : { id: '', title: '', source: { kind: 'markdown', markdown: '' }, layout: 'full', hidden: false }
      render()
    }

    function frameSourceFields (draft) {
      var kindSelect = h('select', { id: 'pf-kind', onchange: function (event) {
        var kind = event.target.value
        draft.source = kind === 'ppt-slide' ? { kind: 'ppt-slide', deckId: 0, slideId: '' }
          : kind === 'table-view' ? { kind: 'table-view', tableId: 0 }
            : kind === 'html' ? { kind: 'html', prototypeId: '' }
              : kind === 'mindmap' ? { kind: 'mindmap', mindmapId: '' }
                : kind === 'embed' ? { kind: 'embed', url: '' }
                  : { kind: 'markdown', markdown: '' }
        render()
      } }, [
        ['markdown', t('daily.presSrcMarkdown')],
        ['ppt-slide', t('daily.presSrcPpt')],
        ['table-view', t('daily.presSrcTable')],
        ['html', t('daily.presSrcHtml')],
        ['mindmap', t('daily.presSrcMindmap')],
        ['embed', t('daily.presSrcEmbed')],
      ].map(function (item) { return h('option', { value: item[0], selected: draft.source.kind === item[0] }, item[1]) }))
      var fields: any[] = [field(t('daily.presFrameSource'), 'pf-kind', kindSelect)]
      var text = function (label, id, value, apply, placeholder?) {
        var input = h('input', { type: 'text', id: id, placeholder: placeholder || '' })
        input.value = value === undefined || value === null ? '' : String(value)
        input.addEventListener('input', function () { apply(input.value) })
        return field(label, id, input)
      }
      var source = draft.source
      if (source.kind === 'markdown') {
        var area = h('textarea', { id: 'pf-md', rows: 5, placeholder: '# 标题' })
        area.value = source.markdown || ''
        area.addEventListener('input', function () { source.markdown = area.value })
        fields.push(field(t('daily.presMarkdown'), 'pf-md', area, { full: true }))
      } else if (source.kind === 'ppt-slide') {
        fields.push(text(t('daily.presDeckId'), 'pf-deck', source.deckId, function (value) { source.deckId = Number(value) || 0 }))
        fields.push(text(t('daily.presSlideId'), 'pf-slide', source.slideId, function (value) { source.slideId = value }))
      } else if (source.kind === 'table-view') {
        fields.push(text(t('daily.presTableId'), 'pf-table', source.tableId, function (value) { source.tableId = Number(value) || 0 }))
      } else if (source.kind === 'html') {
        fields.push(text(t('daily.presProtoId'), 'pf-proto', source.prototypeId, function (value) { source.prototypeId = value }))
        fields.push(text(t('daily.presPageId'), 'pf-page', source.pageId, function (value) { source.pageId = value }, '（可选）'))
      } else if (source.kind === 'mindmap') {
        fields.push(text(t('daily.presMindmapId'), 'pf-map', source.mindmapId, function (value) { source.mindmapId = value }))
      } else if (source.kind === 'embed') {
        fields.push(text(t('daily.presEmbedUrl'), 'pf-url', source.url, function (value) { source.url = value }, 'https://'))
      }
      return fields
    }

    function saveFrameDraft (deck) {
      var draft = D.presFrameDraft
      if (!draft) return
      var source = draft.source || {}
      var missing = source.kind === 'markdown' ? !String(source.markdown || '').trim()
        : source.kind === 'ppt-slide' ? !source.deckId || !source.slideId
          : source.kind === 'table-view' ? !source.tableId
            : source.kind === 'html' ? !source.prototypeId
              : source.kind === 'mindmap' ? !source.mindmapId
                : !String(source.url || '').trim()
      if (missing) { toast(t('daily.presSourceRequired'), 'error'); return }
      var request = draft.id
        ? api('presentation/frame/update', { id: deck.id, frameId: draft.id, patch: { title: draft.title, source: source, layout: draft.layout, hidden: !!draft.hidden } })
        : api('presentation/frame/add', { id: deck.id, frame: { source: source, title: draft.title, layout: draft.layout, hidden: !!draft.hidden } })
      request.then(function () {
        D.presFrameDraft = null
        openPresentation(deck.id)
        toast(t('msg.saved'), 'ok')
      }).catch(function (error) { toast(error && error.message ? error.message : String(error), 'error') })
    }

    function presentationList () {
      var rows = D.presDecks || []
      var title = h('input', { type: 'text', id: 'pres-new-title', placeholder: t('daily.presTitlePlaceholder'), 'aria-label': t('daily.presTitle') })
      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          title,
          h('button', { class: 'btn primary', onclick: function () {
            api('presentation/create', { title: title.value || '' }).then(function (deck) {
              toast(t('msg.saved'), 'ok')
              openPresentation(deck && deck.id)
            }).catch(reportError)
          } }, t('daily.presNew'))),
        table([
          { title: t('daily.presTitle'), render: function (row) {
            return h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openPresentation(row.id) } }, row.title || ('#' + row.id))
          } },
          { title: t('daily.presFrames'), render: function (row) { return String(row.frameCount || 0) } },
          { title: t('daily.updated'), render: function (row) { return formatTime(row.updatedAt) } },
          { title: t('common.actions'), render: function (row) {
            return h('span', null,
              h('button', { class: 'btn small', onclick: function () { openPresentation(row.id) } }, t('common.edit')),
              h('button', { class: 'btn small danger', onclick: async function () {
                if (!(await confirmDialog(t('daily.presRemoveConfirm', { title: row.title || ('#' + row.id) }), { confirmLabel: t('common.delete') }))) return
                api('presentation/remove', { id: row.id }).then(loadPresentations).catch(reportError)
              } }, t('common.delete')))
          } },
        ], rows, t('daily.presEmpty')))
    }

    function presentationDetail (deck) {
      if (D.presFrameDraft) return frameDraftPanel(deck)
      var frames = (deck.frames || []).slice().sort(function (left, right) { return (left.order || 0) - (right.order || 0) })
      var outline = h('textarea', { id: 'pres-outline', rows: 6, placeholder: '## 第一页\n- 要点\n## 第二页\n- 要点' })
      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', onclick: function () { D.presDeck = null; render(); void loadPresentations() } }, t('daily.presBackToList')),
          h('h3', { style: 'margin:0' }, deck.title || ('#' + deck.id)),
          h('div', { class: 'spacer' }),
          h('a', { class: 'btn', href: presentationUrl(deck.id), target: '_blank', rel: 'noreferrer' }, t('daily.presPlay')),
          h('button', { class: 'btn', onclick: function () { openFrameDraft() } }, t('daily.presAddFrame'))),
        frames.length
          ? h('div', { class: 'pres-frame-list' }, frames.map(function (frame) {
            return h('div', { class: 'row-between pres-frame-row' },
              h('div', null,
                h('strong', null, frame.title || frame.id),
                h('div', { class: 'muted' }, frameSourceLabel(frame.source) + ' · ' + t('daily.presLayout') + '：' + String(frame.layout || 'full') + (frame.hidden ? ' · ' + t('daily.presHidden') : ''))),
              h('div', { class: 'toolbar' },
                h('a', { class: 'btn small', href: presentationUrl(deck.id, frame.id), target: '_blank', rel: 'noreferrer' }, t('daily.presPreview')),
                h('button', { class: 'btn small', onclick: function () { api('presentation/frame/move', { id: deck.id, frameId: frame.id, direction: 'up' }).then(function () { openPresentation(deck.id) }).catch(reportError) } }, '↑'),
                h('button', { class: 'btn small', onclick: function () { api('presentation/frame/move', { id: deck.id, frameId: frame.id, direction: 'down' }).then(function () { openPresentation(deck.id) }).catch(reportError) } }, '↓'),
                h('button', { class: 'btn small', onclick: function () { openFrameDraft(frame) } }, t('common.edit')),
                h('button', { class: 'btn small danger', onclick: async function () {
                  if (!(await confirmDialog(t('daily.presFrameRemoveConfirm'), { confirmLabel: t('common.delete') }))) return
                  api('presentation/frame/remove', { id: deck.id, frameId: frame.id }).then(function () { openPresentation(deck.id) }).catch(reportError)
                } }, t('common.delete'))))
          }))
          : h('div', { class: 'empty-state' }, h('p', { class: 'muted' }, t('daily.presNoFrames'))),
        h('div', { class: 'pres-outline-box' },
          h('h4', null, t('daily.presFromOutline')),
          h('p', { class: 'muted' }, t('daily.presFromOutlineHint')),
          outline,
          h('div', { class: 'toolbar' },
            h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'pres-outline-replace' }), t('daily.presOutlineReplace')),
            h('button', { class: 'btn primary', onclick: function () {
              var text = outline.value.trim()
              if (!text) { toast(t('daily.presOutlineRequired'), 'error'); return }
              var replace = (document.getElementById('pres-outline-replace') as HTMLInputElement | null)?.checked === true
              api('presentation/from-outline', { id: deck.id, outline: text, replace: replace }).then(function () {
                openPresentation(deck.id)
                toast(t('msg.saved'), 'ok')
              }).catch(reportError)
            } }, t('daily.presGenerateFrame')))))
    }

    function frameDraftPanel (deck) {
      var draft = D.presFrameDraft
      var titleInput = h('input', { type: 'text', id: 'pf-title', placeholder: t('daily.presFrameTitle') })
      titleInput.value = draft.title || ''
      titleInput.addEventListener('input', function () { draft.title = titleInput.value })
      return h('div', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn', onclick: function () { D.presFrameDraft = null; render() } }, t('common.cancel')),
          h('h3', { style: 'margin:0' }, draft.id ? t('daily.presEditFrame') : t('daily.presAddFrame'))),
        h('div', { class: 'form-grid' },
          field(t('daily.presFrameTitle'), 'pf-title', titleInput),
          field(t('daily.presLayout'), 'pf-layout', h('select', { id: 'pf-layout', onchange: function (event) { draft.layout = event.target.value } },
            ['full', 'left', 'right', 'top', 'bottom', 'center'].map(function (layout) { return h('option', { value: layout, selected: draft.layout === layout }, layout) }))),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!draft.hidden, onchange: function (event) { draft.hidden = event.target.checked } }), t('daily.presHidden')),
          frameSourceFields(draft)),
        h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: function () { saveFrameDraft(deck) } }, t('common.save'))))
    }

    function presentationsPage () {
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.presTitle')),
          h('p', null, t('daily.presDesc'))),
        notice(),
        D.presDeck ? presentationDetail(D.presDeck) : presentationList())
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

    async function removeRow (rowId) {
      if (!(await confirmDialog(t('daily.rowDeleteConfirm'), { confirmLabel: t('common.delete') }))) return
      var action = D.tableTab === 'cloud' ? 'table/cloud/row/remove' : 'table/local/row/remove'
      api(action, { id: D.tableId, rowId: rowId }).then(function () { return loadRows() }).catch(reportError)
    }

    /* ------------------------------------------------ 全能格式转换 */

    /** 附件扩展名（小写、无点）。 */
    function convertExt (name) {
      var match = /\.([A-Za-z0-9]{1,10})$/.exec(String(name || ''))
      return match ? match[1].toLowerCase() : ''
    }

    function convertStem (name) {
      return String(name || '').replace(/\.[A-Za-z0-9]{1,10}$/, '') || 'file'
    }

    /** 目标格式下拉的候选：内置转换矩阵的目标 + 媒体目标格式，去重排序。 */
    function convertTargets () {
      var set = {}
      var catalog = D.convertCatalog
      ;((catalog && catalog.pairs) || []).forEach(function (pair) { set[pair.to] = true })
      ;((catalog && catalog.mediaTargets) || []).forEach(function (ext) { set[ext] = true })
      return Object.keys(set).sort()
    }

    function loadConvertCatalog () {
      if (D.convertCatalog) return Promise.resolve()
      return apiGet('convert/catalog').then(function (catalog) {
        D.convertCatalog = catalog || { pairs: [], mediaTargets: [] }
        render()
      }).catch(reportError)
    }

    /** 选择文件：读成 base64 放进队列，默认目标格式先猜一个（同扩展名除外）。 */
    function addConvertFiles (files: FileList | null) {
      var list = Array.prototype.slice.call(files || []) as File[]
      list.forEach(function (file: File) {
        var reader = new FileReader()
        reader.onload = function () {
          var dataUrl = String(reader.result || '')
          var base64 = dataUrl.indexOf(',') >= 0 ? dataUrl.slice(dataUrl.indexOf(',') + 1) : ''
          D.convertQueue.push({ name: file.name, from: convertExt(file.name), to: D.convertTarget || '', status: 'pending', error: '', outputs: [], base64: base64 })
          render()
        }
        reader.readAsDataURL(file)
      })
    }

    /** 逐个转换队列里待处理的文件；每项独立成败，不因单个失败中断队列。 */
    function runConvertQueue () {
      if (D.convertBusy) return
      var pending = D.convertQueue.filter(function (item) { return item.status === 'pending' && item.to })
      if (!pending.length) { toast(t('daily.convertNothing'), 'warn'); return }
      D.convertBusy = true
      renderKeepScroll()
      var chain = Promise.resolve()
      pending.forEach(function (item) {
        chain = chain.then(function () {
          item.status = 'running'
          renderKeepScroll()
          return api('convert/file', { name: item.name, from: item.from, to: item.to, base64: item.base64 }).then(function (result) {
            item.status = result && result.ok ? 'done' : 'failed'
            item.engine = result && result.engine ? result.engine : ''
            item.outputs = (result && result.outputs) || []
            item.error = result && result.error ? result.error : ''
          }).catch(function (error) {
            item.status = 'failed'
            item.error = error && error.message ? error.message : String(error)
          }).then(function () { renderKeepScroll() })
        })
      })
      return chain.then(function () {
        D.convertBusy = false
        renderKeepScroll()
      })
    }

    /** 给页面加拖放：拖入文件时调用 onFiles，并在拖动期间标出高亮。 */
    function dropTarget (element, onFiles) {
      element.addEventListener('dragover', function (event) {
        event.preventDefault()
        element.classList.add('drop-active')
      })
      element.addEventListener('dragleave', function (event) {
        // 子元素间移动也会触发 dragleave：只有真正离开时才取消高亮。
        if (event.relatedTarget && element.contains(event.relatedTarget)) return
        element.classList.remove('drop-active')
      })
      element.addEventListener('drop', function (event) {
        event.preventDefault()
        element.classList.remove('drop-active')
        if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length) onFiles(event.dataTransfer.files)
      })
      return element
    }

    /** 目标格式下拉的选项：保留当前值，即使它不在候选里。 */    function targetOptionsFor (current) {
      var targets = convertTargets()
      var options = targets.map(function (ext) { return h('option', { value: ext, selected: current === ext }, ext.toUpperCase()) })
      if (current && targets.indexOf(current) < 0) options.unshift(h('option', { value: current, selected: true }, current.toUpperCase()))
      if (!current) options.unshift(h('option', { value: '', selected: true }, t('daily.convertPickTarget')))
      return options
    }

    /** 失败项重试：重置为待转换，只转换这一项。 */
    function retryConvertItem (item) {
      if (D.convertBusy) return
      item.status = 'pending'
      item.error = ''
      item.outputs = []
      D.convertBusy = true
      renderKeepScroll()
      api('convert/file', { name: item.name, from: item.from, to: item.to, base64: item.base64 }).then(function (result) {
        item.status = result && result.ok ? 'done' : 'failed'
        item.outputs = (result && result.outputs) || []
        item.error = result && result.error ? result.error : ''
      }).catch(function (error) {
        item.status = 'failed'
        item.error = error && error.message ? error.message : String(error)
      }).then(function () { D.convertBusy = false; renderKeepScroll() })
    }

    function base64ToBlob (base64: string, mime: string): Blob {
      var binary = window.atob(base64)
      var bytes = new Uint8Array(binary.length)
      for (var index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
      return new Blob([bytes], { type: mime || 'application/octet-stream' })
    }

    function downloadConvertOutput (item, out) {
      downloadBlob(base64ToBlob(out.base64, out.mime), out.name || (convertStem(item.name) + '.' + item.to))
    }
    function removeConvertItem (index) {
      D.convertQueue.splice(index, 1)
      render()
    }

    function convertStatusLabel (status) {
      if (status === 'running') return t('daily.convertRunning')
      if (status === 'done') return t('daily.convertDone')
      if (status === 'failed') return t('daily.convertFailed')
      return t('daily.convertPending')
    }

    function convertPage () {
      void loadConvertCatalog()
      var targets = convertTargets()
      var options = targets.map(function (ext) { return h('option', { value: ext }, ext.toUpperCase()) })
      if (D.convertTarget && targets.indexOf(D.convertTarget) < 0) options.unshift(h('option', { value: D.convertTarget }, D.convertTarget.toUpperCase()))
      if (!D.convertTarget) options.unshift(h('option', { value: '' }, t('daily.convertPickTarget')))
      var done = D.convertQueue.filter(function (item) { return item.status === 'done' }).length
      return dropTarget(h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.convertTitle')),
          h('p', null, t('daily.convertDesc'))),
        h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            h('input', {
              type: 'file', multiple: true, 'aria-label': t('daily.convertAddFiles'),
              onchange: function (event) { addConvertFiles(event.target.files); event.target.value = '' },
            }),
            h('label', { class: 'field' },
              h('span', null, t('daily.convertTarget')),
              h('select', { onchange: function (event) { D.convertTarget = event.target.value } }, options)),
            h('button', { class: 'btn primary', disabled: D.convertBusy || !D.convertQueue.length, onclick: runConvertQueue }, D.convertBusy ? t('common.working') : t('daily.convertStart')),
            h('span', { class: 'spacer' }),
            h('span', { class: 'muted' }, t('daily.convertSummary', { total: D.convertQueue.length, done: done })))),
        h('div', { class: 'panel' },
          D.convertQueue.length
            ? h('div', { class: 'stack' }, D.convertQueue.map(function (item, index) {
              return h('div', { class: 'row-between convert-item' },
                h('div', { class: 'convert-item-main' },
                  h('strong', null, item.name),
                  h('span', { class: 'muted' }, ' · ' + (item.from || '?') + ' → '),
                  // 每项单独的目标格式：混批时逐项改，不共享一个全局选择。
                  h('select', {
                    class: 'w-110', 'aria-label': t('daily.convertTarget'), disabled: item.status === 'running',
                    onchange: function (event) { item.to = event.target.value },
                  }, targetOptionsFor(item.to)),
                  h('span', { class: 'pill' }, convertStatusLabel(item.status)),
                  item.error ? h('div', { class: 'notice error' }, item.error) : null,
                  item.outputs.length
                    ? h('div', { class: 'toolbar mt-10' }, item.outputs.map(function (out) {
                      return h('button', { class: 'btn small', onclick: function () { downloadConvertOutput(item, out) } }, t('common.download') + ' ' + out.name)
                    }))
                    : null),
                h('span', null,
                  item.status === 'failed' ? h('button', { class: 'btn small', onclick: function () { retryConvertItem(item) } }, t('daily.convertRetry')) : null,
                  h('button', { class: 'btn small danger', disabled: item.status === 'running', onclick: function () { removeConvertItem(index) } }, t('common.delete'))))
            }))
              : emptyState(t('daily.convertEmpty'), { desc: t('daily.convertEmptyDesc') }))),
      addConvertFiles)
    }

    /* ------------------------------------------------ AI PDF */

    /** 换行符：单独常量，避免把转义序列写进模板字符串。 */
    var STRING_NEWLINE = String.fromCharCode(10)

    /** 新建空白 PDF：生成一页 A4 空白文档并直接进入详情页。 */
    function createBlankPdf () {
      if (D.pdfBusy || D.pdfImporting) return
      D.pdfBusy = true
      D.error = ''
      renderKeepScroll()
      api('pdf/create', { name: t('daily.pdfBlankName') }).then(function (created) {
        D.pdfBusy = false
        return loadPdfDocs(true).then(function () {
          if (created && created.id) openPdfDoc(created.id)
        })
      }).catch(function (error) {
        D.pdfBusy = false
        D.error = error && error.message ? error.message : String(error)
        reportError(error)
        renderKeepScroll()
      })
    }

    /** 打开 / 导入本地 PDF：读成 base64 交给文档库，单文件打开时直接进入详情页。 */
    function importPdfFiles (files: FileList | null) {
      var list = Array.prototype.slice.call(files || []) as File[]
      if (!list.length) return
      D.pdfImporting = true
      D.error = ''
      renderKeepScroll()
      var openedId = 0
      var chain = Promise.resolve()
      list.forEach(function (file: File) {
        chain = chain.then(function () {
          return new Promise<void>(function (resolve) {
            var reader = new FileReader()
            reader.onload = function () {
              var dataUrl = String(reader.result || '')
              var base64 = dataUrl.indexOf(',') >= 0 ? dataUrl.slice(dataUrl.indexOf(',') + 1) : ''
              api('pdf/import', { name: file.name, base64: base64 }).then(function (created) {
                if (created && created.id) openedId = created.id
                return loadPdfDocs(true)
              }).catch(reportError).then(function () { resolve() })
            }
            reader.onerror = function () { reportError({ message: t('daily.pdfReadFailed') }); resolve() }
            reader.readAsDataURL(file)
          })
        })
      })
      chain.then(function () {
        D.pdfImporting = false
        if (openedId && list.length === 1) openPdfDoc(openedId)
        else renderKeepScroll()
      })
    }

    function loadPdfDocs (refresh) {
      if (D.pdfDocs && !refresh) return Promise.resolve()
      return apiGet('pdf/list').then(function (items) { D.pdfDocs = items || [] }).catch(function (error) {
        D.pdfDocs = []
        D.error = error && error.message ? error.message : String(error)
      }).then(function () { renderKeepScroll() })
    }

    function openPdfDoc (id) {
      D.pdfId = id
      D.pdfPages = []
      D.pdfText = null
      D.pdfInfo = null
      D.pdfExtra = null
      D.error = ''
      render()
      loadPdfText(id)
      api('pdf/info', { id: id }).then(function (info) { D.pdfInfo = info || {}; render() }).catch(function () { D.pdfInfo = {} })
      loadPdfExtra(id)
    }

    /** 目录 / 附件 / 表单字段：三项并行读取，任一项失败只留空，不挡住页面。 */
    function loadPdfExtra (id) {
      var keep = function (promise) { return promise.catch(function () { return [] }) }
      Promise.all([
        keep(api('pdf/bookmarks', { id: id })),
        keep(api('pdf/attachments', { id: id })),
        keep(api('pdf/fields', { id: id })),
      ]).then(function (values) {
        if (D.pdfId !== id) return
        D.pdfExtra = { bookmarks: values[0] || [], attachments: values[1] || [], fields: values[2] || [] }
        render()
      })
    }

    function currentPdf () {
      return (D.pdfDocs || []).filter(function (item) { return item.id === D.pdfId })[0] || null
    }

    /** 当前文档的名称主干：导出文件名用。 */
    function currentPdfName () {
      var record = currentPdf()
      return String(record && record.name ? record.name : 'document').replace(/\.pdf$/i, '')
    }

    /** 把一段数据下载成 JSON 文件；文件名由当前文档名 + 段名组成。 */
    function downloadJson (section, data) {
      var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' })
      downloadBlob(blob, currentPdfName() + '-' + String(section).replace(/[\\/:*?"<>|\s]+/g, '_') + '.json')
    }

    /** 选中页的文字以 JSON 导出：只含所选页的逐行内容。 */
    function exportSelectedJson (selected) {
      var all = D.pdfText || []
      var wanted = selected.length ? selected : all.map(function (_, index) { return index + 1 })
      var payload = wanted.map(function (page) { return { page: page, lines: all[page - 1] || [] } })
      downloadJson('pages', payload)
    }

    /** 依次导出所选页的图片；没有图片的页跳过，全部失败时提示原因。 */
    function exportImagesOfPages (selected) {
      if (D.pdfBusy) return
      var pages = selected.length ? selected : [1]
      D.pdfBusy = true
      renderKeepScroll()
      var total = 0
      var chain = Promise.resolve()
      pages.forEach(function (page) {
        chain = chain.then(function () {
          return api('pdf/export-images', { id: D.pdfId, page: page }).then(function (images) {
            (images || []).forEach(function (out) { downloadBlob(base64ToBlob(out.base64, 'image/jpeg'), out.name); total += 1 })
          }).catch(function () { /* 该页没有可导出的图片时跳过。 */ })
        })
      })
      chain.then(function () {
        D.pdfBusy = false
        renderKeepScroll()
        toast(total ? t('daily.pdfCreated', { count: total }) : t('daily.pdfNoExportableImages'), total ? 'ok' : 'warn')
      })
    }

    /** 读取逐页文字（详情页的文本预览）。 */
    function loadPdfText (id) {
      D.pdfBusy = true
      renderKeepScroll()
      return apiGet('pdf/text', { id: id }).then(function (result) {
        D.pdfText = result && Array.isArray(result.pages) ? result.pages : []
      }).catch(function (error) {
        D.pdfText = null
        D.error = error && error.message ? error.message : String(error)
      }).then(function () {
        D.pdfBusy = false
        renderKeepScroll()
      })
    }

    /** 页面操作：整理（保留选中页）、提取、拆分；成功后刷新列表。 */
    function runPdfAction (action: string, extra?: Record<string, unknown>) {
      if (D.pdfBusy) return
      D.pdfBusy = true
      D.error = ''
      renderKeepScroll()
      api(action, Object.assign({ id: D.pdfId, pages: D.pdfPages }, extra || {})).then(function (result) {
        if (action === 'pdf/organize' || action === 'pdf/delete-pages' || action === 'pdf/insert-blank') {
          D.pdfPages = []
          D.pdfText = null
          toast(t('msg.saved'), 'ok')
          return loadPdfDocs(true).then(function () { return loadPdfText(D.pdfId) })
        }
        if (action === 'pdf/export-images') {
          var images = Array.isArray(result) ? result : []
          images.forEach(function (out) { downloadBlob(base64ToBlob(out.base64, 'image/jpeg'), out.name) })
          toast(t('daily.pdfCreated', { count: images.length }), 'ok')
          return
        }
        var created = Array.isArray(result) ? result.length : 1
        toast(t('daily.pdfCreated', { count: created }), 'ok')
        return loadPdfDocs(true)
      }).catch(reportError).then(function () {
        D.pdfBusy = false
        renderKeepScroll()
      })
    }

    /**
     * 添加 PDF 注释：高亮 / 便签 / 删除线。
     * 坐标按页面显示尺寸的比例填写（0-1 或页内 pt），一次可提交多条。
     */
    function openPdfAnnotateDialog (): void {
      if (!D.pdfId) { toast(t('daily.pdfSelectFirst'), 'warn'); return }
      var totalPages = D.pdfPages.length ? Math.max.apply(null, D.pdfPages) : 1
      var pageInput = h('input', { type: 'number', min: '1', value: '1', class: 'w-70' })
      var kindSelect = h('select', null, ['highlight', 'note', 'strikeout'].map(function (kind) {
        return h('option', { value: kind }, t('daily.pdfAnnotKind.' + kind))
      }))
      var xInput = h('input', { type: 'number', min: '0', max: '1', step: '0.01', value: '0.1', class: 'w-70' })
      var yInput = h('input', { type: 'number', min: '0', max: '1', step: '0.01', value: '0.5', class: 'w-70' })
      var wInput = h('input', { type: 'number', min: '0', max: '1', step: '0.01', value: '0.6', class: 'w-70' })
      var hInput = h('input', { type: 'number', min: '0', max: '1', step: '0.01', value: '0.05', class: 'w-70' })
      var textInput = h('input', { type: 'text', placeholder: t('daily.pdfAnnotText') })
      showModal(t('daily.pdfAnnotate'), h('div', { class: 'stack' },
        h('p', { class: 'muted' }, t('daily.pdfAnnotateHint', { pages: totalPages })),
        h('div', { class: 'row' },
          h('label', { class: 'field' }, h('span', null, t('daily.pdfAnnotPage')), pageInput),
          h('label', { class: 'field' }, h('span', null, t('daily.pdfAnnotKindLabel')), kindSelect)),
        h('div', { class: 'row' },
          h('label', { class: 'field' }, h('span', null, 'x'), xInput),
          h('label', { class: 'field' }, h('span', null, 'y'), yInput),
          h('label', { class: 'field' }, h('span', null, 'w'), wInput),
          h('label', { class: 'field' }, h('span', null, 'h'), hInput)),
        h('label', { class: 'field' }, h('span', null, t('daily.pdfAnnotText')), textInput)), [
        { label: t('common.cancel'), kind: 'ghost' },
        {
          label: t('daily.pdfAnnotate'), kind: 'primary',
          onClick: function (close: () => void) {
            var page = Math.max(1, Math.floor(Number(pageInput.value) || 1))
            var paperW = 595
            var paperH = 842
            var rect = [
              Number(xInput.value) * paperW,
              (1 - Number(yInput.value)) * paperH,
              Number(wInput.value) * paperW,
              Number(hInput.value) * paperH,
            ]
            var annotation: Record<string, unknown> = {
              page: page, kind: kindSelect.value,
              x: rect[0], y: rect[1] - rect[3], width: rect[2], height: rect[3],
            }
            if (String(textInput.value || '').trim()) annotation.text = String(textInput.value).trim()
            runPdfAction('pdf/annotate', { annotations: [annotation] })
            close()
          },
        },
      ])
    }

    /**
     * PDF 签名：手写画板或上传签名图片，贴到指定页的右下角。
     * 只做图片签名，不做证书数字签名。
     */
    function openPdfSignDialog (): void {
      if (!D.pdfId) { toast(t('daily.pdfSelectFirst'), 'warn'); return }
      var canvas: any = h('canvas', { width: '420', height: '140', class: 'pdf-sign-canvas' })
      var signerInput = h('input', { type: 'text', placeholder: t('daily.pdfSigner') })
      var reasonInput = h('input', { type: 'text', placeholder: t('daily.pdfSignReason') })
      var pageInput = h('input', { type: 'number', min: '1', value: '1', class: 'w-70' })
      var fileInput = h('input', { type: 'file', accept: 'image/png' })
      var drawing = false
      var setup = function (): void {
        var context = canvas.getContext('2d')
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.strokeStyle = '#1d1d1f'
        context.lineWidth = 2.4
        context.lineCap = 'round'
      }
      setup()
      var pointOf = function (event: any): { x: number; y: number } {
        var rect = canvas.getBoundingClientRect()
        return { x: (event.clientX - rect.left) * canvas.width / rect.width, y: (event.clientY - rect.top) * canvas.height / rect.height }
      }
      canvas.onpointerdown = function (event: any) {
        drawing = true
        var context = canvas.getContext('2d')
        var point = pointOf(event)
        context.beginPath()
        context.moveTo(point.x, point.y)
      }
      canvas.onpointermove = function (event: any) {
        if (!drawing) return
        var context = canvas.getContext('2d')
        var point = pointOf(event)
        context.lineTo(point.x, point.y)
        context.stroke()
      }
      canvas.onpointerup = function () { drawing = false }
      fileInput.onchange = function () {
        var file = fileInput.files && fileInput.files[0]
        if (!file) return
        var reader = new FileReader()
        reader.onload = function () {
          var source = h('img', { src: String(reader.result || ''), class: 'pdf-sign-image' })
          var context = canvas.getContext('2d')
          source.onload = function () {
            context.fillStyle = '#ffffff'
            context.fillRect(0, 0, canvas.width, canvas.height)
            var scale = Math.min(canvas.width / source.naturalWidth, canvas.height / source.naturalHeight, 1)
            context.drawImage(source, 0, 0, source.naturalWidth * scale, source.naturalHeight * scale)
          }
        }
        reader.readAsDataURL(file)
      }
      showModal(t('daily.pdfSign'), h('div', { class: 'stack' },
        h('p', { class: 'muted' }, t('daily.pdfSignHint')),
        canvas,
        h('div', { class: 'row' },
          h('button', { class: 'btn small ghost', onclick: setup }, t('daily.pdfSignClear')),
          fileInput),
        h('div', { class: 'row' },
          h('label', { class: 'field' }, h('span', null, t('daily.pdfAnnotPage')), pageInput),
          h('label', { class: 'field' }, h('span', null, t('daily.pdfSigner')), signerInput),
          h('label', { class: 'field' }, h('span', null, t('daily.pdfSignReason')), reasonInput))), [
        { label: t('common.cancel'), kind: 'ghost' },
        {
          label: t('daily.pdfSign'), kind: 'primary',
          onClick: function (close: () => void) {
            runPdfAction('pdf/sign', {
              image: canvas.toDataURL('image/png'), page: Math.max(1, Number(pageInput.value) || 1),
              signer: String(signerInput.value || '').trim(), reason: String(reasonInput.value || '').trim(),
            })
            close()
          },
        },
      ])
    }

    async function removePdfDoc (id) {
      if (!(await confirmDialog(t('daily.pdfRemoveConfirm'), { confirmLabel: t('common.delete') }))) return
      api('pdf/remove', { id: id }).then(function () {
        if (D.pdfId === id) { D.pdfId = 0; D.pdfText = null; D.pdfPages = [] }
        toast(t('msg.saved'), 'ok')
        return loadPdfDocs(true)
      }).catch(reportError)
    }

    function mergePdfs () {
      if (D.pdfMergeIds.length < 2) { toast(t('daily.pdfMergeHint'), 'warn'); return }
      D.pdfBusy = true
      renderKeepScroll()
      api('pdf/merge', { ids: D.pdfMergeIds.slice(), name: 'merged.pdf' }).then(function () {
        D.pdfMergeIds = []
        toast(t('msg.saved'), 'ok')
        return loadPdfDocs(true)
      }).catch(reportError).then(function () {
        D.pdfBusy = false
        renderKeepScroll()
      })
    }

    function toggleMergeId (id) {
      var index = D.pdfMergeIds.indexOf(id)
      if (index >= 0) D.pdfMergeIds.splice(index, 1)
      else D.pdfMergeIds.push(id)
      render()
    }

    function formatBytes (value) {
      var size = Number(value) || 0
      if (size < 1024) return size + ' B'
      if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB'
      return (size / 1024 / 1024).toFixed(1) + ' MB'
    }

    function pdfPage () {
      void loadPdfDocs(false)
      if (D.pdfId) return pdfDetailPage()
      var docs = D.pdfDocs
      return dropTarget(h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.pdfTitle')),
          h('p', null, t('daily.pdfDesc'))),
        notice(),
        h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn primary', disabled: D.pdfBusy || D.pdfImporting, onclick: createBlankPdf }, t('daily.pdfNew')),
            h('label', { class: 'btn' },
              D.pdfImporting ? t('daily.pdfImporting') : t('daily.pdfOpen'),
              h('input', { type: 'file', accept: 'application/pdf,.pdf', multiple: true, style: 'display:none', onchange: function (event) { importPdfFiles(event.target.files); event.target.value = '' } })),
            h('button', { class: 'btn', disabled: D.pdfBusy || D.pdfMergeIds.length < 2, onclick: mergePdfs },
              t('daily.pdfMerge') + (D.pdfMergeIds.length ? ' (' + D.pdfMergeIds.length + ')' : '')))),
        h('div', { class: 'panel' },
          docs === null
            ? h('div', { class: 'muted' }, t('common.loading'))
            : docs.length
              ? h('div', { class: 'stack' }, docs.map(function (item) {
                return h('div', { class: 'row-between' },
                  h('label', { class: 'check-row' },
                    h('input', { type: 'checkbox', checked: D.pdfMergeIds.indexOf(item.id) >= 0, onchange: function () { toggleMergeId(item.id) } }),
                    h('a', { class: 'link', href: '#', onclick: function (event) { event.preventDefault(); openPdfDoc(item.id) } }, item.name),
                    h('span', { class: 'muted' }, ' · ' + t('daily.pdfPageCount', { count: item.pages }) + ' · ' + formatBytes(item.bytes)),
                    item.encrypted ? h('span', { class: 'pill' }, t('daily.pdfEncrypted')) : null),
                  h('span', null,
                    h('a', { class: 'btn small', href: '/api/intelligent-work/daily/download?what=pdf&id=' + item.id }, t('common.download')),
                    h('button', { class: 'btn small danger', onclick: function () { removePdfDoc(item.id) } }, t('common.delete'))))
              }))
              : emptyState(t('daily.pdfEmpty'), { desc: t('daily.pdfEmptyDesc') }))),
      importPdfFiles)
    }

    function pdfDetailPage () {
      var record = currentPdf()
      var pageCount = record ? record.pages : 0
      var pages: number[] = []
      for (var page = 1; page <= pageCount; page += 1) pages.push(page)
      var selected = D.pdfPages.length ? D.pdfPages : pages
      var text = D.pdfText || []
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, record ? record.name : t('daily.pdfTitle')),
          h('p', null, t('daily.pdfDetailDesc'))),
        notice(),
        h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn', onclick: function () { D.pdfId = 0; D.pdfText = null; D.pdfPages = []; render() } }, '← ' + t('home.back')),
            h('span', { class: 'spacer' }),
            h('button', { class: 'btn', disabled: D.pdfBusy, onclick: function () { D.pdfPages = selected.length === pageCount ? [] : pages.slice(); render() } }, selected.length === pageCount ? t('daily.pdfSelectNone') : t('daily.pdfSelectAll')),
            h('button', { class: 'btn primary', disabled: D.pdfBusy || !selected.length, onclick: function () { runPdfAction('pdf/organize') } }, t('daily.pdfOrganize')),
            h('button', { class: 'btn', disabled: D.pdfBusy || !selected.length, onclick: function () { runPdfAction('pdf/extract') } }, t('daily.pdfExtract')),
            h('button', { class: 'btn', disabled: D.pdfBusy, onclick: function () { exportSelectedJson(selected) } }, t('daily.pdfExportSelectedJson')),
            h('button', { class: 'btn', disabled: D.pdfBusy || !selected.length, onclick: function () { exportImagesOfPages(selected) } }, t('daily.pdfExportSelectedImages')),
            h('button', { class: 'btn', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/split') } }, t('daily.pdfSplit')),
            h('button', {
              class: 'btn danger', disabled: D.pdfBusy || !selected.length || selected.length === pageCount,
              onclick: async function () {
                if (!(await confirmDialog(t('daily.pdfDeleteSelectedConfirm'), { confirmLabel: t('common.delete') }))) return
                runPdfAction('pdf/delete-pages', { pages: selected })
              },
            }, t('daily.pdfDeleteSelected')))),
        h('div', { class: 'panel' },
          h('div', { class: 'toolbar' },
            h('span', { class: 'muted' }, t('daily.pdfConvertTitle')),
            h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { convertPdfTo('word') } }, t('daily.pdfToWord')),
            h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { convertPdfTo('excel') } }, t('daily.pdfToExcel')),
            h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { convertPdfTo('ppt') } }, t('daily.pdfToPpt')))),
        h('div', { class: 'panel' },
          h('h3', null, t('daily.pdfPagesTitle')),
          h('div', { class: 'pdf-page-grid' }, pages.map(function (page) {
            var on = selected.indexOf(page) >= 0
            return h('button', { class: 'pdf-page-chip' + (on ? ' active' : ''), onclick: function () { togglePdfPageInDetail(page) } }, String(page))
          }))),
        pdfToolsPanel(),
        pdfContentPanel(),
        pdfAdvancedPanel(),
        pdfInspectPanel(),
        pdfTextPanel())
    }

    /** 检索与对比：全文查找、范围内拆分、页码标签、附件提取、与另一份文档对比。 */
    function pdfInspectPanel () {
      var hits = D.pdfHits
      var diff = D.pdfCompare
      var labels = D.pdfLabels
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.pdfInspectTitle')),
        h('div', { class: 'toolbar' },
          h('input', { type: 'search', id: 'pdf-find', placeholder: t('daily.pdfFindPlaceholder'), 'aria-label': t('daily.pdfFind') }),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: function () {
              var el = document.getElementById('pdf-find') as any
              var query = el ? el.value : ''
              D.pdfBusy = true
              renderKeepScroll()
              api('pdf/find', { id: D.pdfId, query: query }).then(function (items) { D.pdfHits = items || [] }).catch(reportError).then(function () { D.pdfBusy = false; renderKeepScroll() })
            },
          }, t('daily.pdfFind')),
          h('input', { type: 'text', id: 'pdf-find-replace', placeholder: t('daily.pdfReplaceWith'), 'aria-label': t('daily.pdfReplaceWith') }),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: async function () {
              var findEl = document.getElementById('pdf-find') as any
              var replaceEl = document.getElementById('pdf-find-replace') as any
              var find = findEl ? String(findEl.value || '') : ''
              if (!find.trim()) { toast(t('daily.pdfFindPlaceholder'), 'error'); return }
              if (!(await confirmDialog(t('daily.pdfEditConfirm', { find: find.slice(0, 30) }), { confirmLabel: t('common.actionReplace') }))) return
              D.pdfBusy = true
              renderKeepScroll()
              api('pdf/edit-text', {
                id: D.pdfId, find: find, replace: replaceEl ? String(replaceEl.value || '') : '',
                pages: D.pdfPages,
              }).then(function (result: any) {
                toast(t('daily.pdfEdited', { count: (result && result.replaced) || 0 }), 'ok')
                D.pdfText = null
                loadPdfText(D.pdfId)
              }).catch(reportError).then(function () { D.pdfBusy = false; renderKeepScroll() })
            },
          }, t('daily.pdfEditText'))),
        hits
          ? h('div', { class: 'stack' }, hits.length
            ? hits.slice(0, 50).map(function (item) {
              return h('div', { class: 'row-between' }, h('span', { class: 'muted' }, t('daily.pdfPageLabel', { page: item.page }) + ' · ' + item.line), h('span', null, item.text))
            })
            : h('div', { class: 'muted' }, t('daily.pdfFindNone')))
          : null,
        h('div', { class: 'toolbar' },
          h('input', { type: 'text', id: 'pdf-ranges', placeholder: '1-3,5,8-', 'aria-label': t('daily.pdfRanges') }),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: function () {
              var el = document.getElementById('pdf-ranges') as any
              runPdfAction('pdf/split-ranges', { ranges: el ? el.value : '' })
            },
          }, t('daily.pdfSplitRanges')),
          h('input', { type: 'number', min: '1', id: 'pdf-compare-id', placeholder: t('daily.pdfCompareId'), class: 'w-110', 'aria-label': t('daily.pdfCompareId') }),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: function () {
              var el = document.getElementById('pdf-compare-id') as any
              var otherId = Number(el ? el.value : 0)
              D.pdfBusy = true
              renderKeepScroll()
              api('pdf/text-diff', { id: D.pdfId, otherId: otherId }).then(function (result) { D.pdfCompare = result }).catch(reportError).then(function () { D.pdfBusy = false; renderKeepScroll() })
            },
          }, t('daily.pdfCompare')),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: function () {
              var el = document.getElementById('pdf-compare-id') as any
              var otherId = Number(el ? el.value : 0)
              if (!otherId) { toast(t('daily.pdfCompareId'), 'error'); return }
              D.pdfBusy = true
              renderKeepScroll()
              api('pdf/text-diff', { id: D.pdfId, otherId: otherId }).then(function (result) {
                D.pdfCompare = Object.assign({}, result, {
                  sameText: result.same,
                  firstDiff: '逐行差异 ' + (result.addedLines + result.removedLines) + ' 处',
                })
              }).catch(reportError).then(function () { D.pdfBusy = false; renderKeepScroll() })
            },
          }, t('daily.pdfTextDiff')),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: async function () {
              if (!(await confirmDialog(t('daily.pdfOcrConfirm'), { confirmLabel: t('common.actionStart') }))) return
              runPdfAction('pdf/ocr', { pages: [] })
            },
          }, D.pdfBusy ? t('common.loading') : t('daily.pdfOcr')),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: function () {
              api('pdf/page-labels', { id: D.pdfId }).then(function (items) { D.pdfLabels = items || [] }).catch(reportError)
            },
          }, t('daily.pdfPageLabels')),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: function () {
              api('pdf/attachments/extract', { id: D.pdfId }).then(function (items) {
                (items || []).forEach(function (item) { downloadBlob(base64ToBlob(item.base64, 'application/octet-stream'), item.name) })
                toast(t('daily.pdfCreated', { count: (items || []).length }), 'ok')
              }).catch(reportError)
            },
          }, t('daily.pdfExtractAttachments')),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: function () {
              api('pdf/to-markdown', { id: D.pdfId }).then(function (result) {
                downloadBlob(new Blob([String((result && result.markdown) || '')], { type: 'text/markdown' }), currentPdfName() + '.md')
              }).catch(reportError)
            },
          }, t('daily.pdfToMarkdown')),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: function () {
              api('pdf/to-jsonl', { id: D.pdfId }).then(function (result) {
                downloadBlob(new Blob([String((result && result.jsonl) || '')], { type: 'application/x-ndjson' }), currentPdfName() + '.jsonl')
              }).catch(reportError)
            },
          }, t('daily.pdfToJsonl')),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: function () {
              api('pdf/to-tsv', { id: D.pdfId }).then(function (result) {
                downloadBlob(new Blob([String((result && result.tsv) || '')], { type: 'text/tab-separated-values' }), currentPdfName() + '.tsv')
              }).catch(reportError)
            },
          }, t('daily.pdfToTsv'))),
        diff
          ? h('div', { class: 'stack' },
            h('div', { class: 'notice' + (diff.sameText ? ' ok' : ' warn') },
              diff.sameText
                ? t('daily.pdfCompareSame')
                : t('daily.pdfCompareDiff', { detail: diff.firstDiff || '-' }) + ' · ' + t('daily.pdfComparePages', { left: diff.pages[0], right: diff.pages[1] })),
            Array.isArray(diff.entries)
              ? h('details', { class: 'pdf-text-page' },
                h('summary', null, t('daily.pdfTextDiff') + ' (' + diff.changedPages + ' / ' + diff.pages[0] + ')'),
                h('div', { class: 'stack' }, diff.entries.filter(function (entry: any) { return entry.status !== 'same' }).slice(0, 30).map(function (entry: any) {
                  return h('div', null,
                    h('strong', null, t('daily.pdfPageLabel', { page: entry.page }) + ' · ' + entry.status),
                    entry.lineChanges.slice(0, 20).map(function (change: any) {
                      return h('div', { class: 'pdf-diff-line pdf-diff-' + change.kind },
                        h('span', { class: 'pdf-diff-tag' }, change.kind === 'added' ? '+ ' : change.kind === 'removed' ? '− ' : '~ '),
                        'L' + change.line + '：' + String(change.before || change.after || '').slice(0, 80))
                    }))
                })),
                diff.truncated ? h('div', { class: 'muted' }, t('daily.pdfDiffTruncated')) : null)
              : null)
          : null,
        labels
          ? h('details', { class: 'pdf-text-page' },
            h('summary', null, t('daily.pdfPageLabels') + ' (' + labels.length + ')'),
            h('div', { class: 'muted' }, labels.join(' · ')))
          : null)
    }

    /** 页面工具：旋转、重排、拼版、缩放、海报切分。参数行内可调，动作逐个执行。 */
    function pdfToolsPanel () {
      var record = currentPdf()
      var paperOptions = ['A4', 'A3', 'A5', 'Letter', 'Legal', 'Tabloid'].map(function (name) { return h('option', { value: name }, name) })
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.pdfToolsTitle')),
        h('div', { class: 'toolbar' },
          h('span', { class: 'muted' }, t('daily.pdfInsertBlank')),
          h('input', {
            type: 'number', id: 'pdf-blank-after', min: '0', max: String((record && record.pages) || 1),
            value: String((record && record.pages) || 1), class: 'w-70', 'aria-label': t('daily.pdfInsertAfter'),
          }),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: function () {
              var el = document.getElementById('pdf-blank-after') as any
              var after = el ? Math.max(0, Number(el.value) || 0) : ((record && record.pages) || 0)
              runPdfAction('pdf/insert-blank', { after: after, count: 1 })
            },
          }, t('daily.pdfInsertAfterAction')),
          h('span', { class: 'muted' }, t('daily.pdfRotate')),
          [-90, 90, 180].map(function (angle) {
            return h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/rotate', { angle: angle }) } }, angle + '°')
          })),
        h('div', { class: 'toolbar' },
          h('span', { class: 'muted' }, t('daily.pdfReorder')),
          h('select', { onchange: function (event) { D.pdfSortMode = event.target.value } }, ['booklet', 'side-stitch', 'duplex', 'reverse', 'odd-even-split', 'odd-even-merge', 'remove-first', 'remove-last', 'remove-first-last', 'duplicate'].map(function (mode) {
            return h('option', { value: mode, selected: D.pdfSortMode === mode }, t('daily.pdfSort.' + mode))
          })),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/reorder', { mode: D.pdfSortMode }) } }, t('daily.pdfApply'))),        h('div', { class: 'toolbar' },
          h('span', { class: 'muted' }, t('daily.pdfNup')),
          h('input', { type: 'number', min: '1', max: '4', value: String(D.pdfNupCols), class: 'w-70', 'aria-label': t('daily.pdfCols'), onchange: function (event) { D.pdfNupCols = Number(event.target.value) || 2 } }),
          h('span', null, '×'),
          h('input', { type: 'number', min: '1', max: '4', value: String(D.pdfNupRows), class: 'w-70', 'aria-label': t('daily.pdfRows'), onchange: function (event) { D.pdfNupRows = Number(event.target.value) || 2 } }),
          h('select', { onchange: function (event) { D.pdfPaper = event.target.value } }, paperOptions),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/nup', { cols: D.pdfNupCols, rows: D.pdfNupRows, pageSize: D.pdfPaper }) } }, t('daily.pdfApply'))),
        h('div', { class: 'toolbar' },
          h('span', { class: 'muted' }, t('daily.pdfScale')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/scale', { pageSize: D.pdfPaper }) } }, t('daily.pdfScaleToPaper', { paper: D.pdfPaper })),
          [-1, -0.5, 0.5, 1].map(function (delta) {
            return h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/scale', { factor: Math.max(0.1, Math.min(4, D.pdfScaleFactor + delta)) }) } }, delta > 0 ? '+' + Math.round(delta * 100) + '%' : Math.round(delta * 100) + '%')
          }),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/poster', { cols: D.pdfNupCols, rows: D.pdfNupRows, pageSize: D.pdfPaper }) } }, t('daily.pdfPoster'))))
    }

    /** 高级工具：表单/注释/清理/修复/空白页/装订/长图/目录/附件/字段/图片。 */
    function pdfAdvancedPanel () {
      var info = D.pdfExtra || {}
      var bookmarks = info.bookmarks || []
      var attachments = info.attachments || []
      var fields = info.fields || []
      var section = function (title, items, renderItem) {
        return h('details', { class: 'pdf-text-page' },
          h('summary', null, title + ' (' + items.length + ')'),
          items.length
            ? h('div', null,
              h('div', { class: 'toolbar' },
                h('button', { class: 'btn small', onclick: function () { downloadJson(title, items) } }, t('daily.pdfExportJson'))),
              h('div', { class: 'stack' }, items.map(renderItem)))
            : h('div', { class: 'muted' }, t('common.none')))
      }
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.pdfAdvancedTitle')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/flatten') } }, t('daily.pdfFlatten')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/remove-annotations') } }, t('daily.pdfRemoveAnnots')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: openPdfAnnotateDialog }, t('daily.pdfAnnotate')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: openPdfSignDialog }, t('daily.pdfSign')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/clean') } }, t('daily.pdfClean')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/repair') } }, t('daily.pdfRepair')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/remove-blank-pages') } }, t('daily.pdfRemoveBlank'))),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/insert-blank-pages', { at: 1, count: 1 }) } }, t('daily.pdfInsertBlank')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/booklet', { sheet: D.pdfPaper }) } }, t('daily.pdfBooklet')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/single-page') } }, t('daily.pdfSinglePage')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/split-by-bookmarks') } }, t('daily.pdfSplitByBookmarks')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/export-images', { page: D.pdfPages.length ? D.pdfPages[0] : 1 }) } }, t('daily.pdfExportImages'))),
        section(t('daily.pdfOutline'), bookmarks, function (item) {
          return h('div', { class: 'row-between' },
            h('span', { style: 'padding-left:' + (item.level - 1) * 12 + 'px' }, item.title || t('common.none')),
            h('span', { class: 'muted' }, item.page ? t('daily.pdfPageLabel', { page: item.page }) : ''))
        }),
        section(t('daily.pdfAttachments'), attachments, function (item) {
          return h('div', { class: 'row-between' }, h('span', null, item.name), h('span', { class: 'muted' }, formatBytes(item.size)))
        }),
        section(t('daily.pdfFields'), fields, function (item) {
          return h('div', { class: 'row-between' }, h('span', null, item.name + ' · ' + item.type), h('span', { class: 'muted' }, item.value || t('common.none')))
        }),
        fields.length
          ? h('div', { class: 'toolbar' },
            h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/restyle-form') } }, t('daily.pdfRestyleForm')))
          : null)
    }

    /** 文字内容面板：加载中 / 逐页折叠 / 无可提取文字 三种状态。 */
    function pdfTextPanel () {
      var text = D.pdfText || []
      var body = D.pdfBusy && !text.length
        ? h('div', { class: 'muted' }, t('common.loading'))
        : text.length
          ? h('div', { class: 'stack' }, text.map(function (lines, index) {
            return h('details', { class: 'pdf-text-page' },
              h('summary', null, t('daily.pdfPageLabel', { page: index + 1 })),
              h('pre', { class: 'pdf-text' }, (lines || []).join(STRING_NEWLINE) || t('daily.pdfNoText')))
          }))
          : h('div', { class: 'muted' }, t('daily.pdfNoText'))
      return h('div', { class: 'panel' }, h('h3', null, t('daily.pdfTextTitle')), body)
    }

    /** 页选择：点页码切换选中；默认全选。 */
    function togglePdfPageInDetail (page) {
      var index = D.pdfPages.indexOf(page)
      if (index >= 0) D.pdfPages.splice(index, 1)
      else D.pdfPages.push(page)
      render()
    }

    /** 内容与元数据：水印、页眉、页码、裁剪、压缩、按大小拆分、元数据。 */
    function pdfContentPanel () {
      var info = D.pdfInfo || {}
      var rows = ['Title', 'Author', 'Subject', 'Keywords'].map(function (key) {
        return h('div', { class: 'row-between' },
          h('span', { class: 'muted' }, t('daily.pdfMeta.' + key)),
          h('span', null, info[key] || t('common.none')))
      })
      return h('div', { class: 'panel' },
        h('h3', null, t('daily.pdfContentTitle')),
        h('div', { class: 'toolbar' },
          h('input', { type: 'text', id: 'pdf-watermark', placeholder: t('daily.pdfWatermarkPlaceholder'), 'aria-label': t('daily.pdfWatermark') }),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { var el = document.getElementById('pdf-watermark') as any; runPdfAction('pdf/watermark', { text: el ? el.value : '' }) } }, t('daily.pdfWatermark'))),
        h('div', { class: 'toolbar' },
          h('input', { type: 'text', id: 'pdf-header', placeholder: t('daily.pdfHeaderPlaceholder'), 'aria-label': t('daily.pdfHeader') }),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { var el = document.getElementById('pdf-header') as any; runPdfAction('pdf/header', { text: el ? el.value : '' }) } }, t('daily.pdfHeader'))),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/page-numbers', { position: 'bottom' }) } }, t('daily.pdfPageNumbers')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/compress') } }, t('daily.pdfCompress')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/split-by-size', { sizeMb: 5 }) } }, t('daily.pdfSplitBySize')),
          h('button', { class: 'btn small', disabled: D.pdfBusy, onclick: function () { runPdfAction('pdf/crop', { box: { x: 0, y: 0, width: 420, height: 595 } }) } }, t('daily.pdfCropA5'))),
        h('div', { class: 'toolbar' },
          h('input', { type: 'text', id: 'pdf-meta-title', value: info.Title || '', placeholder: t('daily.pdfMeta.Title'), 'aria-label': t('daily.pdfMeta.Title') }),
          h('input', { type: 'text', id: 'pdf-meta-author', value: info.Author || '', placeholder: t('daily.pdfMeta.Author'), 'aria-label': t('daily.pdfMeta.Author') }),
          h('button', {
            class: 'btn small', disabled: D.pdfBusy,
            onclick: function () {
              var title = (document.getElementById('pdf-meta-title') as any).value
              var author = (document.getElementById('pdf-meta-author') as any).value
              runPdfAction('pdf/metadata', { metadata: { Title: title, Author: author } })
            },
          }, t('daily.pdfSaveMetadata'))),
        h('div', { class: 'stack' }, rows))
    }

    /** PDF 转 Office：转换为对应项目后在编辑器里直接打开。 */
    function convertPdfTo (target: string) {
      if (!D.pdfId || D.pdfBusy || D.pdfImporting) return
      D.pdfBusy = true
      D.error = ''
      renderKeepScroll()
      api('pdf/to-' + target, { id: D.pdfId }).then(function (result) {
        var doc = result && result.doc
        if (!doc || doc.id === undefined) throw new Error(t('daily.pdfConvertFailed'))
        D.pdfBusy = false
        D.pdfId = 0
        D.pdfPages = []
        D.pdfText = null
        D.pdfInfo = null
        var editor = target === 'word' ? wordEditor : target === 'excel' ? excelEditor : pptEditor
        D.page = target + '-project'
        if (editor && typeof editor.openById === 'function') editor.openById(doc.id)
        else render()
        var label = target === 'word' ? 'Word' : target === 'excel' ? 'Excel' : 'PPT'
        toast(t('daily.pdfConverted', { target: label }), 'ok')
      }).catch(function (error) {
        D.pdfBusy = false
        D.error = error && error.message ? error.message : String(error)
        reportError(error)
        renderKeepScroll()
      })
    }

    /* ------------------------------------------------ 总调度 */

    /* ------------------------------------------------ 编程 */

    function bi (value) {
      if (!value) return ''
      var zh = navigator.language && navigator.language.toLowerCase().indexOf('zh') === 0
      return zh ? value.zh : value.en
    }

    function wsJoin (base, name) {
      return base && base !== '.' ? base + '/' + name : name
    }

    function wsParent (path) {
      // 工作区根用 '.' 表示：上卷到根仍回到根，而不是空串。
      if (!path || path === '.') return '.'
      var index = path.lastIndexOf('/')
      return index < 0 ? '.' : path.slice(0, index)
    }

    /** 工作区目录列表的请求序号：早先发出的请求晚返回时丢弃，避免旧会话的目录覆盖新工程的树。 */
    var wsLoadSeq = 0

    /**
     * 会话工作区的目录列表：有绑定的工程时浏览工程目录，否则浏览当前 Agent 会话工作区。
     * sessionId 由宿主 postMessage 下发；空路径表示根目录，宿主不接受空串，用 '.' 指代。
     */
    function loadWorkspace (path) {
      var seq = ++wsLoadSeq
      var project = D.codeProject
      if (project && project.path) {
        D.wsBusy = true
        D.wsError = ''
        var base = path || '.'
        var target = base === '.' ? project.path : project.path.replace(/\\/g, '/') + '/' + base
        return api('workspace/list', { sessionId: D.sessionId || '', path: target }).then(function (result) {
          if (seq !== wsLoadSeq) return
          D.wsPath = result && typeof result.path === 'string' ? stripProjectPrefix(result.path) : base
          D.wsEntries = result && result.entries ? result.entries : []
          D.wsBusy = false
          renderKeepScroll()
        }).catch(function (error) {
          if (seq !== wsLoadSeq) return
          D.wsBusy = false
          D.wsError = error && error.message ? error.message : String(error)
          renderKeepScroll()
        })
      }
      if (!D.sessionId) {
        D.wsEntries = []
        D.wsText = ''
        D.wsFile = ''
        requestSession()
        return Promise.resolve()
      }
      D.wsBusy = true
      D.wsError = ''
      return api('workspace/list', { sessionId: D.sessionId, path: path || '.' }).then(function (result) {
        if (seq !== wsLoadSeq) return
        D.wsPath = result && typeof result.path === 'string' ? result.path : (path || '.')
        D.wsEntries = result && result.entries ? result.entries : []
        D.wsBusy = false
        renderKeepScroll()
      }).catch(function (error) {
        if (seq !== wsLoadSeq) return
        D.wsBusy = false
        D.wsError = error && error.message ? error.message : String(error)
        renderKeepScroll()
      })
    }

    /** 工程目录的绝对路径回显时去掉前缀，树里只显示相对路径。 */
    function stripProjectPrefix (value) {
      var project = D.codeProject
      if (!project || !project.path) return value
      var root = project.path.replace(/\\/g, '/').replace(/\/+$/, '')
      var path = String(value).replace(/\\/g, '/')
      if (path === root) return '.'
      return path.indexOf(root + '/') === 0 ? path.slice(root.length + 1) : path
    }

    /** 选中文件的一页文本；silent 刷新时只更新预览，不重建整页。右上角可按行过滤。 */
    function loadWorkspaceFile (path, silent?) {
      if (!path) return Promise.resolve()
      var project = D.codeProject
      // 工程目录浏览不依赖 Agent 会话；会话工作区仍需 sessionId。
      if (!project && !D.sessionId) return Promise.resolve()
      D.wsFile = path
      var target = project && project.path
        ? (path === '.' ? project.path : project.path.replace(/\\/g, '/') + '/' + path)
        : path
      return api('workspace/read', { sessionId: D.sessionId || '', path: target, limit: 400 }).then(function (result) {
        var text = result && typeof result.text === 'string' ? result.text : ''
        var changed = text !== D.wsText
        D.wsText = text
        D.wsError = ''
        if (silent && !changed) return
        var preview = document.getElementById('code-ws-preview')
        if (silent && preview) { paintWorkspaceText(preview); return }
        renderKeepScroll()
      }).catch(function (error) {
        D.wsError = error && error.message ? error.message : String(error)
        if (!silent) renderKeepScroll()
      })
    }

    /** 预览文本：按过滤词筛选行；过滤时禁用轮询刷新，避免把用户正在看的行冲掉。 */
    function paintWorkspaceText (node) {
      var filter = String(D.wsLogFilter || '').trim().toLowerCase()
      var text = D.wsText || ''
      if (filter) {
        var rows = text.split('\n').filter(function (line) { return line.toLowerCase().indexOf(filter) >= 0 })
        text = rows.join('\n')
        if (!text) text = t('daily.codeLogNoMatch') + '「' + D.wsLogFilter + '」'
      }
      node.textContent = text
      node.scrollTop = node.scrollHeight
    }

    /** 把一个运行暴露的本机端口放进内嵌预览（只允许 127.0.0.1）。 */
    function previewRun (run) {
      if (!run || !run.port) { toast(t('daily.codePreviewNoPort'), 'error'); return }
      D.codePreviewRunId = run.id
      D.codePreviewUrl = 'http://127.0.0.1:' + run.port + '/'
      renderKeepScroll()
    }

    /**
     * 自动预览：开启后，工程里最近一个带端口的运行（开发服务器）直接内嵌显示。
     * Agent 跑起 dev 服务、面板轮询刷新时，效果就自动出现在面板里。
     */
    function autoPreview (project) {
      if (!D.codeAutoPreview) return
      var runs = (D.codeRuns || []).filter(function (run) { return run.projectId === project.id && run.port })
      // 优先仍在运行的服务；都已结束时退回最近一次带端口的运行。
      var latest = runs.filter(function (run) { return run.status === 'running' })[0] || runs[0]
      if (!latest) return
      var url = 'http://127.0.0.1:' + latest.port + '/'
      if (D.codePreviewUrl === url) return
      D.codePreviewRunId = latest.id
      D.codePreviewUrl = url
    }

    function reloadPreview () {
      var frame = document.getElementById('code-preview-frame') as HTMLIFrameElement | null
      if (frame && D.codePreviewUrl) frame.src = D.codePreviewUrl
    }

    function clearPreview () {
      D.codePreviewRunId = 0
      D.codePreviewUrl = ''
      renderKeepScroll()
    }

    /**
     * 运行日志：按行过滤，可跟随最新输出；过滤词变化只重绘日志块，不重建整页。
     */
    function codeLogText () {
      var text = D.codeLog || ''
      var filter = String(D.codeLogFilter || '').trim().toLowerCase()
      if (!filter) return text
      var rows = text.split('\n').filter(function (line) { return line.toLowerCase().indexOf(filter) >= 0 })
      return rows.length ? rows.join('\n') : t('daily.codeLogNoMatch') + '「' + D.codeLogFilter + '」'
    }

    function paintCodeLog () {
      var node = document.getElementById('code-log-pre')
      if (!node) return
      node.textContent = codeLogText()
      if (D.codeLogFollow) node.scrollTop = node.scrollHeight
    }

    /** 详情区开合状态记在 D.codeOpen 里，重渲染后仍保留用户展开的面板。 */
    function codeDetails (title, content, open, key?) {
      var id = key || title
      if (D.codeOpen[id] === undefined) D.codeOpen[id] = Boolean(open)
      var attrs: Record<string, unknown> = { class: 'code-section' }
      if (D.codeOpen[id]) attrs.open = true
      attrs.ontoggle = function (event) { D.codeOpen[id] = Boolean(event.target && event.target.open) }
      return h('details', attrs, h('summary', null, title), h('div', { class: 'code-section-body' }, content))
    }

    /** 工作区路径面包屑：点某一段直接跳到那层目录。 */
    function wsBreadcrumb () {
      var path = D.wsPath && D.wsPath !== '.' ? D.wsPath : ''
      var parts = path ? path.split('/') : []
      var crumbs = [h('button', { class: 'crumb', onclick: function () { void loadWorkspace('.') } }, t('daily.codeSessionRoot'))]
      var acc = ''
      parts.forEach(function (part) {
        acc = acc ? acc + '/' + part : part
        var target = acc
        crumbs.push(h('span', { class: 'crumb-sep' }, '/'))
        crumbs.push(h('button', { class: 'crumb', onclick: function () { void loadWorkspace(target) } }, part))
      })
      return h('div', { class: 'code-crumbs' }, crumbs)
    }

    /** 空工作区：没有任何会话、也没有绑定工程时只显示一句说明，不渲染树和预览。 */
    function workspaceEmpty () {
      return h('div', { class: 'code-ws-empty' },
        h('p', { class: 'muted' }, t('daily.codeSessionEmptyHint')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn small primary', onclick: openAgentSession }, t('daily.codeNewSession')),
          h('button', { class: 'btn small', onclick: function () { requestSession(); renderKeepScroll() } }, t('daily.codeSessionRefresh'))))
    }

    function workspacePanel () {
      var entries = D.wsEntries || []
      var filter = String(D.wsFileFilter || '').trim().toLowerCase()
      var shown = filter
        ? entries.filter(function (entry) { return String(entry.name).toLowerCase().indexOf(filter) >= 0 })
        : entries
      // 打开时是空的：没有会话也没有工程，就不显示树。
      var empty = !D.sessionId && !D.codeProject && !entries.length && !D.wsError
      // 三栏工作台右栏（?view=workspace）只展示当前工程的文件；工程尚未匹配到时先给空态，等宿主推送 agent-context。
      var waitingProject = viewParam() === 'workspace' && !D.codeProject
      return h('div', { class: 'panel code-workspace' },
        h('div', { class: 'toolbar' },
          h('h3', null, t('daily.codeSessionTitle')),
          h('span', { class: 'muted code-path' }, D.codeProject ? D.codeProject.path : ''),
          h('span', { class: 'spacer' }),
          D.wsPath ? h('button', { class: 'btn small', onclick: function () { void loadWorkspace(wsParent(D.wsPath)) } }, t('daily.codeSessionUp')) : null,
          h('button', { class: 'btn small', disabled: D.wsBusy, onclick: function () { void loadWorkspace(D.wsPath) } }, t('daily.codeSessionRefresh'))),
        (empty || waitingProject)
          ? ((waitingProject || D.sessionId) ? workspaceEmpty() : h('p', { class: 'muted' }, t('daily.codeSessionNoSession')))
          : h('div', null,
            wsBreadcrumb(),
            D.wsError
              ? h('div', { class: 'notice error' }, D.wsError)
              : h('div', { class: 'code-session-body' },
                h('div', { class: 'code-session-tree' },
                  h('input', {
                    type: 'search',
                    class: 'code-session-filter',
                    placeholder: t('daily.codeSessionFilter'),
                    value: D.wsFileFilter,
                    oninput: function (event) { D.wsFileFilter = event.target.value; renderKeepScroll() },
                  }),
                  shown.length
                    ? shown.map(function (entry) {
                      var path = wsJoin(D.wsPath, entry.name)
                      return h('button', {
                        class: 'code-session-row' + (entry.type === 'directory' ? ' dir' : '') + (D.wsFile === path ? ' active' : ''),
                        onclick: function () {
                          if (entry.type === 'directory') { void loadWorkspace(path); return }
                          notifyFilePicked(path)
                          void loadWorkspaceFile(path)
                        },
                      },
                      h('span', null, (entry.type === 'directory' ? '▸ ' : '') + entry.name),
                      entry.size ? h('span', { class: 'muted' }, String(entry.size)) : null)
                    })
                    : h('p', { class: 'muted' }, filter ? t('daily.codeSessionNoMatch') : t('daily.codeSessionEmpty'))),
                h('div', { class: 'code-session-pane' },
                  h('div', { class: 'toolbar' },
                    h('span', { class: 'muted code-path ellipsis' }, D.wsFile || t('daily.codeSessionPick')),
                    h('span', { class: 'spacer' }),
                    D.wsFile ? h('button', { class: 'btn small', onclick: function () { copyText(D.wsText) } }, t('daily.codeCopyPath')) : null,
                    D.wsFile ? h('button', { class: 'btn small ghost', onclick: function () { D.wsFile = ''; D.wsText = ''; renderKeepScroll() }, 'aria-label': t('common.close') }, '×') : null),
                  h('pre', { class: 'code-session-preview', id: 'code-ws-preview' }, D.wsText || (D.wsFile ? t('common.loading') : t('daily.codeSessionPick')))))))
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

    /** 轮询刷新（每 2 秒）：更新运行状态并驱动自动预览，不重建正在进行的状态输入。 */
    function applyCodeState (state) {
      D.codeProjects = (state && state.projects) || []
      D.codeRuns = (state && state.runs) || []
      D.codeEnv = (state && state.env) || []
      D.codeCapabilities = (state && state.capabilities) || null
      if (D.codeProject) {
        var found = D.codeProjects.filter(function (project) { return project.id === D.codeProject.id })[0]
        if (found) D.codeProject = found
      }
      autoPreview(D.codeProject)
      renderKeepScroll()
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

    /** 读取工程绑定的 Superpowers 技能库与研发计划。 */
    function loadSuperpowers (projectId) {
      if (!projectId) return
      apiGet('code/superpowers/plans', { projectId: projectId }).then(function (state) {
        D.codeSkills = (state && state.skills) || []
        D.codePlans = (state && state.plans) || []
        if (!D.codeSkillId && D.codeSkills.length) D.codeSkillId = 'using-superpowers'
        if (!D.codePlanId && D.codePlans.length) {
          var active = D.codePlans.filter(function (plan) { return plan.status === 'active' })[0]
          D.codePlanId = active ? active.id : D.codePlans[0].id
        }
        if (D.codeProject && D.codeProject.id === projectId) renderKeepScroll()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      })
    }

    function replaceLocalPlan (plan) {
      if (!plan || !plan.id) return
      var list = Array.isArray(D.codePlans) ? D.codePlans.slice() : []
      var index = -1
      for (var i = 0; i < list.length; i += 1) if (list[i] && list[i].id === plan.id) index = i
      if (index >= 0) list[index] = plan
      else list.unshift(plan)
      D.codePlans = list
    }

    function pollCode () {
      if (D.page !== 'code') return
      var running = (D.codeRuns || []).some(function (run) { return run.status === 'running' })
      if (!running) return
      codePollTimer = setTimeout(function () {
        apiGet('code/state').then(function (state) {
          applyCodeState(state)
          scheduleCodePoll()
        }).catch(function () { scheduleCodePoll() })
      }, 2000)
    }

    function scheduleCodePoll () {
      stopCodePoll()
      pollCode()
    }

    function openCodeProject () {
      var path = String(D.codeProjectPath || '').trim()
      if (!path) { toast(t('daily.codePathRequired'), 'error'); return }
      D.codeBusy = true
      D.codeMessage = ''
      render()
      var name = String(D.codeProjectName || '').trim()
      api('code/project/open', name ? { path: path, name: name } : { path: path }).then(function (project) {
        D.codeProject = project
        D.codeProjectPath = ''
        D.codeProjectName = ''
        D.codeMenuOpen = false
        D.codeTab = 'workspace'
        D.codeLog = ''
        D.codeWorktrees = null
        D.wsPath = '.'
        D.wsFile = ''
        D.wsText = ''
        toast(t('daily.codeOpened'), 'ok')
        void loadWorkspace('.')
        // 工程即工作区：同步到 Agent 侧并打开会话，左侧列表随之切换到该目录。
        ensureAgentWorkspace(project.path, true)
        loadSuperpowers(project.id)
        return loadCode()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    /**
     * 采用一个工程作为当前工程并加载它的工作区、Git、产物、脚本与 Superpowers 数据。
     * @param project - 要采用的工程对象。
     * @param silent - 为 true 时只更新状态并重绘一次（宿主推送触发的自动跟随用）。
     */
    function adoptCodeProject (project, silent?) {
      D.codeProject = project
      D.codeLog = ''
      D.codeLogRunId = 0
      D.codeArtifacts = null
      D.codePackage = ''
      D.codeWechat = null
      D.codeAndroid = null
      D.codeGit = null
      D.codeGitDiff = ''
      D.codeWorktrees = null
      D.codeScripts = null
      D.codeScript = ''
      D.codeReverse = null
      D.codeReverseOpen = false
      D.codeReverseLoading = false
      D.codeReverseBusy = false
      D.codeReverseError = ''
      D.codeReverseTarget = ''
      D.codeReverseQuestion = ''
      D.codeReverseMode = 'auto'
      D.codeReversePrompt = ''
      D.codeSkills = null
      D.codePlans = null
      D.codeSkillId = ''
      D.codePlanId = 0
      D.codeVerifyCmd = {}
      D.codePlanBusy = false
      D.codePlanTitle = ''
      D.codePlanGoal = ''
      D.codePlanText = ''
      D.codePlanMode = 'inline'
      D.codeMessage = ''
      D.codeTab = 'workspace'
      D.wsPath = '.'
      D.wsFile = ''
      D.wsText = ''
      D.wsEntries = null
      D.apiTests = null
      D.apiTestRun = null
      D.apiTestRuns = null
      D.apiTestMessage = ''
      D.apiTestPath = 'demo.json'
      D.apiTestText = ''
      if (silent) renderKeepScroll()
      else render()
      void loadWorkspace('.')
      loadSuperpowers(project.id)
      loadArtifacts(project)
      loadGit(project)
      loadScripts(project)
      if (D.codeTab === 'reverse') loadCodeReverse()
      if (D.codeTab === 'apitest') loadApiTests(project)
    }

    /**
     * 用户在中栏选中 / 绑定工程：采用该工程，并让 Agent 左侧切到对应工作区并打开会话。
     * 这是唯一会让「工程 → Agent 工作区」发 ensure-workspace 的用户动作入口。
     * @param project - 选中的工程。
     */
    function selectCodeProject (project) {
      adoptCodeProject(project)
      ensureAgentWorkspace(project.path, true)
    }

    /** 在已加载的工程列表里按路径查找工程；没有匹配时返回 null。 */
    function findCodeProjectByPath (path) {
      var list = Array.isArray(D.codeProjects) ? D.codeProjects : []
      for (var i = 0; i < list.length; i += 1) {
        if (list[i] && samePath(list[i].path, path)) return list[i]
      }
      return null
    }

    /**
     * 防止 agent-context 连续下发时的重入：同一时刻只跑一次工程跟随，
     * 期间新来的请求只记一个待处理标记，结束后按最新 agentContext 再跑一次。
     */
    var syncingProjectPath = ''
    var pendingProjectSync = false

    /**
     * 按最新 agentContext 尝试采用匹配的工程。
     * @returns 是否已找到并处理（匹配到工程或已是该工程）。
     */
    function attemptSyncProjectToAgentWorkspace () {
      var latest = agentContext.workspacePath
      if (!latest || (D.codeProject && samePath(D.codeProject.path, latest))) return true
      var found = findCodeProjectByPath(latest)
      if (!found) return false
      if (D.codeProject && D.codeProject.id === found.id) {
        // 同一工程对象已采用：只补一次文件树加载（右栏初始可能是空树）。
        if (D.codeProject.path && !D.wsEntries) void loadWorkspace(D.wsPath || '.')
        return true
      }
      adoptCodeProject(found, true)
      return true
    }

    /**
     * 让中栏、右栏的当前工程跟随左栏 Agent 工作区：
     * 找到路径匹配的工程就采用它并重载文件树；找不到时保持现状（不清空）。
     * 工程列表还没加载时先取一次 code/state 再判断；本函数绝不回发 ensure-workspace，避免来回循环。
     */
    function syncProjectToAgentWorkspace () {
      var target = agentContext.workspacePath
      if (!target) return Promise.resolve()
      if (D.codeProject && samePath(D.codeProject.path, target)) return Promise.resolve()
      if (syncingProjectPath) { pendingProjectSync = true; return Promise.resolve() }
      var hadList = Array.isArray(D.codeProjects)
      syncingProjectPath = target
      var first = hadList ? Promise.resolve() : loadCode()
      return first.then(attemptSyncProjectToAgentWorkspace).then(function (matched) {
        // 列表可能是旧的（中栏刚新建 / 绑定工程）：未命中时重取一次再判断，仍不命中就保持现状。
        if (matched || !hadList) return null
        return loadCode().then(attemptSyncProjectToAgentWorkspace)
      }).catch(function () {
        return null
      }).finally(function () {
        syncingProjectPath = ''
        if (pendingProjectSync) {
          pendingProjectSync = false
          if (agentContext.workspacePath) void syncProjectToAgentWorkspace()
        }
      })
    }

    /* ------------------------------------------------ 逆向工程 MCP（REA） */

    var CODE_REVERSE_MODES = [
      ['auto', 'daily.codeReverseModeAuto'],
      ['binary', 'daily.codeReverseModeBinary'],
      ['javascript', 'daily.codeReverseModeJavascript'],
      ['android', 'daily.codeReverseModeAndroid'],
      ['archive', 'daily.codeReverseModeArchive'],
      ['managed', 'daily.codeReverseModeManaged'],
      ['compare', 'daily.codeReverseModeCompare'],
      ['crash', 'daily.codeReverseModeCrash'],
      ['runtime', 'daily.codeReverseModeRuntime'],
    ]

    function reverseStatusText (st) {
      if (!st || !st.managerAvailable) return t('daily.codeReverseStatusUnavailable')
      if (st.ready) return t('daily.codeReverseStatusReady')
      if (st.statusState === 'connecting') return t('daily.codeReverseStatusConnecting')
      if (st.statusState === 'failed' || st.statusState === 'error') return t('daily.codeReverseStatusFailed')
      if (st.external) return t('daily.codeReverseStatusExternal')
      if (st.statusState === 'waiting') return t('daily.codeReverseStatusWaiting')
      return t('daily.codeReverseStatusIdle')
    }

    function reverseStatusClass (st) {
      if (!st || !st.managerAvailable) return 'muted'
      if (st.ready) return 'status-completed'
      if (st.statusState === 'connecting' || st.statusState === 'waiting') return 'status-running'
      if (st.statusState === 'failed' || st.statusState === 'error') return 'status-failed'
      return 'muted'
    }

    function loadCodeReverse (force?) {
      if (D.codeReverseLoading && !force) return
      D.codeReverseLoading = true
      D.codeReverseError = ''
      apiGet('code/reverse/state').then(function (state) {
        D.codeReverse = state && typeof state === 'object' ? state : null
        if (D.codeTab === 'reverse' || D.codeReverseOpen) renderKeepScroll()
      }).catch(function (error) {
        D.codeReverseError = error && error.message ? error.message : String(error)
        if (D.codeTab === 'reverse' || D.codeReverseOpen) renderKeepScroll()
      }).finally(function () {
        D.codeReverseLoading = false
      })
    }

    function probeCodeReverse () {
      D.codeReverseBusy = true
      renderKeepScroll()
      api('code/reverse/probe', {}).then(function (res) {
        if (res && res.state) D.codeReverse = res.state
        var count = res && res.state && typeof res.state.toolCount === 'number' ? res.state.toolCount : 0
        toast(t('daily.codeReverseProbeOk', { count: count }), 'ok')
      }).catch(reportError).finally(function () {
        D.codeReverseBusy = false
        renderKeepScroll()
      })
    }

    function restartCodeReverse () {
      D.codeReverseBusy = true
      renderKeepScroll()
      api('code/reverse/restart', {}).then(function (res) {
        if (res && res.state) D.codeReverse = res.state
        toast(t('daily.codeReverseRestarted'), 'ok')
        loadCodeReverse(true)
      }).catch(reportError).finally(function () {
        D.codeReverseBusy = false
        renderKeepScroll()
      })
    }

    function copyReversePromptText (value) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(value).then(function () { toast(t('daily.codeReversePromptCopied'), 'ok') }).catch(function () { toast(value, 'ok') })
      } else {
        toast(value, 'ok')
      }
    }

    function copyReversePrompt (project) {
      var target = String(D.codeReverseTarget || (project && project.path) || '').trim()
      if (!target) { toast(t('daily.codeReverseTargetRequired'), 'error'); return }
      D.codeReverseBusy = true
      D.codeReverseError = ''
      renderKeepScroll()
      api('code/reverse/prompt', {
        projectId: project && project.id ? project.id : 0,
        targetPath: target,
        question: D.codeReverseQuestion || '',
        mode: D.codeReverseMode || 'auto',
      }).then(function (res) {
        var prompt = res && res.prompt ? String(res.prompt) : ''
        D.codeReversePrompt = prompt
        if (res && res.state) D.codeReverse = res.state
        if (prompt) copyReversePromptText(prompt)
      }).catch(function (error) {
        D.codeReverseError = error && error.message ? error.message : String(error)
        reportError(error)
      }).finally(function () {
        D.codeReverseBusy = false
        renderKeepScroll()
      })
    }

    function codeReversePanel (project) {
      var st = D.codeReverse
      var managerOk = Boolean(st && st.managerAvailable)
      var configured = Boolean(st && st.configured)
      var busy = D.codeReverseBusy || D.codeReverseLoading
      var hint = !st
        ? (D.codeReverseError || t('daily.codeReverseLoading'))
        : !managerOk
          ? t('daily.codeReverseNoManager')
          : st.external
            ? t('daily.codeReverseExternalHint')
            : st.ready
              ? t('daily.codeReverseReadyHint')
              : t('daily.codeReverseNotReadyHint', { detail: st.detail || st.message || st.statusState || 'connecting' })
      var command = st && st.command ? st.command + ' ' + (st.args || []).join(' ') : '—'
      return h('div', { class: 'code-reverse-panel' },
        h('div', { class: 'toolbar' },
          h('strong', null, t('daily.codeReverseTitle')),
          h('span', { class: 'pill ' + reverseStatusClass(st), id: 'code-reverse-status' }, reverseStatusText(st)),
          st && st.toolLoading ? h('span', { class: 'pill' }, t('daily.codeReverseOnDemand')) : null,
          st && st.toolCount ? h('span', { class: 'pill' }, t('daily.codeReverseTools', { count: st.toolCount })) : null,
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small', disabled: busy, onclick: function () { loadCodeReverse(true) } }, t('daily.codeReverseRefresh')),
          h('button', { class: 'btn small', id: 'code-reverse-probe', disabled: busy || !managerOk || !configured, onclick: probeCodeReverse }, t('daily.codeReverseProbe')),
          h('button', { class: 'btn small', id: 'code-reverse-restart', disabled: busy || !managerOk || !configured, onclick: restartCodeReverse }, t('daily.codeReverseRestart'))),
        h('div', { class: 'code-reverse-meta' },
          h('div', null, t('daily.codeReverseServer') + '：' + ((st && st.serverName) || 'rea')),
          h('div', null, t('daily.codeReverseCommand') + '：' + command)),
        h('div', { class: 'notice code-reverse-hint' + (managerOk && configured && !D.codeReverseError ? '' : ' warn') }, hint),
        st && st.ready === false && st.statusState === 'failed' && st.detail
          ? h('div', { class: 'notice error code-reverse-hint' }, st.detail)
          : null,
        D.codeReverseError ? h('div', { class: 'notice error code-reverse-hint' }, D.codeReverseError) : null,
        h('div', { class: 'code-reverse-form' },
          field(t('daily.codeReverseTarget'), 'code-reverse-target', h('input', {
            type: 'text',
            id: 'code-reverse-target',
            placeholder: t('daily.codeReverseTargetHint'),
            value: D.codeReverseTarget || (project && project.path) || '',
            class: 'grow-input',
            onchange: function (event) { D.codeReverseTarget = event.target.value },
          })),
          h('div', { class: 'toolbar' },
            field(t('daily.codeReverseMode'), 'code-reverse-mode', h('select', {
              id: 'code-reverse-mode',
              onchange: function (event) { D.codeReverseMode = event.target.value },
            }, CODE_REVERSE_MODES.map(function (item) {
              return h('option', { value: item[0], selected: (D.codeReverseMode || 'auto') === item[0] }, t(item[1]))
            }))),
            field(t('daily.codeReverseQuestion'), 'code-reverse-question', h('input', {
              type: 'text',
              id: 'code-reverse-question',
              placeholder: t('daily.codeReverseQuestionHint'),
              value: D.codeReverseQuestion,
              class: 'grow-input',
              onchange: function (event) { D.codeReverseQuestion = event.target.value },
            })),
            h('button', {
              class: 'btn primary',
              id: 'code-reverse-copy',
              disabled: D.codeReverseBusy,
              onclick: function () { copyReversePrompt(project) },
            }, t('daily.codeReverseCopyTask')))),
        D.codeReversePrompt
          ? h('div', null,
            h('div', { class: 'toolbar' },
              h('span', { class: 'muted' }, t('daily.codeReversePromptPreview')),
              h('span', { class: 'spacer' }),
              h('button', { class: 'btn small', onclick: function () { copyReversePromptText(D.codeReversePrompt) } }, t('daily.codeCopyPath'))),
            h('pre', { class: 'code-ux-preview code-reverse-prompt' }, D.codeReversePrompt))
          : null)
    }

    async function removeCodeProject (project) {
      if (!(await confirmDialog(t('daily.codeRemoveConfirm', { name: project.name }), { confirmLabel: t('common.delete') }))) return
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

    async function runCode (kind) {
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
      if (needsConfirm && !(await confirmDialog(t('daily.codeRunConfirm', { command: command }), { confirmLabel: t('common.actionRun') }))) return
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

    /* ------------------------------------------------ API/UI 测试框架（熔炼自 HttpRunner v5） */

    function loadApiTests (project) {
      if (!project) return
      apiGet('code/apitest/list', { projectId: project.id }).then(function (items) {
        D.apiTests = items || []
        renderKeepScroll()
      }).catch(function (error) {
        D.apiTests = []
        D.apiTestMessage = error && error.message ? error.message : String(error)
        renderKeepScroll()
      })
    }

    /** 打开一个用例文件：读取文本到编辑器，并刷新运行记录。 */
    function openApiTest (project, path) {
      if (!project || !path) return
      D.apiTestPath = path
      D.apiTestMessage = ''
      apiGet('code/apitest/read', { projectId: project.id, path: path }).then(function (result) {
        D.apiTestText = result && typeof result.text === 'string' ? result.text : ''
        render()
      }).catch(function (error) {
        D.apiTestMessage = error && error.message ? error.message : String(error)
        render()
      })
    }

    /** 新建一个默认模板用例（JSON），填入编辑器等待保存。 */
    function newApiTest (project) {
      D.apiTestMessage = ''
      if (!D.apiTests) loadApiTests(project)
      apiGet('code/apitest/template', { format: 'json' }).then(function (result) {
        D.apiTestPath = uniqueApiTestPath('demo.json')
        D.apiTestText = result && typeof result.text === 'string' ? result.text : ''
        render()
      }).catch(function (error) {
        D.apiTestMessage = error && error.message ? error.message : String(error)
        render()
      })
    }

    /** 生成不重名的默认文件名：demo.json → demo-2.json → demo-3.json。 */
    function uniqueApiTestPath (base) {
      var existing = (D.apiTests || []).map(function (item) { return item.path })
      if (existing.indexOf(base) < 0) return base
      var dot = base.lastIndexOf('.')
      var stem = dot > 0 ? base.slice(0, dot) : base
      var ext = dot > 0 ? base.slice(dot) : ''
      for (var index = 2; index < 1000; index += 1) {
        var candidate = stem + '-' + index + ext
        if (existing.indexOf(candidate) < 0) return candidate
      }
      return base
    }

    /** 保存编辑器里的用例文本到工程目录。 */
    function saveApiTest (project, thenRun?) {
      if (!project) return
      var path = String(D.apiTestPath || '').trim()
      if (!path) { toast(t('daily.apiTestPathRequired'), 'error'); return }
      if (!String(D.apiTestText || '').trim()) { toast(t('daily.apiTestTextRequired'), 'error'); return }
      D.apiTestBusy = true
      D.apiTestMessage = ''
      render()
      api('code/apitest/save', { projectId: project.id, path: path, text: D.apiTestText }).then(function (result) {
        D.apiTestMessage = t('daily.apiTestSaved', { path: result && result.path ? result.path : path })
        toast(D.apiTestMessage, 'ok')
        loadApiTests(project)
        if (thenRun) runApiTest(project, path)
      }).catch(function (error) {
        D.apiTestMessage = error && error.message ? error.message : String(error)
        toast(D.apiTestMessage, 'error')
      }).finally(function () {
        D.apiTestBusy = false
        render()
      })
    }

    /** 运行一个用例文件（path）或编辑器里的文本（runText=true 时先不保存直接跑文本）。 */
    function runApiTest (project, path, runText?) {
      if (!project) return
      var target = path || D.apiTestPath
      var body: Record<string, unknown> = { projectId: project.id }
      if (runText) {
        if (!String(D.apiTestText || '').trim()) { toast(t('daily.apiTestTextRequired'), 'error'); return }
        body.text = D.apiTestText
        body.format = /\.ya?ml$/i.test(String(target || '')) ? 'yaml' : 'json'
      } else {
        if (!target) { toast(t('daily.apiTestPathRequired'), 'error'); return }
        body.path = target
      }
      D.apiTestBusy = true
      D.apiTestMessage = ''
      render()
      api('code/apitest/run', body).then(function (record) {
        D.apiTestRun = record || null
        D.apiTestMessage = record && record.success ? t('daily.apiTestPassed') : t('daily.apiTestFailed')
        toast(D.apiTestMessage, record && record.success ? 'ok' : 'error')
        loadApiTestRuns(project)
      }).catch(function (error) {
        D.apiTestMessage = error && error.message ? error.message : String(error)
        toast(D.apiTestMessage, 'error')
      }).finally(function () {
        D.apiTestBusy = false
        render()
      })
    }

    function loadApiTestRuns (project) {
      if (!project) return
      apiGet('code/apitest/runs', { projectId: project.id }).then(function (items) {
        D.apiTestRuns = items || []
        renderKeepScroll()
      }).catch(function () {
        D.apiTestRuns = []
      })
    }

    function openApiTestRun (id) {
      apiGet('code/apitest/run-detail', { id: id }).then(function (record) {
        D.apiTestRun = record || null
        renderKeepScroll()
      }).catch(function (error) {
        D.apiTestMessage = error && error.message ? error.message : String(error)
        renderKeepScroll()
      })
    }

    function removeApiTest (project, path) {
      if (!project || !path) return
      confirmDialog(t('daily.apiTestRemoveConfirm', { path: path }), { confirmLabel: t('common.delete') }).then(function (ok) {
        if (!ok) return
        api('code/apitest/remove', { projectId: project.id, path: path }).then(function () {
          if (D.apiTestPath === path) { D.apiTestPath = ''; D.apiTestText = '' }
          toast(t('daily.apiTestRemoved'), 'ok')
          loadApiTests(project)
        }).catch(reportError)
      })
    }

    function clearApiTestRuns (project) {
      if (!project) return
      api('code/apitest/clear-runs', { projectId: project.id }).then(function () {
        D.apiTestRuns = []
        D.apiTestRun = null
        toast(t('daily.apiTestRunsCleared'), 'ok')
        renderKeepScroll()
      }).catch(reportError)
    }

    /** 把「用 daily_code_apitest 写并跑测试」的任务提示复制到剪贴板。 */
    function copyApiTestPrompt (project) {
      var prompt = t('daily.apiTestPrompt', { name: project.name, path: project.path, projectId: String(project.id) })
      copyCodeText(prompt)
    }

    /** 渲染一条运行结果：每步的状态、耗时、断言与错误。 */
    function apiTestRunView (record) {
      if (!record) return null
      var summary = record.summary || {}
      var details = Array.isArray(summary.details) ? summary.details : []
      return h('div', { class: 'panel code-apitest-result' },
        h('div', { class: 'toolbar' },
          h('strong', null, (record.success ? '✓ ' : '✗ ') + (record.name || t('daily.apiTestRunTitle'))),
          h('span', { class: 'pill ' + (record.success ? 'status-completed' : 'status-failed') },
            t('daily.apiTestSummary', { passed: String(summary.passed || 0), total: String(summary.total || 0), errors: String(summary.errors || 0) })),
          h('span', { class: 'muted' }, (record.elapsed_ms !== undefined ? String(record.elapsed_ms) : String(summary.elapsed_ms || 0)) + ' ms')),
        details.length
          ? h('div', null, details.map(function (step, stepIndex) {
            var response = step.response || {}
            return h('div', { class: 'code-apitest-step ' + (step.success ? 'pass' : 'fail') },
              h('div', { class: 'toolbar' },
                h('span', { class: 'pill ' + (step.success ? 'status-completed' : 'status-failed') }, step.success ? '✓' : '✗'),
                h('strong', null, String(step.name || ('#' + (stepIndex + 1)))),
                h('span', { class: 'muted' }, String(step.step_type || 'request')),
                step.response ? h('span', { class: 'pill' }, t('daily.apiTestStatusCode', { code: String(response.status_code) })) : null,
                h('span', { class: 'muted' }, String(step.elapsed_ms || 0) + ' ms')),
              step.request ? h('div', { class: 'muted code-path' }, String(step.request.method || '') + ' ' + String(step.request.url || '')) : null,
              step.error ? h('div', { class: 'notice error' }, step.error) : null,
              (step.validators && step.validators.length)
                ? h('div', null, step.validators.map(function (item) {
                  return h('div', { class: 'muted' },
                    (item.check_result ? '✓ ' : '✗ ') + item.check + ' ' + item.comparator + ' ' + JSON.stringify(item.expect_value) +
                    (item.check_result ? '' : '（实际 ' + JSON.stringify(item.actual_value) + '）') + (item.msg ? ' · ' + item.msg : ''))
                }))
                : null,
              step.export_vars && Object.keys(step.export_vars).length
                ? h('div', { class: 'muted' }, t('daily.apiTestExtracted') + '：' + JSON.stringify(step.export_vars))
                : null)
          }))
          : h('div', { class: 'muted' }, t('daily.apiTestNoSteps')))
    }

    function codeApiTestPanel (project) {
      var tests = D.apiTests
      var active = tests || []
      return h('div', { class: 'code-stack code-apitest' },
        h('div', { class: 'panel code-output-card' },
          h('div', { class: 'code-task-head' },
            h('strong', null, t('daily.apiTestTitle')),
            h('span', { class: 'muted' }, t('daily.apiTestHint')),
            h('span', { class: 'spacer' }),
            h('button', { class: 'btn small', disabled: D.apiTestBusy, onclick: function () { copyApiTestPrompt(project) } }, t('daily.apiTestCopyPrompt'))),
          D.apiTestMessage ? h('div', { class: 'notice', role: 'status' },
            D.apiTestMessage,
            h('button', { class: 'btn small', onclick: function () { D.apiTestMessage = ''; renderKeepScroll() } }, '×')) : null,
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn small', disabled: D.apiTestBusy, onclick: function () { loadApiTests(project) } }, t('common.refresh')),
            h('button', { class: 'btn small', disabled: D.apiTestBusy, onclick: function () { newApiTest(project) } }, t('daily.apiTestNew')),
            h('button', {
              class: 'btn small', disabled: D.apiTestBusy,
              onclick: function () { runApiTest(project, D.apiTestPath, true) },
            }, t('daily.apiTestRunText')),
            h('button', {
              class: 'btn small primary', disabled: D.apiTestBusy,
              onclick: function () { saveApiTest(project, true) },
            }, t('daily.apiTestSaveAndRun'))),
          active.length
            ? h('div', { class: 'code-apitest-files' }, active.map(function (item) {
              var isActive = item.path === D.apiTestPath
              return h('div', { class: 'row-between code-apitest-file' },
                h('button', {
                  class: 'link code-apitest-open' + (isActive ? ' active' : ''),
                  title: item.path,
                  onclick: function () { openApiTest(project, item.path) },
                }, item.path),
                h('div', { class: 'toolbar' },
                  h('span', { class: 'muted' }, String(item.size || 0) + ' B'),
                  h('button', {
                    class: 'btn small', disabled: D.apiTestBusy,
                    onclick: function () { openApiTest(project, item.path) },
                  }, t('daily.apiTestEdit')),
                  h('button', {
                    class: 'btn small', disabled: D.apiTestBusy,
                    onclick: function () { runApiTest(project, item.path) },
                  }, t('daily.apiTestRun')),
                  h('button', {
                    class: 'btn small danger', disabled: D.apiTestBusy,
                    onclick: function () { removeApiTest(project, item.path) },
                  }, t('common.delete'))))
            }))
            : h('div', { class: 'muted' }, tests === null ? t('common.loading') : t('daily.apiTestEmpty')),
          h('div', { class: 'toolbar' },
            field(t('daily.apiTestFilePath'), 'code-apitest-path', h('input', {
              type: 'text',
              id: 'code-apitest-path',
              placeholder: 'demo.json',
              value: D.apiTestPath,
              class: 'grow-input',
              onchange: function (event) { D.apiTestPath = event.target.value },
            })),
            h('button', { class: 'btn small', disabled: D.apiTestBusy, onclick: function () { saveApiTest(project) } }, t('daily.apiTestSave'))),
          h('textarea', {
            class: 'code-apitest-editor',
            id: 'code-apitest-text',
            rows: 12,
            spellcheck: false,
            placeholder: t('daily.apiTestEditorPlaceholder'),
            oninput: function (event) { D.apiTestText = event.target.value },
          }, D.apiTestText)),
        codeApiTestResultCard(),
        codeApiTestRunsCard(project))
    }

    function codeApiTestResultCard () {
      if (!D.apiTestRun) return h('div', { class: 'panel code-output-card' },
        h('div', { class: 'muted' }, t('daily.apiTestResultEmpty')))
      return h('div', { class: 'panel code-output-card' },
        h('div', { class: 'code-task-head' },
          h('strong', null, t('daily.apiTestResultTitle')),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: function () { D.apiTestRun = null; renderKeepScroll() } }, t('common.close'))),
        apiTestRunView(D.apiTestRun))
    }

    function codeApiTestRunsCard (project) {
      var runs = D.apiTestRuns
      return h('div', { class: 'panel code-output-card' },
        h('div', { class: 'code-task-head' },
          h('strong', null, t('daily.apiTestRunsTitle')),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small', disabled: D.apiTestBusy, onclick: function () { loadApiTestRuns(project) } }, t('daily.apiTestRefreshRuns')),
          h('button', { class: 'btn small', disabled: D.apiTestBusy, onclick: function () { clearApiTestRuns(project) } }, t('daily.apiTestClearRuns'))),
        runs === null
          ? h('div', { class: 'muted' }, t('common.loading'))
          : runs.length
            ? h('div', null, runs.slice(0, 20).map(function (item) {
              return h('div', { class: 'row-between code-apitest-run' },
                h('div', { style: 'min-width:0' },
                  h('strong', null, (item.success ? '✓ ' : '✗ ') + (item.name || t('daily.apiTestRunTitle'))),
                  h('div', { class: 'muted' }, '#' + String(item.id) + ' · ' + String(item.startedAt || '') + ' · ' + String(item.elapsed_ms || 0) + ' ms')),
                h('button', { class: 'btn small', onclick: function () { openApiTestRun(item.id) } }, t('daily.apiTestViewRun')))
            }))
            : h('div', { class: 'muted' }, t('daily.apiTestRunsEmpty')))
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
        D.codeMenuOpen = false
        D.codeTab = 'workspace'
        D.wsPath = '.'
        toast(t('daily.codeCreated'), 'ok')
        if (D.codeProject) { void loadWorkspace('.'); ensureAgentWorkspace(D.codeProject.path, true) }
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
        D.codeMenuOpen = false
        D.codeTab = 'workspace'
        D.wsPath = '.'
        toast(t('daily.codeCloned'), 'ok')
        if (D.codeProject) { void loadWorkspace('.'); ensureAgentWorkspace(D.codeProject.path, true) }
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

    /** iOS 设备操作共用的调用壳：成功把结果写回 D.codeIos，失败只提示不抛。 */
    function iosAction (project, action: string, body?, message?) {
      D.codeBusy = true
      D.codeMessage = message || ''
      render()
      var payload: Record<string, unknown> = { projectId: project.id }
      Object.keys(body || {}).forEach(function (key) { payload[key] = body[key] })
      api('code/ios/' + action, payload).then(function (result) {
        D.codeIos = result || null
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    function lookIos (project) { iosAction(project, 'look', {}, t('daily.codeIosLooking')) }
    function bootIos (project) { iosAction(project, 'boot', {}, t('daily.codeIosBooting')) }
    function installIos (project) { iosAction(project, 'open', { apkPath: '' }, t('daily.codeIosInstalling')) }
    function tapIos (project) {
      var x = Number(D.codeTapX)
      var y = Number(D.codeTapY)
      if (!Number.isFinite(x) || !Number.isFinite(y)) { toast(t('daily.codeAndroidCoords'), 'error'); return }
      iosAction(project, 'tap', { x: x, y: y })
    }
    function typeIos (project) {
      var text = D.codeTypeText.trim()
      if (!text) { toast(t('daily.codeAndroidTypeHint'), 'error'); return }
      iosAction(project, 'type', { text: text })
    }
    function keyIos (project, key) { iosAction(project, 'key', { key: key }) }
    function scrollIos (project, direction) { iosAction(project, 'scroll', { direction: direction }) }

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

    /** 一键装齐编程工具链：按环境缺项逐个安装，任一失败即停并保留已完成的部分。 */
    async function installAllCodeEnv () {
      var missing = (D.codeEnv || []).filter(function (item) { return item.installable && item.status !== 'ok' })
      if (!missing.length) { toast(t('daily.codeInstallAllNothing'), 'ok'); return }
      var names = missing.map(function (item) { return codeEnvLabel(item.id) }).join('、')
      if (!(await confirmDialog(t('daily.codeInstallAllConfirm', { names: names }), { confirmLabel: t('common.actionInstall') }))) return
      D.codeBusy = true
      D.codeMessage = t('daily.codeInstalling', { name: missing[0] ? codeEnvLabel(missing[0].id) : '' })
      render()
      var chain = Promise.resolve()
      missing.forEach(function (item) {
        chain = chain.then(function () {
          D.codeMessage = t('daily.codeInstalling', { name: codeEnvLabel(item.id) })
          render()
          return api('code/toolchain/install', { id: item.installable, confirm: true })
        })
      })
      chain.then(function () {
        toast(t('daily.codeInstallAllDone'), 'ok')
        return loadCode()
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    async function installCodeEnv (item) {
      var label = codeEnvLabel(item.id)
      var installId = item.installable
      if (!installId) return
      if (!(await confirmDialog(t('daily.codeInstallConfirm', { name: label }), { confirmLabel: t('common.actionInstall') }))) return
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

    function codeUxRequest (project) {
      var preset = D.codeTaskPreset || 'fix'
      var detail = D.codeTaskDetail.trim()
      var kind = project && project.kind ? String(project.kind) : ''
      var path = project && project.path ? String(project.path) : ''
      var lower = (kind + ' ' + path).toLowerCase()
      var stack = /flutter|dart/.test(lower) ? 'flutter'
        : /next\.?js|nextjs/.test(lower) ? 'nextjs'
          : /react/.test(lower) ? 'react'
            : /vue/.test(lower) ? 'vue'
              : /html|tailwind|web/.test(lower) ? 'html-tailwind' : ''
      var taskWord = preset === 'ui' ? 'modern polished user interface design tokens layout'
        : preset === 'feature' ? 'web application interface'
          : preset === 'fix' ? 'clean usable interface'
            : ''
      var query = [project && project.name ? String(project.name) : '', detail, taskWord, kind].filter(Boolean).join(' ').trim()
      return {
        query: query || 'modern web application',
        projectName: project && project.name ? String(project.name) : '',
        stack: stack,
      }
    }

    function codeUxParams (context) {
      var params: Record<string, unknown> = { query: context.query, projectName: context.projectName }
      if (context.stack) params.stack = context.stack
      return params
    }

    function copyCodeText (prompt) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(prompt).then(function () { toast(t('daily.codePromptCopied'), 'ok') }).catch(function () { toast(prompt, 'ok') })
      } else {
        toast(prompt, 'ok')
      }
    }

    function previewCodeUx (project) {
      var context = codeUxRequest(project)
      apiGet('ui-ux/guidance', codeUxParams(context)).then(function (res) {
        var guidance = res && res.guidance ? String(res.guidance) : ''
        showModal(t('daily.codeUxPreview'), h('pre', { class: 'code-ux-preview' }, guidance || t('daily.codeUxEmpty')),
          [{ label: t('common.close'), kind: 'ghost' }], true)
      }).catch(reportError)
    }

    /** 把 code/principles 的返回拼成可放进提示词的文本（ub-mode 在前，UX/IxD 在后）。 */
    function principlesBlock (res) {
      if (!res) return ''
      var parts: string[] = []
      if (res.ubMode) parts.push(String(res.ubMode))
      if (res.uxIxd) parts.push(String(res.uxIxd))
      return parts.join('\n\n')
    }

    /** 预览编程原则（ub-mode 工程原则 + UX/IxD 设计规范）。 */
    function previewCodePrinciples () {
      apiGet('code/principles').then(function (res) {
        var block = principlesBlock(res)
        showModal(t('daily.codePrinciplesPreview'),
          h('div', { class: 'code-principles-preview' },
            h('pre', { class: 'code-ux-preview' }, block || t('daily.codePrinciplesEmpty'))),
          [{ label: t('common.close'), kind: 'ghost' }], true)
      }).catch(reportError)
    }

    function copyCodePrompt (project) {
      var preset = D.codeTaskPreset || 'fix'
      var taskKey = 'daily.codeTask' + preset.charAt(0).toUpperCase() + preset.slice(1)
      var detail = D.codeTaskDetail.trim()
      var base = t('daily.codePrompt', { name: project.name, path: project.path }) + t(taskKey) + (detail ? '\n\n' + detail : '')
      // 编程原则（减少屎山代码 + 优化客户体验）：默认附带，可在「附带编程原则」里关闭。
      var principlesPromise = D.codeUsePrinciples === false
        ? Promise.resolve(null)
        : apiGet('code/principles').catch(function () { return null })
      var finishPrompt = function (text) {
        var withPrinciples = function (body) {
          principlesPromise.then(function (res) {
            var block = principlesBlock(res)
            copyCodeText(block ? body + '\n\n' + block : body)
          })
        }
        if (!D.codeSkillId && !D.codePlanId) { withPrinciples(text); return }
        var params: Record<string, unknown> = { projectId: project.id }
        if (D.codePlanId) params.planId = D.codePlanId
        if (D.codeSkillId) params.skillIds = [D.codeSkillId]
        apiGet('code/superpowers/prompt', params).then(function (res) {
          var extra = res && res.prompt ? String(res.prompt) : ''
          withPrinciples(extra ? text + '\n\n' + extra : text)
        }).catch(function () { withPrinciples(text) })
      }
      if (D.codeUseUx === false || preset === 'explain') {
        finishPrompt(base + '\n\n' + t('daily.codeUxOfflineHint'))
        return
      }
      var context = codeUxRequest(project)
      apiGet('ui-ux/guidance', codeUxParams(context)).then(function (res) {
        var guidance = res && res.guidance ? String(res.guidance) : ''
        finishPrompt(base + (guidance ? '\n\n' + guidance + '\n\n' + t('daily.codeUxFollowRule') : '\n\n' + t('daily.codeUxOfflineHint')))
      }).catch(function () {
        finishPrompt(base + '\n\n' + t('daily.codeUxOfflineHint'))
      })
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

    function skillPhaseLabel (phase) {
      var key = phase ? phase.charAt(0).toUpperCase() + phase.slice(1) : 'Discover'
      return t('daily.codeSkillPhase' + key)
    }

    function openSuperpowersSkillsDialog () {
      var show = function (skills) {
        var modal = showModal(t('daily.codeSkillLibrary'), h('div', { class: 'code-skill-list' },
          (skills || []).map(function (skill) {
            return h('details', { class: 'code-skill-card' },
              h('summary', null,
                h('strong', null, skill.name),
                ' ',
                h('span', { class: 'pill' }, skillPhaseLabel(skill.phase)),
                h('div', { class: 'muted' }, skill.summary)),
              h('div', { class: 'muted code-skill-triggers' }, t('daily.codeSkillTriggers') + '：' + (skill.triggers || []).join(' / ')),
              h('pre', { class: 'code-skill-content' }, skill.content || ''),
              h('div', { class: 'toolbar' },
                h('button', {
                  class: 'btn small primary',
                  onclick: function () {
                    D.codeSkillId = skill.id
                    modal.close()
                    toast(t('daily.codeSkillUsed', { name: skill.name }), 'ok')
                    renderKeepScroll()
                  },
                }, t('daily.codeUseSkill')),
                h('button', { class: 'btn small', onclick: function () { copyCodeText(skill.content || '') } }, t('daily.codeCopySkill'))))
          })), [{ label: t('common.close'), kind: 'ghost' }], true)
      }
      if (D.codeSkills && D.codeSkills.length) show(D.codeSkills)
      else apiGet('code/superpowers/skills').then(function (skills) {
        D.codeSkills = skills || []
        if (!D.codeSkillId && D.codeSkills.length) D.codeSkillId = 'using-superpowers'
        show(D.codeSkills)
      }).catch(reportError)
    }

    function openCreatePlanDialog (project) {
      var title = h('input', { type: 'text', class: 'grow-input', placeholder: t('daily.codeNewPlan'), value: '' })
      var goal = h('input', { type: 'text', class: 'grow-input', value: D.codeTaskDetail || '', placeholder: t('daily.codePlanGoal') })
      var planText = h('textarea', {
        class: 'code-plan-textarea', rows: '8',
        placeholder: '### Task 1: 添加功能\n- [ ] 先写失败测试\n- [ ] 最小实现并通过\nRun: npm test',
        'aria-label': t('daily.codePlanText'),
      })
      var mode = h('select', { class: 'grow-input', 'aria-label': t('daily.codePlanMode') }, [
        ['inline', t('daily.codePlanInline')],
        ['subagent', t('daily.codePlanSubagent')],
      ].map(function (item) { return h('option', { value: item[0] }, item[1]) }))
      var constraints = h('textarea', { class: 'code-plan-textarea', rows: '2', placeholder: t('daily.codePlanConstraints'), 'aria-label': t('daily.codePlanConstraints') })
      var review = h('textarea', { class: 'code-plan-textarea', rows: '2', placeholder: t('daily.codePlanReview'), 'aria-label': t('daily.codePlanReview') })
      showModal(t('daily.codeNewPlan'), h('div', { class: 'office-modal-grid code-plan-modal' },
        h('p', { class: 'muted' }, t('daily.codePlanHint')),
        field(t('daily.codePlanTitle'), 'code-plan-title', title),
        field(t('daily.codePlanGoal'), 'code-plan-goal', goal),
        field(t('daily.codePlanText'), 'code-plan-text', planText),
        field(t('daily.codePlanMode'), 'code-plan-mode', mode),
        field(t('daily.codePlanConstraints'), 'code-plan-constraints', constraints),
        field(t('daily.codePlanReview'), 'code-plan-review', review)), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('daily.codePlanCreate'), kind: 'primary', onClick: function (close: () => void) {
          if (D.codePlanBusy) return
          if (!String(title.value || '').trim() && !String(planText.value || '').trim()) {
            toast(t('daily.codePlanNeedTask'), 'error')
            return
          }
          D.codePlanBusy = true
          api('code/superpowers/plan/create', {
            projectId: project.id,
            title: String(title.value || '').trim() || t('daily.codeNewPlan'),
            goal: String(goal.value || '').trim(),
            planText: String(planText.value || ''),
            executionMode: String(mode.value || 'inline'),
            constraints: String(constraints.value || ''),
            reviewFocus: String(review.value || ''),
          }).then(function (plan) {
            D.codePlanBusy = false
            replaceLocalPlan(plan)
            D.codePlanId = plan.id
            close()
            toast(t('daily.codePlanCreated', { id: plan.id }), 'ok')
            render()
          }).catch(function (error) {
            D.codePlanBusy = false
            D.codeMessage = error && error.message ? error.message : String(error)
            toast(error && error.message ? error.message : String(error), 'error')
            reportError(error)
          })
        } },
      ], true)
    }

    function codePlanTaskRow (project, plan, task, runAction, updatePlan) {
      var statusKey = task.status === 'in_progress' ? 'InProgress' : task.status === 'done' ? 'Done' : task.status === 'blocked' ? 'Blocked' : 'Pending'
      var verifyKey = plan.id + ':' + task.id
      var initialCmd = Object.prototype.hasOwnProperty.call(D.codeVerifyCmd, verifyKey)
        ? D.codeVerifyCmd[verifyKey]
        : (task.testCommand || (project.scripts && project.scripts.test) || '')
      var verifyInput = h('input', {
        type: 'text', class: 'grow-input code-sp-verify-cmd',
        placeholder: t('daily.codeTaskVerifyPrompt'),
        value: initialCmd,
        onchange: function (event) { D.codeVerifyCmd[verifyKey] = event.target.value },
      })
      var verification = task.verification || null
      return h('div', { class: 'code-sp-task code-sp-task-' + task.status },
        h('div', { class: 'code-sp-task-head' },
          h('span', { class: 'pill code-sp-task-status-' + task.status }, t('daily.codeTaskStatus' + statusKey)),
          h('strong', null, task.id + ' · ' + task.title)),
        task.description ? h('div', { class: 'muted code-sp-task-desc' }, task.description) : null,
        task.files && task.files.length ? h('div', { class: 'muted' }, t('daily.codePlanFiles') + '：' + task.files.join('、')) : null,
        task.acceptance ? h('div', { class: 'muted' }, t('daily.codePlanAcceptance') + '：' + task.acceptance) : null,
        task.worktreePath ? h('div', { class: 'muted' }, t('daily.codePlanWorktree') + '：' + task.worktreePath) : null,
        task.status !== 'done'
          ? h('div', { class: 'toolbar code-sp-task-actions' },
            task.status !== 'in_progress' ? h('button', {
              class: 'btn small', disabled: D.codePlanBusy,
              onclick: function () {
                runAction('code/superpowers/task/start', { planId: plan.id, taskId: task.id }, function (res) {
                  if (res && res.plan) updatePlan(res.plan)
                })
              },
            }, t('daily.codeTaskStart')) : null,
            task.status !== 'in_progress' ? h('button', {
              class: 'btn small', disabled: D.codePlanBusy, title: t('daily.codeTaskStartWorktree'),
              onclick: function () {
                runAction('code/superpowers/task/start', { planId: plan.id, taskId: task.id, worktree: true }, function (res) {
                  if (res && res.plan) updatePlan(res.plan)
                  if (res && res.worktree && res.worktree.path) toast(t('daily.codeTaskWorktreeCreated', { path: res.worktree.path }), 'ok')
                })
              },
            }, t('daily.codeTaskStartWorktree')) : null,
            verifyInput,
            h('button', {
              class: 'btn small primary', disabled: D.codePlanBusy,
              onclick: function () {
                var command = String(verifyInput.value || '').trim() || task.testCommand || (project.scripts && project.scripts.test) || ''
                if (!command) { toast(t('daily.codeTaskVerifyPrompt'), 'error'); return }
                runAction('code/superpowers/task/verify', {
                  planId: plan.id, taskId: task.id, command: command, confirm: true,
                }, function (res) {
                  if (res && res.plan) updatePlan(res.plan)
                  var ok = Boolean(res && res.verification && res.verification.passed)
                  toast(t(ok ? 'daily.codeTaskVerified' : 'daily.codeTaskVerifyFailed'), ok ? 'ok' : 'error')
                })
              },
            }, D.codePlanBusy ? t('daily.codeTaskVerifyRunning') : t('daily.codeTaskVerify'))) : null,
        verification
          ? h('div', { class: 'code-sp-verification ' + (verification.passed ? 'pass' : 'fail') },
            h('div', null,
              h('strong', null, t(verification.passed ? 'daily.codeTaskVerified' : 'daily.codeTaskVerifyFailed')),
              ' ',
              h('span', { class: 'muted' }, verification.command + ' · exit ' + (verification.exitCode === null ? '-' : verification.exitCode))),
            h('details', null,
              h('summary', null, t('daily.codeTaskEvidence')),
              h('pre', { class: 'code-pre' }, verification.output || '')))
          : null)
    }

    function codeSuperpowersPanel (project) {
      var plans = Array.isArray(D.codePlans) ? D.codePlans : []
      var updatePlan = function (plan) {
        replaceLocalPlan(plan)
        if (plan && plan.id) D.codePlanId = plan.id
        renderKeepScroll()
      }
      var runAction = function (action, body, after) {
        if (D.codePlanBusy) return
        D.codePlanBusy = true
        D.codeMessage = ''
        renderKeepScroll()
        api(action, Object.assign({ projectId: project.id }, body || {})).then(function (res) {
          D.codePlanBusy = false
          if (after) after(res)
          renderKeepScroll()
        }).catch(function (error) {
          D.codePlanBusy = false
          D.codeMessage = error && error.message ? error.message : String(error)
          toast(D.codeMessage, 'error')
          reportError(error)
          renderKeepScroll()
        })
      }
      var copyPlanPrompt = function (plan) {
        var params: Record<string, unknown> = {
          projectId: project.id,
          planId: plan.id,
          skillIds: D.codeSkillId ? [D.codeSkillId] : ['using-superpowers'],
        }
        apiGet('code/superpowers/prompt', params).then(function (res) {
          copyCodeText(res && res.prompt ? String(res.prompt) : '')
        }).catch(reportError)
      }
      return h('div', { class: 'panel code-superpowers' },
        h('div', { class: 'code-task-head' },
          h('strong', null, t('daily.codeSuperpowers')),
          h('span', { class: 'muted' }, t('daily.codeSuperpowersHint')),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small', onclick: openSuperpowersSkillsDialog }, t('daily.codeSkillLibrary')),
          h('button', { class: 'btn small primary', disabled: D.codePlanBusy, onclick: function () { openCreatePlanDialog(project) } }, t('daily.codeNewPlan'))),
        plans.length
          ? h('div', { class: 'code-sp-plans' }, plans.map(function (plan) {
            var done = (plan.tasks || []).filter(function (task) { return task.status === 'done' }).length
            var total = (plan.tasks || []).length
            var statusKey = plan.status ? plan.status.charAt(0).toUpperCase() + plan.status.slice(1) : 'Draft'
            return h('details', { class: 'code-sp-plan', open: plan.status === 'active' || plan.status === 'draft' },
              h('summary', null,
                h('strong', null, '#' + plan.id + ' ' + plan.title),
                ' ',
                h('span', { class: 'pill code-sp-plan-status-' + plan.status }, t('daily.codePlanStatus' + statusKey)),
                h('span', { class: 'muted' }, t('daily.codePlanProgress', { done: done, total: total }) + ' · ' + t(plan.executionMode === 'subagent' ? 'daily.codePlanSubagent' : 'daily.codePlanInline'))),
              h('div', { class: 'code-sp-plan-body' },
                h('div', { class: 'code-sp-goal' }, plan.goal || ''),
                plan.constraints && plan.constraints.length
                  ? h('div', { class: 'muted' }, t('daily.codePlanConstraintsLabel') + '：' + plan.constraints.join('；'))
                  : null,
                plan.reviewFocus && plan.reviewFocus.length
                  ? h('div', { class: 'muted' }, t('daily.codePlanReviewLabel') + '：' + plan.reviewFocus.join('；'))
                  : null,
                h('div', { class: 'toolbar' },
                  plan.status === 'draft'
                    ? h('button', {
                      class: 'btn small', disabled: D.codePlanBusy,
                      onclick: function () {
                        runAction('code/superpowers/plan/update', { id: plan.id, status: 'active' }, function (updated) { if (updated) updatePlan(updated) })
                      },
                    }, t('daily.codePlanActivate'))
                    : null,
                  h('button', { class: 'btn small', onclick: function () { copyPlanPrompt(plan) } }, t('daily.codePlanCopyPrompt')),
                  h('button', {
                    class: 'btn small primary', disabled: D.codePlanBusy || plan.status === 'completed',
                    onclick: function () {
                      runAction('code/superpowers/plan/complete', { planId: plan.id }, function (updated) {
                        if (updated) updatePlan(updated)
                        toast(t('daily.codePlanCompleted'), 'ok')
                      })
                    },
                  }, t('daily.codePlanComplete')),
                  h('button', {
                    class: 'btn small danger', disabled: D.codePlanBusy,
                    onclick: async function () {
                      if (!(await confirmDialog(t('daily.codePlanRemoveConfirm', { title: plan.title }), { confirmLabel: t('common.delete') }))) return
                      runAction('code/superpowers/plan/remove', { id: plan.id }, function () {
                        D.codePlans = (D.codePlans || []).filter(function (item) { return item.id !== plan.id })
                        if (D.codePlanId === plan.id) D.codePlanId = D.codePlans.length ? D.codePlans[0].id : 0
                        toast(t('common.saved'), 'ok')
                      })
                    },
                  }, t('common.delete'))),
                (plan.tasks || []).length
                  ? h('div', { class: 'code-sp-tasks' }, plan.tasks.map(function (task) {
                    return codePlanTaskRow(project, plan, task, runAction, updatePlan)
                  }))
                  : h('div', { class: 'muted' }, t('daily.codePlanEmptyTasks'))))
          }))
          : h('p', { class: 'muted' }, t('daily.codeNoPlans')))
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
          h('label', { class: 'check-row code-ux-toggle', title: t('daily.codeUseUxHint') },
            h('input', {
              type: 'checkbox',
              id: 'code-use-ux',
              checked: D.codeUseUx !== false,
              onchange: function (event) { D.codeUseUx = event.target.checked },
            }),
            h('span', null, t('daily.codeUseUx'))),
          h('label', { class: 'check-row code-principles-toggle', title: t('daily.codeUsePrinciplesHint') },
            h('input', {
              type: 'checkbox',
              id: 'code-use-principles',
              checked: D.codeUsePrinciples !== false,
              onchange: function (event) { D.codeUsePrinciples = event.target.checked },
            }),
            h('span', null, t('daily.codeUsePrinciples'))),
          h('button', { class: 'btn', disabled: D.codeBusy, onclick: function () { previewCodeUx(project) } }, t('daily.codePreviewUx')),
          h('button', { class: 'btn', disabled: D.codeBusy, onclick: previewCodePrinciples }, t('daily.codePreviewPrinciples')),
          h('button', { class: 'btn primary', disabled: D.codeBusy, onclick: function () { copyCodePrompt(project) } }, t('daily.codeCopyTask'))),
        h('div', { class: 'toolbar code-task-superpowers' },
          field(t('daily.codeSkill'), 'code-task-skill',
            h('select', {
              id: 'code-task-skill',
              onchange: function (event) { D.codeSkillId = event.target.value },
            }, h('option', { value: '', selected: !D.codeSkillId }, t('daily.codeNoSkill')),
            (D.codeSkills || []).map(function (skill) {
              return h('option', { value: skill.id, selected: D.codeSkillId === skill.id }, skill.name)
            }))),
          field(t('daily.codePlanSelect'), 'code-task-plan',
            h('select', {
              id: 'code-task-plan',
              onchange: function (event) { D.codePlanId = Number(event.target.value) || 0 },
            }, h('option', { value: '0', selected: !D.codePlanId }, t('daily.codeNoPlan')),
            (D.codePlans || []).map(function (plan) {
              return h('option', { value: String(plan.id), selected: D.codePlanId === plan.id }, '#' + plan.id + ' ' + plan.title)
            }))),
          h('button', { class: 'btn small', onclick: openSuperpowersSkillsDialog }, t('daily.codeSkillLibrary'))))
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

    function loadWorktrees (project) {
      if (!project) return
      apiGet('code/worktrees', { projectId: project.id }).then(function (items) {
        D.codeWorktrees = items || []
        render()
      }).catch(function (error) {
        D.codeWorktrees = []
        D.codeMessage = error && error.message ? error.message : String(error)
        render()
      })
    }

    function createWorktree (project) {
      var name = String(D.worktreeName || '').trim()
      if (!name) { toast(t('daily.codeWorktreeNameRequired'), 'error'); return }
      if (D.worktreeLocation === 'custom' && !String(D.worktreeCustomDir || '').trim()) { toast(t('daily.codeWorktreeDirRequired'), 'error'); return }
      D.codeBusy = true
      render()
      api('code/worktree/create', {
        projectId: project.id,
        name: name,
        location: D.worktreeLocation,
        ...(D.worktreeLocation === 'custom' ? { customDir: String(D.worktreeCustomDir).trim() } : {}),
      }).then(function () {
        D.worktreeName = ''
        toast(t('daily.codeWorktreeCreated'), 'ok')
        return loadWorktrees(project)
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
    }

    async function removeWorktree (project, info) {
      if (!(await confirmDialog(t('daily.codeWorktreeRemoveConfirm', { path: info.path }), { confirmLabel: t('common.delete') }))) return
      D.codeBusy = true
      render()
      api('code/worktree/remove', { projectId: project.id, path: info.path, force: D.worktreeForce }).then(function () {
        toast(t('daily.codeWorktreeRemoved'), 'ok')
        return loadWorktrees(project)
      }).catch(function (error) {
        D.codeMessage = error && error.message ? error.message : String(error)
      }).finally(function () {
        D.codeBusy = false
        render()
      })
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
            h('pre', { style: 'white-space:pre-wrap;max-height:180px;overflow:auto;font-size:12px;margin-top:6px' }, D.codeGitDiff || t('daily.codeGitDiffEmpty')),
            codeWorktreeSection(project))
          : h('div', null,
            (D.codeGit && D.codeGit.error)
              ? h('div', { class: 'notice error has-actions', role: 'alert' },
                h('div', { class: 'notice-text' }, D.codeGit.error),
                h('div', { class: 'notice-actions' },
                  h('button', { class: 'btn small', onclick: function () { loadGit(project) } }, t('common.retry'))))
              : h('div', { class: 'muted' }, t('daily.codeGitNoRepo')),
            h('button', { class: 'btn small primary mt-8', disabled: D.codeBusy, onclick: function () { initGit(project) } }, t('daily.codeGitInit'))))
    }

    /** Git 工作树：列出已有工作树（主工作树不可删），可新建与删除。 */
    function codeWorktreeSection (project) {
      var items = D.codeWorktrees || []
      return h('div', { class: 'code-worktree-section', style: 'margin-top:12px' },
        h('div', { class: 'toolbar' },
          h('h4', { style: 'margin:0' }, t('daily.codeWorktrees')),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { D.codeWorktrees = null; loadWorktrees(project) } }, t('daily.codeGitRefresh'))),
        D.codeWorktrees === null
          ? h('div', { class: 'muted' }, t('daily.codeWorktreesHint'))
          : items.length
            ? h('div', null, items.map(function (info) {
              return h('div', { class: 'row-between', style: 'padding:4px 0' },
                h('div', { style: 'min-width:0' },
                  h('div', { class: 'code-path', title: info.path }, info.path),
                  h('div', { class: 'muted' }, (info.main ? t('daily.codeWorktreeMain') : (info.branch || t('daily.codeWorktreeDetached'))) + ' · ' + String(info.head || '').slice(0, 8))),
                info.main
                  ? null
                  : h('button', { class: 'btn small danger', disabled: D.codeBusy, onclick: function () { removeWorktree(project, info) } }, t('common.delete')))
            }))
            : h('div', { class: 'muted' }, t('daily.codeWorktreesEmpty')),
        h('div', { class: 'toolbar', style: 'margin-top:8px' },
          h('input', { type: 'text', id: 'worktree-name', placeholder: t('daily.codeWorktreeName'), value: D.worktreeName, onchange: function (event) { D.worktreeName = event.target.value } }),
          h('select', { id: 'worktree-location', 'aria-label': t('daily.codeWorktreeLocation'), onchange: function (event) { D.worktreeLocation = event.target.value; render() } },
            [['in_repo', t('daily.codeWorktreeInRepo')], ['sibling', t('daily.codeWorktreeSibling')], ['custom', t('daily.codeWorktreeCustom')]].map(function (item) {
              return h('option', { value: item[0], selected: D.worktreeLocation === item[0] }, item[1])
            })),
          D.worktreeLocation === 'custom'
            ? h('input', { type: 'text', id: 'worktree-dir', placeholder: t('daily.codeWorktreeCustomDir'), value: D.worktreeCustomDir, onchange: function (event) { D.worktreeCustomDir = event.target.value } })
            : null,
          h('label', { class: 'check', title: t('daily.codeWorktreeForceHint') },
            h('input', { type: 'checkbox', checked: D.worktreeForce, onchange: function (event) { D.worktreeForce = event.target.checked } }), t('daily.codeWorktreeForce')),
          h('button', { class: 'btn small primary', disabled: D.codeBusy, onclick: function () { createWorktree(project) } }, t('daily.codeWorktreeCreate'))))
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

    function codeIosPanel (project) {
      return h('div', { class: 'code-device-block' },
        h('div', { class: 'code-device-group' },
          h('div', { class: 'code-device-title' }, t('daily.codeIosGroupDevice')),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn', disabled: D.codeBusy, onclick: function () { lookIos(project) } }, t('daily.codeIosLook')),
            h('button', { class: 'btn', disabled: D.codeBusy, onclick: function () { bootIos(project) } }, t('daily.codeIosBoot')),
            h('button', { class: 'btn', disabled: D.codeBusy, onclick: function () { installIos(project) } }, t('daily.codeIosInstall')))),
        h('div', { class: 'muted mt-6' }, t('daily.codeIosHint')),
        D.codeIos ? h('div', { class: 'code-result' },
          h('div', { class: 'muted' }, t('daily.codeIosDevice', { device: D.codeIos.device || '-' }) + (D.codeIos.app ? ' · ' + D.codeIos.app : '')),
          D.codeIos.screenshot ? h('img', { src: artifactUrl(D.codeIos.screenshot), alt: t('daily.codeIosShotAlt'), class: 'code-shot' }) : null,
          (D.codeIos.ui && D.codeIos.ui.length)
            ? h('pre', { class: 'code-pre tall' }, D.codeIos.ui.join('\n'))
            : h('div', { class: 'muted' }, t('daily.codeIosNoUi')),
          h('div', { class: 'code-device-group' },
            h('div', { class: 'code-device-title' }, t('daily.codeIosGroupTap')),
            h('div', { class: 'toolbar' },
              h('input', { type: 'number', id: 'code-ios-tap-x', placeholder: 'x', 'aria-label': t('daily.codeAndroidX'), value: D.codeTapX, class: 'w-80', onchange: function (event) { D.codeTapX = event.target.value } }),
              h('input', { type: 'number', id: 'code-ios-tap-y', placeholder: 'y', 'aria-label': t('daily.codeAndroidY'), value: D.codeTapY, class: 'w-80', onchange: function (event) { D.codeTapY = event.target.value } }),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { tapIos(project) } }, t('daily.codeAndroidTap')),
              h('input', {
                type: 'text',
                id: 'code-ios-type-text',
                placeholder: t('daily.codeAndroidTypeHint'),
                'aria-label': t('daily.codeAndroidTypeHint'),
                value: D.codeTypeText,
                class: 'grow-input',
                onchange: function (event) { D.codeTypeText = event.target.value },
              }),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { typeIos(project) } }, t('daily.codeAndroidType')))),
          h('div', { class: 'code-device-group' },
            h('div', { class: 'code-device-title' }, t('daily.codeIosGroupKeys')),
            h('div', { class: 'toolbar' },
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { keyIos(project, 'home') } }, t('daily.codeAndroidHome')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { keyIos(project, 'back') } }, t('daily.codeAndroidBack')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { scrollIos(project, 'up') } }, t('daily.codeAndroidScrollUp')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { scrollIos(project, 'down') } }, t('daily.codeAndroidScrollDown'))))) : null)
    }

    function codeDevicePanel (project) {
      if (project.kind === 'miniprogram') return codeWechatPanel(project)
      if (project.kind === 'android' || project.kind === 'flutter') return codeAndroidPanel(project)
      if (project.kind === 'ios') return codeIosPanel(project)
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
      var running = (D.codeRuns || []).filter(function (run) { return run.projectId === project.id && run.status === 'running' })
      var git = D.codeGit || null
      return h('div', { class: 'code-workbench' },
        h('div', { class: 'panel code-project-head' },
          h('div', { class: 'code-project-top' },
            h('div', { class: 'code-project-title' },
              h('h3', null, project.name),
              h('div', { class: 'muted code-path', title: project.path }, project.path),
              h('div', { class: 'meta' },
                h('span', { class: 'pill' }, project.kind),
                project.packageManager ? h('span', { class: 'pill' }, project.packageManager) : null,
                (git && git.repo && git.branch) ? h('span', { class: 'pill' }, git.branch) : null,
                running.length ? h('span', { class: 'pill status-running' }, t('daily.codeRunningCount', { count: running.length })) : null)),
            h('div', { class: 'toolbar code-project-actions' },
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { D.codeProject = null; render() } }, t('daily.codeBackProjects')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { openProjectFolder(project) } }, t('daily.codeOpenFolder')),
              h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { renameCodeProject(project) } }, t('daily.codeRename')),
              h('button', { class: 'btn small danger', disabled: D.codeBusy, onclick: function () { removeCodeProject(project) } }, t('common.delete')))),
          primary.length ? h('div', { class: 'toolbar code-primary-actions' }, primary) : null,
          codeAlignmentStrip(project)),
        codeProjectTabs(project))
    }

    /**
     * 工程与 Agent 工作区的对齐提示：一致时只显示状态；不一致时给一键切换，
     * 并始终可以新开一个会话。宿主没回状态前显示「等待同步」。
     */
    function codeAlignmentStrip (project) {
      var aligned = workspaceAligned()
      var current = agentContext.workspacePath
      var hint = aligned === true
        ? t('daily.codeAlignOk')
        : aligned === false
          ? t('daily.codeAlignMismatch', { project: project.path, current: current || t('daily.codeAlignNone') })
          : t('daily.codeAlignUnknown')
      return h('div', { class: 'code-align' + (aligned === false ? ' warn' : '') },
        h('span', { class: 'pill ' + (aligned === true ? 'status-completed' : aligned === false ? 'status-warn' : 'muted') },
          aligned === true ? t('daily.codeAlignAligned') : aligned === false ? t('daily.codeAlignMisaligned') : t('daily.codeAlignPending')),
        h('span', { class: 'muted code-align-hint', title: hint }, hint),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn small', onclick: switchToAgentWorkspace }, t('daily.codeAlignSwitch')),
        h('button', { class: 'btn small', onclick: openAgentSession }, t('daily.codeNewSession')))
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
              h('span', { class: 'pill status-' + run.status }, t('daily.codeRunStatus' + run.status.charAt(0).toUpperCase() + run.status.slice(1))),
              port,
              run.port ? h('button', { class: 'btn small' + (D.codePreviewRunId === run.id ? ' primary' : ''), disabled: D.codeBusy, onclick: function () { previewRun(run) } }, t('daily.codePreviewOpen')) : null,
              run.port ? h('button', { class: 'btn small', disabled: D.codeBusy, onclick: function () { screenshotRun(run) } }, t('daily.codeWebScreenshot')) : null,
              h('button', { class: 'btn small', onclick: function () { showCodeLog(run) } }, t('daily.codeLog')),
              run.status === 'running' ? h('button', { class: 'btn small danger', disabled: D.codeBusy, onclick: function () { stopCodeRun(run) } }, t('daily.codeStop')) : null))
        })) : h('p', { class: 'muted' }, t('daily.codeNoRuns')),
        D.codePreviewUrl ? h('div', { class: 'panel code-preview mt-10' },
          h('div', { class: 'toolbar' },
            h('strong', null, t('daily.codePreviewTitle')),
            h('span', { class: 'muted code-path' }, D.codePreviewUrl),
            h('span', { class: 'spacer' }),
            h('label', { class: 'check' },
              h('input', {
                type: 'checkbox',
                checked: D.codeAutoPreview,
                onchange: function (event) {
                  D.codeAutoPreview = Boolean(event.target.checked)
                  if (!D.codeAutoPreview) { D.codePreviewUrl = ''; D.codePreviewRunId = 0 }
                  renderKeepScroll()
                },
              }), t('daily.codeAutoPreview')),
            h('a', { class: 'link', href: D.codePreviewUrl, target: '_blank', rel: 'noreferrer' }, t('daily.codePreviewExternal')),
            h('button', { class: 'btn small', onclick: reloadPreview }, t('daily.codePreviewReload')),
            h('button', { class: 'btn small ghost', onclick: clearPreview, 'aria-label': t('common.close') }, '×')),
          h('iframe', {
            id: 'code-preview-frame',
            class: 'code-preview-frame',
            src: D.codePreviewUrl,
            title: t('daily.codePreviewTitle'),
            sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals',
            referrerpolicy: 'no-referrer',
          })) : null,
        D.codeWebShot ? h('div', { class: 'panel mt-10' },
          h('div', { class: 'muted' }, D.codeWebShot.url || ''),
          h('img', { src: artifactUrl(D.codeWebShot.screenshot), alt: t('daily.codeWebShotAlt'), class: 'code-shot' })) : null,
        D.codeLog ? h('div', { class: 'panel code-log mt-10' },
          h('div', { class: 'toolbar' },
            h('strong', null, t('daily.codeLogTitle') + ' #' + D.codeLogRunId),
            field(t('daily.codeLogFilter'), 'code-log-filter', h('input', {
              type: 'search',
              id: 'code-log-filter',
              class: 'grow-input',
              placeholder: t('daily.codeLogFilterPlaceholder'),
              value: D.codeLogFilter,
              oninput: function (event) {
                D.codeLogFilter = event.target.value
                // 过滤时停止跟随，避免用户正在读的行被新输出冲掉。
                if (String(D.codeLogFilter).trim()) D.codeLogFollow = false
                paintCodeLog()
              },
            })),
            h('label', { class: 'check' },
              h('input', {
                type: 'checkbox',
                checked: D.codeLogFollow,
                onchange: function (event) { D.codeLogFollow = Boolean(event.target.checked); paintCodeLog() },
              }), t('daily.codeLogFollow')),
            h('span', { class: 'spacer' }),
            h('button', { class: 'btn small', onclick: function () { copyText(D.codeLog) } }, t('daily.codeCopyLog')),
            h('button', { class: 'btn small ghost', onclick: function () { D.codeLog = ''; D.codeLogRunId = 0; renderKeepScroll() }, 'aria-label': t('common.close') }, '×')),
          h('pre', { class: 'code-pre tall', id: 'code-log-pre' }, codeLogText())) : null)
    }

    function codeEnvPanel () {
      var items = D.codeEnv || []
      var missing = items.filter(function (item) { return item.status === 'missing' || item.status === 'warn' })
      var installable = missing.filter(function (item) { return item.installable })
      return h('div', null,
        h('p', { class: 'muted' }, t('daily.codeEnvHint')),
        h('div', { class: 'toolbar' },
          h('span', { class: 'pill status-' + (missing.length ? 'warn' : 'completed') }, t('daily.codeEnvSummary', { ok: items.length - missing.length, total: items.length })),
          h('button', { class: 'btn small', disabled: D.codeBusy, onclick: refreshCodeEnv }, t('daily.codeEnvRefresh')),
          installable.length ? h('button', { class: 'btn small primary', disabled: D.codeBusy, onclick: installAllCodeEnv }, t('daily.codeInstallAll', { count: installable.length })) : null),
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

    /** 工程按钮的下拉菜单：打开已有工程 / 新建工程 / 克隆仓库；点一项打开对应弹层。 */
    function codeProjectMenu () {
      if (!D.codeMenuOpen) return null
      var item = function (id, label, hint?) {
        return h('button', {
          class: 'code-menu-item',
          onclick: function () {
            D.codeMenuOpen = false
            if (id === 'open') openCodeProjectModal()
            else if (id === 'create') createCodeProjectModal()
            else cloneCodeProjectModal()
          },
        }, h('strong', null, label), hint ? h('span', { class: 'muted' }, hint) : null)
      }
      return h('div', { class: 'code-menu', role: 'menu' },
        item('open', t('daily.codeOpenExisting'), t('daily.codeOpenExistingHint')),
        item('create', t('daily.codeNewProjectTitle')),
        item('clone', t('daily.codeClone'), t('daily.codeCloneHint')))
    }

    /** 打开已有工程：填本机目录，可直接绑定。 */
    function openCodeProjectModal () {
      kit.showModal(t('daily.codeOpenExisting'),
        h('div', { class: 'code-modal-form' },
          directoryField(t('daily.codePath'), 'code-path', D.codeProjectPath, function (value) { D.codeProjectPath = value }, t('daily.codeOpenExistingHint')),
          field(t('daily.codeNewName'), 'code-project-name', h('input', {
            type: 'text',
            id: 'code-project-name',
            placeholder: t('daily.codeNewName'),
            value: D.codeProjectName,
            class: 'grow-input',
            onchange: function (event) { D.codeProjectName = event.target.value },
          }))),
        [
          { label: t('daily.codeOpen'), kind: 'primary', onClick: function (close) { close(); openCodeProject() } },
        ])
    }

    /** 新建工程：按模板建到指定目录。 */
    function createCodeProjectModal () {
      var templates = D.codeTemplates || []
      if (!D.codeNewTemplate && templates.length) D.codeNewTemplate = templates[0].id
      kit.showModal(t('daily.codeNewProjectTitle'),
        h('div', { class: 'code-modal-form' },
          field(t('daily.codeTemplate'), 'code-new-template', h('select', { id: 'code-new-template', onchange: function (event) { D.codeNewTemplate = event.target.value } },
            templates.map(function (item) {
              return h('option', { value: item.id, selected: D.codeNewTemplate === item.id }, item.name)
            }))),
          directoryField(t('daily.codeNewPath'), 'code-new-path', D.codeNewPath, function (value) { D.codeNewPath = value }),
          field(t('daily.codeNewName'), 'code-new-name', h('input', {
            type: 'text',
            id: 'code-new-name',
            placeholder: t('daily.codeNewName'),
            value: D.codeNewName,
            class: 'grow-input',
            onchange: function (event) { D.codeNewName = event.target.value },
          }))),
        [
          { label: t('daily.codeCreate'), kind: 'primary', onClick: function (close) { close(); createCodeProject() } },
        ])
    }

    /** 克隆仓库：填仓库地址和目标目录。 */
    function cloneCodeProjectModal () {
      kit.showModal(t('daily.codeClone'),
        h('div', { class: 'code-modal-form' },
          field(t('daily.codeCloneUrl'), 'code-clone-url', h('input', {
            type: 'text',
            id: 'code-clone-url',
            placeholder: 'https://github.com/owner/repo.git',
            value: D.codeCloneUrl,
            class: 'grow-input',
            onchange: function (event) { D.codeCloneUrl = event.target.value },
          })),
          directoryField(t('daily.codeClonePath'), 'code-clone-path', D.codeClonePath, function (value) { D.codeClonePath = value }),
          field(t('daily.codeNewName'), 'code-clone-name', h('input', {
            type: 'text',
            id: 'code-clone-name',
            placeholder: t('daily.codeNewName'),
            value: D.codeCloneName,
            class: 'grow-input',
            onchange: function (event) { D.codeCloneName = event.target.value },
          }))),
        [
          { label: t('daily.codeClone'), kind: 'primary', onClick: function (close) { close(); cloneCodeProject() } },
        ])
    }

    /** 已绑定工程列表；放在弹层里，避免入口页过长。 */
    function codeProjectsModal () {
      var projects = D.codeProjects || []
      kit.showModal(t('daily.codeProjects'),
        projects.length
          ? h('div', { class: 'code-project-list' }, projects.map(codeProjectRow))
          : h('p', { class: 'muted' }, t('daily.codeNoProjects')))
    }

    /** 工具链弹层：环境监测在工程右边，点开才显示明细。 */
    function codeEnvModal () {
      kit.showModal(t('daily.codeEnv'), codeEnvPanel(), [
        { label: t('daily.codeEnvRefresh'), onClick: function (close) { close(); refreshCodeEnv() } },
      ], true)
    }

    /** 三栏工作台用的子视图参数；普通打开时为空。 */
    function viewParam () {
      try {
        return new URLSearchParams(window.location.search).get('view') || ''
      } catch (error) {
        return ''
      }
    }

    /** 只渲染工作区块（右栏）：工作区树 + 文件预览。 */
    function workspaceOnly () {
      return workspacePanel()
    }

    /** 三栏工作台的中栏：工程按钮条 + 当前工程的页签内容。 */
    function projectOnly () {
      if (!D.codeProject) return codeHubView()
      return h('div', null,
        codeTopbar(),
        codeProjectTabs(D.codeProject))
    }

    /** 顶部工具条：工程按钮（下拉）在左，环境监测紧随其右，全部工程在右。 */
    function codeTopbar () {
      return h('div', { class: 'code-topbar' },
        h('div', { class: 'code-project-anchor' },
          h('button', {
            class: 'btn code-project-button',
            'aria-haspopup': 'menu',
            'aria-expanded': D.codeMenuOpen ? 'true' : 'false',
            onclick: function (event) {
              event.stopPropagation()
              D.codeMenuOpen = !D.codeMenuOpen
              renderKeepScroll()
            },
          }, '▦ ' + (D.codeProject ? D.codeProject.name : t('daily.codeProjectButton')) + ' ▾'),
          codeProjectMenu()),
        h('button', { class: 'btn small', title: t('daily.codeUsePrinciplesHint'), onclick: previewCodePrinciples }, '§ ' + t('daily.codePrinciples')),
        h('button', { class: 'btn small', onclick: codeEnvModal }, '⚙ ' + t('daily.codeEnv')))
    }

    function codePage () {
      var caps = D.codeCapabilities || {}
      return h('div', { class: 'page code-page' },
        h('section', { class: 'hero code-hero' },
          h('div', { class: 'code-hero-text' },
            h('h2', null, t('daily.codeWorkbench')),
            h('p', null, t('daily.codeDesc')),
            h('div', { class: 'meta' },
              h('span', { class: 'pill' }, caps.shell ? t('daily.codeShellOn') : t('daily.codeShellOff')),
              h('span', { class: 'pill' }, caps.env ? t('daily.codeEnvOn') : t('daily.codeEnvOff')))),
          h('button', { class: 'btn primary code-ai-cta', onclick: openAiCoding }, '✦ ' + t('daily.codeAiCoding'))),
        D.codeMessage ? h('div', { class: 'notice warn code-notice' }, D.codeMessage,
          h('button', { class: 'btn small', onclick: function () { D.codeMessage = ''; render() } }, '×')) : null,
        D.codeBusy ? h('div', { class: 'notice code-busy' }, t('daily.codeWorking')) : null,
        codeTopbar(),
        D.codeProject ? codeProjectPanel(D.codeProject) : codeHubView())
    }

    /** 「AI 编程」：在右侧栏打开三栏工作台（对话 | 工程运行 | 工作区），由宿主注册的页签渲染。 */
    function openAiCoding () {
      try {
        lastSessionId = ''
        if (!window.parent || window.parent === window) return
        var path = D.codeProject && D.codeProject.path ? D.codeProject.path : ''
        window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-ai-coding', path: path }, window.location.origin)
      } catch (error) {
        // 独立打开面板时没有宿主，忽略。
      }
    }

    /** 工程主标签：工作区 / 运行 / 设备预览 / AI 助手 / API 测试 / 版本管理 / 产物与打包 / 逆向工程。 */
    function codeMainTabs (project) {
      var tabs = [
        ['workspace', t('daily.codeTabWorkspace')],
        ['run', t('daily.codeTabRun')],
      ]
      if (codeDevicePanel(project)) tabs.push(['devices', t('daily.codeDevices')])
      tabs.push(['assistant', t('daily.codeTabAssistant')])
      tabs.push(['apitest', t('daily.codeTabApiTest')])
      tabs.push(['git', t('daily.codeGit')])
      tabs.push(['artifacts', t('daily.codeArtifactsSection')])
      tabs.push(['reverse', t('daily.codeReverse')])
      return tabs
    }

    /** 当前工程的页签栏与内容：一次只显示一个标签，避免多块面板堆成一长列。 */
    function codeProjectTabs (project) {
      var tabs = codeMainTabs(project)
      var current = D.codeTab
      if (!tabs.some(function (tab) { return tab[0] === current })) current = 'workspace'
      var body
      if (current === 'run') {
        body = h('div', { class: 'code-stack' },
          h('div', { class: 'panel code-output-card' },
            h('h4', { class: 'code-card-title' }, t('daily.codeScriptsSection')),
            codeScriptsPanel(project)),
          h('div', { class: 'panel code-output-card' },
            h('h4', { class: 'code-card-title' }, t('daily.codeRuns')),
            codeRunsPanel(project)))
      } else if (current === 'devices') {
        body = h('div', { class: 'panel code-output-card' }, codeDevicePanel(project))
      } else if (current === 'assistant') {
        body = h('div', { class: 'code-stack' },
          codeTaskPanel(project),
          codeSuperpowersPanel(project))
      } else if (current === 'apitest') {
        body = codeApiTestPanel(project)
      } else if (current === 'git') {
        body = h('div', { class: 'panel code-output-card' }, codeGitPanel(project))
      } else if (current === 'artifacts') {
        body = h('div', { class: 'panel code-output-card' }, codeArtifactsPanel(project))
      } else if (current === 'reverse') {
        body = h('div', { class: 'panel code-output-card' }, codeReversePanel(project))
      } else {
        body = workspacePanel()
      }
      return h('div', { class: 'code-main' },
        h('div', { class: 'code-main-tabs', role: 'tablist' },
          tabs.map(function (tab) {
            return h('button', {
              class: 'code-main-tab' + (tab[0] === current ? ' active' : ''),
              role: 'tab',
              'aria-selected': tab[0] === current ? 'true' : 'false',
              onclick: function () { switchCodeTab(tab[0]) },
            }, tab[1])
          })),
        h('div', { class: 'code-main-body' }, body))
    }

    /** 切换工程主标签：按需补齐该标签的数据。 */
    function switchCodeTab (tab) {
      D.codeTab = tab
      var project = D.codeProject
      if (project) {
        if (tab === 'git' && !D.codeGit) loadGit(project)
        if (tab === 'git' && D.codeWorktrees === null) loadWorktrees(project)
        else if (tab === 'artifacts' && !D.codeArtifacts) loadArtifacts(project)
        else if (tab === 'assistant' && !D.codePlans) loadSuperpowers(project.id)
        else if (tab === 'apitest') { loadApiTests(project); loadApiTestRuns(project) }
        else if (tab === 'reverse') loadCodeReverse()
        else if (tab === 'workspace' && !D.wsEntries) void loadWorkspace(D.wsPath || '.')
      }
      renderKeepScroll()
    }

    /** 未绑定工程：标签页切换三种入口（打开已有 / 新建 / 克隆），下方是本机工程列表。 */
    function codeHubView () {
      var projects = D.codeProjects || []
      var templates = D.codeTemplates || []
      var tab = D.codeHubTab === 'create' ? 'create' : D.codeHubTab === 'clone' ? 'clone' : 'open'
      var body
      if (tab === 'create') {
        if (!D.codeNewTemplate && templates.length) D.codeNewTemplate = templates[0].id
        body = h('div', { class: 'code-form' },
          field(t('daily.codeTemplate'), 'code-new-template', h('select', {
            id: 'code-new-template',
            onchange: function (event) { D.codeNewTemplate = event.target.value },
          }, templates.length
            ? templates.map(function (item) {
              return h('option', { value: item.id, selected: D.codeNewTemplate === item.id }, item.name)
            })
            : [h('option', { value: '' }, t('daily.codeTemplateEmpty'))])),
          directoryField(t('daily.codeNewPath'), 'code-new-path', D.codeNewPath, function (value) { D.codeNewPath = value }, t('daily.codeNewHint')),
          field(t('daily.codeNewName'), 'code-new-name', h('input', {
            type: 'text',
            id: 'code-new-name',
            placeholder: t('daily.codeNewName'),
            value: D.codeNewName,
            class: 'grow-input',
            onchange: function (event) { D.codeNewName = event.target.value },
          })),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn primary', disabled: D.codeBusy, onclick: createCodeProject }, t('daily.codeCreate'))))
      } else if (tab === 'clone') {
        body = h('div', { class: 'code-form' },
          field(t('daily.codeCloneUrl'), 'code-clone-url', h('input', {
            type: 'text',
            id: 'code-clone-url',
            placeholder: 'https://github.com/owner/repo.git',
            value: D.codeCloneUrl,
            class: 'grow-input',
            onchange: function (event) { D.codeCloneUrl = event.target.value },
          }), { hint: t('daily.codeCloneHint') }),
          directoryField(t('daily.codeClonePath'), 'code-clone-path', D.codeClonePath, function (value) { D.codeClonePath = value }),
          field(t('daily.codeNewName'), 'code-clone-name', h('input', {
            type: 'text',
            id: 'code-clone-name',
            placeholder: t('daily.codeNewName'),
            value: D.codeCloneName,
            class: 'grow-input',
            onchange: function (event) { D.codeCloneName = event.target.value },
          })),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn primary', disabled: D.codeBusy, onclick: cloneCodeProject }, t('daily.codeClone'))))
      } else {
        body = h('div', { class: 'code-form' },
          directoryField(t('daily.codePath'), 'code-path', D.codeProjectPath, function (value) { D.codeProjectPath = value }, t('daily.codeOpenExistingHint')),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn primary', disabled: D.codeBusy, onclick: openCodeProject }, t('daily.codeOpen')),
            h('button', { class: 'btn', disabled: D.codeBusy, onclick: function () { D.codeProjectPath = ''; loadCode() } }, t('daily.codeRefresh'))))
      }
      return h('div', { class: 'code-hub-layout' },
        h('div', { class: 'panel code-hub-card' },
          h('div', { class: 'code-main-tabs code-hub-tabs', role: 'tablist' },
            [['open', t('daily.codeOpenExisting')], ['create', t('daily.codeNewProjectTitle')], ['clone', t('daily.codeClone')]].map(function (item) {
              return h('button', {
                class: 'code-main-tab' + (item[0] === tab ? ' active' : ''),
                role: 'tab',
                'aria-selected': item[0] === tab ? 'true' : 'false',
                onclick: function () { switchCodeHubTab(item[0]) },
              }, item[1])
            })),
          h('div', { class: 'code-main-body' }, body)),
        h('div', { class: 'panel code-hub-list' },
          h('div', { class: 'code-list-title' }, t('daily.codeProjects')),
          projects.length
            ? h('div', { class: 'code-project-list' }, projects.map(codeProjectRow))
            : h('p', { class: 'muted' }, t('daily.codeNoProjects'))))
    }

    /** 切换工程入口标签：新建工程首次进入时拉一次模板。 */
    function switchCodeHubTab (tab) {
      D.codeHubTab = tab
      if (tab === 'create') loadTemplates()
      renderKeepScroll()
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
    // 选择器图块下方的节点数示例（根 + 各层分支），帮助区分相近结构。
    var MAP_STRUCTURE_NODES = {
      mindmap: 7,
      'logic-right': 5,
      'logic-left': 5,
      'org-down': 6,
      'org-up': 6,
      'tree-right': 5,
      'tree-left': 5,
      'brace-right': 5,
      'timeline-vertical': 5,
      'timeline-horizontal': 5,
      'fishbone-left': 6,
      unbalanced: 6,
    }
    // 主题色表镜像：面板是独立浏览器脚本，拿不到 src/daily/mindmap/theme.ts。
    // 与 theme.ts 的 THEME_SWATCHES 一一对应，改一处必须同步另一处（host 测试会逐色比对）。
    var MAP_THEME_SWATCHES = {
      dawn: {
        background: '#ffffff', rootFill: '#2f6fed', nodeFill: '#f2f5fb', text: '#1f2329',
        palette: ['#ff6b6b', '#ff9f69', '#4fb286', '#3fa9c9', '#6f8ef2', '#b07be0'],
      },
      classic: {
        background: '#ffffff', rootFill: '#3c3c3c', nodeFill: '#f6f1e8', text: '#2b2b2b',
        palette: ['#b5651d', '#6b8e23', '#4682b4', '#8b5a9e', '#c0392b', '#2e8b57'],
      },
      forest: {
        background: '#fbfdf9', rootFill: '#2f7d4f', nodeFill: '#eef6ea', text: '#1f2a1c',
        palette: ['#2f7d4f', '#7aa63b', '#3f8f7a', '#a3b545', '#558b2f', '#8bc34a'],
      },
      ocean: {
        background: '#f8fbfe', rootFill: '#0f6b8f', nodeFill: '#eaf4fa', text: '#17232e',
        palette: ['#0f6b8f', '#2e93b5', '#46b3a9', '#3f7fbf', '#6aa7d8', '#7fc8c0'],
      },
      mono: {
        background: '#ffffff', rootFill: '#333333', nodeFill: '#f1f1f1', text: '#202020',
        palette: ['#4a4a4a', '#6a6a6a', '#8a8a8a', '#a5a5a5', '#bfbfbf', '#d5d5d5'],
      },
      dark: {
        background: '#16181d', rootFill: '#5b8def', nodeFill: '#232833', text: '#e7e9ee',
        palette: ['#ff7a7a', '#ffb36b', '#5fd1a0', '#62c8e8', '#8d9cf5', '#c58cf0'],
      },
    }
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

    function bindMapCanvasOnce (box) {
      if (box.getAttribute('data-bound') === '1') return
      box.setAttribute('data-bound', '1')
      bindMapCanvas(box)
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
        svg.style.transform = 'translate(' + D.mapPanX + 'px,' + D.mapPanY + 'px)'
        svg.style.transformOrigin = '0 0'
      }
      bindMapCanvasOnce(box)
      highlightMapSelection()
    }

    /** 导图选中集合：主选中 + 多选补充，去重后返回。 */
    function mapSelection () {
      var list = [D.mapSelected].concat(D.mapSelectedIds || []).filter(Boolean)
      return list.filter(function (id, index) { return list.indexOf(id) === index })
    }

    function mapSetSelection (ids) {
      var unique = ids.filter(function (id, index) { return id && ids.indexOf(id) === index })
      D.mapSelected = unique[0] || ''
      D.mapSelectedIds = unique.slice(1)
    }

    /** 高亮当前选中节点：SVG 是后端渲染的静态图，这里只加描边不改结构。 */
    function highlightMapSelection () {
      var box = document.getElementById('mm-canvas')
      if (!box) return
      var ids = mapSelection()
      Array.prototype.forEach.call(box.querySelectorAll('[data-id]'), function (el) {
        var active = ids.indexOf(el.getAttribute('data-id')) >= 0
        var rect = el.querySelector('rect, ellipse')
        if (!rect) return
        if (active) {
          if (!rect.getAttribute('data-old-stroke')) {
            rect.setAttribute('data-old-stroke', rect.getAttribute('stroke') || '')
            rect.setAttribute('data-old-width', rect.getAttribute('stroke-width') || '')
          }
          rect.setAttribute('stroke', '#2f6fed')
          rect.setAttribute('stroke-width', '2.4')
        } else if (rect.getAttribute('data-old-stroke') !== null) {
          rect.setAttribute('stroke', rect.getAttribute('data-old-stroke') || '')
          rect.setAttribute('stroke-width', rect.getAttribute('data-old-width') || '')
          rect.removeAttribute('data-old-stroke')
          rect.removeAttribute('data-old-width')
        }
      })
    }

    // 自适应缩放的夹取范围：缩得太小看不清文字，放得太大又失去「一屏看全」的意义。
    var MAP_FIT_MIN = 0.4
    var MAP_FIT_MAX = 1.5

    /**
     * 自适应缩放：按画布可视区宽度与 SVG 自然宽度计算，夹在 [MAP_FIT_MIN, MAP_FIT_MAX]。
     * 容器还没布局（宽度为 0）或 SVG 没有自然宽度时回退为 1，避免除零。
     */
    function mapFitZoom () {
      var box = document.getElementById('mm-canvas')
      var svg = box ? box.querySelector('svg') : null
      var svgWidth = svg ? Number(svg.getAttribute('width')) || 0 : 0
      // .mm-canvas 自身带 12px 内边距，可视区取外层 wrap 的客户宽度。
      var wrap = box ? box.parentElement : null
      var viewWidth = wrap ? wrap.clientWidth : 0
      if (!(svgWidth > 0) || !(viewWidth > 0)) return 1
      return Math.min(MAP_FIT_MAX, Math.max(MAP_FIT_MIN, viewWidth / svgWidth))
    }

    /** 「适配」：按容器宽度重新计算缩放，并把平移归零。 */
    function fitMap () {
      D.mapZoom = mapFitZoom()
      D.mapPanX = 0
      D.mapPanY = 0
      paintMapSvg()
    }

    /**
     * 以画布视口中心为锚点缩放：中心下的内容保持不动（工具栏 +/- 用）。
     * 锚点与 mapLocalPoint 同一坐标系（画布边框盒），并已扣除滚动，缩放前后视口中心不变。
     */
    function mapZoomCenter (factor) {
      var box = document.getElementById('mm-canvas')
      if (!box) { mapZoomAt(factor, 0, 0); return }
      var wrap = box.parentElement
      var boxRect = box.getBoundingClientRect()
      if (!wrap) { mapZoomAt(factor, boxRect.width / 2, boxRect.height / 2); return }
      var wrapRect = wrap.getBoundingClientRect()
      mapZoomAt(factor, wrapRect.left + wrap.clientWidth / 2 - boxRect.left, wrapRect.top + wrap.clientHeight / 2 - boxRect.top)
    }

    /** 以画布内某点为中心缩放，保持该点下的内容不动。 */
    function mapZoomAt (factor, localX, localY) {
      var next = Math.min(3, Math.max(0.3, D.mapZoom * factor))
      var ratio = next / D.mapZoom
      D.mapPanX = localX - (localX - D.mapPanX) * ratio
      D.mapPanY = localY - (localY - D.mapPanY) * ratio
      D.mapZoom = next
      var box = document.getElementById('mm-canvas')
      var svg = box ? box.querySelector('svg') : null
      if (svg) {
        var width = Number(svg.getAttribute('width')) || 0
        if (width > 0) svg.style.width = (width * D.mapZoom) + 'px'
        svg.style.transform = 'translate(' + D.mapPanX + 'px,' + D.mapPanY + 'px)'
      } else {
        paintMapSvg()
      }
    }

    function mapLocalPoint (event, box) {
      var rect = box.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }

    /**
     * 屏幕坐标 → SVG 用户坐标：走 getScreenCTM，自动包含 viewBox、尺寸缩放与 CSS 变换。
     * 不支持 SVGPoint 的运行时退回「减去画布包围盒」的近似换算。
     */
    function mapSvgPoint (event, box) {
      var svg = box.querySelector('svg') as any
      if (svg && typeof svg.createSVGPoint === 'function' && typeof svg.getScreenCTM === 'function') {
        var point = svg.createSVGPoint()
        point.x = event.clientX
        point.y = event.clientY
        var matrix = svg.getScreenCTM()
        if (matrix) {
          var mapped = point.matrixTransform(matrix.inverse())
          return { x: mapped.x, y: mapped.y }
        }
      }
      var rect = box.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }

    function mapNodeRects (box) {
      // 节点 data-x/y 是 SVG 组内局部坐标；外层 <g> 有 translate(offsetX offsetY)，
      // 换算成 SVG 根坐标（与 mapSvgPoint 同一坐标系）才能正确命中。
      var wrapper = box.querySelector('[data-mm-offset-x]')
      var offX = wrapper ? Number(wrapper.getAttribute('data-mm-offset-x')) || 0 : 0
      var offY = wrapper ? Number(wrapper.getAttribute('data-mm-offset-y')) || 0 : 0
      var rows: any[] = []
      Array.prototype.forEach.call(box.querySelectorAll('[data-id]'), function (el) {
        rows.push({
          id: el.getAttribute('data-id'),
          x: (Number(el.getAttribute('data-x')) || 0) + offX,
          y: (Number(el.getAttribute('data-y')) || 0) + offY,
          w: Number(el.getAttribute('data-w')) || 0,
          h: Number(el.getAttribute('data-h')) || 0,
        })
      })
      return rows
    }

    function mapHitTest (box, svgX, svgY, excludeId?) {
      var rows = mapNodeRects(box)
      for (var i = rows.length - 1; i >= 0; i -= 1) {
        var r = rows[i]
        if (excludeId && r.id === excludeId) continue
        if (svgX >= r.x && svgX <= r.x + r.w && svgY >= r.y && svgY <= r.y + r.h) return r
      }
      return null
    }

    /** 自由主题（根节点的 detached 子项）才支持自由摆放：布局只对它们读取 position。 */
    function isDetachedTopic (id) {
      var sheet = currentSheet()
      if (!sheet || !sheet.root) return false
      return (sheet.root.detached || []).some(function (node) { return node && node.id === id })
    }

    function inlineRenameMap (id, text) {
      D.mapRenameId = id
      D.mapRenameText = text || ''
      render()
      var input = document.getElementById('mm-inline-input') as HTMLInputElement | null
      if (input) { input.focus(); input.select() }
    }

    function commitMapRename () {
      if (!D.mapRenameId) return
      var id = D.mapRenameId
      var text = D.mapRenameText
      D.mapRenameId = ''
      D.mapRenameText = ''
      void applyMapOps([{ op: 'update', id: id, patch: { text: text } }], t('daily.mindmapUpdated'))
    }

    function bindMapCanvas (box) {
      var drag: any = null
      var marquee: any = null
      var panning: any = null
      box.addEventListener('click', function (event) {
        if (box.getAttribute('data-suppress') === '1') { box.setAttribute('data-suppress', '0'); return }
        var target = event.target as any
        var holder = target && target.closest ? target.closest('[data-id]') : null
        if (!holder) {
          // 空白处双击：在最接近的节点下新增子节点；单击只做取消选择。
          if (event.detail >= 2 && D.mapDoc) {
            var svg = box.querySelector('svg')
            if (svg) {
              var svgPoint = mapSvgPoint(event, box)
              var nearest = mapHitTest(box, svgPoint.x, svgPoint.y) || mapNodeRects(box)[0]
              if (nearest) {
                mapSetSelection([nearest.id])
                void applyMapOps([{ op: 'add', parentId: nearest.id, node: { text: t('daily.mindmapNewNode') } }], t('msg.saved'))
                return
              }
            }
          }
          // 点空白：退出连线等待并清空选择，随时能回到中性状态。
          if (D.mapTool === 'connect' || mapSelection().length) {
            D.mapTool = 'select'
            D.mapConnectFrom = ''
            mapSetSelection([])
            render()
          }
          return
        }
        var id = holder.getAttribute('data-id')
        if (D.mapTool === 'connect') { mapConnect(id); return }
        if (event.detail >= 2) {
          var node = D.mapDoc ? findMapNode(D.mapDoc, id) : null
          inlineRenameMap(id, node ? node.text : '')
          return
        }
        D.mapTool = 'select'
        D.mapConnectFrom = ''
        if (event.shiftKey || event.ctrlKey || event.metaKey) {
          var list = mapSelection()
          var atIndex = list.indexOf(id)
          if (atIndex >= 0) list.splice(atIndex, 1)
          else list.push(id)
          mapSetSelection(list)
        } else {
          mapSetSelection([id])
        }
        render()
      })
      box.addEventListener('pointerdown', function (event) {
        var svg = box.querySelector('svg')
        if (!svg) return
        if ((event.target as any).closest && (event.target as any).closest('[data-id]')) {
          if (event.button !== 0) return
          var holder = (event.target as any).closest('[data-id]')
          var id = holder.getAttribute('data-id')
          var node = D.mapDoc ? findMapNode(D.mapDoc, id) : null
          var parent = D.mapDoc ? findMapParent(D.mapDoc, id) : null
          drag = {
            id: id,
            node: node,
            parent: parent,
            start: mapLocalPoint(event, box),
            startSvg: mapSvgPoint(event, box),
            rect: { x: Number(holder.getAttribute('data-x')) || 0, y: Number(holder.getAttribute('data-y')) || 0 },
            moved: false,
          }
          return
        }
        // 空白处：默认拖动=平移；按住 Alt 或 Shift 拖动=框选。
        if (event.button === 0 && (event.altKey || event.shiftKey)) {
          marquee = {
            start: mapLocalPoint(event, box), startSvg: mapSvgPoint(event, box), current: mapLocalPoint(event, box),
            moved: false, space: true,
          }
          return
        }
        if (event.button === 0 || event.button === 1) {
          panning = { start: mapLocalPoint(event, box), panX: D.mapPanX, panY: D.mapPanY }
          event.preventDefault()
        }
      })
      box.addEventListener('pointermove', function (event) {
        if (!drag && !marquee && !panning) return
        var point = mapLocalPoint(event, box)
        if (panning) {
          D.mapPanX = panning.panX + (point.x - panning.start.x)
          D.mapPanY = panning.panY + (point.y - panning.start.y)
          Array.prototype.forEach.call(box.querySelectorAll('svg'), function (live) {
            live.style.transform = 'translate(' + D.mapPanX + 'px,' + D.mapPanY + 'px)'
          })
          return
        }
        if (drag) {
          var dx = point.x - drag.start.x
          var dy = point.y - drag.start.y
          if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
            drag.moved = true
            box.setAttribute('data-suppress', '1')
            var group = box.querySelector('[data-id="' + drag.id + '"]')
            if (group) group.setAttribute('transform', 'translate(' + dx + ' ' + dy + ')')
            // 悬停目标高亮：拖到另一节点上时标出来，松开即成为它的下级。
            Array.prototype.forEach.call(box.querySelectorAll('[data-drop-target]'), function (el) { el.removeAttribute('data-drop-target') })
            var overPt = mapSvgPoint(event, box)
            var over = mapHitTest(box, overPt.x, overPt.y, drag.id)
            if (over && over.id !== drag.id && drag.parent && drag.parent.id !== over.id) {
              var overEl = box.querySelector('[data-id="' + over.id + '"]')
              if (overEl) overEl.setAttribute('data-drop-target', '1')
            }
          }
          return
        }
        marquee.current = point
        if (Math.abs(point.x - marquee.start.x) > 3 || Math.abs(point.y - marquee.start.y) > 3) marquee.moved = true
        var overlay = box.querySelector('.mm-marquee') as HTMLElement | null
        if (!overlay) {
          overlay = document.createElement('div')
          overlay.className = 'mm-marquee'
          box.appendChild(overlay)
        }
        var x = Math.min(marquee.start.x, point.x)
        var y = Math.min(marquee.start.y, point.y)
        overlay.style.left = x + 'px'
        overlay.style.top = y + 'px'
        overlay.style.width = Math.abs(point.x - marquee.start.x) + 'px'
        overlay.style.height = Math.abs(point.y - marquee.start.y) + 'px'
      })
      box.addEventListener('pointerup', function (event) {
        if (panning) { panning = null; return }
        if (drag) {
          var moved = drag
          drag = null
          if (!moved.moved || !moved.parent) return
          var hit = mapSvgPoint(event, box)
          var target = mapHitTest(box, hit.x, hit.y, moved.id)
          if (target && target.id !== moved.id && moved.parent.id !== target.id) {
            void applyMapOps([{ op: 'move', id: moved.id, parentId: target.id }], t('daily.mindmapUpdated'))
          } else if (event.altKey && isDetachedTopic(moved.id)) {
            // Alt + 拖动 = 自由摆放：按 SVG 坐标增量写回 position，仅对自由主题生效。
            // data-x/data-y 是不含画布平移偏移的布局坐标，用指针位移做增量换算才和 position 同一坐标系。
            var nextX = Math.round(moved.rect.x + (hit.x - moved.startSvg.x))
            var nextY = Math.round(moved.rect.y + (hit.y - moved.startSvg.y))
            void applyMapOps(
              [{ op: 'setPosition', id: moved.id, x: nextX, y: nextY }],
              t('daily.mindmapUpdated'),
            )
          } else {
            paintMapSvg()
          }
          return
        }
        if (marquee) {
          var box2 = marquee
          marquee = null
          var overlay = box.querySelector('.mm-marquee')
          if (overlay) overlay.remove()
          if (!box2.moved) { paintMapSvg(); return }
          // 框选两端都换算成 SVG 用户坐标，与节点坐标同一坐标系。
          var end = mapSvgPoint(event, box)
          var rect = {
            x: Math.min(box2.startSvg.x, end.x), y: Math.min(box2.startSvg.y, end.y),
            w: Math.abs(end.x - box2.startSvg.x), h: Math.abs(end.y - box2.startSvg.y),
          }
          var selected: any[] = []
          mapNodeRects(box).forEach(function (r) {
            if (rect.x < r.x + r.w && r.x < rect.x + rect.w && rect.y < r.y + r.h && r.y < rect.y + rect.h) selected.push(r.id)
          })
          if (selected.length) {
            mapSetSelection(selected)
            render()
          }
        }
      })
      box.addEventListener('wheel', function (event) {
        // 只在 Ctrl/⌘ + 滚轮时缩放；普通滚轮留给容器滚动，避免误缩放。
        if (!event.ctrlKey && !event.metaKey) return
        event.preventDefault()
        var point = mapLocalPoint(event, box)
        mapZoomAt(event.deltaY < 0 ? 1.1 : 1 / 1.1, point.x, point.y)
      }, { passive: false })
      box.addEventListener('contextmenu', function (event) {
        var target = event.target as any
        var holder = target && target.closest ? target.closest('[data-id]') : null
        if (!holder) return
        event.preventDefault()
        var id = holder.getAttribute('data-id')
        D.mapSelected = id
        showMapContextMenu(event.clientX, event.clientY)
      })
    }

    /** 右键菜单：常用节点操作收进一个浮层，点击空白处关闭。 */
    function showMapContextMenu (clientX, clientY) {
      var old = document.getElementById('mm-context')
      if (old) old.remove()
      var node = D.mapDoc ? findMapNode(D.mapDoc, D.mapSelected) : null
      if (!node) return
      var close = function () { var menu = document.getElementById('mm-context'); if (menu) menu.remove() }
      var item = function (label, action) {
        return h('button', { class: 'mm-ctx-item', onclick: function () { close(); action() } }, label)
      }
      var menu = h('div', { id: 'mm-context', class: 'mm-context', style: 'left:' + clientX + 'px;top:' + clientY + 'px' },
        item(t('daily.mindmapText'), function () { inlineRenameMap(node.id, node.text) }),
        item(t('daily.mindmapAddChild'), function () { void addMapChild() }),
        item(t('daily.mindmapAddSibling'), function () { void addMapSibling() }),
        item(t('daily.mindmapCollapse'), function () { void toggleMapCollapse() }),
        item(t('daily.mindmapBoundary'), function () { void addMapBoundary() }),
        item(t('daily.mindmapSummary'), function () { void addMapSummary() }),
        // 只有自由主题能被布局按 position 摆放，菜单也只对它们出现，避免夸大能力。
        isDetachedTopic(node.id)
          ? (node.position
            ? item(t('daily.mindmapPositionClear'), function () { void clearMapPosition() })
            : item(t('daily.mindmapPositionFree'), function () { void freeMapPosition() }))
          : null,
        item(t('daily.mindmapConnect'), function () { D.mapTool = 'connect'; D.mapConnectFrom = ''; render() }),
        item(t('daily.mindmapDelete'), function () { void removeMapNode() }))
      document.body.appendChild(menu)
      // 只有点到菜单外部才关闭。不能用无条件的 document pointerdown 一次性监听：
      // 点菜单项时 pointerdown 会先把菜单摘掉，按钮的 click 就永远不会触发。
      setTimeout(function () {
        var onDown = function (event) {
          var current = document.getElementById('mm-context')
          if (!current) {
            document.removeEventListener('pointerdown', onDown, true)
            return
          }
          if (current.contains(event.target as Node)) return
          close()
          document.removeEventListener('pointerdown', onDown, true)
        }
        document.addEventListener('pointerdown', onDown, true)
      }, 0)
      menu.setAttribute('tabindex', '-1')
      menu.focus()
      menu.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') { event.preventDefault(); close() }
      })
    }

    function loadMapSvg (force) {
      if (!D.mapDoc) return Promise.resolve()
      var key = D.mapDoc.id + ':' + D.mapSheetId + ':' + D.mapDoc.revision
      if (!force && D.mapSvg && D.mapSvgKey === key) { paintMapSvg(); return Promise.resolve() }
      // mindmap/svg 会把 awb-asset: 图片解析成 data URL（见 MindMapService.imageData），面板 CSP 允许 data: 图片。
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
      if (selectId) { D.mapSelected = selectId; D.mapSelectedIds = [] }
      else if (sheet && !findMapNode(doc, D.mapSelected)) {
        D.mapSelected = sheet.root.id
        D.mapSelectedIds = []
      } else {
        D.mapSelectedIds = (D.mapSelectedIds || []).filter(function (id) { return !!findMapNode(doc, id) })
      }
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
        // 打开后按画布容器宽度自适应缩放：图很小时不再被大片空白包围（容器未布局时回退 1）。
        return loadMapSvg(true).then(function () { fitMap() })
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

    /** 节点图片：读本地文件为 base64，交给服务落盘到文档资源目录，再用 update 操作写回节点。 */
    function insertMapImage (input) {
      var file = input && input.files && input.files[0]
      if (input) input.value = ''
      if (!file || !D.mapDoc || !D.mapSelected) return
      if (file.size > 5 * 1024 * 1024) { toast(t('daily.mindmapImageFailed'), 'error'); return }
      var reader = new FileReader()
      reader.onload = function () {
        var data = String(reader.result || '')
        var comma = data.indexOf(',')
        var base64 = comma >= 0 ? data.slice(comma + 1) : data
        api('mindmap/image', { id: D.mapDoc.id, base64: base64, filename: file.name }).then(function (saved) {
          var src = 'awb-asset:' + saved.name
          return applyMapOps([{ op: 'update', id: D.mapSelected, patch: { image: {
            src: src,
            ...(saved.width ? { width: saved.width } : {}),
            ...(saved.height ? { height: saved.height } : {}),
          } } }], t('daily.mindmapUpdated'))
        }).catch(function (error) {
          toast(t('daily.mindmapImageFailed') + ': ' + (error && error.message ? error.message : String(error)), 'error')
        })
      }
      reader.readAsDataURL(file)
    }

    function removeMapImage () {
      if (!D.mapDoc || !D.mapSelected) return
      return applyMapOps([{ op: 'update', id: D.mapSelected, patch: { image: null } }], t('daily.mindmapUpdated'))
    }

    function applyInspector (silent?) {
      if (!D.mapDoc || !D.mapSelected) return
      var value = function (id) { var el = document.getElementById(id); return el ? (el as any).value : '' }
      var checked = function (id) { var el = document.getElementById(id); return el ? !!(el as any).checked : false }
      var style = {
        fill: value('mm-style-fill') || undefined,
        textColor: value('mm-style-text') || undefined,
        borderColor: value('mm-style-border') || undefined,
        fontSize: Number(value('mm-style-size')) || undefined,
        bold: checked('mm-style-bold') || undefined,
        italic: checked('mm-style-italic') || undefined,
        shape: value('mm-style-shape') || undefined,
      }
      var hasStyle = Object.keys(style).some(function (key) { return (style as any)[key] !== undefined })
      var patch = {
        text: value('mm-text'),
        note: value('mm-note'),
        href: value('mm-href'),
        labels: String(value('mm-labels')).split(',').map(function (item) { return item.trim() }).filter(Boolean),
        markers: String(value('mm-markers')).split(',').map(function (item) { return item.trim() }).filter(Boolean),
        width: Number(value('mm-width')) || 0,
        collapsed: checked('mm-collapsed'),
        ...(hasStyle ? { style: style } : {}),
      }
      return applyMapOps([{ op: 'update', id: D.mapSelected, patch: patch }], t('daily.mindmapUpdated'), { silent: !!silent })
    }

    /** 清除节点样式覆写：回到主题默认外观。 */
    function clearMapNodeStyle () {
      if (!D.mapDoc || !D.mapSelected) return
      return applyMapOps([{ op: 'update', id: D.mapSelected, patch: { style: null } }], t('daily.mindmapUpdated'))
    }

    /** 右键菜单「自由摆放」：把选中的自由主题固定在它当前画布坐标上。 */
    function freeMapPosition () {
      if (!D.mapDoc || !D.mapSelected) return
      var box = document.getElementById('mm-canvas')
      var holder = box ? box.querySelector('[data-id="' + D.mapSelected + '"]') : null
      var x = holder ? Number(holder.getAttribute('data-x')) || 0 : 0
      var y = holder ? Number(holder.getAttribute('data-y')) || 0 : 0
      return applyMapOps([{ op: 'setPosition', id: D.mapSelected, x: x, y: y }], t('daily.mindmapUpdated'))
    }

    /** 右键菜单「取消自由摆放」：清掉 position，回到自动布局。 */
    function clearMapPosition () {
      if (!D.mapDoc || !D.mapSelected) return
      return applyMapOps([{ op: 'setPosition', id: D.mapSelected, x: null, y: null }], t('daily.mindmapUpdated'))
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

    /** 批量删除：自底向上，跳过根节点与仍有子节点的节点，避免一次请求里互相依赖。 */
    function removeMapNode () {
      if (!D.mapDoc || !D.mapSelected) return
      var sheet = currentSheet()
      var ids = mapSelection()
      var ops: any[] = []
      ids.forEach(function (id) {
        if (sheet && sheet.root.id === id) return
        var node = findMapNode(D.mapDoc, id)
        if (!node) return
        if (node.children && node.children.length) return
        ops.push({ op: 'remove', id: id })
      })
      if (!ops.length) { toast(t('daily.mindmapNoSelection'), 'warn'); return }
      mapSetSelection([])
      return applyMapOps(ops, t('msg.saved'))
    }

    /** 批量折叠：以主选中节点的当前状态为基准，统一翻转到相反状态。 */
    function toggleMapCollapse () {
      if (!D.mapDoc || !D.mapSelected) return
      var base = findMapNode(D.mapDoc, D.mapSelected)
      if (!base) return
      var next = !base.collapsed
      var ops = mapSelection().map(function (id) { return { op: 'update', id: id, patch: { collapsed: next } } })
      return applyMapOps(ops, t('daily.mindmapUpdated'))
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
      var formats = ['md', 'svg', 'png', 'jpg', 'pdf', 'xmind']
      // 记住上次格式：下次打开默认选中它，减少重复选择。
      var format = D.mapExportFormat && formats.indexOf(D.mapExportFormat) >= 0 ? D.mapExportFormat : 'md'
      showModal(t('daily.mindmapExport'), h('div', { class: 'panel' },
        field(t('daily.mindmapExportFormat'), 'mm-export-format',
          h('select', { id: 'mm-export-format', onchange: function (event) { format = event.target.value; D.mapExportFormat = format } },
            formats.map(function (item) { return h('option', { value: item, selected: item === format }, t('daily.mindmapExport.' + item)) }))),
      ), [
        { label: t('common.cancel'), kind: 'ghost' },
        { label: t('daily.mindmapExport'), kind: 'primary', onClick: function (close) { D.mapExportFormat = format; close(); exportMap(format) } },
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
        'data-mm-text': String(node.text || '').toLowerCase(),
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

    /** 搜索只过滤大纲树（画布是静态 SVG，不改结构）；空串恢复全部。 */
    function filterMapTree () {
      var query = String(D.mapSearch || '').trim().toLowerCase()
      var rows = document.querySelectorAll('.mm-tree-row')
      Array.prototype.forEach.call(rows, function (row) {
        var text = row.getAttribute('data-mm-text') || ''
        ;(row as HTMLElement).style.display = !query || text.indexOf(query) >= 0 ? '' : 'none'
      })
    }

    /**
     * 结构/主题选择器的预览：统一 120x64 的纯 SVG，按每种结构的真实布局画线稿
     * （方向、连线形态与层级都不同），比下拉更直观。
     */
    var MAP_PREVIEW_WIDTH = 120
    var MAP_PREVIEW_HEIGHT = 64
    var MAP_PREVIEW_ROOT = '#2f6fed'
    var MAP_PREVIEW_NODE = '#f2f5fb'
    var MAP_PREVIEW_STROKE = '#dce3f2'
    var MAP_PREVIEW_LINE = '#c9ced8'

    function previewBox (x, y, w?, h?, root?) {
      var width = w || 20
      var height = h || 9
      return `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="3" fill="${root ? MAP_PREVIEW_ROOT : MAP_PREVIEW_NODE}" stroke="${root ? MAP_PREVIEW_ROOT : MAP_PREVIEW_STROKE}"/>`
    }

    function previewLine (d, color?) {
      return `<path d="${d}" fill="none" stroke="${color || MAP_PREVIEW_LINE}" stroke-width="1.2"/>`
    }

    /** 一列兄弟节点：centers 是每个节点的纵向中心。 */
    function previewStack (centers, x, w?) {
      return centers.map(function (cy) { return previewBox(x, cy - 4, w || 20, 9) }).join('')
    }

    function structurePreview (structure) {
      var parts = [`<svg viewBox="0 0 ${MAP_PREVIEW_WIDTH} ${MAP_PREVIEW_HEIGHT}" width="${MAP_PREVIEW_WIDTH}" height="${MAP_PREVIEW_HEIGHT}" xmlns="http://www.w3.org/2000/svg">`]
      var add = function (markup) { parts.push(markup) }
      if (structure === 'mindmap') {
        // 中心根节点，两侧都有分支。
        add(previewLine('M 60 32 C 70 32, 70 12, 78 12'))
        add(previewLine('M 60 32 C 70 32, 70 32, 78 32'))
        add(previewLine('M 60 32 C 70 32, 70 52, 78 52'))
        add(previewLine('M 60 32 C 50 32, 50 18, 42 18'))
        add(previewLine('M 60 32 C 50 32, 50 46, 42 46'))
        add(previewBox(50, 27, 20, 10, true))
        add(previewStack([12, 32, 52], 78) + previewStack([18, 46], 22))
      } else if (structure === 'unbalanced') {
        // 双向但两侧不平衡：右侧一长一短，左侧只有一层。
        add(previewLine('M 50 32 H 58'))
        add(previewLine('M 58 32 V 12 H 66'))
        add(previewLine('M 66 12 H 92'))
        add(previewLine('M 58 32 V 50 H 84'))
        add(previewLine('M 30 32 H 28'))
        add(previewBox(30, 27, 20, 10, true))
        add(previewBox(66, 8) + previewBox(92, 8))
        add(previewBox(84, 46) + previewBox(8, 28))
      } else if (structure === 'logic-right' || structure === 'logic-left') {
        // 逻辑图：每个分支各自从根节点拐出，单侧展开。
        var right = structure === 'logic-right'
        var rootX = right ? 8 : 92
        var midX = right ? 44 : 76
        var leafX = right ? 60 : 16
        var fromX = right ? 28 : 92
        var toX = 60
        add(previewLine('M ' + fromX + ' 32 H ' + midX))
        ;[12, 32, 52].forEach(function (cy) { add(previewLine('M ' + midX + ' 32 V ' + cy + ' H ' + toX)) })
        add(previewBox(rootX, 27, 20, 10, true))
        add(previewStack([12, 32, 52], leafX, 44))
      } else if (structure === 'tree-right' || structure === 'tree-left') {
        // 树形图：共享一根主干，再从主干分叉。
        var treeRight = structure === 'tree-right'
        var treeRootX = treeRight ? 8 : 92
        var trunkX = treeRight ? 40 : 80
        var treeLeafX = treeRight ? 64 : 16
        var treeFromX = treeRight ? 28 : 92
        var treeToX = treeRight ? 64 : 56
        add(previewLine('M ' + treeFromX + ' 32 H ' + trunkX))
        add(previewLine('M ' + trunkX + ' 12 V 52'))
        ;[12, 32, 52].forEach(function (cy) { add(previewLine('M ' + trunkX + ' ' + cy + ' H ' + treeToX)) })
        add(previewBox(treeRootX, 27, 20, 10, true))
        add(previewStack([12, 32, 52], treeLeafX, 40))
      } else if (structure === 'org-down' || structure === 'org-up') {
        // 组织结构：根在上/下，子节点同一水平排开，走直角总线。
        var down = structure === 'org-down'
        var orgRootY = down ? 4 : 50
        var orgBusY = down ? 26 : 38
        var orgLeafY = down ? 44 : 10
        add(previewLine('M 60 ' + (down ? 14 : 50) + ' V ' + orgBusY))
        add(previewLine('M 16 ' + orgBusY + ' H 104'))
        ;[16, 60, 104].forEach(function (cx) { add(previewLine('M ' + cx + ' ' + orgBusY + ' V ' + (down ? 44 : 19))) })
        add(previewBox(50, orgRootY, 20, 10, true))
        ;[6, 50, 94].forEach(function (x) { add(previewBox(x, orgLeafY, 20, 9)) })
      } else if (structure === 'brace-right') {
        // 括号图：根节点经一个花括号汇总所有分支。
        add(previewLine('M 26 32 H 32'))
        add(previewLine('M 34 8 Q 40 8 40 16 V 26 Q 40 32 34 32 Q 40 32 40 38 V 48 Q 40 56 34 56'))
        add(previewLine('M 40 8 H 56') + previewLine('M 40 32 H 56') + previewLine('M 40 56 H 56'))
        add(previewBox(6, 27, 20, 10, true))
        add(previewStack([8, 32, 56], 56, 44))
      } else if (structure === 'timeline-vertical') {
        // 纵向时间轴：中轴竖线，事件左右交替。
        add(previewLine('M 60 4 V 60', MAP_PREVIEW_STROKE))
        add(`<circle cx="60" cy="14" r="2.2" fill="${MAP_PREVIEW_LINE}"/>`)
        add(`<circle cx="60" cy="32" r="2.2" fill="${MAP_PREVIEW_LINE}"/>`)
        add(`<circle cx="60" cy="50" r="2.2" fill="${MAP_PREVIEW_LINE}"/>`)
        add(previewLine('M 60 14 H 82') + previewLine('M 60 32 H 38') + previewLine('M 60 50 H 82'))
        add(previewBox(82, 10, 30, 9) + previewBox(8, 28, 30, 9) + previewBox(82, 46, 30, 9))
      } else if (structure === 'timeline-horizontal') {
        // 横向时间轴：中轴横线，事件上下交替。
        add(previewLine('M 6 32 H 114', MAP_PREVIEW_STROKE))
        add(`<circle cx="33" cy="32" r="2.2" fill="${MAP_PREVIEW_LINE}"/>`)
        add(`<circle cx="63" cy="32" r="2.2" fill="${MAP_PREVIEW_LINE}"/>`)
        add(`<circle cx="93" cy="32" r="2.2" fill="${MAP_PREVIEW_LINE}"/>`)
        add(previewLine('M 33 32 V 15') + previewLine('M 63 32 V 41') + previewLine('M 93 32 V 15'))
        add(previewBox(18, 6, 30, 9) + previewBox(48, 41, 30, 9) + previewBox(78, 6, 30, 9))
      } else if (structure === 'fishbone-left') {
        // 鱼骨图：鱼头在左，脊柱向右，斜骨上下交替挂原因。
        add(previewLine('M 26 32 H 114'))
        add(previewLine('M 62 32 L 44 12') + previewLine('M 98 32 L 80 12'))
        add(previewLine('M 80 32 L 62 52') + previewLine('M 112 32 L 94 52'))
        add(previewBox(6, 26, 20, 12, true))
        add(previewBox(30, 8, 14, 7) + previewBox(66, 8, 14, 7))
        add(previewBox(48, 49, 14, 7) + previewBox(80, 49, 14, 7))
      } else {
        add(previewLine('M 26 32 H 40'))
        ;[12, 32, 52].forEach(function (cy) { add(previewLine('M 40 32 V ' + cy + ' H 60')) })
        add(previewBox(6, 27, 20, 10, true))
        add(previewStack([12, 32, 52], 60, 44))
      }
      parts.push('</svg>')
      return parts.join('')
    }

    function themePreview (themeId) {
      var c = MAP_THEME_SWATCHES[themeId] || MAP_THEME_SWATCHES.dawn
      var node = function (y) {
        return `<rect x="56" y="${y}" width="30" height="12" rx="3" fill="${c.nodeFill}" stroke="${c.rootFill}"/>`
      }
      return `<svg viewBox="0 0 ${MAP_PREVIEW_WIDTH} ${MAP_PREVIEW_HEIGHT}" width="${MAP_PREVIEW_WIDTH}" height="${MAP_PREVIEW_HEIGHT}" xmlns="http://www.w3.org/2000/svg"><rect width="120" height="64" fill="${c.background}"/><rect x="10" y="24" width="30" height="16" rx="4" fill="${c.rootFill}"/><path d="M 40 32 H 56" stroke="${c.text}" opacity=".4"/>` + node(14) + node(38) + `<path d="M 86 20 H 100" stroke="${c.palette[0]}" opacity=".8"/><path d="M 86 44 H 100" stroke="${c.palette[1]}" opacity=".8"/></svg>`
    }

    /**
     * 结构/主题选择弹窗。item 字段：
     * value/label/preview/active，可选 hint（图块下方小字）与 swatch（主色点）。
     * 当前项带 ✓ 角标；点选后立刻高亮再执行并关闭，避免“点了没反应”的错觉。
     */
    function pickOptionDialog (title, items, onPick) {
      var root = document.getElementById('modal-root') as HTMLElement
      var close = function () { if (root) root.innerHTML = '' }
      var current = items.filter(function (item) { return item.active })[0]
      var tiles: any[] = []
      var grid = h('div', { class: 'option-grid' }, items.map(function (item, index) {
        var selected = !!(current && current.value === item.value)
        var preview = h('span', { class: 'option-preview' })
        preview.innerHTML = item.preview
        var meta = h('span', { class: 'option-meta' },
          item.swatch ? h('span', { class: 'option-swatch', style: 'background:' + item.swatch }) : null,
          item.hint ? h('span', { class: 'option-hint' }, item.hint) : null)
        var tile = h('button', {
          class: 'option-tile' + (selected ? ' active' : ''),
          'aria-pressed': selected ? 'true' : 'false',
          onclick: function () {
            tiles.forEach(function (el) { el.classList.remove('active'); el.setAttribute('aria-pressed', 'false') })
            tile.classList.add('active')
            tile.setAttribute('aria-pressed', 'true')
            onPick(item.value)
            close()
          },
        }, preview, h('span', { class: 'option-label' }, item.label), meta,
        h('span', { class: 'option-check', 'aria-hidden': 'true' }, '✓'))
        tiles[index] = tile
        return tile
      }))
      return showModal(title, grid, [{ label: t('common.close'), kind: 'ghost' }], true)
    }

    function pickMapStructure () {
      var sheet = currentSheet()
      if (!sheet) return
      pickOptionDialog(t('daily.mindmapStructure'), MAP_STRUCTURES.map(function (item) {
        return {
          value: item[0],
          label: t(item[1]),
          hint: t('daily.mindmapNodeCountLabel', { count: MAP_STRUCTURE_NODES[item[0]] }),
          preview: structurePreview(item[0]),
          active: sheet.structure === item[0],
        }
      }), function (value) { void applyMapOps([{ op: 'setStructure', structure: value }], t('daily.mindmapUpdated')) })
    }

    function pickMapTheme () {
      var sheet = currentSheet()
      if (!sheet) return
      pickOptionDialog(t('daily.mindmapTheme'), MAP_THEMES.map(function (item) {
        var swatch = MAP_THEME_SWATCHES[item] || MAP_THEME_SWATCHES.dawn
        return {
          value: item,
          label: t('daily.mindmapTheme.' + item),
          swatch: swatch.rootFill,
          hint: swatch.palette[0],
          preview: themePreview(item),
          active: sheet.theme === item,
        }
      }), function (value) { void applyMapOps([{ op: 'setTheme', theme: value }], t('daily.mindmapUpdated')) })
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
              onclick: async function () {
                if (!(await confirmDialog(t('daily.mindmapDeleteConfirm'), { confirmLabel: t('common.delete') }))) return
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

    async function removeMapSheet () {
      if (!D.mapDoc || D.mapDoc.sheets.length <= 1) return
      var sheet = currentSheet()
      if (!sheet) return
      if (!(await confirmDialog(t('daily.mindmapRemoveSheetConfirm'), { confirmLabel: t('common.delete') }))) return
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
      var canvas = h('div', { class: 'mm-canvas mm-mind-canvas', id: 'mm-canvas' })
      canvas.innerHTML = D.mapSvg || ''
      var canvasSvg = canvas.querySelector('svg')
      if (canvasSvg) {
        var natural = Number(canvasSvg.getAttribute('width')) || 0
        if (natural > 0) {
          canvasSvg.style.width = (natural * D.mapZoom) + 'px'
          canvasSvg.style.maxWidth = 'none'
          canvasSvg.style.height = 'auto'
        }
        canvasSvg.style.transform = 'translate(' + D.mapPanX + 'px,' + D.mapPanY + 'px)'
        canvasSvg.style.transformOrigin = '0 0'
      }
      bindMapCanvasOnce(canvas)
      highlightMapSelection()
      if (D.mapRenameId) {
        // 就地输入框贴着被改名的节点显示（按缩放换算），而不是固定盖在画布左上角。
        var renameRect = mapNodeRects(canvas).filter(function (row) { return row.id === D.mapRenameId })[0]
        var posStyle = renameRect
          ? 'left:' + Math.max(4, renameRect.x * D.mapZoom + D.mapPanX) + 'px;top:' + Math.max(4, renameRect.y * D.mapZoom + D.mapPanY - 30) + 'px'
          : 'left:6px;top:6px'
        canvas.appendChild(h('input', {
          id: 'mm-inline-input',
          class: 'mm-inline-input',
          style: posStyle,
          value: D.mapRenameText,
          oninput: function (event) { D.mapRenameText = event.target.value },
          onkeydown: function (event) {
            if (event.key === 'Enter') { event.preventDefault(); commitMapRename() }
            else if (event.key === 'Escape') { event.preventDefault(); D.mapRenameId = ''; D.mapRenameText = ''; render() }
          },
          onblur: function () { commitMapRename() },
        }))
      }
      var inspector = node ? h('div', { class: 'mm-inspector' },
        h('h3', null, t('daily.mindmapNode')),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapText')), h('textarea', { id: 'mm-text', rows: 3, oninput: scheduleMapAutosave }, node.text || '')),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapNote')), h('textarea', { id: 'mm-note', rows: 4, oninput: scheduleMapAutosave }, node.note || '')),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapHref')), h('input', { id: 'mm-href', type: 'text', value: node.href || '', oninput: scheduleMapAutosave })),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapLabels')), h('input', { id: 'mm-labels', type: 'text', value: (node.labels || []).join(', '), oninput: scheduleMapAutosave })),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapMarkers')), h('input', { id: 'mm-markers', type: 'text', value: (node.markers || []).join(', '), oninput: scheduleMapAutosave })),
        h('label', { class: 'field' }, h('span', null, t('daily.mindmapWidth')), h('input', { id: 'mm-width', type: 'number', value: node.width || '', oninput: scheduleMapAutosave })),
        h('label', { class: 'row' }, h('input', { id: 'mm-collapsed', type: 'checkbox', checked: !!node.collapsed, onchange: scheduleMapAutosave }), h('span', null, t('daily.mindmapCollapse'))),
        h('details', { class: 'mm-style' },
          h('summary', null, t('daily.mindmapNodeStyle')),
          h('div', { class: 'field-row' },
            h('label', { class: 'field' }, h('span', null, t('daily.mindmapStyleFill')), h('input', { id: 'mm-style-fill', type: 'color', value: (node.style && node.style.fill) || '#f2f5fb', oninput: scheduleMapAutosave })),
            h('label', { class: 'field' }, h('span', null, t('daily.mindmapStyleText')), h('input', { id: 'mm-style-text', type: 'color', value: (node.style && node.style.textColor) || '#1f2329', oninput: scheduleMapAutosave })),
            h('label', { class: 'field' }, h('span', null, t('daily.mindmapStyleBorder')), h('input', { id: 'mm-style-border', type: 'color', value: (node.style && node.style.borderColor) || '#dce3f2', oninput: scheduleMapAutosave }))),
          h('div', { class: 'field-row' },
            h('label', { class: 'field' }, h('span', null, t('daily.mindmapStyleSize')), h('input', { id: 'mm-style-size', type: 'number', min: 8, max: 96, value: (node.style && node.style.fontSize) || '', oninput: scheduleMapAutosave })),
            h('label', { class: 'field' }, h('span', null, t('daily.mindmapStyleShape')), h('select', { id: 'mm-style-shape', onchange: scheduleMapAutosave },
              [['', 'daily.mindmapShapeDefault'], ['rounded', 'daily.mindmapShapeRounded'], ['rect', 'daily.mindmapShapeRect'], ['underline', 'daily.mindmapShapeUnderline'], ['ellipse', 'daily.mindmapShapeEllipse']].map(function (item) {
                return h('option', { value: item[0], selected: ((node.style && node.style.shape) || '') === item[0] }, t(item[1]))
              })))),
          h('div', { class: 'field-row' },
            h('label', { class: 'row' }, h('input', { id: 'mm-style-bold', type: 'checkbox', checked: !!(node.style && node.style.bold), onchange: scheduleMapAutosave }), h('span', null, t('daily.mindmapStyleBold'))),
            h('label', { class: 'row' }, h('input', { id: 'mm-style-italic', type: 'checkbox', checked: !!(node.style && node.style.italic), onchange: scheduleMapAutosave }), h('span', null, t('daily.mindmapStyleItalic'))),
            h('button', { class: 'btn small', onclick: clearMapNodeStyle }, t('daily.mindmapStyleClear')))),
        h('details', { class: 'mm-image' },
          h('summary', null, t('daily.mindmapImage')),
          node.image
            ? h('div', { class: 'field-row' },
              h('img', {
                class: 'mm-image-preview',
                src: node.image.src.indexOf('awb-asset:') === 0
                  ? '/api/intelligent-work/daily/mindmap/asset?id=' + encodeURIComponent(D.mapDoc.id) + '&name=' + encodeURIComponent(node.image.src.slice('awb-asset:'.length))
                  : node.image.src,
                alt: t('daily.mindmapImage'),
              }),
              h('button', { class: 'btn small danger', onclick: removeMapImage }, t('daily.mindmapImageRemove')))
            : h('div', { class: 'field-row' },
              h('label', { class: 'btn small' },
                t('daily.mindmapImageInsert'),
                h('input', {
                  type: 'file',
                  accept: 'image/*',
                  class: 'file-input-hidden',
                  'aria-label': t('daily.mindmapImageInsert'),
                  onchange: function (event) { insertMapImage(event.target) },
                })))),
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
            mapSelection().length > 1 ? h('span', { class: 'pill' }, t('daily.mindmapMultiSelected', { count: mapSelection().length })) : null,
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
            h('button', { class: 'btn small', onclick: pickMapStructure, title: t('daily.mindmapStructure') }, t('daily.mindmapStructure') + '：' + structureLabel(sheet ? sheet.structure : 'logic-right')),
            h('button', { class: 'btn small', onclick: pickMapTheme, title: t('daily.mindmapTheme') }, t('daily.mindmapTheme') + '：' + t('daily.mindmapTheme.' + (sheet ? sheet.theme : 'dawn'))),
            h('button', { class: 'btn small', onclick: function () { mapZoomCenter(1.2) } }, '+'),
            h('button', { class: 'btn small', onclick: function () { mapZoomCenter(1 / 1.2) } }, '-'),
            h('button', { class: 'btn small', onclick: fitMap }, t('daily.flowchartZoomFit')),
            h('input', {
              class: 'mm-search',
              type: 'search',
              placeholder: t('daily.mindmapSearch'),
              value: D.mapSearch,
              oninput: function (event) { D.mapSearch = event.target.value; filterMapTree() },
            }),
            h('button', { class: 'btn small', disabled: !doc, onclick: function () { addMapBoundary() } }, t('daily.mindmapBoundary')),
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
      ['manual', 'daily.flowShape.manual'],
      ['preparation', 'daily.flowShape.preparation'],
      ['delay', 'daily.flowShape.delay'],
      ['display', 'daily.flowShape.display'],
      ['off-page', 'daily.flowShape.off-page'],
      ['merge', 'daily.flowShape.merge'],
      ['or', 'daily.flowShape.or'],
      ['data-storage', 'daily.flowShape.data-storage'],
      ['manual-input', 'daily.flowShape.manual-input'],
      ['lane', 'daily.flowShape.lane'],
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
        svg.style.transform = 'translate(' + D.flowPanX + 'px,' + D.flowPanY + 'px)'
        svg.style.transformOrigin = '0 0'
      }
      attachFlowResizeHandle(box)
      attachFlowPortHandles(box)
      overlayFlowSelection()
    }

    /** 选中高亮：在静态 SVG 上就地加描边，不重取后端图。 */
    function overlayFlowSelection () {
      var box = document.getElementById('fc-canvas')
      if (!box) return
      var ids = flowSelection()
      Array.prototype.forEach.call(box.querySelectorAll('[data-flow-node]'), function (el) {
        var id = el.getAttribute('data-flow-node')
        var active = ids.indexOf(id) >= 0
        var shape = el.querySelector('rect, path, circle, ellipse')
        if (!shape) return
        if (active) {
          if (!shape.getAttribute('data-base-stroke')) {
            shape.setAttribute('data-base-stroke', shape.getAttribute('stroke') || '')
            shape.setAttribute('data-base-width', shape.getAttribute('stroke-width') || '')
          }
          shape.setAttribute('stroke', '#2f6fed')
          shape.setAttribute('stroke-width', '2.6')
        } else if (shape.getAttribute('data-base-stroke') !== null) {
          shape.setAttribute('stroke', shape.getAttribute('data-base-stroke') || '')
          shape.setAttribute('stroke-width', shape.getAttribute('data-base-width') || '')
          shape.removeAttribute('data-base-stroke')
          shape.removeAttribute('data-base-width')
        }
      })
      Array.prototype.forEach.call(box.querySelectorAll('[data-flow-edge]'), function (el) {
        var active = el.getAttribute('data-flow-edge') === D.flowSelectedEdge
        el.setAttribute('stroke', active ? '#2f6fed' : '#5b6475')
        el.setAttribute('stroke-width', active ? '2.6' : '1.8')
      })
    }

    function loadFlowSvg (force) {
      if (!D.flowDoc) return Promise.resolve()
      var key = D.flowDoc.id + ':' + D.flowDoc.revision
      // 基础 SVG 只按文档版本取一次；选中高亮在客户端就地叠加，不必每次重取。
      if (!force && D.flowBaseSvg && D.flowSvgKey === key) { D.flowSvg = D.flowBaseSvg; paintFlowSvg(); return Promise.resolve() }
      return apiGet('flowchart/svg', { id: D.flowDoc.id }).then(function (res) {
        D.flowBaseSvg = (res && res.svg) || ''
        D.flowSvgKey = key
        D.flowSvg = D.flowBaseSvg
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
      if (selectId) { D.flowSelected = selectId; D.flowSelectedIds = [] }
      else if (!flowNodeOf(doc, D.flowSelected) && !flowEdgeOf(doc, D.flowSelectedEdge)) {
        D.flowSelected = doc.nodes[0] ? doc.nodes[0].id : ''
        D.flowSelectedIds = []
        D.flowSelectedEdge = ''
      } else {
        D.flowSelectedIds = (D.flowSelectedIds || []).filter(function (id) { return !!flowNodeOf(doc, id) })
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
              onclick: async function () {
                if (!(await confirmDialog(t('daily.flowchartDeleteConfirm'), { confirmLabel: t('common.delete') }))) return
                api('flowchart/remove', { id: item.id }).then(loadFlowcharts).catch(reportError)
              },
            }, t('daily.flowchartDelete'))))
      })
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('daily.flowchartTitle')),
          h('p', null, t('daily.flowchartDesc')),
          h('div', { class: 'toolbar', style: 'margin-top:16px' },
            h('button', { class: 'btn primary', onclick: newFlowDialog }, t('daily.flowchartNew')),
            h('button', { class: 'btn', onclick: flowTemplateLibrary }, t('daily.flowchartTemplateLibrary')))),
        notice(),
        list === null
          ? h('div', { class: 'panel' }, t('common.loading'))
          : (cards.length
            ? h('div', { class: 'feature-grid' }, cards)
            : h('div', { class: 'panel' }, emptyState(t('daily.flowchartEmpty'), { actions: [
              h('button', { class: 'btn primary', onclick: newFlowDialog }, t('daily.flowchartNew')),
            ] }))))
    }

    function newFlowDialog (templateId?) {
      var titleInput = h('input', { type: 'text', placeholder: t('daily.flowchartNewTitle'), value: t('daily.flowchartTitle') })
      var template = h('select', null,
        h('option', { value: 'basic' }, t('daily.flowchartTemplateBasic')),
        h('option', { value: 'blank' }, t('daily.flowchartTemplateBlank')),
        h('option', { value: 'approval' }, t('daily.flowchartTemplateApproval')),
        h('option', { value: 'swimlane', selected: templateId === 'swimlane' }, t('daily.flowchartTemplateSwimlane')),
        h('option', { value: 'sequence', selected: templateId === 'sequence' }, t('daily.flowchartTemplateSequence')),
        h('option', { value: 'system', selected: templateId === 'system' }, t('daily.flowchartTemplateSystem')),
        h('option', { value: 'layered-arch', selected: templateId === 'layered-arch' }, t('daily.flowchartTemplateLayered')),
        h('option', { value: 'erp-domains', selected: templateId === 'erp-domains' }, t('daily.flowchartTemplateErp')),
        h('option', { value: 'approval-swimlane', selected: templateId === 'approval-swimlane' }, t('daily.flowchartTemplateApprovalLanes')),
        h('option', { value: 'capability-matrix', selected: templateId === 'capability-matrix' }, t('daily.flowchartTemplateMatrix')))
      if (templateId) template.value = templateId
      // 结构 JSON：填写后按结构化出图（泳道 / 分层 / 矩阵），留空则用上面的模板。
      var structureInput = h('textarea', { rows: '8', class: 'mono-input', placeholder: '{"kind":"layered","layers":[{"name":"接入层","items":[{"label":"Web"}]}]}' })
      return showModal(t('daily.flowchartNew'), h('div', { class: 'panel' },
        h('label', { class: 'field' }, h('span', null, t('daily.flowchartNewTitle')), titleInput),
        h('label', { class: 'field' }, h('span', null, t('daily.flowchartShape')), template),
        h('label', { class: 'field full' },
          h('span', null, t('daily.flowchartStructure')),
          structureInput,
          h('div', { class: 'hint' }, t('daily.flowchartStructureHint'))),
      ), [{
        label: t('daily.flowchartNew'),
        kind: 'primary',
        onClick: function (close) {
          var raw = String(structureInput.value || '').trim()
          var action = 'flowchart/create'
          var body: Record<string, unknown> = { title: titleInput.value, template: template.value }
          if (raw) {
            var parsed: any
            try { parsed = JSON.parse(raw) } catch (error) { toast(t('daily.flowchartStructureInvalid'), 'error'); return }
            if (!parsed || typeof parsed !== 'object') { toast(t('daily.flowchartStructureInvalid'), 'error'); return }
            action = 'flowchart/create-structured'
            body = parsed
          }
          api(action, body).then(function (doc) {
            close()
            return openFlowchart(doc.id)
          }).catch(reportError)
        },
      }])
    }

    /** 模板库：卡片式预览，选中后以该模板新建。 */
    var FLOW_TEMPLATE_CARDS = [
      { id: 'basic', name: 'daily.flowchartTemplateBasic', desc: 'daily.flowchartTemplateBasicDesc', tag: 'START' },
      { id: 'approval', name: 'daily.flowchartTemplateApproval', desc: 'daily.flowchartTemplateApprovalDesc', tag: 'CHECK' },
      { id: 'swimlane', name: 'daily.flowchartTemplateSwimlane', desc: 'daily.flowchartTemplateSwimlaneDesc', tag: 'LANES' },
      { id: 'sequence', name: 'daily.flowchartTemplateSequence', desc: 'daily.flowchartTemplateSequenceDesc', tag: 'STEPS' },
      { id: 'system', name: 'daily.flowchartTemplateSystem', desc: 'daily.flowchartTemplateSystemDesc', tag: 'API' },
      { id: 'layered-arch', name: 'daily.flowchartTemplateLayered', desc: 'daily.flowchartTemplateLayeredDesc', tag: 'LAYER' },
      { id: 'erp-domains', name: 'daily.flowchartTemplateErp', desc: 'daily.flowchartTemplateErpDesc', tag: 'DOMAIN' },
      { id: 'approval-swimlane', name: 'daily.flowchartTemplateApprovalLanes', desc: 'daily.flowchartTemplateApprovalLanesDesc', tag: 'ROLE' },
      { id: 'capability-matrix', name: 'daily.flowchartTemplateMatrix', desc: 'daily.flowchartTemplateMatrixDesc', tag: 'MATRIX' },
      { id: 'blank', name: 'daily.flowchartTemplateBlank', desc: 'daily.flowchartTemplateBlankDesc', tag: 'EMPTY' },
    ]

    function flowTemplateLibrary () {
      return showModal(t('daily.flowchartTemplateLibrary'), h('div', { class: 'feature-grid' }, FLOW_TEMPLATE_CARDS.map(function (card) {
        return h('article', { class: 'feature-card' },
          h('div', { class: 'tagline' }, card.tag),
          h('h3', null, t(card.name)),
          h('p', { class: 'muted' }, t(card.desc)),
          h('div', { class: 'actions' }, h('button', {
            class: 'btn primary',
            onclick: function () {
              var root = document.getElementById('modal-root')
              if (root) root.innerHTML = ''
              newFlowDialog(card.id)
            },
          }, t('daily.flowchartUseTemplate'))))
      })), [{ label: t('common.close'), kind: 'ghost' }], true)
    }

    function flowCanvasPoint (event, svg) {
      if (!svg) return { x: 0, y: 0 }
      // 无 SVGPoint 运行时（部分内嵌浏览器/测试环境）退回画布包围盒坐标。
      if (typeof svg.createSVGPoint !== 'function') {
        var box = svg.getBoundingClientRect()
        return { x: event.clientX - box.left, y: event.clientY - box.top }
      }
      var point = svg.createSVGPoint()
      point.x = event.clientX
      point.y = event.clientY
      var matrix = svg.getScreenCTM()
      if (!matrix) return { x: 0, y: 0 }
      var mapped = point.matrixTransform(matrix.inverse())
      return { x: mapped.x, y: mapped.y }
    }

    function flowDefaultSize (shape) {
      // 与后端默认尺寸保持一致：多数形状统一 160 宽，只有圆点与文字本质不同。
      if (shape === 'connector') return [64, 64]
      if (shape === 'text') return [160, 40]
      if (shape === 'decision') return [160, 96]
      if (shape === 'start' || shape === 'end') return [160, 56]
      return [160, 72]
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
      // 只有显式进入重连模式（flowConnectFrom 为 'from'/'to'）时，点节点才改已有连线的端点。
      if (D.flowSelectedEdge && (D.flowConnectFrom === 'from' || D.flowConnectFrom === 'to')) {
        var target = flowEdgeOf(D.flowDoc, D.flowSelectedEdge)
        if (target) {
          var patch = D.flowConnectFrom === 'from' ? { from: id } : { to: id }
          D.flowConnectFrom = ''
          D.flowTool = 'select'
          return applyFlowOps([{ op: 'updateEdge', id: target.id, patch: patch }], t('daily.flowchartUpdated'))
        }
      }
      if (!D.flowConnectFrom) {
        D.flowConnectFrom = id
        D.flowSelected = id
        D.flowSelectedIds = []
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

    /** 缩放条拖动：就地更新 SVG 尺寸、手柄与百分比，不重建整页。 */
    function setFlowZoomInPlace (zoom) {
      D.flowZoom = Math.min(3, Math.max(0.3, zoom))
      var canvas = document.getElementById('fc-canvas')
      var svg = canvas ? canvas.querySelector('svg') : null
      if (svg) {
        var natural = Number(svg.getAttribute('width')) || 0
        if (natural > 0) svg.style.width = (natural * D.flowZoom) + 'px'
        svg.style.transform = 'translate(' + D.flowPanX + 'px,' + D.flowPanY + 'px)'
      }
      var label = document.querySelector('.fc-zoom-value')
      if (label) label.textContent = Math.round(D.flowZoom * 100) + '%'
      if (canvas) { attachFlowResizeHandle(canvas); attachFlowPortHandles(canvas) }
    }

    /** 给选中连线添加一个拐点（放在两端中点），之后可在画布上拖动它。 */
    function flowAddWaypoint () {
      if (!D.flowDoc || !D.flowSelectedEdge) return
      var edge = flowEdgeOf(D.flowDoc, D.flowSelectedEdge)
      if (!edge) return
      var from = flowNodeOf(D.flowDoc, edge.from)
      var to = flowNodeOf(D.flowDoc, edge.to)
      if (!from || !to) return
      var mid = { x: Math.round((from.x + from.w / 2 + to.x + to.w / 2) / 2), y: Math.round((from.y + from.h / 2 + to.y + to.h / 2) / 2) }
      var points = (edge.points ?? []).concat([mid])
      void applyFlowOps([{ op: 'updateEdge', id: edge.id, patch: { points: points } }], t('daily.flowchartUpdated'))
    }

    /** 把拐点数组写回连线：至少保留 0 个点时发送空数组，后端归一化会去掉 points 字段。 */
    function flowSetEdgePoints (edge, points) {
      if (!edge) return Promise.resolve()
      var clean = (points || []).map(function (item) {
        return { x: Math.round(item.x), y: Math.round(item.y) }
      })
      return applyFlowOps([{ op: 'updateEdge', id: edge.id, patch: { points: clean } }], t('daily.flowchartUpdated'))
    }

    /** 双击拐点：删除该点并写回；最后一个点被删掉时 points 字段整体去掉。 */
    function flowRemoveWaypoint (edgeId, index) {
      var edge = flowEdgeOf(D.flowDoc, edgeId)
      if (!edge) return
      var points = (edge.points ?? []).filter(function (item, at) { return at !== index })
      void flowSetEdgePoints(edge, points)
    }

    /** 从已渲染路径的 d 属性解析折线顶点；曲线段按端点近似。 */
    function flowPathVertices (pathEl) {
      var d = pathEl && pathEl.getAttribute ? pathEl.getAttribute('d') || '' : ''
      var vertices: any[] = []
      var tokens = d.match(/[MLC]|-?\d+(?:\.\d+)?/g) || []
      var pending: number[] = []
      tokens.forEach(function (token) {
        if (token === 'M' || token === 'L' || token === 'C') {
          pending = []
          return
        }
        pending.push(Number(token))
        // M/L 一次两点；C 一次六点，只取终点。
        var need = token === 'C' ? 6 : 2
        if (pending.length === need) {
          vertices.push({ x: pending[need - 2], y: pending[need - 1] })
          pending = []
        }
      })
      return vertices
    }

    /** 双击连线路径：在点击位置插入拐点，排在最近线段之后。 */
    function flowInsertWaypointAt (edge, at, pathEl?) {
      if (!edge) return
      var vertices = flowPathVertices(pathEl)
      if (vertices.length < 2) {
        var from = flowNodeOf(D.flowDoc, edge.from)
        var to = flowNodeOf(D.flowDoc, edge.to)
        if (!from || !to) return
        vertices = [
          { x: from.x + from.w / 2, y: from.y + from.h / 2 },
          { x: to.x + to.w / 2, y: to.y + to.h / 2 },
        ]
      }
      var bestIndex = 0
      var bestDistance = Infinity
      for (var i = 0; i < vertices.length - 1; i += 1) {
        var distance = flowPointSegmentDistance(at, vertices[i], vertices[i + 1])
        if (distance < bestDistance) { bestDistance = distance; bestIndex = i }
      }
      var points = (edge.points ?? []).slice()
      // 自动折线的顶点比手动拐点多：插入位置夹在已有拐点范围内。
      points.splice(Math.min(bestIndex, points.length), 0, { x: Math.round(at.x), y: Math.round(at.y) })
      void flowSetEdgePoints(edge, points)
    }

    /** 点到线段的距离：用来判断双击落在哪一段折线上。 */
    function flowPointSegmentDistance (point, a, b) {
      var dx = b.x - a.x
      var dy = b.y - a.y
      var length = dx * dx + dy * dy
      var ratio = length ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length)) : 0
      var px = a.x + dx * ratio
      var py = a.y + dy * ratio
      return Math.sqrt((point.x - px) * (point.x - px) + (point.y - py) * (point.y - py))
    }

    /** 清空选中连线的全部拐点。 */
    function flowClearWaypoints () {
      if (!D.flowDoc || !D.flowSelectedEdge) return
      var edge = flowEdgeOf(D.flowDoc, D.flowSelectedEdge)
      if (!edge || !(edge.points ?? []).length) return
      void flowSetEdgePoints(edge, [])
    }

    /** 拐点拖动时的坐标提示浮层：跟随指针，松手即移除。 */
    function flowWaypointHint (box, x, y, point) {
      var hint = box.querySelector('.fc-waypoint-hint') as HTMLElement | null
      if (!hint) {
        hint = document.createElement('div')
        hint.className = 'fc-waypoint-hint'
        box.appendChild(hint)
      }
      hint.textContent = '(' + Math.round(point.x) + ', ' + Math.round(point.y) + ')'
      hint.style.left = (x + 12) + 'px'
      hint.style.top = (y + 12) + 'px'
    }

    function flowRemoveWaypointHint (box) {
      var hint = box.querySelector('.fc-waypoint-hint')
      if (hint) hint.remove()
    }

    function flowReconnect (endpoint) {
      if (!D.flowSelectedEdge) return
      var edge = flowEdgeOf(D.flowDoc, D.flowSelectedEdge)
      if (!edge) return
      D.flowTool = 'connect'
      D.flowConnectFrom = endpoint
      toast(t(endpoint === 'from' ? 'daily.flowchartReconnectFrom' : 'daily.flowchartReconnectTo'), 'ok')
      render()
    }

    function flowRemoveSelected () {
      if (!D.flowDoc) return
      if (D.flowSelectedEdge) return applyFlowOps([{ op: 'removeEdge', id: D.flowSelectedEdge }], t('daily.flowchartUpdated'))
      var ids = flowSelection()
      if (!ids.length) return
      return applyFlowOps(ids.map(function (id) { return { op: 'removeNode', id: id } }), t('daily.flowchartUpdated'))
    }

    function flowDuplicateSelected () {
      if (!D.flowDoc || !D.flowSelected) return
      var ids = flowSelection()
      var ops: any[] = []
      ids.forEach(function (id) {
        var node = flowNodeOf(D.flowDoc, id)
        if (!node) return
        ops.push({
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
        })
      })
      if (ops.length) return applyFlowOps(ops, t('daily.flowchartUpdated'))
    }

    function flowGroupSelected () {
      var ids = flowSelection()
      if (ids.length < 2) { toast(t('daily.flowchartNeedMulti'), 'warn'); return }
      return applyFlowOps([{ op: 'groupNodes', ids: ids }], t('daily.flowchartUpdated'))
    }

    function flowUngroupSelected () {
      var ids = flowSelection()
      if (!ids.length) return
      return applyFlowOps([{ op: 'ungroupNodes', ids: ids }], t('daily.flowchartUpdated'))
    }

    function flowAlign (mode) {
      var ids = flowSelection()
      if (ids.length < 2) { toast(t('daily.flowchartNeedMulti'), 'warn'); return }
      return applyFlowOps([{ op: 'alignNodes', ids: ids, mode: mode }], t('daily.flowchartUpdated'))
    }

    function flowZ (mode) {
      if (!D.flowSelected) return
      return applyFlowOps([{ op: 'setZ', id: D.flowSelected, mode: mode }], t('daily.flowchartUpdated'))
    }

    /** 粘贴用的新节点 id：后端只在 id 缺失或重复时才另生成，这里保证同批粘贴内不重复。 */
    function flowNewId () {
      return 'n-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1679616).toString(36)
    }

    /** 复制选中节点到内存剪贴板（深拷贝，之后改原节点不影响已复制内容）。 */
    function flowCopySelected () {
      if (!D.flowDoc) return
      var nodes = flowSelection().map(function (id) { return flowNodeOf(D.flowDoc, id) }).filter(Boolean)
      if (!nodes.length) return
      D.flowClipboard = nodes.map(function (node) { return JSON.parse(JSON.stringify(node)) })
      toast(t('daily.flowchartCopied'), 'ok')
    }

    /** 粘贴剪贴板：每个节点偏移 28,28、重新生成 id，走 addNode 正常落盘。 */
    function flowPasteClipboard () {
      var items = D.flowClipboard || []
      if (!D.flowDoc || !items.length) return
      var ops = items.map(function (node) {
        return {
          op: 'addNode',
          node: {
            id: flowNewId(),
            shape: node.shape,
            x: Math.round(node.x + 28),
            y: Math.round(node.y + 28),
            w: node.w,
            h: node.h,
            text: node.text,
            ...(node.fill ? { fill: node.fill } : {}),
            ...(node.stroke ? { stroke: node.stroke } : {}),
            ...(node.textColor ? { textColor: node.textColor } : {}),
            ...(node.fontSize ? { fontSize: node.fontSize } : {}),
            ...(node.note ? { note: node.note } : {}),
            ...(node.link ? { link: node.link } : {}),
            ...(node.align ? { align: node.align } : {}),
          },
        }
      })
      return applyFlowOps(ops, t('daily.flowchartUpdated'))
    }

    /** 全选画布上的节点（连线不参与多选集合）。 */
    function flowSelectAll () {
      if (!D.flowDoc) return
      flowSetSelection(D.flowDoc.nodes.map(function (item) { return item.id }))
      render()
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

    /** 选中集合：主选中 + 多选补充；始终去重。 */
    function flowSelection (): string[] {
      var list = [D.flowSelected].concat(D.flowSelectedIds || []).filter(Boolean)
      return list.filter(function (id, index) { return list.indexOf(id) === index })
    }

    function flowSetSelection (ids) {
      var unique = ids.filter(function (id, index) { return id && ids.indexOf(id) === index })
      D.flowSelected = unique[0] || ''
      D.flowSelectedIds = unique.slice(1)
      D.flowSelectedEdge = ''
    }

    function flowLocalPoint (event, box) {
      var rect = box.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }

    function flowZoomAt (factor, localX, localY) {
      var next = Math.min(3, Math.max(0.3, D.flowZoom * factor))
      var ratio = next / D.flowZoom
      D.flowPanX = localX - (localX - D.flowPanX) * ratio
      D.flowPanY = localY - (localY - D.flowPanY) * ratio
      D.flowZoom = next
      render()
    }

    function inlineRenameFlow (id, text, kind?) {
      D.flowRenameId = id
      D.flowRenameText = text || ''
      D.flowRenameKind = kind || 'node'
      render()
      var input = document.getElementById('fc-inline-input') as HTMLInputElement | null
      if (input) { input.focus(); input.select() }
    }

    function commitFlowRename () {
      if (!D.flowRenameId) return
      var id = D.flowRenameId
      var text = D.flowRenameText
      var kind = D.flowRenameKind
      D.flowRenameId = ''
      D.flowRenameText = ''
      D.flowRenameKind = ''
      if (kind === 'edge') void applyFlowOps([{ op: 'updateEdge', id: id, patch: { label: text } }], t('daily.flowchartUpdated'))
      else void applyFlowOps([{ op: 'updateNode', id: id, patch: { text: text } }], t('daily.flowchartUpdated'))
    }

    /**
     * 拖动吸附：把拖动组的包围盒边/中线与其它节点的边/中线比对，
     * 在阈值内取最近的偏移作为磁吸量，并返回对齐参考线。
     */
    function flowSnap (group, dx, dy) {
      var threshold = 6 / Math.max(0.2, D.flowZoom)
      if (!group.length) return { dx: dx, dy: dy, guideX: null, guideY: null }
      var groupIds = group.map(function (item) { return item.id })
      var others = (D.flowDoc ? D.flowDoc.nodes : []).filter(function (item) { return item && groupIds.indexOf(item.id) < 0 })
      var gMinX = Math.min.apply(null, group.map(function (item) { return item.x + dx }))
      var gMaxX = Math.max.apply(null, group.map(function (item) { return item.x + item.w + dx }))
      var gMinY = Math.min.apply(null, group.map(function (item) { return item.y + dy }))
      var gMaxY = Math.max.apply(null, group.map(function (item) { return item.y + item.h + dy }))
      var gMidX = (gMinX + gMaxX) / 2
      var gMidY = (gMinY + gMaxY) / 2
      var bestX: any = null
      var bestY: any = null
      others.forEach(function (item) {
        ;[item.x, item.x + item.w / 2, item.x + item.w].forEach(function (line) {
          ;[[gMinX, line], [gMidX, line], [gMaxX, line]].forEach(function (pair) {
            var diff = pair[1] - pair[0]
            if (Math.abs(diff) <= threshold && (!bestX || Math.abs(diff) < Math.abs(bestX.diff))) bestX = { diff: diff, line: line }
          })
        })
        ;[item.y, item.y + item.h / 2, item.y + item.h].forEach(function (line) {
          ;[[gMinY, line], [gMidY, line], [gMaxY, line]].forEach(function (pair) {
            var diff = pair[1] - pair[0]
            if (Math.abs(diff) <= threshold && (!bestY || Math.abs(diff) < Math.abs(bestY.diff))) bestY = { diff: diff, line: line }
          })
        })
      })
      return {
        dx: dx + (bestX ? bestX.diff : 0),
        dy: dy + (bestY ? bestY.diff : 0),
        guideX: bestX ? bestX.line : null,
        guideY: bestY ? bestY.line : null,
      }
    }

    /** 参考线画在 SVG 之上、画布之内，跟着吸附结果实时移动。 */
    function paintFlowGuides (box, guideX, guideY) {
      var old = box.querySelectorAll('.fc-guide')
      Array.prototype.forEach.call(old, function (el) { el.remove() })
      var svg = box.querySelector('svg')
      if (!svg) return
      var height = Number(svg.getAttribute('height')) || 0
      var width = Number(svg.getAttribute('width')) || 0
      if (guideX !== null) {
        var v = document.createElementNS('http://www.w3.org/2000/svg', 'line')
        v.setAttribute('x1', String(guideX)); v.setAttribute('x2', String(guideX))
        v.setAttribute('y1', '0'); v.setAttribute('y2', String(height))
        v.setAttribute('stroke', '#e5484d'); v.setAttribute('stroke-dasharray', '4 4'); v.setAttribute('class', 'fc-guide')
        svg.appendChild(v)
      }
      if (guideY !== null) {
        var hl = document.createElementNS('http://www.w3.org/2000/svg', 'line')
        hl.setAttribute('y1', String(guideY)); hl.setAttribute('y2', String(guideY))
        hl.setAttribute('x1', '0'); hl.setAttribute('x2', String(width))
        hl.setAttribute('stroke', '#e5484d'); hl.setAttribute('stroke-dasharray', '4 4'); hl.setAttribute('class', 'fc-guide')
        svg.appendChild(hl)
      }
    }

    function bindFlowCanvas (box) {
      if (box.getAttribute('data-bound') === '1') return
      box.setAttribute('data-bound', '1')
      var suppressClick = false
      var drag: any = null
      var marquee: any = null
      var panning: any = null
      box.addEventListener('click', function (event) {
        if (suppressClick) { suppressClick = false; return }
        var svg = box.querySelector('svg')
        if (!svg) return
        var target = event.target as any
        // 双击拐点 = 删除该拐点；先于连线判断，拐点画在连线之上。
        var waypointEl = target && target.closest ? target.closest('[data-flow-waypoint]') : null
        if (waypointEl && event.detail >= 2) {
          event.preventDefault()
          flowRemoveWaypoint(waypointEl.getAttribute('data-flow-waypoint'), Number(waypointEl.getAttribute('data-waypoint-index')))
          return
        }
        var nodeEl = target && target.closest ? target.closest('[data-flow-node]') : null
        if (nodeEl) {
          var id = nodeEl.getAttribute('data-flow-node')
          if (D.flowTool === 'connect') { void flowConnect(id); return }
          if (event.detail >= 2) {
            var node = flowNodeOf(D.flowDoc, id)
            inlineRenameFlow(id, node ? node.text : '')
            return
          }
          if (event.shiftKey || event.ctrlKey || event.metaKey) {
            var list = flowSelection()
            var at = list.indexOf(id)
            if (at >= 0) list.splice(at, 1)
            else list.push(id)
            flowSetSelection(list)
          } else if (flowSelection().indexOf(id) < 0) {
            flowSetSelection([id])
          }
          D.flowTool = 'select'
          render()
          return
        }
        var edgeEl = target && target.closest ? target.closest('[data-flow-edge-hit], [data-flow-edge], [data-flow-edge-label]') : null
        if (edgeEl) {
          var edgeId = edgeEl.getAttribute('data-flow-edge') || edgeEl.getAttribute('data-flow-edge-hit') || edgeEl.getAttribute('data-flow-edge-label')
          var edgeAt = flowEdgeOf(D.flowDoc, edgeId)
          // 双击连线标签 = 就地改标签文字。
          if (event.detail >= 2 && edgeAt && edgeEl.getAttribute('data-flow-edge-label') !== null) {
            inlineRenameFlow(edgeId, edgeAt.label || '', 'edge')
            return
          }
          // 双击连线路径（非标签、非拐点）= 在点击处插入一个拐点。
          if (event.detail >= 2 && edgeAt) {
            flowInsertWaypointAt(edgeAt, flowCanvasPoint(event, svg), edgeEl)
            return
          }
          D.flowSelectedEdge = edgeId
          D.flowSelected = ''
          D.flowSelectedIds = []
          // 保留画布：清空 D.flowSvg 会让重渲染后 SVG 消失，连线和重连就都点不到了。
          render()
          return
        }
        if (D.flowTool !== 'select' && D.flowTool !== 'connect') {
          var point = flowCanvasPoint(event, svg)
          void flowAddNodeAt(point.x, point.y, D.flowTool)
          return
        }
        if (!event.shiftKey) flowSetSelection([])
        render()
      })
      var waypoint: any = null
      var labelDrag: any = null
      box.addEventListener('pointerdown', function (event) {
        var target = event.target as any
        // 连线标签：拖动即平移标签，松手写回 labelOffset（相对 mid 的偏移）。
        var labelEl = target && target.closest ? target.closest('[data-flow-edge-label]') : null
        if (labelEl && event.button === 0 && D.flowDoc) {
          var labelEdge = flowEdgeOf(D.flowDoc, labelEl.getAttribute('data-flow-edge-label'))
          var labelSvg = box.querySelector('svg')
          if (labelEdge && labelSvg) {
            event.preventDefault()
            labelDrag = {
              edge: labelEdge,
              el: labelEl,
              start: flowCanvasPoint(event, labelSvg),
              base: { x: Number(labelEl.getAttribute('data-label-dx')) || 0, y: Number(labelEl.getAttribute('data-label-dy')) || 0 },
              next: null,
              moved: false,
            }
            try { labelEl.setPointerCapture(event.pointerId) } catch (error) {}
            return
          }
        }
        // 拐点操作点：拖动即改写该连线的 points 坐标。
        var waypointEl = target && target.closest ? target.closest('[data-flow-waypoint]') : null
        if (waypointEl && event.button === 0) {
          var edgeId = waypointEl.getAttribute('data-flow-waypoint')
          var edgeIndex = Number(waypointEl.getAttribute('data-waypoint-index'))
          var edge = flowEdgeOf(D.flowDoc, edgeId)
          if (edge) {
            event.preventDefault()
            waypoint = { edge: edge, index: edgeIndex, start: flowCanvasPoint(event, box), moved: false }
            try { waypointEl.setPointerCapture(event.pointerId) } catch (error) {}
            return
          }
        }
        var nodeEl = target && target.closest ? target.closest('[data-flow-node]') : null
        if (!nodeEl || D.flowBusy) {
          // 空白处：默认拖动=平移；按住 Alt（或中键）=框选，Shift 亦可平移。
          if (event.button === 0 && event.altKey) marquee = { start: flowLocalPoint(event, box), moved: false }
          else if (event.button === 0 || event.button === 1) {
            panning = { start: flowLocalPoint(event, box), panX: D.flowPanX, panY: D.flowPanY }
            event.preventDefault()
          }
          return
        }
        if (event.button !== 0) return
        var svg = box.querySelector('svg')
        var id = nodeEl.getAttribute('data-flow-node')
        var node = flowNodeOf(D.flowDoc, id)
        if (!svg || !node) return
        // 连线模式只记录拖拽起点，不改选中集合（选中会清掉等待中的连线起点）。
        if (D.flowTool !== 'connect' && flowSelection().indexOf(id) < 0) flowSetSelection([id])
        // 拖动组 = 当前多选（去重后）；若按下节点不在多选里，按它的分组或它自己。
        var selectedIds = flowSelection()
        var group = selectedIds.length > 1 && selectedIds.indexOf(id) >= 0
          ? selectedIds.map(function (selectedId) { return flowNodeOf(D.flowDoc, selectedId) }).filter(Boolean)
          : node.group ? D.flowDoc.nodes.filter(function (item) { return item && item.group === node.group }) : [node]
        drag = { id: id, node: node, group: group, start: flowCanvasPoint(event, svg), moved: false }
        try { nodeEl.setPointerCapture(event.pointerId) } catch (error) {}
      })
      box.addEventListener('pointermove', function (event) {
        if (labelDrag) {
          var labelSvg = box.querySelector('svg')
          if (labelSvg) {
            var labelAt = flowCanvasPoint(event, labelSvg)
            var ldx = Math.round(labelDrag.base.x + labelAt.x - labelDrag.start.x)
            var ldy = Math.round(labelDrag.base.y + labelAt.y - labelDrag.start.y)
            if (Math.abs(ldx - labelDrag.base.x) > 2 || Math.abs(ldy - labelDrag.base.y) > 2) {
              labelDrag.moved = true
              suppressClick = true
            }
            labelDrag.next = { x: ldx, y: ldy }
            labelDrag.el.setAttribute('transform', 'translate(' + ldx + ' ' + ldy + ')')
            labelDrag.el.setAttribute('data-label-dx', String(ldx))
            labelDrag.el.setAttribute('data-label-dy', String(ldy))
          }
          return
        }
        if (waypoint) {
          var svg = box.querySelector('svg')
          if (svg) {
            var at = flowCanvasPoint(event, svg)
            if (Math.abs(at.x - waypoint.start.x) > 2 || Math.abs(at.y - waypoint.start.y) > 2) waypoint.moved = true
            var dot = box.querySelector('[data-flow-waypoint="' + waypoint.edge.id + '"][data-waypoint-index="' + waypoint.index + '"]')
            if (dot) {
              dot.setAttribute('cx', String(at.x))
              dot.setAttribute('cy', String(at.y))
              // 拖动中给出坐标提示：浮层跟随指针，同时把坐标写进 title 以便悬停查看。
              var title = dot.querySelector('title')
              if (!title) { title = document.createElementNS('http://www.w3.org/2000/svg', 'title'); dot.appendChild(title) }
              title.textContent = '(' + Math.round(at.x) + ', ' + Math.round(at.y) + ')'
            }
            var local = flowLocalPoint(event, box)
            flowWaypointHint(box, local.x, local.y, at)
          }
          return
        }
        if (panning) {
          var p = flowLocalPoint(event, box)
          D.flowPanX = panning.panX + (p.x - panning.start.x)
          D.flowPanY = panning.panY + (p.y - panning.start.y)
          Array.prototype.forEach.call(box.querySelectorAll('svg'), function (live) {
            live.style.transform = 'translate(' + D.flowPanX + 'px,' + D.flowPanY + 'px)'
          })
          return
        }
        if (drag) {
          var svg = box.querySelector('svg')
          if (!svg) return
          var point = flowCanvasPoint(event, svg)
          var dx = point.x - drag.start.x
          var dy = point.y - drag.start.y
          if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
            drag.moved = true
            suppressClick = true
          }
          if (!drag.moved) return
          var snapped = flowSnap(drag.group, dx, dy)
          drag.snap = snapped
          drag.group.forEach(function (item) {
            var el = box.querySelector('[data-flow-node="' + item.id + '"]')
            if (el) el.setAttribute('transform', 'translate(' + snapped.dx + ' ' + snapped.dy + ')')
          })
          paintFlowGuides(box, snapped.guideX, snapped.guideY)
          return
        }
        if (!marquee) return
        var local = flowLocalPoint(event, box)
        if (Math.abs(local.x - marquee.start.x) > 3 || Math.abs(local.y - marquee.start.y) > 3) marquee.moved = true
        var overlay = box.querySelector('.mm-marquee') as HTMLElement | null
        if (!overlay) {
          overlay = document.createElement('div')
          overlay.className = 'mm-marquee'
          box.appendChild(overlay)
        }
        overlay.style.left = Math.min(marquee.start.x, local.x) + 'px'
        overlay.style.top = Math.min(marquee.start.y, local.y) + 'px'
        overlay.style.width = Math.abs(local.x - marquee.start.x) + 'px'
        overlay.style.height = Math.abs(local.y - marquee.start.y) + 'px'
      })
      box.addEventListener('pointerup', function (event) {
        if (labelDrag) {
          var ld = labelDrag
          labelDrag = null
          if (ld.moved) {
            var offset = ld.next || ld.base
            void applyFlowOps([{ op: 'updateEdge', id: ld.edge.id, patch: { labelOffset: { x: offset.x, y: offset.y } } }], t('daily.flowchartUpdated'))
          }
          return
        }
        if (waypoint) {
          var wp = waypoint
          waypoint = null
          flowRemoveWaypointHint(box)
          // 只是点了一下没拖动：不改坐标，也不发请求。
          if (!wp.moved) return
          var wpSvg = box.querySelector('svg')
          if (!wpSvg) return
          var wpPoint = flowCanvasPoint(event, wpSvg)
          var wpPoints = (wp.edge.points ?? []).slice()
          wpPoints[wp.index] = { x: Math.round(wpPoint.x), y: Math.round(wpPoint.y) }
          void flowSetEdgePoints(wp.edge, wpPoints)
          return
        }
        if (panning) {
          panning = null
          // 平移结束后手柄要按新视口重排。
          attachFlowPortHandles(box)
          attachFlowResizeHandle(box)
          return
        }
        if (drag) {
          var moved = drag
          drag = null
          Array.prototype.forEach.call(box.querySelectorAll('.fc-guide'), function (el) { el.remove() })
          // 未拖动就不重渲染：否则节点被卸载，随后的 click 收不到（连线模式点节点会失效）。
          if (!moved.moved) return
          var svg = box.querySelector('svg')
          if (!svg) return
          var point = flowCanvasPoint(event, svg)
          // 以松开点的实际位置重算偏移，保证落点与参考线一致（快速甩动时不会用旧的 snap）。
          var fresh = flowSnap(moved.group, point.x - moved.start.x, point.y - moved.start.y)
          var dx = Math.round(fresh.dx)
          var dy = Math.round(fresh.dy)
          var ops = moved.group.map(function (item) {
            return { op: 'moveNode', id: item.id, x: Math.max(0, Math.round(item.x + dx)), y: Math.max(0, Math.round(item.y + dy)) }
          })
          void applyFlowOps(ops, t('daily.flowchartUpdated'))
          return
        }
        if (marquee) {
          var box2 = marquee
          marquee = null
          var overlay = box.querySelector('.mm-marquee')
          if (overlay) overlay.remove()
          if (!box2.moved) return
          var local = flowLocalPoint(event, box)
          var rect = {
            x: (Math.min(box2.start.x, local.x) - FLOW_CANVAS_PAD - D.flowPanX) / D.flowZoom,
            y: (Math.min(box2.start.y, local.y) - FLOW_CANVAS_PAD - D.flowPanY) / D.flowZoom,
            w: Math.abs(local.x - box2.start.x) / D.flowZoom,
            h: Math.abs(local.y - box2.start.y) / D.flowZoom,
          }
          var hits = D.flowDoc ? D.flowDoc.nodes.filter(function (item) {
            return rect.x < item.x + item.w && item.x < rect.x + rect.w && rect.y < item.y + item.h && item.y < rect.y + rect.h
          }).map(function (item) { return item.id }) : []
          flowSetSelection(hits)
          render()
        }
      })
      box.addEventListener('pointercancel', function () {
        // 取消拖动：丢弃未提交的偏移并恢复标签原位，避免残留状态。
        if (labelDrag) {
          var cancelled = labelDrag
          labelDrag = null
          cancelled.el.setAttribute('transform', 'translate(' + cancelled.base.x + ' ' + cancelled.base.y + ')')
          cancelled.el.setAttribute('data-label-dx', String(cancelled.base.x))
          cancelled.el.setAttribute('data-label-dy', String(cancelled.base.y))
        }
        waypoint = null
        flowRemoveWaypointHint(box)
        drag = null
        marquee = null
        panning = null
      })
      box.addEventListener('wheel', function (event) {
        event.preventDefault()
        var local = flowLocalPoint(event, box)
        flowZoomAt(event.deltaY < 0 ? 1.1 : 1 / 1.1, local.x, local.y)
      }, { passive: false })
      box.addEventListener('contextmenu', function (event) {
        event.preventDefault()
        var target = event.target as any
        var nodeEl = target && target.closest ? target.closest('[data-flow-node]') : null
        if (nodeEl) {
          var nodeId = nodeEl.getAttribute('data-flow-node')
          // 右键点未选中的节点：先让它成为主选中。保留已选中的连线，
          // 这样节点菜单里的「加拐点」仍可作用于那条连线。
          if (flowSelection().indexOf(nodeId) < 0) {
            D.flowSelected = nodeId
            D.flowSelectedIds = []
          }
          D.flowTool = 'select'
          render()
          showFlowContextMenu('node', event.clientX, event.clientY)
          return
        }
        var edgeEl = target && target.closest ? target.closest('[data-flow-edge-hit], [data-flow-edge], [data-flow-edge-label]') : null
        if (edgeEl) {
          D.flowSelectedEdge = edgeEl.getAttribute('data-flow-edge') || edgeEl.getAttribute('data-flow-edge-hit') || edgeEl.getAttribute('data-flow-edge-label')
          D.flowSelected = ''
          D.flowSelectedIds = []
          render()
          showFlowContextMenu('edge', event.clientX, event.clientY)
          return
        }
        showFlowContextMenu('blank', event.clientX, event.clientY)
      })
    }

    /**
     * 流程图右键菜单：按右键落点分节点 / 连线 / 空白三套动作。
     * 浮层挂在 body 上，点外部或按 Escape 关闭；位置贴光标，越界时向内收。
     */
    function showFlowContextMenu (kind, clientX, clientY) {
      flowCloseContextMenu()
      var close = flowCloseContextMenu
      var item = function (label, action) {
        return h('button', { class: 'mm-ctx-item', onclick: function () { close(); action() } }, label)
      }
      var items: any[] = []
      if (kind === 'node') {
        var node = flowNodeOf(D.flowDoc, D.flowSelected)
        // 节点菜单的「删除」只删节点：flowRemoveSelected 在选中连线时会优先删线。
        var removeNodes = function () {
          var ids = flowSelection()
          if (ids.length) void applyFlowOps(ids.map(function (id) { return { op: 'removeNode', id: id } }), t('daily.flowchartUpdated'))
        }
        items = [
          item(t('daily.flowchartRename'), function () { if (node) inlineRenameFlow(node.id, node.text || '') }),
          item(t('daily.flowchartCopy'), flowCopySelected),
          item(t('daily.flowchartDelete'), removeNodes),
          item(t('daily.flowchartGroup'), flowGroupSelected),
          item(t('daily.flowchartUngroup'), flowUngroupSelected),
          item(t('daily.layerFront'), function () { flowZ('front') }),
          item(t('daily.layerBack'), function () { flowZ('back') }),
        ]
        // 加拐点只对连线有意义：连同线一起选中的场合才出现。
        if (D.flowSelectedEdge) items.push(item(t('daily.flowchartAddWaypoint'), flowAddWaypoint))
        items.push(item(t('daily.flowchartStyleBtn'), flowStylePanel))
      } else if (kind === 'edge') {
        items = [
          item(t('daily.flowchartReconnectFromBtn'), function () { flowReconnect('from') }),
          item(t('daily.flowchartReconnectToBtn'), function () { flowReconnect('to') }),
          item(t('daily.flowchartAddWaypoint'), flowAddWaypoint),
          item(t('daily.flowchartClearWaypoints'), flowClearWaypoints),
          item(t('daily.flowchartStyleBtn'), flowStylePanel),
          item(t('daily.flowchartDelete'), flowRemoveSelected),
        ]
      } else {
        items = [
          D.flowClipboard && D.flowClipboard.length ? item(t('daily.flowchartPaste'), flowPasteClipboard) : null,
          item(t('daily.flowchartSelectAll'), flowSelectAll),
        ].filter(Boolean)
      }
      var menu = h('div', { id: 'fc-context', class: 'mm-context fc-context', style: 'left:' + clientX + 'px;top:' + clientY + 'px' }, items)
      document.body.appendChild(menu)
      // 先量尺寸再夹到视口内：右下角右键时菜单整体上移/左移。
      var rect = menu.getBoundingClientRect()
      var maxX = (window.innerWidth || 0) - rect.width - 4
      var maxY = (window.innerHeight || 0) - rect.height - 4
      menu.style.left = Math.max(4, Math.min(clientX, maxX > 0 ? maxX : clientX)) + 'px'
      menu.style.top = Math.max(4, Math.min(clientY, maxY > 0 ? maxY : clientY)) + 'px'
      // 外部点击或 Escape 关闭；菜单项点击后同样走 close。
      var detach = function () {
        document.removeEventListener('pointerdown', onPointerDown)
        document.removeEventListener('keydown', onKey)
      }
      var close = function () { flowCloseContextMenu() }
      document.addEventListener('pointerdown', onPointerDown)
      document.addEventListener('keydown', onKey)
      function onPointerDown (event) {
        if (menu.contains(event.target as any)) return
        close()
      }
      function onKey (event) {
        if (event.key !== 'Escape') return
        event.preventDefault()
        close()
      }
      menu._detach = detach
    }

    function flowCloseContextMenu () {
      var menu: any = document.getElementById('fc-context')
      if (!menu) return
      var detach = menu._detach
      menu.remove()
      if (detach) detach()
    }

    /**
     * 选中节点的四周箭头：按下任意箭头即从该端口拉线，松开在另一节点上完成连线。
     * 箭头是画布上的绝对定位按钮，随缩放同步位置。
     */
    function attachFlowPortHandles (canvas) {
      if (!canvas) return
      Array.prototype.forEach.call(canvas.querySelectorAll('.fc-port-handle, .fc-draw-line, .fc-endpoint-handle'), function (el) { el.remove() })
      if (!D.flowDoc) return
      canvas.style.position = 'relative'
      var zoom = Math.max(0.1, D.flowZoom)
      // 选中连线：在两端画可拖拽的端点手柄，拖到别的节点即重接该端点。
      if (D.flowSelectedEdge) {
        var edge = flowEdgeOf(D.flowDoc, D.flowSelectedEdge)
        var fromNode = edge ? flowNodeOf(D.flowDoc, edge.from) : null
        var toNode = edge ? flowNodeOf(D.flowDoc, edge.to) : null
        if (!edge || !fromNode || !toNode) return
        var endpoint = function (side, node) {
          var x = FLOW_CANVAS_PAD + D.flowPanX + (node.x + node.w / 2) * zoom
          var y = FLOW_CANVAS_PAD + D.flowPanY + (node.y + node.h / 2) * zoom
          var el = kit.h('button', {
            class: 'fc-endpoint-handle',
            title: t(side === 'from' ? 'daily.flowchartReconnectFromBtn' : 'daily.flowchartReconnectToBtn'),
            style: 'left:' + (x - 8) + 'px;top:' + (y - 8) + 'px',
            onclick: function (event) { event.stopPropagation() },
          }, side === 'from' ? '◉' : '◎')
          var start = function (event) {
            event.preventDefault()
            event.stopPropagation()
            var ghost = kit.h('div', { class: 'fc-draw-line' })
            canvas.appendChild(ghost)
            var origin = { x: event.clientX, y: event.clientY }
            var onMove = function (moveEvent) {
              var dx = moveEvent.clientX - origin.x
              var dy = moveEvent.clientY - origin.y
              var box = canvas.getBoundingClientRect()
              ghost.style.left = (origin.x - box.left) + 'px'
              ghost.style.top = (origin.y - box.top) + 'px'
              ghost.style.width = Math.sqrt(dx * dx + dy * dy) + 'px'
              ghost.style.transform = 'rotate(' + (Math.atan2(dy, dx) * 180 / Math.PI) + 'deg)'
            }
            var finish = function (upEvent, cancelled) {
              document.removeEventListener('pointermove', onMove)
              document.removeEventListener('pointerup', onUp)
              document.removeEventListener('pointercancel', onCancel)
              ghost.remove()
              if (cancelled) { render(); return }
              var hit = document.elementFromPoint(upEvent.clientX, upEvent.clientY) as any
              var nodeEl = hit && hit.closest ? hit.closest('[data-flow-node]') : null
              var targetId = nodeEl ? nodeEl.getAttribute('data-flow-node') : ''
              if (targetId) {
                var patch = {}
                patch[side] = targetId
                void applyFlowOps([{ op: 'updateEdge', id: edge.id, patch: patch }], t('daily.flowchartUpdated'))
              } else {
                render()
              }
            }
            var onUp = function (upEvent) { finish(upEvent, false) }
            var onCancel = function (cancelEvent) { finish(cancelEvent, true) }
            document.addEventListener('pointermove', onMove)
            document.addEventListener('pointerup', onUp)
            document.addEventListener('pointercancel', onCancel)
          }
          el.addEventListener('pointerdown', start)
          canvas.appendChild(el)
        }
        endpoint('from', fromNode)
        endpoint('to', toNode)
        return
      }
      var ids = flowSelection()
      if (ids.length !== 1) return
      var node = flowNodeOf(D.flowDoc, ids[0])
      if (!node) return
      // pan 是屏幕像素（不再乘 zoom）：手柄位置 = 内边距 + 平移 + 节点坐标 × 缩放。
      var left = FLOW_CANVAS_PAD + D.flowPanX + node.x * zoom
      var top = FLOW_CANVAS_PAD + D.flowPanY + node.y * zoom
      var w = node.w * zoom
      var h = node.h * zoom
      var ports = [
        { port: 'top', x: left + w / 2, y: top, arrow: '▲' },
        { port: 'right', x: left + w, y: top + h / 2, arrow: '▶' },
        { port: 'bottom', x: left + w / 2, y: top + h, arrow: '▼' },
        { port: 'left', x: left, y: top + h / 2, arrow: '◀' },
      ]
      var startDrag = function (event, port) {
        event.preventDefault()
        event.stopPropagation()
        D.flowDrawFrom = { id: node.id, port: port }
        var ghost = kit.h('div', { class: 'fc-draw-line' })
        canvas.appendChild(ghost)
        var origin = { x: event.clientX, y: event.clientY }
        var onMove = function (moveEvent) {
          var dx = moveEvent.clientX - origin.x
          var dy = moveEvent.clientY - origin.y
          var length = Math.sqrt(dx * dx + dy * dy)
          var angle = Math.atan2(dy, dx) * 180 / Math.PI
          ghost.style.left = (origin.x - canvas.getBoundingClientRect().left) + 'px'
          ghost.style.top = (origin.y - canvas.getBoundingClientRect().top) + 'px'
          ghost.style.width = length + 'px'
          ghost.style.transform = 'rotate(' + angle + 'deg)'
        }
        var finish = function (upEvent, cancelled) {
          document.removeEventListener('pointermove', onMove)
          document.removeEventListener('pointerup', onUp)
          document.removeEventListener('pointercancel', onCancel)
          ghost.remove()
          D.flowDrawFrom = null
          if (cancelled) { render(); return }
          var target = document.elementFromPoint(upEvent.clientX, upEvent.clientY) as any
          var nodeEl = target && target.closest ? target.closest('[data-flow-node]') : null
          var targetId = nodeEl ? nodeEl.getAttribute('data-flow-node') : ''
          // 命中兜底：落在文字/标签/缩放条上时，按松开点的画布坐标做包围盒命中。
          if (!targetId) {
            var svg = canvas.querySelector('svg')
            if (svg) {
              var at = flowCanvasPoint(upEvent, svg)
              var hit = (D.flowDoc ? D.flowDoc.nodes : []).filter(function (item) {
                return at.x >= item.x && at.x <= item.x + item.w && at.y >= item.y && at.y <= item.y + item.h
              })[0]
              if (hit) targetId = hit.id
            }
          }
          if (targetId && targetId !== node.id) {
            void applyFlowOps([{
              op: 'addEdge',
              edge: { from: node.id, to: targetId, fromPort: port, router: 'orthogonal', arrowEnd: true },
            }], t('daily.flowchartUpdated'))
          } else {
            render()
          }
        }
        var onUp = function (upEvent) { finish(upEvent, false) }
        var onCancel = function (cancelEvent) { finish(cancelEvent, true) }
        document.addEventListener('pointermove', onMove)
        document.addEventListener('pointerup', onUp)
        document.addEventListener('pointercancel', onCancel)
      }
      ports.forEach(function (item) {
        canvas.appendChild(kit.h('button', {
          class: 'fc-port-handle',
          title: t('daily.flowchartDragConnect'),
          style: 'left:' + (item.x - 9) + 'px;top:' + (item.y - 9) + 'px',
          onpointerdown: function (event) { startDrag(event, item.port) },
          onclick: function (event) { event.stopPropagation() },
        }, item.arrow))
      })
    }

    /**
     * 样式面板：选中元素后打开，批量改颜色、字号、文字对齐，并可对多选做对齐/分布。
     */
    /** 原生图表渲染：把 Archify JSON-IR 交给后端渲染成可交互查看器，并给出打开入口。 */
    function flowNativePanel () {
      var TYPES = [
        ['workflow', '工作流'], ['architecture', '架构图'], ['sequence', '时序图'], ['dataflow', '数据流'],
        ['lifecycle', '状态机'], ['erd', 'ER 图'], ['class', '类图'], ['tree', '树形图'],
        ['timeline', '时间线'], ['waterfall', '瀑布图'],
      ]
      var type = h('select', { class: 'fc-align' }, TYPES.map(function (item) { return h('option', { value: item[0] }, item[1]) }))
      var area = h('textarea', { rows: 12, spellcheck: 'false', placeholder: '在此粘贴 Archify JSON-IR 文档（含 meta.title 与 meta.output），或从当前流程图导入。' })
      var importBtn = h('button', {
        class: 'btn small',
        onclick: function () {
          if (!D.flowDoc) { toast(t('daily.flowchartNoSelection'), 'warn'); return }
          void apiGet('flowchart/svg', { id: D.flowDoc.id })
            .then(function (res) {
              type.value = 'workflow'
              area.value = JSON.stringify({ schema_version: 2, diagram_type: 'workflow', meta: { title: D.flowDoc.title, output: 'diagram.html' }, svg: res && res.svg ? '(查看器将复用当前流程图布局)' : '' }, null, 2)
            })
            .catch(reportError)
        },
      }, '从当前流程图导入')
      var runBtn = h('button', {
        class: 'btn primary',
        onclick: function () {
          var document
          try { document = JSON.parse(area.value) } catch (error) { toast('JSON 格式不合法', 'warn'); return }
          runBtn.disabled = true
          api('flowchart/native-render', { type: type.value, document: document })
            .then(function (result) {
              runBtn.disabled = false
              toast(t('daily.flowchartNativeDone'), 'ok')
              if (result && result.downloadUrl) showModal('渲染结果', h('div', { class: 'panel' },
                h('p', null, result.filename + ' · ' + Math.round((result.bytes || 0) / 1024) + ' KB'),
                h('a', { class: 'btn primary', href: result.downloadUrl, target: '_blank', rel: 'noopener' }, t('daily.flowchartOpenResult'))))
            })
            .catch(function (error) { runBtn.disabled = false; reportError(error) })
        },
      }, t('daily.flowchartRender'))
      return showModal(t('daily.flowchartNativeRender'), h('div', { class: 'panel' },
        h('label', { class: 'field' }, h('span', null, t('daily.flowchartShape')), type),
        h('label', { class: 'field' }, h('span', null, 'JSON-IR'), area),
        h('div', { class: 'fc-toolrow' }, importBtn, runBtn)))
    }

    /** 语义设置：阶段、分组、主路径与所选节点的解释/来源，写回 FlowDoc。 */
    function flowSemanticPanel () {
      if (!D.flowDoc) return
      var doc = D.flowDoc
      var selected = flowSelection()[0] ? flowNodeOf(doc, flowSelection()[0]) : null
      var phases = (doc.phases || []).map(function (item) { return item.label + ' [' + item.fromCol + '-' + item.toCol + ']' }).join('，') || '（无）'
      var groups = (doc.groups || []).map(function (item) { return item.label }).join('，') || '（无）'
      var mainPath = (doc.mainPath || []).join(' → ') || '（无）'
      var explanation = h('textarea', { rows: 3, placeholder: '节点解释（1-1200 字），显示在查看器的语义护照中。' }, selected && selected.explanation ? selected.explanation : '')
      var sources = h('input', { type: 'text', placeholder: '来源证据，用逗号分隔，如 src/a.ts:12, docs/b.md', value: selected && selected.sources ? selected.sources.join(', ') : '' })
      var saveNode = function () {
        if (!selected) { toast(t('daily.flowchartNoSelection'), 'warn'); return }
        var list = sources.value.split(',').map(function (item) { return item.trim() }).filter(Boolean)
        var patch: any = { explanation: explanation.value.trim() }
        patch.sources = list.length ? list : null
        void applyFlowOps([{ op: 'updateNode', id: selected.id, patch: patch }], t('daily.flowchartUpdated'))
      }
      var phaseLabel = h('input', { type: 'text', placeholder: '阶段名，如：受理' })
      var phaseFrom = h('input', { type: 'number', min: '0', max: '5', value: '0', placeholder: '起始列' })
      var phaseTo = h('input', { type: 'number', min: '0', max: '5', value: '5', placeholder: '结束列' })
      var addPhase = function () {
        var label = phaseLabel.value.trim()
        if (!label) { toast('请填写阶段名', 'warn'); return }
        var list = (doc.phases || []).slice()
        list.push({
          id: 'phase_' + Date.now().toString(36),
          label: label,
          fromCol: Math.max(0, Math.min(5, Number(phaseFrom.value) || 0)),
          toCol: Math.max(0, Math.min(5, Number(phaseTo.value) || 0)),
        })
        void applyFlowOps([{ op: 'setPhases', phases: list }], t('daily.flowchartUpdated'))
      }
      var groupLabel = h('input', { type: 'text', placeholder: '分组名，如：校验组' })
      var groupLane = h('input', { type: 'text', placeholder: '泳道 id（可空，默认 main）' })
      var groupFrom = h('input', { type: 'number', min: '0', max: '5', value: '0' })
      var groupTo = h('input', { type: 'number', min: '0', max: '5', value: '1' })
      var addGroup = function () {
        var label = groupLabel.value.trim()
        if (!label) { toast('请填写分组名', 'warn'); return }
        var list = (doc.groups || []).slice()
        list.push({
          id: 'group_' + Date.now().toString(36),
          label: label,
          lane: groupLane.value.trim() || 'main',
          fromCol: Math.max(0, Math.min(5, Number(groupFrom.value) || 0)),
          toCol: Math.max(0, Math.min(5, Number(groupTo.value) || 0)),
        })
        void applyFlowOps([{ op: 'setGroups', groups: list }], t('daily.flowchartUpdated'))
      }
      var clearSemantics = function () {
        void applyFlowOps([{ op: 'setPhases', phases: [] }, { op: 'setGroups', groups: [] }, { op: 'setMainPath', ids: [] }], t('daily.flowchartUpdated'))
      }
      var derivePath = function () {
        var ids: string[] = []
        var current = doc.nodes.filter(function (node) { return !doc.edges.some(function (edge) { return edge.to === node.id }) })[0]
        var guard = 0
        while (current && guard < doc.nodes.length) {
          ids.push(current.id)
          var next = doc.edges.filter(function (edge) { return edge.from === current.id })[0]
          current = next ? flowNodeOf(doc, next.to) : null
          guard += 1
        }
        if (ids.length < 2) { toast('没有可推导的主路径', 'warn'); return }
        void applyFlowOps([{ op: 'setMainPath', ids: ids }], t('daily.flowchartUpdated'))
      }
      return showModal(t('daily.flowchartSemantics'), h('div', { class: 'panel' },
        h('p', { class: 'muted' }, '阶段：' + phases),
        h('p', { class: 'muted' }, '分组：' + groups),
        h('p', { class: 'muted' }, '主路径：' + mainPath),
        h('div', { class: 'fc-toolrow' },
          h('button', { class: 'btn small', onclick: derivePath }, t('daily.flowchartDerivePath')),
          h('button', { class: 'btn small danger', onclick: clearSemantics }, t('daily.flowchartClearSemantics'))),
        h('hr'),
        h('p', null, '阶段'),
        h('div', { class: 'fc-toolrow' }, phaseLabel, phaseFrom, phaseTo, h('button', { class: 'btn small', onclick: addPhase }, '添加阶段')),
        h('p', null, '分组'),
        h('div', { class: 'fc-toolrow' }, groupLabel, groupLane, groupFrom, groupTo, h('button', { class: 'btn small', onclick: addGroup }, '添加分组')),
        h('hr'),
        h('p', null, selected ? '选中节点：' + (selected.text || selected.id) : '未选中节点'),
        h('label', { class: 'field' }, h('span', null, '解释'), explanation),
        h('label', { class: 'field' }, h('span', null, '来源'), sources),
        h('div', { class: 'fc-toolrow' }, h('button', { class: 'btn primary', disabled: !selected, onclick: saveNode }, t('daily.flowchartSaveNode')))))
    }

    function flowStylePanel () {
      var ids = flowSelection()
      if (!ids.length) { toast(t('daily.flowchartNoSelection'), 'warn'); return }
      var first = ids.map(function (id) { return flowNodeOf(D.flowDoc, id) }).filter(Boolean)[0] || {}
      var value = function (prop, fallback) { return first[prop] !== undefined ? first[prop] : fallback }
      var applyStyle = function (patch) {
        void applyFlowOps(ids.map(function (id) { return { op: 'updateNode', id: id, patch: patch } }), t('daily.flowchartUpdated'))
      }
      var swatches = ['#ffffff', '#e8f7ee', '#fff7e6', '#eef5ff', '#f7f2ff', '#e9f7fb', '#f2f5fb', '#fffbe6', '#ffe3e3', '#e6f4ea', '#1f2329', '#2f6fed', '#d98b00', '#2f9e5f']
      var colorRow = function (label, key, current) {
        return h('div', { class: 'fc-style-row' },
          h('span', { class: 'fc-style-label' }, label),
          h('input', {
            type: 'color',
            value: current || '#ffffff',
            onchange: function (event) { var patch = {}; patch[key] = event.target.value; applyStyle(patch) },
          }),
          h('div', { class: 'fc-swatches' }, swatches.map(function (color) {
            return h('button', {
              class: 'fc-swatch',
              title: color,
              style: 'background:' + color,
              onclick: function () { var patch = {}; patch[key] = color; applyStyle(patch) },
            })
          })))
      }
      return showModal(t('daily.flowchartStyle'), h('div', { class: 'fc-style-panel' },
        h('p', { class: 'muted' }, t('daily.flowchartStyleHint', { count: ids.length })),
        colorRow(t('daily.flowchartFill'), 'fill', value('fill', '')),
        colorRow(t('daily.flowchartStroke'), 'stroke', value('stroke', '')),
        colorRow(t('daily.flowchartTextColor'), 'textColor', value('textColor', '')),
        h('div', { class: 'fc-style-row' },
          h('span', { class: 'fc-style-label' }, t('daily.flowchartFontSize')),
          h('input', { type: 'number', min: 8, max: 48, value: value('fontSize', 14), onchange: function (event) { applyStyle({ fontSize: Number(event.target.value) || 14 }) } })),
        h('div', { class: 'fc-style-row' },
          h('span', { class: 'fc-style-label' }, t('daily.flowchartTextAlign')),
          ['left', 'center', 'right'].map(function (align) {
            return h('button', { class: 'btn small' + (value('align', 'center') === align ? ' primary' : ''), onclick: function () { applyStyle({ align: align }) } }, t('daily.flowAlign.' + align))
          })),
        ids.length > 1 ? h('div', { class: 'fc-style-row' },
          h('span', { class: 'fc-style-label' }, t('daily.flowchartAlign')),
          [['left', 'daily.alignLeft'], ['centerX', 'daily.alignCenterX'], ['right', 'daily.alignRight'], ['top', 'daily.alignTop'], ['centerY', 'daily.alignCenterY'], ['bottom', 'daily.alignBottom'], ['distributeX', 'daily.distributeX'], ['distributeY', 'daily.distributeY']].map(function (item) {
            return h('button', { class: 'btn small', onclick: function () { flowAlign(item[0]) } }, t(item[1]))
          })) : null,
      ), [{ label: t('common.close'), kind: 'ghost' }], true)
    }

    /** 检查导出 SVG 的文字排版并弹窗展示：出框 / 未居中 / 越界 / 行间重叠。 */
    function checkFlowText () {
      if (!D.flowDoc || D.flowBusy) return
      D.flowBusy = true
      renderKeepScroll()
      apiGet('flowchart/check-text', { id: D.flowDoc.id }).then(function (report) {
        var issues = (report && report.issues) || []
        var stats = (report && report.stats) || {}
        showModal(t('daily.flowchartCheckText'), h('div', { class: 'panel' },
          h('p', { class: issues.length ? 'notice warn' : 'notice ok' },
            issues.length
              ? t('daily.flowchartCheckTextIssues', { count: issues.length })
              : t('daily.flowchartCheckTextOk')),
          h('p', { class: 'muted' }, t('daily.flowchartCheckTextStats', { lines: stats.textLines || 0, inBox: stats.inBox || 0, free: stats.free || 0 })),
          issues.length ? h('div', { class: 'stack' }, issues.slice(0, 100).map(function (issue) {
            return h('div', { class: 'muted' }, issue.message)
          })) : null), [{ label: t('common.close'), kind: 'primary', onClick: function (close) { close() } }])
      }).catch(reportError).then(function () {
        D.flowBusy = false
        renderKeepScroll()
      })
    }

    /** 快捷键帮助：列出的都是代码里真正支持的组合。 */
    function flowShortcutsHelp () {
      var groups = [
        { title: t('daily.shortcutGroupCanvas'), items: [
          [t('daily.flowchartConnect'), 'C'],
          [t('daily.shortcutSelect'), 'Esc'],
          [t('daily.flowchartDelete'), 'Delete'],
          [t('daily.shortcutRename'), 'F2 / 双击'],
          [t('daily.shortcutNudge'), '方向键 / Shift+方向键'],
        ] },
        { title: t('daily.shortcutGroupEdit'), items: [
          [t('daily.flowchartUndo'), 'Ctrl+Z'],
          [t('daily.flowchartRedo'), 'Ctrl+Y / Ctrl+Shift+Z'],
          [t('daily.flowchartDuplicate'), 'Ctrl+D'],
          [t('daily.flowchartGroup') + ' / ' + t('daily.flowchartUngroup'), 'Ctrl+G / Ctrl+Shift+G'],
          [t('daily.flowchartApply'), 'Ctrl+S'],
        ] },
        { title: t('daily.shortcutGroupView'), items: [
          [t('daily.flowchartZoomFit'), 'Ctrl+0'],
          [t('daily.shortcutZoom'), 'Ctrl+滚轮'],
          [t('daily.shortcutPan'), '拖动空白处'],
          [t('daily.shortcutMarquee'), 'Alt 拖动'],
        ] },
      ]
      return showModal(t('daily.flowchartShortcuts'), h('div', { class: 'fc-shortcuts' }, groups.map(function (group) {
        return h('section', null,
          h('h4', null, group.title),
          h('dl', null, group.items.map(function (item) { return [h('dt', null, item[0]), h('dd', null, h('kbd', null, item[1]))] })))
      })), [{ label: t('common.close'), kind: 'ghost' }])
    }

    /** 画布搜索：匹配节点就地高亮，回车跳到下一个。 */
    function applyFlowSearch (query) {
      D.flowSearchQuery = query || ''
      D.flowSearchIndex = 0
      var box = document.getElementById('fc-canvas')
      if (!box || !D.flowDoc) return
      var q = String(query || '').trim().toLowerCase()
      var matches = q ? D.flowDoc.nodes.filter(function (item) { return String(item.text || '').toLowerCase().indexOf(q) >= 0 }) : []
      D.flowSearchMatches = matches.map(function (item) { return item.id })
      Array.prototype.forEach.call(box.querySelectorAll('[data-flow-node]'), function (el) {
        var hit = matches.some(function (item) { return item.id === el.getAttribute('data-flow-node') })
        Array.prototype.forEach.call(el.querySelectorAll('rect, path, circle, ellipse'), function (shape) {
          if (hit) {
            if (!shape.getAttribute('data-search-base')) {
              shape.setAttribute('data-search-base', shape.getAttribute('stroke') || '')
              shape.setAttribute('data-search-width', shape.getAttribute('stroke-width') || '')
            }
            shape.setAttribute('stroke', '#f2a900')
            shape.setAttribute('stroke-width', '3')
          } else if (shape.getAttribute('data-search-base') !== null) {
            shape.setAttribute('stroke', shape.getAttribute('data-search-base') || '')
            shape.setAttribute('stroke-width', shape.getAttribute('data-search-width') || '')
            shape.removeAttribute('data-search-base')
            shape.removeAttribute('data-search-width')
          }
        })
      })
      var label = document.getElementById('fc-search-count')
      if (label) label.textContent = q ? t('daily.searchMatches', { count: matches.length }) : ''
    }

    function flowSearchNext () {
      var ids = D.flowSearchMatches || []
      if (!ids.length) return
      var index = (D.flowSearchIndex || 0) % ids.length
      D.flowSearchIndex = index + 1
      flowSetSelection([ids[index]])
      render()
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
        handle.style.left = (FLOW_CANVAS_PAD + D.flowPanX + (node.x + w) * zoom - 6) + 'px'
        handle.style.top = (FLOW_CANVAS_PAD + D.flowPanY + (node.y + h) * zoom - 6) + 'px'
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
        svg.style.transform = 'translate(' + D.flowPanX + 'px,' + D.flowPanY + 'px)'
        svg.style.transformOrigin = '0 0'
      }
      bindFlowCanvas(canvas)
      attachFlowResizeHandle(canvas)
      attachFlowPortHandles(canvas)
      var zoomBar = h('div', { class: 'fc-zoombar' },
        h('button', { class: 'btn small', title: t('daily.flowchartZoomOut'), onclick: function () { flowZoomAt(1 / 1.2, 0, 0) } }, '−'),
        h('input', {
          type: 'range',
          id: 'fc-zoom-range',
          min: '30',
          max: '300',
          step: '10',
          value: String(Math.round(D.flowZoom * 100)),
          'aria-label': t('daily.flowchartZoom'),
          // 拖动中只就地更新画布与手柄，不整页重建（否则滑杆被卸载、拖动被打断）。
          oninput: function (event) { setFlowZoomInPlace(Number(event.target.value) / 100) },
        }),
        h('button', { class: 'btn small', title: t('daily.flowchartZoomIn'), onclick: function () { flowZoomAt(1.2, 0, 0) } }, '+'),
        h('span', { class: 'fc-zoom-value' }, Math.round(D.flowZoom * 100) + '%'),
        h('button', { class: 'btn small', title: t('daily.flowchartCheckTextHint'), onclick: checkFlowText }, t('daily.flowchartCheckText')),
        h('button', { class: 'btn small', onclick: function () { D.flowZoom = 1; D.flowPanX = 0; D.flowPanY = 0; render() } }, t('daily.flowchartZoomFit')))
      if (D.flowRenameId) {
        canvas.appendChild(h('input', {
          id: 'fc-inline-input',
          class: 'mm-inline-input',
          value: D.flowRenameText,
          oninput: function (event) { D.flowRenameText = event.target.value },
          onkeydown: function (event) {
            if (event.key === 'Enter') { event.preventDefault(); commitFlowRename() }
            else if (event.key === 'Escape') { event.preventDefault(); D.flowRenameId = ''; D.flowRenameText = ''; D.flowRenameKind = ''; render() }
          },
          onblur: function () { commitFlowRename() },
        }))
      }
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
          h('p', { class: 'muted', id: 'fc-waypoint-count' }, t('daily.flowchartWaypointCount', { count: (edge.points ?? []).length })),
          h('div', { class: 'toolbar' },
            h('button', { class: 'btn primary', disabled: D.flowBusy, onclick: function () { void flowApplyEdgeInspector(false) } }, t('daily.flowchartApply')),
            h('button', { class: 'btn small', onclick: function () { flowReconnect('from') } }, t('daily.flowchartReconnectFromBtn')),
            h('button', { class: 'btn small', onclick: function () { flowReconnect('to') } }, t('daily.flowchartReconnectToBtn')),
            h('button', { class: 'btn small', onclick: flowAddWaypoint }, t('daily.flowchartAddWaypoint')),
            h('button', { class: 'btn small', disabled: !(edge.points ?? []).length, onclick: flowClearWaypoints }, t('daily.flowchartClearWaypoints')),
            h('button', { class: 'btn small danger', onclick: flowRemoveSelected }, t('daily.flowchartDelete'))))
          : h('div', { class: 'mm-inspector muted' }, t('daily.flowchartNoSelection'))
      var source = h('textarea', { id: 'fc-source', rows: 12, spellcheck: 'false' }, D.flowSourceText || JSON.stringify(doc, null, 2))
      return h('div', { class: 'page mm-editor-page' },
        h('section', { class: 'hero' },
          h('h2', null, doc.title),
          h('p', null, t('daily.flowchartNodeCount', { count: doc.nodes.length }) + ' · ' + t('daily.flowchartEdgeCount', { count: doc.edges.length }) + ' · rev ' + doc.revision),
          h('div', { class: 'meta' }, h('span', { class: 'pill', id: 'fc-save-status' }, D.flowSaveStatus)),
          // 工具栏按用途分行：模式与形状 / 编辑 / 对齐层级 / 导出，每行按钮同一高度。
          h('div', { class: 'fc-toolbar' },
            h('div', { class: 'fc-toolrow' },
              h('button', { class: 'btn small' + (D.flowTool === 'select' ? ' primary' : ''), onclick: function () { D.flowTool = 'select'; D.flowConnectFrom = ''; render() } }, t('daily.flowchartSelect')),
              h('button', { class: 'btn small' + (D.flowTool === 'connect' ? ' primary' : ''), onclick: function () { D.flowTool = 'connect'; D.flowConnectFrom = ''; D.flowSelectedEdge = ''; render() } }, t('daily.flowchartConnect')),
              h('span', { class: 'fc-divider' }),
              h('span', { class: 'fc-palette' }, FLOW_SHAPES.map(function (item) {
                return h('button', {
                  class: 'btn small' + (D.flowTool === item[0] ? ' primary' : ''),
                  onclick: function () { D.flowTool = item[0]; D.flowConnectFrom = ''; render() },
                }, t(item[1]))
              }))),
            h('div', { class: 'fc-toolrow' },
              h('button', { class: 'btn small', disabled: D.flowBusy || D.flowHistoryIndex <= 0, onclick: flowUndo }, t('daily.flowchartUndo')),
              h('button', { class: 'btn small', disabled: D.flowBusy || D.flowHistoryIndex >= D.flowHistory.length - 1, onclick: flowRedo }, t('daily.flowchartRedo')),
              h('span', { class: 'fc-divider' }),
              h('button', { class: 'btn small', disabled: D.flowBusy, onclick: function () { void applyFlowOps([{ op: 'autoLayout' }], t('daily.flowchartUpdated')) } }, t('daily.flowchartAutoLayout')),
              h('button', { class: 'btn small', onclick: flowNativePanel }, t('daily.flowchartNativeRender')),
              h('button', { class: 'btn small', onclick: flowSemanticPanel }, t('daily.flowchartSemantics')),
              h('button', { class: 'btn small', onclick: flowStylePanel }, t('daily.flowchartStyleBtn')),
              h('button', { class: 'btn small', onclick: flowGroupSelected }, t('daily.flowchartGroup')),
              h('button', { class: 'btn small', onclick: flowUngroupSelected }, t('daily.flowchartUngroup')),
              h('button', { class: 'btn small danger', onclick: flowRemoveSelected }, t('daily.flowchartDelete'))),
            h('div', { class: 'fc-toolrow' },
              h('select', {
                class: 'fc-align',
                'aria-label': t('daily.flowchartAlign'),
                onchange: function (event) { if (event.target.value) flowAlign(event.target.value); event.target.value = '' },
              }, [
                h('option', { value: '' }, t('daily.flowchartAlign')),
                h('option', { value: 'left' }, t('daily.alignLeft')),
                h('option', { value: 'right' }, t('daily.alignRight')),
                h('option', { value: 'top' }, t('daily.alignTop')),
                h('option', { value: 'bottom' }, t('daily.alignBottom')),
                h('option', { value: 'centerX' }, t('daily.alignCenterX')),
                h('option', { value: 'centerY' }, t('daily.alignCenterY')),
                h('option', { value: 'distributeX' }, t('daily.distributeX')),
                h('option', { value: 'distributeY' }, t('daily.distributeY')),
              ]),
              h('select', {
                class: 'fc-layer',
                'aria-label': t('daily.flowchartLayer'),
                onchange: function (event) { if (event.target.value) flowZ(event.target.value); event.target.value = '' },
              }, [
                h('option', { value: '' }, t('daily.flowchartLayer')),
                h('option', { value: 'front' }, t('daily.layerFront')),
                h('option', { value: 'forward' }, t('daily.layerForward')),
                h('option', { value: 'backward' }, t('daily.layerBackward')),
                h('option', { value: 'back' }, t('daily.layerBack')),
              ]),
              h('span', { class: 'fc-divider' }),
              h('span', { class: 'fc-export-group' },
                h('strong', { class: 'fc-group-label' }, t('daily.flowchartExport')),
                ['json', 'svg', 'png', 'jpg', 'pdf', 'html'].map(function (format) {
                  return h('button', { class: 'btn small', onclick: function () { exportFlow(doc.id, format) } }, format === 'html' ? t('daily.flowchartExportViewer') : format.toUpperCase())
                })))),
          h('div', { class: 'fc-toolrow' },
            h('input', {
              class: 'mm-search',
              type: 'search',
              placeholder: t('daily.flowchartSearch'),
              value: D.flowSearchQuery || '',
              oninput: function (event) { applyFlowSearch(event.target.value) },
              onkeydown: function (event) { if (event.key === 'Enter') { event.preventDefault(); flowSearchNext() } },
            }),
            h('span', { class: 'muted', id: 'fc-search-count' }, D.flowSearchQuery ? t('daily.searchMatches', { count: (D.flowSearchMatches || []).length }) : ''),
            h('button', { class: 'btn small', onclick: function () { flowSearchNext() } }, t('daily.searchNext')),
            h('button', { class: 'btn small', onclick: flowShortcutsHelp }, t('daily.flowchartShortcuts')))),
        notice(),
        D.flowTool === 'connect' ? h('p', { class: 'muted' }, t('daily.flowchartConnectHint')) : null,
        h('div', { class: 'mm-editor fc-editor' },
          h('div', { class: 'mm-canvas-wrap fc-canvas-wrap' }, canvas, zoomBar),
          inspector),
        h('section', { class: 'panel mm-source-panel' },
          h('div', { class: 'toolbar' },
            h('strong', null, t('daily.flowchartSource')),
            h('button', { class: 'btn primary', disabled: D.flowBusy, onclick: flowSourceApply }, t('daily.flowchartApply'))),
          h('p', { class: 'muted' }, t('daily.flowchartSourceHint')),
          source))
    }

    function page () {
      // 三栏工作台的子视图：?view=workspace 只渲染工作区块，?view=project 只渲染工程区。
      var view = viewParam()
      if (view === 'workspace') return h('div', { class: 'page code-page code-embed' }, workspaceOnly())
      if (view === 'project') return h('div', { class: 'page code-page code-embed' }, projectOnly())
      if (D.page === 'artifacts') return artifactPreview ? artifactPreview.page() : h('div', { class: 'page' }, h('div', { class: 'notice error' }, t('art.scriptMissing')))
      if (D.page === 'creation') {
        return creationViews
          ? creationViews.page()
          : h('div', { class: 'page' }, h('div', { class: 'notice error' }, t('daily.creationScriptMissing')))
      }
      if (D.page === 'meeting' && meetingViews) return meetingViews.page()
      // 文档 / 表格 / 演示三件套只由独立编辑器脚本渲染；旧表单页已移除。
      if (D.page === 'word' || D.page === 'word-project') return wordEditor ? wordEditor.page() : editorMissing('word')
      if (D.page === 'excel' || D.page === 'excel-project') return excelEditor ? excelEditor.page() : editorMissing('excel')
      if (D.page === 'ppt' || D.page === 'ppt-project') return pptEditor ? pptEditor.page() : editorMissing('ppt')
      if (D.page === 'prototype') return prototypeViews ? prototypeViews.page() : h('div', { class: 'notice error' }, t('daily.protoScriptMissing'))
      if (D.page === 'bid-suite') return bidSuitePage()
      if (D.page === 'tables') return tablesPage()
      if (D.page === 'memos') return memosPage()
      if (D.page === 'presentations') return presentationsPage()
      if (D.page === 'convert') return convertPage()
      if (D.page === 'pdf') return pdfPage()
      if (D.page === 'bid-project') return bidProjectPage()
      if (D.page === 'tender-review') return tenderReviewPage()
      if (D.page === 'research') return researchProjectsPage()
      if (D.page === 'research-project') return researchProjectPage()
      if (D.page === 'code') return codePage()
      if (D.page === 'mindmap') return mindmapPage()
      if (D.page === 'mindmap-editor') return mindmapEditorPage()
      if (D.page === 'flowchart') return flowchartPage()
      if (D.page === 'flowchart-editor') return flowchartEditorPage()
      return workbench()
    }

    /** 独立编辑器脚本缺失时的提示页（不再回退到旧表单页）。 */
    function editorMissing (what: string): any {
      return h('div', { class: 'page' },
        h('div', { class: 'notice error has-actions', role: 'alert' },
          h('div', { class: 'notice-text' }, t('daily.editorMissing', { editor: what })),
          h('div', { class: 'notice-actions' },
            h('button', { class: 'btn small', onclick: function () { window.location.reload() } }, t('common.retry')))))
    }

    /** 流程图选中变化后按需重取带高亮的 SVG；其它页面保持原样。 */
    function afterRender () {
      if (D.page === 'flowchart-editor' && D.flowDoc) { overlayFlowSelection(); attachFlowResizeHandle(document.getElementById('fc-canvas')) }
      if (D.page === 'mindmap-editor') filterMapTree()
      // 科研文献检索：进入页签或搜索后把焦点交给关键词输入框，一次即清标记。
      if (D.page === 'research-project' && D.researchFocusQuery) {
        D.researchFocusQuery = false
        var queryInput = document.getElementById('research-lit-query')
        if (queryInput) queryInput.focus()
      }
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
      if (D.page === 'tender-review') { D.reviewProject = null; D.suiteTab = 'review'; go('bid-suite'); return true }
      if (D.page === 'research-project') { D.researchProject = null; D.researchError = ''; go('research'); return true }
      if (D.page === 'research') { D.researchProjects = null; go('home'); return true }
      if (D.page === 'ppt-project') {
        if (pptEditor && pptEditor.back()) return true
        go('ppt'); return true
      }
      if (D.page === 'word-project') {
        if (wordEditor && wordEditor.back()) return true
        go('word'); return true
      }
      if (D.page === 'excel-project') {
        if (excelEditor && excelEditor.back()) return true
        go('excel'); return true
      }
      if (D.page === 'mindmap-editor') { D.mapDoc = null; D.mapSvg = ''; D.page = 'mindmap'; void loadMindmaps(); return true }
      if (D.page === 'flowchart-editor') { D.flowDoc = null; D.flowSvg = ''; D.page = 'flowchart'; void loadFlowcharts(); return true }
      if (D.page === 'mindmap' || D.page === 'flowchart') { D.page = 'home'; render(); return true }
      if (D.page === 'tables' && D.tableId) { D.tableId = 0; D.tableRows = null; render(); return true }
      if (D.page === 'code') { D.page = 'home'; stopCodePoll(); stopWorkspacePoll(); render(); return true }
      if (D.page === 'bid-suite' || D.page === 'tables' || D.page === 'memos' || D.page === 'presentations' || D.page === 'convert' || D.page === 'pdf' || D.page === 'ppt' || D.page === 'word' || D.page === 'excel' || D.page === 'mindmap') { D.page = 'home'; render(); return true }
      return false
    }

    /**
     * 方向键导航：上/下按结构在父、首个子、兄弟间移动；左/右在水平方向时选兄弟。
     * 画布是静态 SVG，这里只根据文档树推算邻接节点。
     */
    function navigateMapNode (key) {
      if (!D.mapDoc || !D.mapSelected) return
      var sheet = currentSheet()
      if (!sheet) return
      var node = findMapNode(D.mapDoc, D.mapSelected)
      if (!node) return
      var parent = findMapParent(D.mapDoc, D.mapSelected)
      var siblings = parent ? (parent.children || []) : [sheet.root]
      var index = siblings.indexOf(node)
      var vertical = sheet.structure !== 'org-down' && sheet.structure !== 'org-up'
      var target: any = null
      if (key === 'ArrowUp') target = vertical ? (index > 0 ? siblings[index - 1] : parent) : parent
      else if (key === 'ArrowDown') target = node.children && node.children[0]
      else if (key === 'ArrowLeft') target = vertical ? parent : (index > 0 ? siblings[index - 1] : parent)
      else if (key === 'ArrowRight') target = vertical ? (node.children && node.children[0]) : (index < siblings.length - 1 ? siblings[index + 1] : node.children && node.children[0])
      if (target && target.id) {
        D.mapSelected = target.id
        render()
      }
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
        // 弹窗打开时快捷键不应再操作底层画布（否则会误删/误改背后的节点）。
        var modalRoot = document.getElementById('modal-root')
        if (modalRoot && modalRoot.children.length && !editing) return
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
          if (meta && event.key === '0') { event.preventDefault(); fitMap(); return }
          if (event.key === 'Tab') { event.preventDefault(); void addMapChild(); return }
          if (event.key === 'Enter') { event.preventDefault(); void addMapSibling(); return }
          if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); void removeMapNode(); return }
          if (event.key === 'F2') {
            event.preventDefault()
            var selected = D.mapDoc ? findMapNode(D.mapDoc, D.mapSelected) : null
            if (selected) inlineRenameMap(selected.id, selected.text)
            return
          }
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            navigateMapNode(event.key)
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
          if (meta && event.key.toLowerCase() === 'd') { event.preventDefault(); void flowDuplicateSelected(); return }
          if (meta && event.key.toLowerCase() === 'g') { event.preventDefault(); void (event.shiftKey ? flowUngroupSelected() : flowGroupSelected()); return }
          if (meta && event.key === '0') { event.preventDefault(); D.flowZoom = 1; D.flowPanX = 0; D.flowPanY = 0; render(); return }
          if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); void flowRemoveSelected(); return }
          if (event.key === 'F2' && D.flowSelected) {
            event.preventDefault()
            var flowNode = flowNodeOf(D.flowDoc, D.flowSelected)
            if (flowNode) inlineRenameFlow(flowNode.id, flowNode.text)
            return
          }
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            var step = event.shiftKey ? 10 : 1
            var delta = { ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] }[event.key]
            var moving = D.flowDoc ? flowSelection().map(function (id) { return flowNodeOf(D.flowDoc, id) }).filter(Boolean) : []
            if (moving.length) {
              event.preventDefault()
              void applyFlowOps(moving.map(function (item) {
                return { op: 'moveNode', id: item.id, x: Math.max(0, item.x + delta[0]), y: Math.max(0, item.y + delta[1]) }
              }), t('daily.flowchartUpdated'))
            }
            return
          }
          if (event.key === 'Escape') {
            D.flowTool = 'select'
            D.flowConnectFrom = ''
            flowSetSelection([])
            render()
          }
        }
      })
    }

    var dailyApi: any = {
      page: page, go: go, back: back, atHome: function () { return D.page === 'home' },
      currentPage: function () { return D.page }, loadMeta: loadMeta, afterRender: afterRender,
      /**
       * 外部入口（全局搜索）按类型打开文档：pdf 走 PDF 页，word / excel / ppt 交给各自的编辑器。
       * 编辑器脚本缺失时只给出错误提示，不抛错。
       */
      openDocument: function (kind, id) {
        if (kind === 'pdf') { openPdfDoc(id); return }
        if (kind === 'mindmap') { go('mindmap'); void openMap(id); return }
        if (kind === 'flowchart') { go('flowchart'); void openFlowchart(id); return }
        if (kind === 'prototype') {
          go('prototype')
          if (prototypeViews && typeof prototypeViews.open === 'function' && id) {
            void prototypeViews.open(String(id))
          }
          return
        }
        if (kind === 'creation') {
          go('creation')
          // go('creation') 会触发 creationViews.load()（默认回到项目列表）；等它完成后
          // 再打开目标项目，避免 load 的 reset 把刚打开的项目清掉。
          if (creationViews && typeof creationViews.openProject === 'function') {
            Promise.resolve(creationViews.load({ keepProject: true })).then(function () {
              return creationViews.openProject(id)
            }).catch(function () { /* 加载失败时页面已显示错误，不重复提示。 */ })
          }
          return
        }
        if (kind === 'artifacts' || kind === 'image') {
          D.page = 'artifacts'
          render()
          if (artifactPreview && typeof artifactPreview.openArtifact === 'function') artifactPreview.openArtifact(kind, id)
          return
        }
        if (kind === 'table') { go('tables'); openTable(id); return }
        if (kind === 'presentation') { go('presentations'); openPresentation(id); return }
        if (kind === 'memo') {
          go('memos')
          apiGet('memos/state').then(function (state) {
            D.memoState = state || { memos: [], tags: [], total: 0, archived: 0 }
            var memo = Array.isArray(D.memoState.memos)
              ? D.memoState.memos.find(function (entry: any) { return String(entry.id) === String(id) })
              : null
            if (memo) startMemo(memo)
            else render()
          }).catch(function (error) { D.error = error && error.message ? error.message : String(error); render() })
          return
        }
        if (kind !== 'word' && kind !== 'excel' && kind !== 'ppt') {
          // 未知类型不能静默回退到 Word 编辑器（会拿数字 id 去查不存在的 Word 文档）。
          toast(t('daily.artifactsKindUnsupported'), 'error')
          return
        }
        var target = kind === 'excel' ? 'excel' : kind === 'ppt' ? 'ppt' : 'word'
        var editor = target === 'word' ? wordEditor : target === 'excel' ? excelEditor : pptEditor
        D.error = ''
        D.page = target + '-project'
        if (editor && typeof editor.openById === 'function') editor.openById(id)
        else { D.error = t('daily.editorMissing', { editor: target }); render() }
      },
      artifact: artifactPreview,
      creation: creationViews,
      /** 打开产物工作台并定位到指定产物（创作图片列表等入口复用）。 */
      openArtifact: function (kind: string, rawId: any) {
        go('artifacts')
        if (artifactPreview && typeof artifactPreview.openArtifact === 'function') artifactPreview.openArtifact(kind, rawId)
      },
    }
    // 产物工作台 / 预览器需要按 kind 跳到对应编辑器：通过这个全局只读引用协作，避免脚本间循环依赖。
    ;(window as any).__awbotdshDailyViews = dailyApi
    return dailyApi
  }

  ;(window as any).AwbotdshInsightDailyViews = { install: install }
})()

