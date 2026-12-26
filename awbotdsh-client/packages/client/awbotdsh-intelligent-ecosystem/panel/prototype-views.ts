// 日常工作「原型」卡片：列表、iframe 画布编辑、检查器（样式/图层/交互）、源码与多格式导出。
// 面板最终以浏览器脚本加载（module: none），这里只做运行时逻辑，不引入 Node 依赖。
if (!(window as any).AwbotdshInsightPrototypeViews) (function () {
  'use strict'

  var K: import('./types/kit.ts').PanelKit | null = null
  var S: any = {
    view: 'list',
    docs: null,
    doc: null,
    pageId: '',
    loading: false,
    busy: false,
    importing: false,
    importName: '',
    error: '',
    sourceOpen: false,
    sourceTab: 'json',
    sourceText: '',
    sourceDirty: false,
    sourceError: '',
    textText: '',
    textError: '',
    reportData: null,
    reportText: '',
    reportError: '',
    selectedId: '',
    grid: 8,
    inspectorTab: 'style',
    inspectorOpen: false,
    libraries: null,
    libraryError: '',
    libraryLoading: false,
    libOpen: false,
    libTab: 'systems',
    libQuery: '',
    libDetail: null,
    /** 模板示例页缓存：id → example.html；只取前若干个，避免一次拉全库。 */
    libExamples: {},
    libExamplesLoading: false,
    /** 图片生成进行中：与其它请求分开，避免整页按钮一起变灰。 */
    imageBusy: false,
    newOpen: false,
    newSystem: '',
    newTemplate: '',
    newMode: 'prototype',
    designOpen: false,
    designMessages: [],
    designInput: '',
    designBusy: false,
    designError: '',
    frame: null,
    frameHtml: '',
    editor: null,
  }

  function k (): import('./types/kit.ts').PanelKit {
    if (!K) throw new Error('prototype views not installed')
    return K
  }

  function t (key: string, vars?: Record<string, unknown>): string {
    return k().t(key, vars)
  }

  /** 提示条：可关闭，需要时给重试。 */
  function noticeBox (message: string, opts?: { kind?: string; onRetry?: () => void; onClose?: () => void }) {
    var options = opts || {}
    var h = k().h
    var retry = options.onRetry
    var close = options.onClose
    return h('div', {
      class: 'notice ' + (options.kind || '') + ((retry || close) ? ' has-actions' : ''),
      role: options.kind === 'error' ? 'alert' : 'status',
    },
    h('div', { class: 'notice-text' }, message),
    (retry || close)
      ? h('div', { class: 'notice-actions' },
        retry ? h('button', { class: 'btn small', onclick: retry }, t('common.retry')) : null,
        close ? h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: close }, '×') : null)
      : null)
  }

  function render (): void {
    k().render()
  }

  /** 错误提示统一格式：消息 + 服务端给的可行动建议（guidance）。 */
  function errorText (error: any): string {
    var message = error && error.message ? String(error.message) : String(error)
    var guidance = error && error.guidance ? String(error.guidance) : ''
    return guidance && message.indexOf(guidance) < 0 ? message + ' ' + guidance : message
  }

  function api (action: string, body?: unknown): Promise<any> {
    return k().api('daily/' + action, body)
  }

  function apiGet (action: string, params?: Record<string, unknown>): Promise<any> {
    return k().apiGet('daily/' + action, params)
  }

  function toast (message: string, kind?: string): void {
    k().toast(message, kind)
  }

  function go (page: string): void {
    if (page === 'prototype' || page === 'home' || page === 'list' || page === '') {
      S.view = 'list'
      S.doc = null
      S.sourceOpen = false
      S.error = ''
    }
    render()
    if (S.view === 'list') void loadList()
  }

  function loadList (): Promise<void> {
    S.loading = true
    render()
    return apiGet('prototype/list').then(function (rows) {
      S.docs = Array.isArray(rows) ? rows : []
    }).catch(function (error) {
      S.docs = []
      S.error = errorText(error)
    }).finally(function () {
      S.loading = false
      render()
    })
  }

  function open (id: string): Promise<void> {
    S.loading = true
    S.error = ''
    render()
    return apiGet('prototype/get', { id: id }).then(function (doc) {
      S.doc = doc
      S.view = 'edit'
      S.pageId = doc && doc.pages && doc.pages.length ? doc.pages[0].id : ''
      S.selectedId = ''
      S.sourceText = JSON.stringify(doc, null, 2)
      S.sourceDirty = false
      S.sourceError = ''
      S.textText = ''
      S.reportData = null
      S.reportText = ''
      S.reportError = ''
      S.sourceTab = 'json'
      S.frame = null
      S.frameHtml = ''
      resetEditor()
    }).catch(function (error) {
      S.view = 'list'
      S.error = errorText(error)
    }).finally(function () {
      S.loading = false
      S.busy = false
      render()
    })
  }

  /* ------------------------------------------------ 画布编辑 */

  function resetEditor (): void {
    if (S.editor) S.editor.detach()
    S.editor = null
  }

  function nodesOf (doc: any, pageId: string): any[] {
    var page = doc && doc.pages ? doc.pages.filter(function (item: any) { return item.id === pageId })[0] : null
    return page && Array.isArray(page.nodes) ? page.nodes : []
  }

  function walk (nodes: any[], visit: (node: any, depth: number) => void, depth?: number): void {
    var level = depth || 0
    for (var i = 0; i < (nodes || []).length; i += 1) {
      var node = nodes[i]
      visit(node, level)
      if (node.children) walk(node.children, visit, level + 1)
      var states = node.states || []
      for (var j = 0; j < states.length; j += 1) walk(states[j].nodes || [], visit, level + 1)
    }
  }

  function findNode (doc: any, id: string): any {
    var found: any = null
    if (!doc || !id) return null
    for (var i = 0; i < doc.pages.length; i += 1) {
      walk(doc.pages[i].nodes, function (node: any) { if (!found && node.id === id) found = node })
    }
    return found
  }

  function ensureEditor (frame: HTMLIFrameElement): void {
    var factory = (window as any).AwbotdshProtoCanvas
    if (!factory) return
    if (S.editor) {
      S.editor.attach(frame)
      return
    }
    S.editor = new factory.ProtoCanvasEditor({
      selectedNodeId: function () { return S.selectedId },
      setSelectedNodeId: function (id: string) { S.selectedId = id },
      gridSize: function () { return Number(S.grid) || 0 },
      changed: function () { refreshInspector() },
      dismissed: function () { if (S.inspectorOpen) closeInspector() },
      commit: function (ops: unknown[]) { return commitOps(ops) },
    })
    S.editor.attach(frame)
  }

  /** 提交一批操作：带 revision 保护；成功后用返回的文档刷新状态与画布。 */
  function commitOps (ops: unknown[]): Promise<boolean> {
    if (!S.doc) return Promise.resolve(false)
    S.busy = true
    var structural = (ops as any[]).some(function (op) { return !op || !/^(updateNode|setPanelState|setVariable)$/.test(String(op.op)) })
    return api('prototype/apply', { id: S.doc.id, expectedRevision: S.doc.revision, ops: ops }).then(function (doc: any) {
      applyDoc(doc)
      if (structural) reloadFrame()
      return true
    }).catch(function (error: any) {
      S.error = errorText(error)
      render()
      return false
    }).finally(function () {
      S.busy = false
      render()
    })
  }

  function applyDoc (doc: any): void {
    S.doc = doc
    if (!S.sourceDirty) S.sourceText = JSON.stringify(doc, null, 2)
    var pageExists = doc.pages.some(function (item: any) { return item.id === S.pageId })
    if (!pageExists) S.pageId = doc.pages.length ? doc.pages[0].id : ''
    if (S.selectedId && !findNode(doc, S.selectedId)) S.selectedId = ''
    S.textText = ''
    S.reportData = null
    S.reportText = ''
  }

  /** 预览与面板同源：服务端渲染同一份 HTML（含运行时），画布编辑直接挂在这个 iframe 上。 */
  function previewUrl (): string {
    if (!S.doc) return 'about:blank'
    var url = '/api/intelligent-work/daily/prototype/preview?id=' + encodeURIComponent(S.doc.id)
    if (S.pageId) url += '&page=' + encodeURIComponent(S.pageId)
    // revision 参与地址，提交后同一页面也会真正重新加载，而不是命中浏览器缓存。
    url += '&rev=' + encodeURIComponent(String(S.doc.revision || 0))
    return url
  }

  function reloadFrame (): void {
    var frame = S.frame as HTMLIFrameElement | null
    if (!frame || !frame.parentNode) return
    frame.src = previewUrl()
  }

  function selectNode (id: string): void {
    S.selectedId = id
    if (S.editor) S.editor.paintSelection()
    render()
  }

  /* ------------------------------------------------ 设计库与新建 */

  /** 设计库只取一次；mode 决定模板列表过滤。 */
  function loadLibraries (force?: boolean): void {
    if (S.libraries && !force) return
    S.libraryError = ''
    apiGet('prototype/libraries').then(function (result: any) {
      S.libraries = result || { systems: [], templates: [], craft: [], skills: [], prompts: [] }
      render()
    }).catch(function (error) {
      S.libraryError = errorText(error)
      render()
    }).finally(function () {
      S.libraryLoading = false
    })
  }

  /** 新建对话框：选设计系统与模板；不选模板则新建空白画布。 */
  function newDocDialog (): HTMLElement {
    var h = k().h
    var libs = S.libraries || { systems: [], templates: [] }
    var systems = libs.systems || []
    var templates = (libs.templates || []).filter(function (item: any) { return item.mode === S.newMode })
    var modes = [
      { id: 'prototype', label: t('daily.protoNewModePrototype') },
      { id: 'deck', label: t('daily.protoNewModeDeck') },
      { id: 'image', label: t('daily.protoNewModeImage') },
      { id: 'video', label: t('daily.protoNewModeVideo') },
      { id: 'audio', label: t('daily.protoNewModeAudio') },
    ]
    return h('section', { class: 'proto-new' },
      h('div', { class: 'proto-new-head' },
        h('strong', null, t('daily.protoNewTitle')),
        h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: function () { S.newOpen = false; render() } }, '×')),
      S.libraryError ? h('div', { class: 'notice error' }, S.libraryError) : null,
      h('div', { class: 'proto-new-grid' },
        h('label', { class: 'proto-field' }, h('span', null, t('daily.protoDesignSystem')),
          h('select', { onchange: function (event: any) { S.newSystem = event.target.value } },
            h('option', { value: '' }, t('daily.protoNone')),
            systems.map(function (item: any) {
              return h('option', { value: item.id, selected: S.newSystem === item.id ? 'selected' : null }, item.name + (item.category ? ' · ' + item.category : ''))
            }))),
        h('label', { class: 'proto-field' }, h('span', null, t('daily.protoTemplateMode')),
          h('select', { onchange: function (event: any) { S.newMode = event.target.value; S.newTemplate = ''; render() } },
            modes.map(function (item) {
              return h('option', { value: item.id, selected: S.newMode === item.id ? 'selected' : null }, item.label)
            })))),
      h('div', { class: 'proto-field' }, h('span', null, t('daily.protoTemplate')),
        h('select', {
          onchange: function (event: any) {
            S.newTemplate = event.target.value
            render()
          },
        },
          h('option', { value: '' }, t('daily.protoBlankCanvas')),
          templates.map(function (item: any) {
            return h('option', { value: item.id, selected: S.newTemplate === item.id ? 'selected' : null }, item.name)
          }))),
      // 该模式下没有模板时明确说明，而不是只给一个「空白画布」选项。
      templates.length === 0 ? h('p', { class: 'muted' }, t('daily.protoNoTemplatesForMode')) : null,
      S.newTemplate ? templateHint(templates.filter(function (item: any) { return item.id === S.newTemplate })[0]) : null,
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', disabled: S.busy, onclick: createFromDialog }, t('daily.protoCreate'))))
  }

  function templateHint (item: any): HTMLElement | null {
    if (!item) return null
    var h = k().h
    return h('p', { class: 'muted' },
      (item.description || item.name) + (item.hasExample === false ? ' · ' + t('daily.protoTemplateNoExample') : ''))
  }

  function createFromDialog (): void {
    S.newOpen = false
    if (S.newTemplate) {
      S.busy = true
      render()
      api('prototype/create-from-template', {
        templateId: S.newTemplate,
        ...(S.newSystem ? { systemId: S.newSystem } : {}),
      }).then(function (doc) {
        return open(doc.id)
      }).catch(function (error) {
        S.error = errorText(error)
        S.busy = false
        render()
      })
      return
    }
    createDoc(S.newSystem)
  }

  function createDoc (systemId?: string): void {
    S.busy = true
    render()
    api('prototype/create', { title: t('daily.protoUntitled') }).then(function (doc) {
      if (systemId) {
        return api('prototype/update', { id: doc.id, systemId: systemId, expectedRevision: doc.revision }).then(function () { return doc })
      }
      return doc
    }).then(function (doc) {
      return open(doc.id)
    }).catch(function (error) {
      S.error = errorText(error)
      S.busy = false
      render()
    })
  }

  /* ------------------------------------------------ HTML 文件包读写 */

  function pickPackage (): void {
    var input = document.getElementById('proto-package-input')
    if (input) input.click()
  }

  function packageInput (event: any): void {
    var file = event && event.target && event.target.files ? event.target.files[0] : null
    if (event && event.target) event.target.value = ''
    if (file) importPackage(file)
  }

  function importPackage (file: File): void {
    if (!/\.zip$/i.test(file.name)) {
      toast(t('common.labelValue', { label: t('daily.protoImportFailed'), value: t('daily.protoPackageZipOnly') }), 'error')
      return
    }
    S.importing = true
    S.importName = file.name
    S.error = ''
    render()
    var reader = new FileReader()
    reader.onload = function () {
      var raw = String(reader.result || '')
      var base64 = raw.indexOf(',') >= 0 ? raw.slice(raw.indexOf(',') + 1) : raw
      api('prototype/import-package', { base64: base64, title: file.name.replace(/\.zip$/i, '') }).then(function (doc: any) {
        S.importing = false
        toast(t('daily.protoImportDonePages', { count: doc.pages ? doc.pages.length : 0 }), 'ok')
        return open(doc.id)
      }).catch(function (error) {
        S.importing = false
        S.error = t('common.labelValue', { label: t('daily.protoImportFailed'), value: errorText(error) })
        render()
      })
    }
    reader.onerror = function () {
      S.importing = false
      S.error = t('daily.protoReadFailed')
      render()
    }
    reader.readAsDataURL(file)
  }

  async function removeDoc (id: string): Promise<void> {
    if (!(await k().confirmDialog(t('daily.protoDeleteConfirm'), { confirmLabel: t('common.delete') }))) return
    api('prototype/remove', { id: id }).then(function () {
      if (S.doc && S.doc.id === id) {
        S.doc = null
        S.view = 'list'
      }
      return loadList()
    }).catch(function (error) {
      S.error = errorText(error)
      render()
    })
  }

  function saveTitle (value: string): void {
    if (!S.doc || !value.trim() || value === S.doc.title) return
    api('prototype/update', { id: S.doc.id, title: value, expectedRevision: S.doc.revision }).then(function (doc: any) {
      S.doc = doc
      if (!S.sourceDirty) S.sourceText = JSON.stringify(doc, null, 2)
      toast(t('daily.protoSaved'), 'ok')
      render()
    }).catch(function (error) {
      k().reportError(error)
    })
  }

  function reloadSource (): void {
    if (!S.doc) return
    S.sourceText = JSON.stringify(S.doc, null, 2)
    S.sourceDirty = false
    S.sourceError = ''
    render()
  }

  function formatJson (): void {
    try {
      S.sourceText = JSON.stringify(JSON.parse(S.sourceText), null, 2)
      S.sourceDirty = true
      S.sourceError = ''
      render()
    } catch (error) {
      S.sourceError = t('common.labelValue', { label: t('daily.protoSourceInvalid'), value: errorText(error) })
      render()
    }
  }

  function copyText (value: string): void {
    var text = String(value || '')
    var done = function () { toast(t('daily.protoCopied'), 'ok') }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { toast(t('daily.protoCopyFailed'), 'error') })
      return
    }
    var area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    try { document.execCommand('copy'); done() } catch { toast(t('daily.protoCopyFailed'), 'error') }
    document.body.removeChild(area)
  }

  function saveSource (): void {
    if (!S.doc) return
    var parsed
    try {
      parsed = JSON.parse(S.sourceText)
    } catch (error) {
      S.sourceError = t('common.labelValue', { label: t('daily.protoSourceInvalid'), value: errorText(error) })
      render()
      return
    }
    S.busy = true
    render()
    api('prototype/replace', { id: S.doc.id, doc: parsed, expectedRevision: S.doc.revision }).then(function (doc: any) {
      S.doc = doc
      S.pageId = doc.pages && doc.pages.length ? doc.pages[0].id : ''
      S.sourceText = JSON.stringify(doc, null, 2)
      S.sourceDirty = false
      S.sourceError = ''
      S.textText = ''
      S.reportData = null
      S.reportText = ''
      toast(t('daily.protoApplied'), 'ok')
    }).catch(function (error) {
      S.sourceError = t('common.labelValue', { label: t('daily.protoApplyFailed'), value: errorText(error) })
    }).finally(function () {
      S.busy = false
      render()
    })
  }

  function loadSourceTab (tab: string): void {
    S.sourceTab = tab
    if (!S.doc) return
    if (tab === 'json') {
      if (!S.sourceDirty) S.sourceText = JSON.stringify(S.doc, null, 2)
      S.sourceError = ''
      render()
      return
    }
    if (tab === 'text') {
      if (S.textText) { render(); return }
      apiGet('prototype/text', { id: S.doc.id }).then(function (result) {
        S.textText = (result && result.text) || ''
        S.textError = ''
        render()
      }).catch(function (error) {
        S.textText = ''
        S.textError = errorText(error)
        render()
      })
      return
    }
    if (tab === 'report') {
      if (S.reportData) { render(); return }
      apiGet('prototype/report', { id: S.doc.id }).then(function (report) {
        S.reportData = report || null
        S.reportText = JSON.stringify(report || {}, null, 2)
        S.reportError = ''
        render()
      }).catch(function (error) {
        S.reportData = null
        S.reportText = ''
        S.reportError = errorText(error)
        render()
      })
    }
  }

  function downloadUrl (format: string, opts?: any): string {
    var url = '/api/intelligent-work/daily/download?what=prototype&id=' + encodeURIComponent(S.doc.id) + '&format=' + encodeURIComponent(format)
    var options = opts || {}
    if (options.pageId && (format === 'png' || format === 'jpg' || format === 'svg' || format === 'pdf')) {
      url += '&page=' + encodeURIComponent(options.pageId)
    }
    if (format === 'png' || format === 'jpg') {
      url += '&scale=' + encodeURIComponent(String(options.scale || 2))
      if (options.background) url += '&background=' + encodeURIComponent(options.background)
    }
    if (format === 'pdf') {
      if (options.pageSize) url += '&pageSize=' + encodeURIComponent(options.pageSize)
      if (options.orientation) url += '&orientation=' + encodeURIComponent(options.orientation)
    }
    return url
  }

  function doExport (format: string, opts?: any): void {
    if (!S.doc) return
    window.location.href = downloadUrl(format, opts)
    toast(t('daily.protoDownloadStarted'), 'ok')
  }

  function exportModal (): void {
    if (!S.doc) return
    var h = k().h
    var format = 'html'
    var range = 'current'
    var scale = '2'
    var background = 'white'
    var formats = ['html', 'zip', 'pdf', 'md', 'png', 'jpg', 'svg', 'json', 'text']
    var rangeField: any = null
    var scaleField: any = null
    var backgroundField: any = null
    function sync (): void {
      if (rangeField) rangeField.style.display = format === 'pdf' ? '' : 'none'
      if (scaleField) scaleField.style.display = format === 'png' || format === 'jpg' ? '' : 'none'
      if (backgroundField) backgroundField.style.display = format === 'png' || format === 'jpg' ? '' : 'none'
    }
    rangeField = h('label', { class: 'proto-field' }, h('span', null, t('daily.protoExportRange')),
      h('select', { onchange: function (event: any) { range = event.target.value } },
        h('option', { value: 'current', selected: 'selected' }, t('daily.protoCurrentPage')),
        h('option', { value: 'all' }, t('daily.protoAllPages'))))
    scaleField = h('label', { class: 'proto-field' }, h('span', null, t('daily.protoScale')),
      h('select', { onchange: function (event: any) { scale = event.target.value } },
        ['1', '2', '3'].map(function (item) { return h('option', { value: item, selected: item === scale ? 'selected' : null }, item + 'x') })))
    backgroundField = h('label', { class: 'proto-field' }, h('span', null, t('daily.protoBackground')),
      h('select', { onchange: function (event: any) { background = event.target.value } },
        h('option', { value: 'white', selected: 'selected' }, t('daily.protoWhite')),
        h('option', { value: 'theme' }, t('daily.protoTheme'))))
    var body = h('div', { class: 'proto-export' },
      h('label', { class: 'proto-field' }, h('span', null, t('daily.protoExportFormat')),
        h('select', { onchange: function (event: any) { format = event.target.value; sync() } },
          formats.map(function (item) { return h('option', { value: item, selected: item === format ? 'selected' : null }, item.toUpperCase()) }))),
      rangeField,
      scaleField,
      backgroundField)
    sync()
    k().showModal(t('daily.protoExportTitle'), body, [
      { label: t('daily.protoCancel'), kind: 'ghost' },
      {
        label: t('daily.protoExport'),
        kind: 'primary',
        onClick: function (close: () => void) {
          close()
          var pageId = format === 'pdf'
            ? (range === 'current' ? S.pageId : undefined)
            : format === 'png' || format === 'jpg' || format === 'svg' ? S.pageId : undefined
          doExport(format, {
            ...(pageId ? { pageId } : {}),
            ...(format === 'png' || format === 'jpg' ? { scale: Number(scale), background } : {}),
          })
        },
      },
    ], true)
  }

  function leaveEdit (): void {
    S.view = 'list'
    S.doc = null
    S.sourceOpen = false
    S.sourceDirty = false
    S.error = ''
    render()
    void loadList()
  }

  function back (): boolean {
    if (S.view !== 'edit') return false
    if (S.sourceDirty) {
      // 有未保存源码：确认框是异步的，但 back 的同步契约要立刻表示“已接管返回”，
      // 用户确认后再真正离编辑页；取消则留在原地。
      k().confirmDialog(t('daily.protoUnsavedConfirm'), { confirmLabel: t('common.actionContinue') }).then(function (yes) {
        if (yes) leaveEdit()
      })
      return true
    }
    leaveEdit()
    return true
  }

  function atHome (): boolean {
    return S.view === 'list'
  }

  function page (): HTMLElement {
    if (S.view === 'edit' && S.doc) {
      var view = editorView()
      // 浮层关闭逻辑要等节点挂载后再绑，避免本次点击立刻把刚打开的浮层关掉。
      setTimeout(bindInspectorDismiss, 0)
      return view
    }
    return listView()
  }

  function listView (): HTMLElement {
    var h = k().h
    var rows = S.docs || []
    return h('div', { class: 'page prototype-page' },
      h('section', { class: 'hero' },
        h('h2', null, t('daily.protoList')),
        h('p', null, t('daily.protoDesc')),
        h('div', { class: 'actions' },
          h('button', { class: 'btn primary', disabled: S.busy, onclick: function () { S.newOpen = true; loadLibraries(); render() } }, t('daily.protoNew')),
          h('button', { class: 'btn', disabled: S.busy || S.importing || !(S.docs && S.docs.length), onclick: openDesign }, t('daily.protoAiDesign')),
          h('button', { class: 'btn', disabled: S.busy || S.importing, onclick: pickPackage }, S.importing ? t('daily.protoImporting') : t('daily.protoImportPackage')),
          h('button', { class: 'btn', onclick: function () { S.libOpen = !S.libOpen; if (S.libOpen) render() } }, t('daily.protoLibrary')),
          h('input', { id: 'proto-package-input', class: 'file-input-hidden', type: 'file', accept: '.zip', 'aria-label': t('daily.protoImportPackage'), onchange: packageInput }))),
      S.newOpen ? newDocDialog() : null,
      S.libOpen ? libraryView() : null,
      S.importing ? h('div', { class: 'notice' }, t('common.labelValue', { label: t('daily.protoImporting'), value: S.importName })) : null,
      S.error ? noticeBox(S.error, {
        kind: 'error',
        onRetry: function () { S.error = ''; void loadList() },
        onClose: function () { S.error = ''; render() },
      }) : null,
      rows.length === 0 && !S.loading
        ? h('div', { class: 'empty-state' },
          h('h3', null, t('daily.protoEmptyTitle')),
          h('p', null, t('daily.protoEmpty')),
          h('div', { class: 'actions' },
            h('button', { class: 'btn primary', disabled: S.busy, onclick: function () { S.newOpen = true; loadLibraries(); render() } }, t('daily.protoNew'))))
        : null,
      S.loading ? h('p', { class: 'muted' }, t('daily.protoLoading')) : null,
      rows.length ? h('div', { class: 'proto-grid' }, rows.map(docCard)) : null)
  }

  function thumbUrl (row: any): string {
    return '/api/intelligent-work/daily/prototype/thumbnail?id=' + encodeURIComponent(row.id) + '&v=' + encodeURIComponent(String(row.updatedAt || ''))
  }

  /**
   * 设计库：把随包的设计系统、页面模板、craft 规则、功能技能与提示词模板摆到界面上，
   * 用户点条目即可读详情，模板还能直接带进「新建」对话框。
   *
   * 重绘只更新列表与详情两处，搜索框本身不重建：每次输入都整块重绘会让输入框丢焦点。
   */
  function libraryView (): HTMLElement {
    var h = k().h
    if (!S.libraries && !S.libraryError && !S.libraryLoading) {
      S.libraryLoading = true
      loadLibraries()
    }
    var tabs = libraryTabs()
    var active = tabs.filter(function (tab) { return tab.id === S.libTab })[0] || tabs[0]
    var search = h('input', {
      class: 'proto-lib-search', type: 'search', value: String(S.libQuery || ''),
      placeholder: t('daily.protoLibrarySearch'), 'aria-label': t('daily.protoLibrarySearch'),
      oninput: function (event: any) { S.libQuery = event.target.value; paintLibrary() },
    })
    S.libSearch = search
    return h('section', { class: 'proto-lib' },
      h('div', { class: 'proto-new-head' },
        h('strong', null, t('daily.protoLibraryTitle')),
        h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: function () { S.libOpen = false; render() } }, '×')),
      h('p', { class: 'muted' }, t('daily.protoLibraryHint')),
      S.libraryError ? h('div', { class: 'notice error' }, S.libraryError) : null,
      h('div', { class: 'proto-lib-tabs' }, tabs.map(function (tab) {
        return h('button', {
          class: 'proto-tab' + (tab.id === active.id ? ' active' : ''),
          'aria-pressed': tab.id === active.id ? 'true' : 'false',
          onclick: function () { S.libTab = tab.id; S.libDetail = null; S.libQuery = ''; render() },
        }, tab.label + ' · ' + tab.rows.length)
      })),
      search,
      libraryPanes(active))
  }

  /** 五个分类及各自的条目（设计库页签与详情共用）。 */
  function libraryTabs (): Array<{ id: string; label: string; rows: any[] }> {
    var libs = S.libraries || { systems: [], templates: [], craft: [], skills: [], prompts: [] }
    return [
      { id: 'systems', label: t('daily.protoLibSystems'), rows: libs.systems || [] },
      { id: 'templates', label: t('daily.protoLibTemplates'), rows: libs.templates || [] },
      { id: 'craft', label: t('daily.protoLibCraft'), rows: libs.craft || [] },
      { id: 'skills', label: t('daily.protoLibSkills'), rows: libs.skills || [] },
      { id: 'prompts', label: t('daily.protoLibPrompts'), rows: libs.prompts || [] },
    ]
  }

  /** 当前页签下命中的条目：关键词匹配名称、说明、分类等可见字段。 */
  function libraryRows (active: { id: string; rows: any[] }): any[] {
    var keyword = String(S.libQuery || '').trim().toLowerCase()
    if (!keyword) return active.rows
    return active.rows.filter(function (item: any) {
      return String([item.id, item.name, item.title, item.description, item.summary, item.category, item.mode, item.surface]
        .filter(Boolean).join(' ')).toLowerCase().indexOf(keyword) >= 0
    })
  }

  /** 列表 + 详情两栏；搜索与页签切换只重跑这一段。 */
  function libraryPanes (active: { id: string; label: string; rows: any[] }): HTMLElement {
    var h = k().h
    var rows = libraryRows(active)
    var detail = S.libDetail
    return h('div', { class: 'proto-lib-body', 'data-lib-panes': '' },
      h('div', { class: 'proto-lib-list', role: 'list' },
        rows.length
          ? rows.slice(0, 200).map(function (item: any) {
            var title = item.name || item.title || item.id
            var meta = item.description || item.summary || [item.category, item.mode, item.surface].filter(Boolean).join(' · ')
            // 行是容器：文字是按钮，缩略图是同级的 iframe（button 里不能放 iframe）。
            var showThumb = active.id === 'templates' && item.hasExample
            return h('div', { class: 'proto-lib-row', role: 'listitem' },
              h('button', {
                type: 'button',
                class: 'proto-lib-item' + (detail && detail.id === item.id && detail.kind === active.id ? ' active' : ''),
                'aria-current': detail && detail.id === item.id && detail.kind === active.id ? 'true' : null,
                onclick: function () { openLibraryItem(active.id, item) },
              },
              h('span', { class: 'proto-lib-name' }, title),
              meta ? h('span', { class: 'proto-lib-meta' }, meta) : null),
              // 带示例页的模板给一个缩略图，列表里就能分辨内容，而不用逐个点开。
              showThumb
                ? h('iframe', {
                  class: 'proto-lib-thumb', title: title, tabindex: '-1', 'aria-hidden': 'true', loading: 'lazy',
                  srcdoc: S.libExamples[item.id] || '',
                  onload: function (event: any) { loadTemplateThumb(item, event.target) },
                })
                : null)
          })
          : h('p', { class: 'muted' }, t('daily.protoLibraryEmpty'))),
      h('div', { class: 'proto-lib-detail' }, detail ? libraryDetail(detail) : h('p', { class: 'muted' }, t('daily.protoLibraryPick'))))
  }

  /** 详情区：标题与操作、正文、配色色块、模板示例预览。 */
  function libraryDetail (detail: any): HTMLElement {
    var h = k().h
    return h('div', null,
      h('div', { class: 'proto-new-head' },
        h('strong', null, detail.title + (detail.loading ? ' · ' + t('common.loading') : '')),
        detail.failed
          ? h('button', {
            type: 'button', class: 'btn small',
            onclick: function () { if (detail.item) openLibraryItem(detail.kind, detail.item) },
          }, t('common.retry'))
          : detail.kind === 'templates'
            ? h('div', { class: 'proto-lib-detail-actions' },
              detail.example
                ? h('button', { type: 'button', class: 'btn small', onclick: function () { createFromExample() } }, t('daily.protoFromExample'))
                : null,
              h('button', {
                type: 'button', class: 'btn small primary',
                onclick: function () { useTemplateFromLibrary(detail.id, detail.mode) },
              }, t('daily.protoUseTemplate')))
            : null),
      h('pre', { class: 'proto-lib-pre' }, detail.text || ''),
      detail.kind === 'systems' && detail.swatches && detail.swatches.length
        ? h('div', { class: 'proto-lib-swatches' }, detail.swatches.map(function (sw: any) {
          return h('span', { class: 'proto-lib-swatch', title: sw.name + ' ' + sw.color },
            h('i', { style: 'background:' + sw.color }),
            h('span', null, sw.name))
        }))
        : null,
      detail.kind === 'templates' && detail.example
        ? h('div', { class: 'proto-lib-preview' },
          h('strong', null, t('daily.protoTemplatePreview')),
          h('iframe', { class: 'proto-lib-preview-frame', title: t('daily.protoTemplatePreview'), srcdoc: detail.example }))
        : null)
  }

  /** 只重绘列表与详情：搜索框保持原元素，焦点与光标位置不丢。 */
  function paintLibrary (): void {
    var section = document.querySelector('.proto-lib') as HTMLElement | null
    var body = section ? section.querySelector('[data-lib-panes]') as HTMLElement | null : null
    if (!body || !body.parentNode) { render(); return }
    var tabs = libraryTabs()
    var active = tabs.filter(function (tab) { return tab.id === S.libTab })[0] || tabs[0]
    var next = libraryPanes(active)
    body.parentNode.replaceChild(next, body)
  }

  /** 把模板带进新建对话框：模式随模板走，对话框直接显示。 */
  function useTemplateFromLibrary (id: string, mode: unknown): void {
    var next = String(mode || '')
    if (next && next !== 'template') S.newMode = next
    S.newTemplate = id
    S.newOpen = true
    render()
  }

  /**
   * 模板缩略图：iframe 加载后取模板示例页写入 srcdoc（同一来源文档，可访问 contentDocument）。
   * 并发只放行一个请求，并只缓存前 THUMB_LIMIT 个，列表很长时不至于把整个库拉下来。
   */
  function loadTemplateThumb (item: any, frame: HTMLIFrameElement): void {
    if (S.libExamples[item.id] || S.libExamplesLoading || Object.keys(S.libExamples).length >= 24) return
    S.libExamplesLoading = true
    apiGet('prototype/template', { id: item.id }).then(function (detail: any) {
      S.libExamples[item.id] = (detail && detail.example) || ''
      frame.srcdoc = S.libExamples[item.id]
    }).catch(function () {
      S.libExamples[item.id] = ''
    }).finally(function () {
      S.libExamplesLoading = false
    })
  }

  /**
   * 从模板示例页新建原型：模板的 example.html 成为新文档的第一页，打开后即可编辑。
   * 与「用这个模板新建」走同一接口，区别是直接打开结果而不经过新建对话框。
   */
  function createFromExample (): void {
    var detail = S.libDetail
    if (!detail) return
    S.busy = true
    api('prototype/create-from-template', { templateId: detail.id, title: detail.title })
      .then(function (doc: any) {
        S.libOpen = false
        return open(doc.id)
      })
      .catch(function (error) { S.error = errorText(error); render() })
      .finally(function () { S.busy = false })
  }

  /** 点开设计库条目：按类型读详情（模板带模式与说明，系统带 DESIGN.md 与 tokens）。 */
  function openLibraryItem (kind: string, item: any): void {
    var request = kind === 'systems' ? apiGet('prototype/design-system', { id: item.id })
      : kind === 'templates' ? apiGet('prototype/template', { id: item.id })
        : kind === 'skills' ? apiGet('prototype/skill', { id: item.id })
          : kind === 'prompts' ? apiGet('prototype/prompt-template', { id: item.id })
            : kind === 'craft' ? apiGet('prototype/craft-rule', { id: item.id })
              : Promise.resolve(null)
    S.libDetail = { id: item.id, kind: kind, item: item, title: item.name || item.title || item.id, loading: true, text: t('common.loading') }
    paintLibrary()
    request.then(function (detail: any) {
      if (!S.libDetail || S.libDetail.id !== item.id || S.libDetail.kind !== kind) return
      var text = ''
      S.libDetail.loading = false
      if (kind === 'systems') {
        text = [detail && detail.design, detail && detail.tokens].filter(Boolean).join('\n\n')
        S.libDetail.swatches = colorSwatchesOf(detail && detail.tokens)
      } else if (kind === 'templates') {
        S.libDetail.mode = detail && detail.mode
        // 模板自带示例页面：详情里直接预览，而不只是给出 SKILL.md 文本。
        S.libDetail.example = (detail && detail.example) || ''
        text = [detail && detail.description, detail && detail.skill].filter(Boolean).join('\n\n')
      } else if (kind === 'craft') {
        text = (detail && detail.content) || String(item.content || '')
      } else {
        text = (detail && (detail.content || detail.prompt)) || ''
        if (detail && detail.model) text = t('common.labelValue', { label: 'model', value: detail.model }) + '\n\n' + text
      }
      S.libDetail.text = text || t('daily.protoLibraryEmpty')
    }).catch(function (error) {
      // 失败也留在详情里，并给重试：静默回退会让用户以为条目是空的。
      if (!S.libDetail || S.libDetail.id !== item.id) return
      S.libDetail.loading = false
      S.libDetail.failed = true
      S.libDetail.text = errorText(error)
    }).finally(function () { paintLibrary() })
  }

  /**
   * 从 tokens.css 里取配色色块：只认浅色主题的文字色、背景色、强调色等，
   * 跳过字体、尺寸、间距一类非颜色 token，最多 12 个。
   */
  function colorSwatchesOf (tokens: string): Array<{ name: string; color: string }> {
    var out: Array<{ name: string; color: string }> = []
    var seen: Record<string, boolean> = {}
    var pattern = /--([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\))\s*;/g
    var match: RegExpExecArray | null
    while ((match = pattern.exec(String(tokens || ''))) !== null && out.length < 12) {
      var name = match[1] || ''
      if (!name || seen[match[2] || '']) continue
      seen[match[2] || ''] = true
      out.push({ name: name, color: match[2] || '' })
    }
    return out
  }

  function docCard (row: any): HTMLElement {
    var h = k().h
    var source = row.sourceKind === 'rp' ? 'Axure RP' + (row.axureVersion ? ' ' + row.axureVersion : '') : t('daily.protoNew')
    return h('article', { class: 'proto-card' },
      h('div', { class: 'proto-thumb' },
        h('img', {
          src: thumbUrl(row),
          alt: '',
          loading: 'lazy',
          onerror: function (event: any) {
            event.target.style.display = 'none'
            event.target.parentNode.classList.add('is-empty')
          },
        })),
      h('div', { class: 'proto-card-body' },
        h('div', { class: 'proto-badge' }, source),
        h('h3', null, row.title),
        h('div', { class: 'proto-meta' },
          h('span', null, (row.pageCount || 0) + ' ' + t('daily.protoPages')),
          h('span', null, (row.nodeCount || 0) + ' ' + t('daily.protoNodes')),
          h('span', null, k().formatTime(row.updatedAt))),
        h('div', { class: 'proto-actions' },
          h('button', { class: 'btn small primary', onclick: function () { void open(row.id) } }, t('daily.protoOpen')),
          h('button', { class: 'btn small', onclick: function () {
            window.location.href = '/api/intelligent-work/daily/download?what=prototype&id=' + encodeURIComponent(row.id) + '&format=html'
            toast(t('daily.protoDownloadStarted'), 'ok')
          } }, t('daily.protoExport')),
          h('button', { class: 'btn small danger', onclick: function () { removeDoc(row.id) } }, t('daily.protoDelete')))))
  }

  /**
   * 预览 iframe 只创建一次：整页重绘时复用同一个元素，
   * 否则每次选中/拖动都会重新加载 iframe，滚动位置与编辑状态全部丢失。
   */
  function previewFrame (): HTMLElement {
    var h = k().h
    if (S.frame && S.frame.isConnected !== false) return S.frame
    var embedding = h('iframe', {
      title: t('daily.protoPreview'),
      src: previewUrl(),
      onload: function (event: any) {
        var loading = event.target.parentNode ? event.target.parentNode.querySelector('.proto-loading') : null
        if (loading) loading.parentNode.removeChild(loading)
        S.frame = event.target
        ensureEditor(event.target)
      },
    })
    S.frame = embedding
    return embedding
  }

  function editorView (): HTMLElement {
    var h = k().h
    var doc = S.doc
    var selected = findNode(doc, S.selectedId)
    return h('div', { class: 'page prototype-page' },
      h('div', { class: 'proto-toolbar' },
        h('button', { class: 'btn small', onclick: back }, '← ' + t('daily.protoList')),
        h('input', {
          class: 'proto-title-input',
          type: 'text',
          value: doc.title,
          'aria-label': t('daily.protoTitleLabel'),
          onchange: function (event: any) { saveTitle(event.target.value) },
        }),
        h('span', { class: 'proto-save ' + (S.sourceDirty ? 'dirty' : '') }, S.busy ? t('daily.protoBusy') : S.sourceDirty ? t('daily.protoUnsaved') : t('daily.protoSaved')),
        h('span', { class: 'proto-spacer' }),
        h('button', { class: 'btn small', disabled: S.busy || !S.editor || !S.editor.canUndo(), onclick: function () { if (S.editor) void S.editor.undo() } }, t('daily.protoUndo')),
        h('button', { class: 'btn small', disabled: S.busy || !S.editor || !S.editor.canRedo(), onclick: function () { if (S.editor) void S.editor.redo() } }, t('daily.protoRedo')),
        h('button', { class: 'btn small primary', disabled: S.busy || !doc.pages.length, onclick: exportModal }, t('daily.protoExport')),
        h('button', { class: 'btn small' + (S.designOpen ? ' primary' : ''), onclick: function () { S.designOpen = !S.designOpen; render() } }, t('daily.protoAiDesign')),
        h('button', { class: 'btn small' + (S.sourceOpen ? ' primary' : ''), onclick: function () { S.sourceOpen = !S.sourceOpen; render() } }, t('daily.protoSource')),
        h('button', { class: 'btn small danger', onclick: function () { removeDoc(doc.id) } }, t('daily.protoDelete'))),
      pageTabs(),
      paletteBar(),
      S.error ? noticeBox(S.error, {
        kind: 'error',
        onRetry: function () { S.error = ''; render() },
        onClose: function () { S.error = ''; render() },
      }) : null,
      h('div', { class: 'proto-editor' + (S.designOpen ? ' with-design' : '') },
        S.designOpen ? designChat(selected) : null,
        h('div', { class: 'proto-preview' }, previewFrame()),
        S.inspectorOpen ? inspectorPopover(selected) : null),
      S.sourceOpen ? sourceDrawer() : null)
  }

  /* ------------------------------------------------ AI 设计原型 */

  /** 列表页的「AI 设计原型」：打开最近更新的原型并展开左侧对话。 */
  function openDesign (): void {
    var rows = S.docs || []
    if (!rows.length) return
    open(rows[0].id).then(function () {
      S.designOpen = true
      render()
      var input = document.getElementById('proto-design-input') as HTMLTextAreaElement | null
      if (input) input.focus()
    })
  }

  function pushDesignMessage (role: string, text: string, ops?: number): void {
    S.designMessages.push({
      id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      role: role,
      text: text,
      ...(ops === undefined ? {} : { ops: ops }),
      at: new Date().toISOString(),
    })
  }

  /**
   * 左栏对话、右栏画布：每一轮把需求连同当前页面与选中元素发给模型，
   * 返回的操作直接提交到画布（画布即文档的渲染），对话里保留说明。
   */
  function sendDesign (): void {
    if (!S.doc || S.designBusy) return
    var prompt = String(S.designInput || '').trim()
    if (!prompt) return
    S.designInput = ''
    S.designError = ''
    S.designBusy = true
    pushDesignMessage('user', prompt)
    render()
    api('prototype/design', {
      id: S.doc.id,
      prompt: prompt,
      pageId: S.pageId,
      ...(S.selectedId ? { selectedNodeId: S.selectedId } : {}),
      expectedRevision: S.doc.revision,
    }).then(function (result: any) {
      if (result && result.doc) {
        applyDoc(result.doc)
        reloadFrame()
      }
      pushDesignMessage('assistant', (result && result.reply) || t('daily.protoDesignDone'), result ? result.ops : 0)
    }).catch(function (error: any) {
      S.designError = errorText(error)
    }).finally(function () {
      S.designBusy = false
      render()
    })
  }

  function designChat (selected: any): HTMLElement {
    var h = k().h
    var messages = S.designMessages || []
    return h('aside', { class: 'proto-design-chat', 'aria-label': t('daily.protoAiDesign') },
      h('div', { class: 'proto-design-head' },
        h('strong', null, t('daily.protoAiDesign')),
        h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: function () { S.designOpen = false; render() } }, '×')),
      h('div', { class: 'proto-design-context' },
        h('span', { class: 'muted' }, selected ? t('daily.protoDesignContextNode', { label: selected.name || selected.id }) : t('daily.protoDesignContextPage'))),
      h('div', { class: 'proto-design-messages' },
        messages.length
          ? messages.map(function (message: any) {
            return h('div', { class: 'proto-design-msg ' + message.role },
              h('div', { class: 'proto-design-role' }, message.role === 'user' ? t('daily.protoDesignYou') : 'AI'),
              h('div', { class: 'proto-design-text' }, message.text),
              message.ops ? h('div', { class: 'proto-design-ops' }, t('daily.protoDesignOps', { count: message.ops })) : null)
          })
          : h('p', { class: 'muted' }, t('daily.protoDesignEmpty')),
        S.designError ? h('div', { class: 'notice error' }, S.designError) : null),
      h('div', { class: 'proto-design-composer' },
        h('textarea', {
          id: 'proto-design-input',
          class: 'proto-textarea',
          placeholder: t('daily.protoDesignPlaceholder'),
          value: S.designInput,
          oninput: function (event: any) { S.designInput = event.target.value },
          onkeydown: function (event: any) {
            if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendDesign() }
          },
        }),
        h('button', { class: 'btn small primary', disabled: S.designBusy, onclick: sendDesign }, S.designBusy ? t('daily.protoDesignBusy') : t('daily.protoDesignSend'))))
  }

  /**
   * 检查器浮层：从组件栏最右侧的「样式 / 图层 / 交互」入口弹出，
   * 不再单独占一张卡片。点击浮层外的区域或再次点入口关闭。
   */
  function inspectorPopover (selected: any): HTMLElement {
    var h = k().h
    return h('div', { class: 'proto-inspector-pop', role: 'dialog', 'aria-label': t('daily.protoInspector.title') },
      h('div', { class: 'proto-inspector-pop-head' },
        h('div', { class: 'proto-tabs' },
          ['style', 'layers', 'ix'].map(function (tabName) {
            return h('button', {
              class: 'proto-tab' + (S.inspectorTab === tabName ? ' active' : ''),
              onclick: function () { S.inspectorTab = tabName; render() },
            }, t('daily.protoInspector.' + tabName))
          })),
        h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: closeInspector }, '×')),
      inspectorBody(selected))
  }

  function closeInspector (): void {
    S.inspectorOpen = false
    // 就地移除浮层：整页重绘会把预览 iframe 挪位置并重载。
    var pop = document.querySelector('.proto-inspector-pop') as HTMLElement | null
    if (pop && pop.parentNode) pop.parentNode.removeChild(pop)
    var triggers = document.querySelectorAll('.proto-inspector-trigger button')
    for (var i = 0; i < triggers.length; i += 1) {
      triggers[i].classList.remove('primary')
      triggers[i].setAttribute('aria-expanded', 'false')
    }
  }

  /** 检查器内容区：选区变化时只替换这里，避免整页重绘把预览 iframe 摘下来重载。 */
  function inspectorBody (selected: any): HTMLElement {
    return k().h('div', { class: 'proto-inspector-slot' },
      S.inspectorTab === 'layers' ? layersPanel() : S.inspectorTab === 'ix' ? interactionsPanel(selected) : stylePanel(selected))
  }

  function refreshInspector (): void {
    var slot = document.querySelector('.proto-inspector-slot') as HTMLElement | null
    if (!slot || !slot.isConnected) {
      // 浮层没打开时不必刷新；打开后由下一次 render 带入最新选区。
      return
    }
    var selected = findNode(S.doc, S.selectedId)
    var next = inspectorBody(selected).firstElementChild as HTMLElement | null
    slot.replaceChildren()
    if (next) slot.appendChild(next)
  }

  /**
   * 点到浮层与组件栏以外的地方时关闭检查器浮层。
   * 重绘会重建节点，监听器随之失效，所以每次打开浮层的重绘都重新绑定，并用标记避免叠加。
   */
  function bindInspectorDismiss (): void {
    var onDown = function (event: MouseEvent) {
      var target = event.target as HTMLElement | null
      if (!target || !target.closest) return
      if (target.closest('.proto-inspector-pop') || target.closest('.proto-inspector-trigger')) return
      document.removeEventListener('mousedown', onDown, true)
      if (!S.inspectorOpen) return
      closeInspector()
    }
    document.addEventListener('mousedown', onDown, true)
  }

  function selectionLabel (node: any): string {
    if (!node) return t('daily.protoNothingSelected')
    return (node.name ? node.name + ' · ' : '') + node.type + ' · ' + node.id
  }

  function patchSelected (patch: any, after?: () => void): void {
    if (!S.doc || !S.selectedId) return
    void commitOps([{ op: 'updateNode', pageId: S.pageId, nodeId: S.selectedId, patch: patch }]).then(function (ok) {
      // 检查器改的是文档，画布只渲染服务端结果：提交成功后重载画布才能看到变化。
      if (ok) reloadFrame()
      if (ok && after) after()
    })
  }

  function field (label: string, input: HTMLElement): HTMLElement {
    var h = k().h
    return h('label', { class: 'proto-field' }, h('span', null, label), input)
  }

  function numberInput (value: unknown, onchange: (value: number) => void, extra?: Record<string, unknown>): HTMLElement {
    return k().h('input', {
      type: 'number',
      value: value === undefined || value === null ? '' : String(value),
      onchange: function (event: any) { onchange(Number(event.target.value)) },
      ...(extra || {}),
    })
  }

  function textInput (value: unknown, onchange: (value: string) => void, extra?: Record<string, unknown>): HTMLElement {
    return k().h('input', {
      type: 'text',
      value: value === undefined || value === null ? '' : String(value),
      onchange: function (event: any) { onchange(String(event.target.value)) },
      ...(extra || {}),
    })
  }

  function stylePanel (node: any): HTMLElement {
    var h = k().h
    if (!node) return h('div', { class: 'proto-inspector-body' }, h('p', { class: 'muted' }, t('daily.protoNothingSelected')))
    var style = node.style || {}
    var textStyle = node.textStyle || {}
    return h('div', { class: 'proto-inspector-body' },
      h('div', { class: 'proto-inspector-head' }, h('strong', null, selectionLabel(node))),
      h('div', { class: 'proto-grid-4' },
        field(t('daily.protoPropX'), numberInput(node.x, function (value) { patchSelected({ x: value }) })),
        field(t('daily.protoPropY'), numberInput(node.y, function (value) { patchSelected({ y: value }) })),
        field(t('daily.protoPropW'), numberInput(node.w, function (value) { patchSelected({ w: Math.max(1, value) }) })),
        field(t('daily.protoPropH'), numberInput(node.h, function (value) { patchSelected({ h: Math.max(1, value) }) }))),
      h('div', { class: 'proto-grid-2' },
        field(t('daily.protoPropRotation'), numberInput(node.rotation, function (value) { patchSelected({ rotation: value }) })),
        field(t('daily.protoPropOpacity'), numberInput(node.opacity === undefined ? 1 : node.opacity, function (value) { patchSelected({ opacity: Math.max(0, Math.min(1, value)) }) }, { step: '0.1', min: '0', max: '1' }))),
      h('h4', null, t('daily.protoPropAppearance')),
      h('div', { class: 'proto-grid-2' },
        field(t('daily.protoPropFill'), textInput(style.fill, function (value) { patchSelected({ style: { ...style, fill: value || undefined } }) }, { placeholder: '#FFFFFF' })),
        field(t('daily.protoPropStroke'), textInput(style.stroke, function (value) { patchSelected({ style: { ...style, stroke: value || undefined } }) }, { placeholder: '#D1D5DB' })),
        field(t('daily.protoPropStrokeWidth'), numberInput(style.strokeWidth, function (value) { patchSelected({ style: { ...style, strokeWidth: value } }) })),
        field(t('daily.protoPropRadius'), numberInput(style.radius, function (value) { patchSelected({ style: { ...style, radius: value } }) }))),
      h('h4', null, t('daily.protoPropText')),
      field(t('daily.protoPropContent'), h('textarea', {
        class: 'proto-textarea',
        value: node.text || '',
        onchange: function (event: any) { patchSelected({ text: String(event.target.value) }) },
      })),
      h('div', { class: 'proto-grid-2' },
        field(t('daily.protoPropFontSize'), numberInput(textStyle.fontSize, function (value) { patchSelected({ textStyle: { ...textStyle, fontSize: value } }) })),
        field(t('daily.protoPropFontWeight'), numberInput(textStyle.fontWeight, function (value) { patchSelected({ textStyle: { ...textStyle, fontWeight: value } }) })),
        field(t('daily.protoPropTextColor'), textInput(textStyle.color, function (value) { patchSelected({ textStyle: { ...textStyle, color: value || undefined } }) }, { placeholder: '#111827' })),
        field(t('daily.protoPropAlign'), h('select', {
          onchange: function (event: any) { patchSelected({ textStyle: { ...textStyle, align: event.target.value } }) },
        }, ['left', 'center', 'right', 'justify'].map(function (item) {
          var label = t('daily.protoAlign' + item.charAt(0).toUpperCase() + item.slice(1))
          return h('option', { value: item, selected: (textStyle.align || 'left') === item ? 'selected' : null }, label)
        })))),
      h('div', { class: 'proto-actions-row' },
        h('button', { class: 'btn small', onclick: function () { duplicateSelected() } }, t('daily.protoDuplicate')),
        h('button', { class: 'btn small', onclick: function () { bringSelected('front') } }, t('daily.protoBringFront')),
        h('button', { class: 'btn small', onclick: function () { bringSelected('back') } }, t('daily.protoSendBack')),
        h('button', { class: 'btn small danger', onclick: function () { removeSelected() } }, t('daily.protoDeleteNode'))))
  }

  function layersPanel (): HTMLElement {
    var h = k().h
    var nodes = nodesOf(S.doc, S.pageId)
    var rows: HTMLElement[] = []
    walk(nodes, function (node: any, depth: number) {
      rows.push(h('button', {
        class: 'proto-layer' + (node.id === S.selectedId ? ' active' : ''),
        style: 'padding-left:' + (8 + depth * 14) + 'px',
        onclick: function () { selectNode(node.id) },
      }, h('span', { class: 'proto-layer-type' }, node.type), h('span', { class: 'proto-layer-name' }, node.name || node.text || node.id)))
    })
    return h('div', { class: 'proto-inspector-body' },
      h('div', { class: 'proto-inspector-head' }, h('strong', null, t('daily.protoLayers')), h('span', { class: 'muted' }, String(rows.length))),
      rows.length ? h('div', { class: 'proto-layer-list' }, rows) : h('p', { class: 'muted' }, t('daily.protoEmptyPage')))
  }

  function interactionsPanel (node: any): HTMLElement {
    var h = k().h
    if (!node) return h('div', { class: 'proto-inspector-body' }, h('p', { class: 'muted' }, t('daily.protoNothingSelected')))
    var interactions = node.interactions || []
    var events = ['click', 'dblclick', 'mouseenter', 'mouseleave', 'mousedown', 'mouseup', 'focus', 'blur', 'input', 'change', 'keydown', 'keyup']
    var actionTypes = ['navigate', 'openLink', 'show', 'hide', 'toggle', 'setPanelState', 'setText', 'moveBy', 'setVariable']
    var pageOptions = function (selected: string) {
      return (S.doc.pages || []).map(function (page: any) { return h('option', { value: page.id, selected: page.id === selected ? 'selected' : null }, page.name) })
    }
    var nodeOptions = function () {
      var out: any[] = []
      walk(nodesOf(S.doc, S.pageId), function (item: any) { if (item.id !== node.id) out.push(h('option', { value: item.id }, (item.name || item.type) + ' · ' + item.id)) })
      return out
    }
    return h('div', { class: 'proto-inspector-body' },
      h('div', { class: 'proto-inspector-head' }, h('strong', null, t('daily.protoInteractions')), h('span', { class: 'muted' }, selectionLabel(node))),
      interactions.length
        ? interactions.map(function (interaction: any, ix: number) {
          return h('div', { class: 'proto-ix' },
            h('div', { class: 'proto-ix-head' },
              h('strong', null, interaction.event),
              h('button', { class: 'btn small ghost', onclick: function () {
                var next = interactions.slice()
                next.splice(ix, 1)
                patchSelected({ interactions: next.length ? next : null })
              } }, '×')),
            (interaction.cases || []).map(function (entry: any) {
              return h('div', null,
                entry.condition ? h('div', { class: 'muted' }, t('daily.protoCondition') + '：' + entry.condition) : null,
                (entry.actions || []).map(function (action: any) {
                  var detail = action.type === 'navigate' ? (action.pageId || '') : action.type === 'openLink' ? (action.url || '') : action.type === 'setPanelState' ? ((action.panelId || '') + ' / ' + (action.stateId || '')) : action.type === 'setText' ? ((action.targetIds || []).join('、') + ' → ' + (action.text || '')) : action.type === 'setVariable' ? ((action.variable || '') + ' = ' + (action.value || '')) : ((action.targetIds || []).join('、') || '')
                  return h('div', { class: 'proto-ix-action' }, h('span', null, action.type), h('span', { class: 'muted' }, detail))
                }))
            }))
        })
        : h('p', { class: 'muted' }, t('daily.protoNoInteractions')),
      h('div', { class: 'proto-ix-add' },
        h('h4', null, t('daily.protoAddInteraction')),
        h('div', { class: 'proto-grid-2' },
          field(t('daily.protoEvent'), h('select', { id: 'proto-ix-event' }, events.map(function (event) { return h('option', { value: event }, event) }))),
          field(t('daily.protoAction'), h('select', {
            id: 'proto-ix-action-type',
            onchange: function (event: any) {
              var type = event.target.value
              var slot = document.getElementById('proto-ix-fields')
              if (!slot) return
              slot.innerHTML = ''
              if (type === 'navigate') slot.appendChild(field(t('daily.protoTargetPage'), h('select', { id: 'proto-ix-page' }, pageOptions(''))))
              else if (type === 'openLink') slot.appendChild(field(t('daily.protoUrl'), h('input', { id: 'proto-ix-url', type: 'text', placeholder: 'https://' })))
              else if (type === 'setPanelState') slot.appendChild(field(t('daily.protoPanelState'), h('input', { id: 'proto-ix-state', type: 'text', placeholder: 'stateId 或 next' })))
              else if (type === 'setText') {
                slot.appendChild(field(t('daily.protoTargetNode'), h('select', { id: 'proto-ix-target' }, nodeOptions())))
                slot.appendChild(field(t('daily.protoTextValue'), h('input', { id: 'proto-ix-text', type: 'text' })))
              } else if (type === 'setVariable') {
                slot.appendChild(field(t('daily.protoVariable'), h('input', { id: 'proto-ix-var', type: 'text' })))
                slot.appendChild(field(t('daily.protoValue'), h('input', { id: 'proto-ix-value', type: 'text' })))
              } else if (type === 'moveBy') {
                slot.appendChild(field(t('daily.protoTargetNode'), h('select', { id: 'proto-ix-target' }, nodeOptions())))
                slot.appendChild(field('dx', h('input', { id: 'proto-ix-dx', type: 'number', value: '0' })))
                slot.appendChild(field('dy', h('input', { id: 'proto-ix-dy', type: 'number', value: '0' })))
              } else slot.appendChild(field(t('daily.protoTargetNode'), h('select', { id: 'proto-ix-target' }, nodeOptions())))
            },
          }, actionTypes.map(function (type) { return h('option', { value: type }, type) }))),
          h('div', { id: 'proto-ix-fields' }, field(t('daily.protoTargetPage'), h('select', { id: 'proto-ix-page' }, pageOptions('')))),
        h('div', { class: 'proto-actions-row' },
          h('button', { class: 'btn small primary', onclick: function () { addInteraction(node) } }, t('daily.protoAdd'))))),
      imageGeneratorSection())
  }
  /** 按提示词生成图片：可选提示词模板，生成后作为资源插入当前页面。 */
  function imageGeneratorSection (): HTMLElement {
    var h = k().h
    var prompts = (S.libraries && S.libraries.prompts) || []
    return h('div', { class: 'proto-ix-add' },
      h('h4', null, t('daily.protoGenImage')),
      field(t('daily.protoPromptTemplate'), h('select', {
        id: 'proto-gen-template',
        onchange: function (event: any) {
          var preview = document.getElementById('proto-gen-preview')
          var picked = prompts.filter(function (item: any) { return item.id === event.target.value })[0]
          var input = document.getElementById('proto-gen-prompt') as HTMLTextAreaElement | null
          // 清空选择时把预览恢复成占位提示，而不是留着上一个模板的内容。
          if (!picked || !input) { if (preview) preview.textContent = t('daily.protoPromptPreviewHint'); return }
          var target = input
          if (preview) preview.textContent = t('common.loading')
          apiGet('prototype/prompt-template', { id: picked.id }).then(function (detail: any) {
            if (!detail || !detail.prompt) { if (preview) preview.textContent = t('daily.protoPromptPreviewHint'); return }
            target.value = detail.prompt
            // 模板详情直接显示在提示词下方，用户能看到模板写了什么再改。
            if (preview) preview.textContent = [detail.title, detail.model ? detail.model : '', detail.prompt].filter(Boolean).join('\n')
          }).catch(function () {
            if (preview) preview.textContent = t('daily.protoPromptPreviewHint')
          })
        },
      },
      h('option', { value: '' }, t('daily.protoNone')),
      prompts.map(function (item: any) {
        return h('option', { value: item.id }, item.title + ' · ' + item.surface)
      }))),
      field(t('daily.protoPrompt'), h('textarea', {
        id: 'proto-gen-prompt',
        class: 'proto-textarea',
        placeholder: t('daily.protoGenPlaceholder'),
      })),
      h('pre', { id: 'proto-gen-preview', class: 'proto-lib-pre muted' }, t('daily.protoPromptPreviewHint')),
      h('div', { class: 'proto-actions-row' },
        h('button', { class: 'btn small primary', disabled: S.busy || S.imageBusy, onclick: generateImage },
          S.imageBusy ? t('daily.protoGenerating') : t('daily.protoGenerate'))))
  }

  function generateImage (): void {
    if (!S.doc) return
    var input = document.getElementById('proto-gen-prompt') as HTMLTextAreaElement | null
    var prompt = input ? String(input.value || '').trim() : ''
    // 空提示词不静默失败：明确提示需要填写。
    if (!prompt) { toast(t('daily.protoGenPromptRequired'), 'error'); return }
    S.imageBusy = true
    render()
    api('prototype/generate-image', { id: S.doc.id, prompt: prompt, pageId: S.pageId }).then(function (result: any) {
      // 生成即插入当前页面：选中新节点，画布重载后自动画出选中框，用户能直接看到并调整。
      if (result && result.nodeId) S.selectedId = result.nodeId
      return apiGet('prototype/get', { id: S.doc.id })
    }).then(function (doc: any) {
      applyDoc(doc)
      reloadFrame()
      toast(t('daily.protoImageAdded'), 'ok')
    }).catch(function (error) {
      S.error = errorText(error)
    }).finally(function () {
      S.imageBusy = false
      render()
    })
  }

  function readValue (id: string): string {
    var el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null
    return el ? String(el.value || '') : ''
  }

  function addInteraction (node: any): void {
    var event = readValue('proto-ix-event') || 'click'
    var type = readValue('proto-ix-action-type') || 'navigate'
    var action: any = { type: type }
    if (type === 'navigate') action.pageId = readValue('proto-ix-page')
    else if (type === 'openLink') action.url = readValue('proto-ix-url')
    else if (type === 'setPanelState') { action.panelId = node.id; action.stateId = readValue('proto-ix-state') }
    else if (type === 'setText') { action.targetIds = [readValue('proto-ix-target')].filter(Boolean); action.text = readValue('proto-ix-text') }
    else if (type === 'setVariable') { action.variable = readValue('proto-ix-var'); action.value = readValue('proto-ix-value') }
    else if (type === 'moveBy') { action.targetIds = [readValue('proto-ix-target')].filter(Boolean); action.dx = Number(readValue('proto-ix-dx')) || 0; action.dy = Number(readValue('proto-ix-dy')) || 0 }
    else action.targetIds = [readValue('proto-ix-target')].filter(Boolean)
    var interactions = (node.interactions || []).slice()
    var existing = interactions.filter(function (item: any) { return item.event === event })[0]
    if (existing) {
      var cases = (existing.cases || []).slice()
      if (cases.length) cases[0] = { ...cases[0], actions: (cases[0].actions || []).concat([action]) }
      else cases.push({ id: 'c' + Date.now().toString(36), actions: [action] })
      interactions = interactions.map(function (item: any) { return item === existing ? { ...item, cases: cases } : item })
    } else {
      interactions.push({ id: 'i' + Date.now().toString(36), event: event, cases: [{ id: 'c' + Date.now().toString(36), actions: [action] }] })
    }
    // 添加后立即把新交互显示在检查器里：提交完成后只刷新检查器内容区，不动画布 iframe。
    patchSelected({ interactions: interactions }, refreshInspector)
  }

  function duplicateSelected (): void {
    var node = findNode(S.doc, S.selectedId)
    if (!node) return
    var copy: any = JSON.parse(JSON.stringify(node))
    copy.id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    copy.x = (node.x || 0) + 16
    copy.y = (node.y || 0) + 16
    void commitOps([{ op: 'addNode', pageId: S.pageId, node: copy }]).then(function (ok) { if (ok) S.selectedId = copy.id })
  }

  function bringSelected (where: string): void {
    var nodes = nodesOf(S.doc, S.pageId)
    var index = nodes.findIndex(function (item: any) { return item.id === S.selectedId })
    if (index < 0) return
    void commitOps([{ op: 'moveNode', pageId: S.pageId, nodeId: S.selectedId, index: where === 'front' ? nodes.length - 1 : 0 }])
  }

  function removeSelected (): void {
    if (!S.doc || !S.selectedId) return
    var id = S.selectedId
    S.selectedId = ''
    void commitOps([{ op: 'removeNode', pageId: S.pageId, nodeId: id, recursive: true }])
  }

  /** 组件栏：点击即插入到当前页面中央并选中；最右侧是检查器入口。 */
  function paletteBar (): HTMLElement {
    var h = k().h
    var items = [
      { id: 'text', label: t('daily.protoCompText') },
      { id: 'button', label: t('daily.protoCompButton') },
      { id: 'input', label: t('daily.protoCompInput') },
      { id: 'rect', label: t('daily.protoCompRect') },
      { id: 'image', label: t('daily.protoCompImage') },
      { id: 'group', label: t('daily.protoCompGroup') },
    ]
    return h('div', { class: 'proto-palette' },
      h('span', { class: 'field-label' }, t('daily.protoPalette')),
      items.map(function (item) {
        return h('button', {
          class: 'btn small',
          disabled: S.busy,
          onclick: function () { insertAtCenter(item.id) },
        }, item.label)
      }),
      h('span', { class: 'proto-palette-spacer' }),
      bindingSelect(t('daily.protoDesignSystem'), (S.doc.design && S.doc.design.systemId) || '', (S.libraries && S.libraries.systems) || [], function (value) { bindDesign({ systemId: value }) }),
      bindingSelect(t('daily.protoTemplate'), (S.doc.design && S.doc.design.templateId) || '', ((S.libraries && S.libraries.templates) || []).filter(function (item: any) { return item.mode === 'prototype' }), function (value) { bindDesign({ templateId: value }) }),
      h('div', { class: 'proto-inspector-trigger' },
        ['style', 'layers', 'ix'].map(function (tabName) {
          return h('button', {
            class: 'btn small' + (S.inspectorOpen && S.inspectorTab === tabName ? ' primary' : ''),
            'aria-expanded': S.inspectorOpen && S.inspectorTab === tabName ? 'true' : 'false',
            onclick: function () {
              var same = S.inspectorOpen && S.inspectorTab === tabName
              S.inspectorTab = tabName
              S.inspectorOpen = !same
              render()
            },
          }, t('daily.protoInspector.' + tabName))
        })))
  }

  /** 组件栏里的「设计系统 / 模板」绑定下拉：只改文档绑定，不重建画布。 */
  function bindingSelect (label: string, current: string, rows: any[], onchange: (value: string) => void): HTMLElement {
    var h = k().h
    return h('label', { class: 'proto-binding' }, h('span', { class: 'muted' }, label),
      h('select', { onchange: function (event: any) { onchange(event.target.value) } },
        h('option', { value: '' }, t('daily.protoNone')),
        rows.map(function (item: any) {
          return h('option', { value: item.id, selected: current === item.id ? 'selected' : null }, item.name)
        })))
  }

  /** 绑定设计系统或模板：写回文档后重载画布，让 token 与原生页面生效。 */
  function bindDesign (patch: { systemId?: string; templateId?: string }): void {
    if (!S.doc) return
    var body: any = { id: S.doc.id, expectedRevision: S.doc.revision }
    if ('systemId' in patch) body.systemId = patch.systemId
    if ('templateId' in patch) body.templateId = patch.templateId
    S.busy = true
    api('prototype/update', body).then(function (doc: any) {
      applyDoc(doc)
      reloadFrame()
    }).catch(function (error: any) {
      S.error = errorText(error)
    }).finally(function () {
      S.busy = false
      render()
    })
  }

  /** 新组件放到当前页面可视区域中央，留出半个元素尺寸的偏移。 */
  function insertAtCenter (type: string): void {
    if (!S.doc || !S.doc.pages || !S.doc.pages.length) return
    var page = S.doc.pages.filter(function (item: any) { return item.id === S.pageId })[0] || S.doc.pages[0]
    var x = Math.max(0, Math.round((page.width || 1440) / 2 - 100))
    var y = Math.max(0, Math.round((page.height || 900) / 2 - 60))
    insertProtoNode(type, x, y)
  }

  function protoNode (type: string, x: number, y: number): any {
    var id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    if (type === 'input') return { id: id, type: 'input', inputType: 'text', placeholder: t('daily.protoPlaceholder'), x: x, y: y, w: 220, h: 36 }
    if (type === 'button') return {
      id: id, type: 'rect', name: 'button', text: t('daily.protoButtonText'),
      x: x, y: y, w: 120, h: 40,
      style: { fill: '#2563EB', radius: 8 },
      textStyle: { color: '#FFFFFF', align: 'center', fontSize: 14 },
    }
    if (type === 'text') return { id: id, type: 'text', text: t('daily.protoTextText'), x: x, y: y, w: 160, h: 32, textStyle: { fontSize: 14 } }
    if (type === 'image') return { id: id, type: 'image', x: x, y: y, w: 200, h: 140 }
    if (type === 'group') return { id: id, type: 'group', x: x, y: y, w: 320, h: 200 }
    return { id: id, type: 'rect', x: x, y: y, w: 200, h: 120, style: { fill: '#F3F4F6', stroke: '#D1D5DB', radius: 8 } }
  }

  function insertProtoNode (type: string, x: number, y: number): void {
    if (!S.doc || !S.doc.pages || !S.doc.pages.length) return
    var pageId = S.pageId || S.doc.pages[0].id
    var node = protoNode(type, Math.max(0, Math.round(x)), Math.max(0, Math.round(y)))
    S.busy = true
    render()
    api('prototype/apply', {
      id: S.doc.id,
      expectedRevision: S.doc.revision,
      ops: [{ op: 'addNode', pageId: pageId, node: node }],
    }).then(function (doc: any) {
      applyDoc(doc)
      S.pageId = pageId
      S.selectedId = node.id
      // 新增节点是结构性改动：必须重载画布，否则新组件只在数据里、页面上看不到。
      reloadFrame()
      toast(t('daily.protoAdded'), 'ok')
    }).catch(function (error: any) {
      S.error = errorText(error)
    }).finally(function () {
      S.busy = false
      render()
    })
  }

  function pageTabs (): HTMLElement {
    var h = k().h
    var pages = S.doc && S.doc.pages ? S.doc.pages : []
    var tabs = pages.map(function (item: any) {
      return h('button', {
        class: 'proto-tab' + (item.id === S.pageId ? ' active' : ''),
        onclick: function () { S.pageId = item.id; S.selectedId = ''; reloadFrame(); render() },
      }, item.name)
    })
    tabs.push(h('button', { class: 'proto-tab', disabled: S.busy, onclick: addPage }, '+ ' + t('daily.protoAddPage')))
    if (pages.length > 1) tabs.push(h('button', { class: 'proto-tab danger', disabled: S.busy, onclick: removePage }, t('daily.protoRemovePage')))
    return h('div', { class: 'proto-tabs' }, tabs)
  }

  /** 页面树：新建/删除页面，删除时至少保留一页（服务端同样校验）。 */
  function addPage (): void {
    if (!S.doc) return
    var name = window.prompt(t('daily.protoPageName'), t('daily.protoPageDefault') + (S.doc.pages.length + 1))
    if (!name) return
    var op = { op: 'addPage', page: { name: name } }
    S.busy = true
    api('prototype/apply', { id: S.doc.id, expectedRevision: S.doc.revision, ops: [op] }).then(function (doc: any) {
      applyDoc(doc)
      var added = doc.pages[doc.pages.length - 1]
      if (added) S.pageId = added.id
    }).catch(function (error: any) { S.error = errorText(error) }).finally(function () { S.busy = false; render() })
  }

  async function removePage (): Promise<void> {
    if (!S.doc || !S.pageId) return
    if (!(await k().confirmDialog(t('daily.protoRemovePageConfirm'), { confirmLabel: t('common.delete') }))) return
    S.busy = true
    api('prototype/apply', { id: S.doc.id, expectedRevision: S.doc.revision, ops: [{ op: 'removePage', pageId: S.pageId }] }).then(function (doc: any) {
      applyDoc(doc)
      S.selectedId = ''
    }).catch(function (error: any) { S.error = errorText(error) }).finally(function () { S.busy = false; render() })
  }

  function sourceDrawer (): HTMLElement {
    var h = k().h
    var tab = S.sourceTab
    var value = tab === 'json' ? S.sourceText : tab === 'text' ? S.textText : S.reportText
    var readOnly = tab !== 'json'
    return h('div', { class: 'proto-source' },
      h('div', { class: 'proto-source-head' },
        h('button', { class: 'proto-tab' + (tab === 'json' ? ' active' : ''), onclick: function () { loadSourceTab('json') } }, 'JSON'),
        h('button', { class: 'proto-tab' + (tab === 'text' ? ' active' : ''), onclick: function () { loadSourceTab('text') } }, t('daily.protoText')),
        h('button', { class: 'proto-tab' + (tab === 'report' ? ' active' : ''), onclick: function () { loadSourceTab('report') } }, t('daily.protoReport')),
        h('span', { id: 'proto-source-status', class: 'proto-save ' + (S.sourceDirty ? 'dirty' : '') }, tab === 'json' ? (S.sourceDirty ? t('daily.protoUnsaved') : t('daily.protoSaved')) : '')),
      tab === 'json'
        ? h('div', null,
          S.sourceError ? h('div', { class: 'notice error' }, S.sourceError) : null,
          h('textarea', {
            class: 'proto-source-text',
            'aria-label': t('daily.protoSource'),
            spellcheck: 'false',
            oninput: function (event: any) {
              S.sourceText = event.target.value
              S.sourceDirty = true
              var status = document.getElementById('proto-source-status')
              if (status) { status.textContent = t('daily.protoUnsaved'); status.className = 'proto-save dirty' }
            },
          }, value || ''),
          h('div', { class: 'proto-source-actions' },
            h('button', { class: 'btn small', onclick: formatJson }, t('daily.protoFormat')),
            h('button', { class: 'btn small', onclick: function () { copyText(S.sourceText) } }, t('daily.protoCopy')),
            h('button', { class: 'btn small', onclick: reloadSource }, t('daily.protoReload')),
            h('button', { class: 'btn small primary', disabled: S.busy, onclick: saveSource }, t('daily.protoApply'))))
        : tab === 'text'
          ? h('div', null,
            h('p', { class: 'muted' }, t('daily.protoTextHint')),
            S.textError ? noticeBox(t('common.labelValue', { label: t('daily.protoTextReadFailed'), value: S.textError }), {
              kind: 'error',
              onRetry: function () { S.textText = ''; S.textError = ''; loadSourceTab('text') },
              onClose: function () { S.textError = ''; render() },
            }) : null,
            h('textarea', { class: 'proto-source-text', readonly: 'readonly', 'aria-label': t('daily.protoText') }, value || ''),
            h('div', { class: 'proto-source-actions' },
              h('button', { class: 'btn small', disabled: !S.textText, onclick: function () { copyText(S.textText) } }, t('daily.protoCopy'))))
          : h('div', null,
            h('p', { class: 'muted' }, t('daily.protoReportHint')),
            S.reportError ? noticeBox(t('common.labelValue', { label: t('daily.protoReportReadFailed'), value: S.reportError }), {
              kind: 'error',
              onRetry: function () { S.reportData = null; S.reportError = ''; loadSourceTab('report') },
              onClose: function () { S.reportError = ''; render() },
            }) : null,
            S.reportError ? null : reportView(),
            h('div', { class: 'proto-source-actions' },
              h('button', { class: 'btn small', disabled: !S.reportData, onclick: function () { copyText(JSON.stringify(S.reportData || {}, null, 2)) } }, t('daily.protoCopy')))))
  }

  function reportView (): HTMLElement {
    var h = k().h
    var report = S.reportData
    if (!report) return h('p', { class: 'muted' }, t('daily.protoLoading'))
    var counts = report.counts || {}
    var unsupported = Array.isArray(report.unsupported) ? report.unsupported : []
    var grouped: Record<string, number> = {}
    for (var i = 0; i < unsupported.length; i += 1) {
      var kind = String(unsupported[i].kind || 'other')
      grouped[kind] = (grouped[kind] || 0) + 1
    }
    return h('div', { class: 'proto-report' },
      h('div', { class: 'proto-report-counts' },
        Object.keys(counts).map(function (key) { return h('span', null, t('common.labelValue', { label: key, value: counts[key] })) })),
      report.warnings && report.warnings.length
        ? h('div', null, h('h4', null, t('daily.protoWarnings')), report.warnings.map(function (item: string) { return h('div', { class: 'muted' }, item) }))
        : null,
      h('div', null, h('h4', null, t('daily.protoUnsupported')),
        Object.keys(grouped).length
          ? Object.keys(grouped).map(function (key) { return h('div', null, t('common.labelValue', { label: key, value: grouped[key] })) })
          : h('div', { class: 'muted' }, t('daily.protoNoUnsupported'))),
      h('details', null, h('summary', null, t('daily.protoRawReport')), h('pre', { class: 'proto-pre' }, S.reportText || '')))
  }

  ;(window as any).AwbotdshInsightPrototypeViews = {
    install: function (kit: import('./types/kit.ts').PanelKit) {
      K = kit
      return { page: page, go: go, back: back, atHome: atHome, open: open }
    },
  }
})()
