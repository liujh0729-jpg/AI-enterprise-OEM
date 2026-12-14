// 日常工作「原型」卡片：列表、拖拽导入 .rp、iframe 预览、源码编辑与多格式导出。
// 面板最终以浏览器脚本加载（module: none），这里只做运行时逻辑，不引入 Node 依赖。
if (!(window as any).AwbotdshInsightPrototypeViews) (function () {
  'use strict'

  var K: import('./types/kit.ts').PanelKit | null = null
  var S: any = {
    view: 'list',
    docs: null,
    doc: null,
    pageId: '',
    query: '',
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
    pendingType: ''
  }

  function k (): import('./types/kit.ts').PanelKit {
    if (!K) throw new Error('prototype views not installed')
    return K
  }

  function t (key: string, vars?: Record<string, unknown>): string {
    return k().t(key, vars)
  }

  /** 提示条：可关闭，需要时给重试。 */
  function noticeBox (message: string, opts?: { kind?: string, onRetry?: () => void, onClose?: () => void }) {
    var options = opts || {}
    var h = k().h
    var retry = options.onRetry
    var close = options.onClose
    return h('div', {
      class: 'notice ' + (options.kind || '') + ((retry || close) ? ' has-actions' : ''),
      role: options.kind === 'error' ? 'alert' : 'status'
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

  function errorText (error: unknown): string {
    return error && (error as any).message ? String((error as any).message) : String(error)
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

  function docTitle (file: string): string {
    return String(file).replace(/\.rp$/i, '')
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
      S.sourceText = JSON.stringify(doc, null, 2)
      S.sourceDirty = false
      S.sourceError = ''
      S.textText = ''
      S.reportData = null
      S.reportText = ''
      S.sourceTab = 'json'
    }).catch(function (error) {
      S.view = 'list'
      S.error = errorText(error)
    }).finally(function () {
      S.loading = false
      S.busy = false
      render()
    })
  }

  function createDoc (): void {
    S.busy = true
    render()
    api('prototype/create', { title: t('daily.protoUntitled') }).then(function (doc) {
      return open(doc.id)
    }).catch(function (error) {
      S.error = errorText(error)
      S.busy = false
      render()
    })
  }

  function importBlob (file: File): void {
    if (!file) return
    if (!/\.rp$/i.test(file.name)) {
      toast(t('common.labelValue', { label: t('daily.protoImportFailed'), value: t('daily.protoImportRpOnly') }), 'error')
      return
    }
    if (file.size > 50 * 1024 * 1024) {
      toast(t('common.labelValue', { label: t('daily.protoImportFailed'), value: t('daily.protoImportTooLarge') }), 'error')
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
      api('prototype/import', {
        base64: base64,
        filename: file.name,
        title: docTitle(file.name)
      }).then(function (doc: any) {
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

  function importInput (event: any): void {
    var file = event && event.target && event.target.files ? event.target.files[0] : null
    if (file) importBlob(file)
    event.target.value = ''
  }

  function dropFiles (event: any): void {
    event.preventDefault()
    var file = event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files[0] : null
    if (file) importBlob(file)
  }

  function pickFile (): void {
    var input = document.getElementById('proto-file-input')
    if (input) input.click()
  }

  function removeDoc (id: string): void {
    if (!window.confirm(t('daily.protoDeleteConfirm'))) return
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
            ...(format === 'png' || format === 'jpg' ? { scale: Number(scale), background } : {})
          })
        }
      }
    ], true)
  }

  function back (): boolean {
    if (S.view !== 'edit') return false
    if (S.sourceDirty && !window.confirm(t('daily.protoUnsavedConfirm'))) return true
    S.view = 'list'
    S.doc = null
    S.sourceOpen = false
    S.sourceDirty = false
    S.error = ''
    render()
    void loadList()
    return true
  }

  function atHome (): boolean {
    return S.view === 'list'
  }

  function page (): HTMLElement {
    if (S.view === 'edit' && S.doc) return editorView()
    return listView()
  }

  function listView (): HTMLElement {
    var h = k().h
    var rows = S.docs || []
    var query = String(S.query || '').trim().toLowerCase()
    var visible = query ? rows.filter(function (row: any) { return String(row.title || '').toLowerCase().indexOf(query) >= 0 }) : rows
    return h('div', {
      class: 'page prototype-page',
      ondragover: function (event: any) { event.preventDefault() },
      ondrop: dropFiles
    },
      h('section', { class: 'hero' },
        h('h2', null, t('daily.protoList')),
        h('p', null, t('daily.protoDesc')),
        h('div', { class: 'actions' },
          h('button', { class: 'btn primary', disabled: S.busy, onclick: createDoc }, t('daily.protoNew')),
          h('button', { class: 'btn', disabled: S.busy, onclick: pickFile }, S.importing ? t('daily.protoImporting') : t('daily.protoImport')),
          h('input', { id: 'proto-file-input', class: 'file-input-hidden', type: 'file', accept: '.rp', 'aria-label': t('daily.protoImport'), onchange: importInput }))),
      S.importing ? h('div', { class: 'notice' }, t('common.labelValue', { label: t('daily.protoImporting'), value: S.importName })) : null,
      S.error ? noticeBox(S.error, {
        kind: 'error',
        onRetry: function () { S.error = ''; void loadList() },
        onClose: function () { S.error = ''; render() }
      }) : null,
      rows.length
        ? h('div', { class: 'proto-list-tools' },
            h('input', {
              type: 'search',
              placeholder: t('daily.protoSearch'),
              'aria-label': t('daily.protoSearch'),
              value: S.query,
              onchange: function (event: any) { S.query = event.target.value; render() }
            }))
        : null,
      rows.length === 0 && !S.loading
        ? h('div', { class: 'empty-state' },
            h('h3', null, t('daily.protoEmptyTitle')),
            h('p', null, t('daily.protoEmpty')),
            h('p', { class: 'muted' }, t('daily.protoDrop')),
            h('div', { class: 'actions' },
              h('button', { class: 'btn primary', disabled: S.busy, onclick: createDoc }, t('daily.protoNew')),
              h('button', { class: 'btn', disabled: S.busy, onclick: pickFile }, t('daily.protoImport'))))
        : null,
      S.loading ? h('p', { class: 'muted' }, t('daily.protoLoading')) : null,
      visible.length
        ? h('div', { class: 'proto-grid' }, visible.map(docCard))
        : rows.length && !S.loading ? h('p', { class: 'muted' }, t('daily.protoNoMatch')) : null)
  }

  function thumbUrl (row: any): string {
    return '/api/intelligent-work/daily/prototype/thumbnail?id=' + encodeURIComponent(row.id) + '&v=' + encodeURIComponent(String(row.updatedAt || ''))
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
          }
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

  function editorView (): HTMLElement {
    var h = k().h
    var doc = S.doc
    return h('div', { class: 'page prototype-page' },
      h('div', { class: 'proto-toolbar' },
        h('button', { class: 'btn small', onclick: back }, '← ' + t('daily.protoList')),
        h('input', {
          class: 'proto-title-input',
          type: 'text',
          value: doc.title,
          'aria-label': t('daily.protoTitleLabel'),
          onchange: function (event: any) { saveTitle(event.target.value) }
        }),
        h('span', { class: 'proto-save ' + (S.sourceDirty ? 'dirty' : '') }, S.sourceDirty ? t('daily.protoUnsaved') : t('daily.protoSaved')),
        h('span', { class: 'proto-spacer' }),
        h('button', { class: 'btn small primary', disabled: S.busy || !doc.pages.length, onclick: exportModal }, t('daily.protoExport')),
        h('button', { class: 'btn small' + (S.sourceOpen ? ' primary' : ''), onclick: function () { S.sourceOpen = !S.sourceOpen; render() } }, t('daily.protoSource')),
        h('button', { class: 'btn small danger', onclick: function () { removeDoc(doc.id) } }, t('daily.protoDelete'))),
      pageTabs(),
      paletteBar(),
      S.error ? noticeBox(S.error, {
        kind: 'error',
        onRetry: function () { S.error = ''; render() },
        onClose: function () { S.error = ''; render() }
      }) : null,
      h('div', { class: 'proto-workspace' + (S.sourceOpen ? ' has-source' : '') },
        h('div', { class: 'proto-preview' },
          h('div', { class: 'proto-loading' }, t('daily.protoPreviewLoading')),
          h('iframe', {
            title: t('daily.protoPreview'),
            src: previewUrl(),
            onload: function (event: any) {
              var loading = event.target.parentNode.querySelector('.proto-loading')
              if (loading) loading.parentNode.removeChild(loading)
              bindPreview(event.target)
            }
          })),
        S.sourceOpen ? sourceDrawer() : null))
  }

  /** 组件面板：选中后在预览画布点击放置；写入走 prototype/apply，与 JSON 源码同一事实源。 */
  function paletteBar (): HTMLElement {
    var h = k().h
    var items = [
      { id: 'text', label: t('daily.protoCompText') },
      { id: 'button', label: t('daily.protoCompButton') },
      { id: 'input', label: t('daily.protoCompInput') },
      { id: 'rect', label: t('daily.protoCompRect') },
      { id: 'image', label: t('daily.protoCompImage') },
      { id: 'group', label: t('daily.protoCompGroup') }
    ]
    return h('div', { class: 'proto-palette' },
      h('span', { class: 'field-label' }, t('daily.protoPalette')),
      items.map(function (item) {
        return h('button', {
          class: 'btn small' + (S.pendingType === item.id ? ' primary' : ''),
          disabled: S.busy,
          onclick: function () { S.pendingType = S.pendingType === item.id ? '' : item.id; render() }
        }, item.label)
      }),
      S.pendingType ? h('span', { class: 'muted' }, t('daily.protoPlaceHint')) : null)
  }

  function protoNode (type: string, x: number, y: number): any {
    var id = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    if (type === 'input') return { id: id, type: 'input', inputType: 'text', placeholder: t('daily.protoPlaceholder'), x: x, y: y, w: 220, h: 36 }
    if (type === 'button') return {
      id: id, type: 'rect', name: 'button', text: t('daily.protoButtonText'),
      x: x, y: y, w: 120, h: 40,
      style: { fill: '#2563EB', radius: 8 },
      textStyle: { color: '#FFFFFF', align: 'center', fontSize: 14 }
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
      ops: [{ op: 'addNode', pageId: pageId, node: node }]
    }).then(function (doc: any) {
      S.doc = doc
      S.pageId = pageId
      S.pendingType = ''
      S.sourceText = JSON.stringify(doc, null, 2)
      S.sourceDirty = false
      toast(t('daily.protoAdded'), 'ok')
    }).catch(function (error: any) {
      S.error = errorText(error)
    }).finally(function () {
      S.busy = false
      render()
    })
  }

  /** 预览与面板同源：仅在选中组件时拦截点击，用于定位插入。 */
  function bindPreview (frame: HTMLIFrameElement): void {
    var frameDoc = frame.contentDocument
    if (!frameDoc) return
    frameDoc.addEventListener('click', function (event: MouseEvent) {
      if (!S.pendingType) return
      var target = event.target as any
      var page = target && target.closest ? target.closest('.proto-page') : null
      if (!page) return
      event.preventDefault()
      event.stopPropagation()
      var rect = page.getBoundingClientRect()
      insertProtoNode(S.pendingType, event.clientX - rect.left, event.clientY - rect.top)
    }, true)
  }

  function previewUrl (): string {
    if (!S.doc) return 'about:blank'
    var url = '/api/intelligent-work/daily/prototype/preview?id=' + encodeURIComponent(S.doc.id)
    if (S.pageId) url += '&page=' + encodeURIComponent(S.pageId)
    return url
  }

  function pageTabs (): HTMLElement {
    var h = k().h
    var pages = S.doc && S.doc.pages ? S.doc.pages : []
    return h('div', { class: 'proto-tabs' }, pages.map(function (item: any) {
      return h('button', {
        class: 'proto-tab' + (item.id === S.pageId ? ' active' : ''),
        onclick: function () { S.pageId = item.id; render() }
      }, item.name)
    }))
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
              }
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
                onClose: function () { S.textError = ''; render() }
              }) : null,
              h('textarea', { class: 'proto-source-text', readonly: 'readonly', 'aria-label': t('daily.protoText') }, value || ''),
              h('div', { class: 'proto-source-actions' },
                h('button', { class: 'btn small', disabled: !S.textText, onclick: function () { copyText(S.textText) } }, t('daily.protoCopy'))))
          : h('div', null,
              h('p', { class: 'muted' }, t('daily.protoReportHint')),
              S.reportError ? noticeBox(t('common.labelValue', { label: t('daily.protoReportReadFailed'), value: S.reportError }), {
                kind: 'error',
                onRetry: function () { S.reportData = null; S.reportError = ''; loadSourceTab('report') },
                onClose: function () { S.reportError = ''; render() }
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
      return { page: page, go: go, back: back, atHome: atHome }
    }
  }
})();
