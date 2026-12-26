// Excel 编辑器：功能区 + 名称框 / 公式栏 + 网格 + 工作表页签 + AI 助手。
// 独立脚本，由 app 命名空间安装；接口走 /api/intelligent-work/daily/excel/*。
import type { PanelKit } from './types/kit.ts'

if (!(window as any).AwbotdshInsightExcelEditor) (function () {
  'use strict'

  /** 网格上限：只渲染前 200 行 × 26 列，大表也不会拖慢面板。 */
  var MAX_ROWS = 200
  var MAX_COLUMNS = 26

  function install (kit: PanelKit): {
    page: () => any
    back: () => boolean
    openFile: (request: { path: string; sessionId: string }) => void
    openById: (id: any) => void
  } {
    var h = kit.h
    var t = kit.t
    var table = kit.table
    var toast = kit.toast
    var reportError = kit.reportError
    var formatTime = kit.formatTime
    var render = kit.render
    var showModal = kit.showModal
    var confirmDialog = kit.confirmDialog

    /** 是否在右栏「AI 处理」页面里：Agent 工具改完工作簿后据此自动刷新。 */
    var IN_AI_SIDE = (function () {
      try { return new URLSearchParams(window.location.search).get('aiSurface') === 'side' } catch (error) { return false }
    })()
    var SIDE_REFRESH_MS = 3000

    /** 共享图标：图标库未加载时退回原字符/文案，保证脚本单独可用。 */
    function iconOr (name: string, fallback: string): any {
      var lib = (window as any).AwbotdshInsightIcons
      if (lib && typeof lib.icon === 'function') return lib.icon(name, 14)
      return fallback
    }

    /** 面板请求统一带上 daily/excel/ 前缀。 */
    function api (action: string, body?: unknown) { return kit.api('daily/excel/' + action, body) }
    function apiGet (action: string, params?: Record<string, unknown>) { return kit.apiGet('daily/excel/' + action, params) }

    var D: any = {
      page: 'excel',
      book: null,
      projects: null,
      projectsLoading: false,
      sheet: '',
      cell: 'A1',
      anchor: 'A1',
      clickedCell: '',
      columnWidths: [],
      ribbonTab: 'home',
      zoom: 1,
      editing: '',
      editValue: '',
      aiOpen: false,
      aiInstruction: '',
      aiScope: 'sheet',
      aiPreview: null,
      aiSummary: [],
      aiChanges: [],
      aiQueue: [],
      checkIssues: [],
      checkCounts: null,
      checkDone: false,
      revisions: [],
      undoable: 0,
      redoable: 0,
      busy: false,
      /** 排序写回进度（已写 / 总数）；空串表示没有在排序。 */
      sortState: '',
      /** 粘贴写回进度（已写 / 总数）；空串表示没有在粘贴。 */
      pasteState: '',
      error: '',
      // 宿主下发的会话与平台绑定摘要：同步数字资产要用会话工作区，未绑定时引导去绑定。
      sessionId: '',
      linkBound: false,
    }

    window.addEventListener('message', function (event) {
      if (event.origin !== window.location.origin) return
      var data = event.data
      if (!data || typeof data !== 'object') return
      if (data.type === 'awbotdsh-intelligent-work:session') {
        D.sessionId = typeof data.sessionId === 'string' ? data.sessionId : ''
        return
      }
      if (data.type === 'awbotdsh-intelligent-work:link-status') {
        D.linkBound = data.bound === true
        render()
      }
    })
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'awbotdsh-intelligent-work:need-session' }, window.location.origin)
        window.parent.postMessage({ type: 'awbotdsh-intelligent-work:need-link-status' }, window.location.origin)
      }
    } catch (error) { /* 独立打开面板时没有宿主。 */ }

    /** 打开「设置 → 设备绑定」；宿主把设置面板切到 account 分区。 */
    function openDeviceBinding (): void {
      window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-settings', sectionId: 'account' }, window.location.origin)
    }

    /**
     * 把当前工作簿导出到会话工作区并交给原生 Office 编辑器打开。
     * 原生修改保存在工作区文件里，不回写本插件的模型，因此要单独提示。
     */
    async function openNative (): Promise<void> {
      if (!D.book) return
      if (!D.sessionId) { toast(t('xls2.syncNeedSession'), 'error'); return }
      if (!(await confirmDialog(t('xls2.nativeConfirm'), { confirmLabel: t('common.actionOverwrite') }))) return
      D.busy = true
      render()
      kit.api('export-to-workspace', { sessionId: D.sessionId, what: 'excel', id: D.book.id }).then(function () {
        window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-office', what: 'excel', id: D.book.id }, window.location.origin)
      }).catch(function (error) {
        D.error = errorText(error)
        toast(errorText(error), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    /** 把当前工作簿导出并上传到平台数字资产；未绑定或没有会话时给出可行动提示。 */
    function syncAsset (): void {
      if (!D.linkBound) { openDeviceBinding(); return }
      if (!D.book) return
      if (!D.sessionId) { toast(t('xls2.syncNeedSession'), 'error'); return }
      D.busy = true
      render()
      kit.api('sync-asset', { sessionId: D.sessionId, what: 'excel', id: D.book.id }).then(function (result) {
        var url = result && result.url ? String(result.url) : ''
        // 资产地址本身可当分享链接：复制成功只提示，失败就把地址显示出来让用户自己复制。
        if (url && navigator.clipboard) {
          navigator.clipboard.writeText(url).then(
            function () { toast(t('xls2.syncCopied'), 'ok') },
            function () { toast(t('xls2.syncDone') + ' ' + url, 'ok') })
        } else {
          toast(url ? t('xls2.syncDone') + ' ' + url : t('xls2.syncDone'), 'ok')
        }
      }).catch(function (error) {
        D.error = errorText(error)
        toast(errorText(error), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    /* ------------------------------------------------------------ 通用 */

    /** 错误提示统一格式：消息 + 服务端给的可行动建议（guidance）。 */
    function errorText (error: any): string {
      var message = error && error.message ? String(error.message) : String(error)
      var guidance = error && error.guidance ? String(error.guidance) : ''
      return guidance && message.indexOf(guidance) < 0 ? message + ' ' + guidance : message
    }

    function notice (): any {
      if (!D.error) return null
      return h('div', { class: 'notice error has-actions', role: 'alert' },
        h('div', { class: 'notice-text' }, D.error),
        h('div', { class: 'notice-actions' },
          D.book ? h('button', { class: 'btn small', onclick: function () { D.error = ''; openExcel(D.book.id) } }, t('common.retry')) : null,
          h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: function () { D.error = ''; render() } }, '×')))
    }

    /** 统一跑一个写请求：置忙、清错，成功后交给 done 写回状态。 */
    function run (promise: Promise<any>, done?: (result: any) => void): void {
      D.busy = true
      D.error = ''
      render()
      promise.then(function (result) {
        D.busy = false
        if (done) done(result)
        render()
      }).catch(function (error) {
        D.busy = false
        D.error = errorText(error)
        reportError(error)
        render()
      })
    }

    /* ------------------------------------------------------ A1 坐标 */

    /** 列号（1 起）转列名：1 -> A，27 -> AA。 */
    function columnName (index: number): string {
      var name = ''
      var value = index
      while (value > 0) {
        var remainder = (value - 1) % 26
        name = String.fromCharCode(65 + remainder) + name
        value = Math.floor((value - 1) / 26)
      }
      return name
    }

    /** 列名转列号（1 起）：A -> 1，AA -> 27。 */
    function columnIndex (name: string): number {
      var index = 0
      var text = String(name || '').toUpperCase()
      for (var i = 0; i < text.length; i += 1) index = index * 26 + (text.charCodeAt(i) - 64)
      return index
    }

    /** 解析 A1 引用；非法时返回 null。 */
    function parseRef (ref: any): { row: number; column: number } | null {
      var match = /^([A-Z]+)([0-9]+)$/.exec(String(ref || '').toUpperCase())
      if (!match) return null
      var row = Number(match[2])
      var column = columnIndex(match[1])
      if (!row || column < 1) return null
      return { row: row, column: column }
    }

    /** 解析 A1:B3 区域；非法时返回 null。 */
    function parseRange (range: any): any {
      var parts = String(range || '').toUpperCase().split(':')
      var start = parseRef(parts[0])
      var end = parseRef(parts[1] || parts[0])
      if (!start || !end) return null
      return {
        startRow: Math.min(start.row, end.row),
        endRow: Math.max(start.row, end.row),
        startColumn: Math.min(start.column, end.column),
        endColumn: Math.max(start.column, end.column),
      }
    }

    /** 当前选区（D.anchor 到 D.cell）的矩形；单格时两端相同。 */
    function selectionRange (): any {
      var start = parseRef(D.anchor) || parseRef(D.cell) || { row: 1, column: 1 }
      var end = parseRef(D.cell) || start
      return {
        startRow: Math.min(start.row, end.row),
        endRow: Math.max(start.row, end.row),
        startColumn: Math.min(start.column, end.column),
        endColumn: Math.max(start.column, end.column),
      }
    }

    function rangeText (range: any): string {
      var start = columnName(range.startColumn) + range.startRow
      var end = columnName(range.endColumn) + range.endRow
      return start === end ? start : start + ':' + end
    }

    /* ------------------------------------------------------- 列表页 */

    function ensureProjects (): void {
      if (D.projects || D.projectsLoading) return
      D.projectsLoading = true
      apiGet('projects').catch(function () { return [] }).then(function (rows) {
        D.projects = Array.isArray(rows) ? rows : []
      }).catch(function (error) {
        D.projects = []
        D.error = errorText(error)
      }).then(function () {
        D.projectsLoading = false
        if (D.page === 'excel') render()
      })
    }

    function createBlank (): void {
      run(api('project/create', { title: '' }), function (book) {
        if (!book || !book.id) return
        D.projects = null
        openExcel(book.id)
      })
    }

    /** 上传 .xlsx：原始字节直传，后端解析成工作簿后直接打开。 */
    function importFile (file: any): void {
      if (!file) return
      D.busy = true
      D.error = ''
      render()
      fetch('/api/intelligent-work/daily/excel/import-upload?filename=' + encodeURIComponent(file.name), {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: file,
      }).then(function (response) {
        return response.json().catch(function () { return null }).then(function (data) {
          if (!response.ok) throw new Error(data && data.error ? String(data.error) : 'HTTP ' + response.status)
          return data
        })
      }).then(function (book) {
        D.busy = false
        D.projects = null
        toast(t('xls2.imported'), 'ok')
        if (book && book.id) openExcel(book.id)
        else render()
      }).catch(function (error) {
        D.busy = false
        D.error = errorText(error)
        reportError(error)
        render()
      })
    }

    async function removeProject (row: any): Promise<void> {
      if (!(await confirmDialog(t('xls2.deleteConfirm'), { confirmLabel: t('common.delete') }))) return
      api('project/remove', { id: row.id }).then(function () {
        D.projects = null
        render()
      }).catch(reportError)
    }

    function listPage (): any {
      ensureProjects()
      var rows = D.projects || []
      var columns = [
        { title: t('xls2.colTitle'), render: function (row: any) {
          return h('a', { class: 'link', href: '#', onclick: function (event: any) { event.preventDefault(); openExcel(row.id) } }, row.title || ('#' + row.id))
        } },
        { title: t('xls2.colSheets'), render: function (row: any) { return String(row.sheetCount || 0) } },
        { title: t('xls2.colRows'), render: function (row: any) { return String(row.rowCount || 0) } },
        { title: t('xls2.colCells'), render: function (row: any) { return String(row.cellCount || 0) } },
        { title: t('xls2.colUpdated'), render: function (row: any) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row: any) {
          return h('div', { class: 'xls2-row-actions' },
            h('button', { class: 'btn small', onclick: function () { openExcel(row.id) } }, t('xls2.open')),
            h('button', { class: 'btn small', onclick: function () { openDefinedNamesDialog() } }, t('xls2.names')),
            h('button', { class: 'btn small', onclick: function () {
              var raw = window.prompt(t('xls2.mergeInto'))
              var otherId = Number(raw)
              if (!otherId) return
              api('merge', { id: row.id, otherId: otherId }).then(function () { D.projects = null; render() }).catch(reportError)
            } }, t('xls2.merge')),
            h('button', { class: 'btn small danger', onclick: function () { removeProject(row) } }, t('common.delete')))
        } },
      ]
      return h('div', { class: 'page xls2-page' },
        h('div', { class: 'xls2-head' },
          h('div', null,
            h('h2', { class: 'xls2-head-title' }, t('xls2.title')),
            h('p', { class: 'muted' }, t('xls2.desc'))),
          h('div', { class: 'xls2-head-actions' },
            h('button', { class: 'btn primary', disabled: D.busy, onclick: createBlank }, t('xls2.newBlank')),
            h('label', { class: 'btn' }, t('xls2.open'),
              h('input', {
                type: 'file', class: 'file-input-hidden', accept: '.xlsx,.xls,.csv',
                onchange: function (event: any) {
                  var input = event.target
                  var file = input.files && input.files[0]
                  input.value = ''
                  if (file) importFile(file)
                },
              })))),
        notice(),
        h('div', { class: 'panel' },
          h('h3', null, t('xls2.projects')),
          D.projectsLoading && !D.projects
            ? h('div', { class: 'muted' }, t('common.loading'))
            : table(columns, rows, t('xls2.noProjects'))))
    }

    /* ------------------------------------------------------- 工作簿页 */

    /** 打开工作簿：记住活动工作表，选中 A1。 */
    function openExcel (id: any): void {
      D.page = 'excel-project'
      D.book = null
      D.sheet = ''
      D.cell = 'A1'
      D.anchor = 'A1'
      D.clickedCell = ''
      D.editing = ''
      D.aiPreview = null
      D.aiSummary = []
      D.aiChanges = []
      D.checkIssues = []
      D.checkCounts = null
      D.checkDone = false
      D.error = ''
      render()
      apiGet('project', { id: id }).then(function (book) {
        D.book = book
        D.sheet = activeSheetName()
        render()
        scheduleSideRefresh()
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
        render()
      })
    }

    /**
     * 右栏「AI 处理」页面里定时检查当前工作簿是否有外部修改（Agent 通过工具改完后自动刷新）。
     * 只在右栏、页面可见、没有弹窗、未在编辑单元格且不忙时轮询；比较 updatedAt。
     */
    function scheduleSideRefresh (): void {
      if (!IN_AI_SIDE) return
      if (D.sideRefreshTimer) clearInterval(D.sideRefreshTimer)
      D.sideRefreshTimer = setInterval(function () {
        if (!D.book || D.page !== 'excel-project' || D.busy || D.editing || D.sortState || D.pasteState) return
        if (document.hidden) return
        var modalRoot = document.getElementById('modal-root')
        if (modalRoot && modalRoot.childElementCount > 0) return
        var bookId = D.book.id
        var knownUpdatedAt = D.book.updatedAt
        apiGet('project', { id: bookId }).then(function (fresh: any) {
          if (!D.book || D.book.id !== bookId || !fresh || !Array.isArray(fresh.sheets)) return
          if (fresh.updatedAt === knownUpdatedAt) return
          var sheetName = D.sheet
          D.book = fresh
          if (!sheetName || !fresh.sheets.some(function (sheet: any) { return sheet.name === sheetName })) D.sheet = activeSheetName()
          render()
        }).catch(function () { /* 轮询失败不打扰用户，下一轮再试。 */ })
      }, SIDE_REFRESH_MS)
    }

    /** 当前活动工作表名：优先 D.sheet，其次工作簿的活动表，最后第一张。 */
    function activeSheetName (): string {
      var sheets = D.book && Array.isArray(D.book.sheets) ? D.book.sheets : []
      if (!sheets.length) return ''
      for (var i = 0; i < sheets.length; i += 1) if (sheets[i].name === D.sheet) return D.sheet
      for (var j = 0; j < sheets.length; j += 1) if (sheets[j].id === D.book.activeSheet) return sheets[j].name
      return sheets[0].name
    }

    function sheetOf (): any {
      var sheets = D.book && Array.isArray(D.book.sheets) ? D.book.sheets : []
      var name = activeSheetName()
      for (var i = 0; i < sheets.length; i += 1) if (sheets[i].name === name) return sheets[i]
      return null
    }

    function back (): boolean {
      if (D.page === 'excel-project') {
        commitPending()
        if (D.sideRefreshTimer) { clearInterval(D.sideRefreshTimer); D.sideRefreshTimer = null }
        D.page = 'excel'
        D.book = null
        D.projects = null
        D.editing = ''
        D.aiPreview = null
        D.error = ''
        render()
        return true
      }
      return false
    }

    /** 执行一个返回工作簿的写动作；成功后写回并保持当前表。 */
    function act (action: string, body?: any, after?: (result: any) => void): void {
      if (!D.book) return
      commitPending()
      var payload: any = { id: D.book.id }
      Object.keys(body || {}).forEach(function (key) { payload[key] = body[key] })
      if (payload.sheet === undefined && D.sheet) payload.sheet = D.sheet
      run(api(action, payload), function (result) {
        if (result && Array.isArray(result.sheets)) {
          D.book = result
          if (!D.sheet || !sheetOf()) D.sheet = activeSheetName()
        } else if (result && result.workbook) {
          D.book = result.workbook
          if (typeof result.undoable === 'number') D.undoable = result.undoable
          if (typeof result.redoable === 'number') D.redoable = result.redoable
        }
        if (after) after(result)
      })
    }

    function renameBook (event: any): void {
      var title = String(event.target.value || '').trim()
      if (!D.book || !title || title === D.book.title) return
      act('project/rename', { title: title }, function () { toast(t('xls2.saved'), 'ok') })
    }

    function selectSheet (name: string): void {
      commitPending()
      D.sheet = name
      D.cell = 'A1'
      D.anchor = 'A1'
      D.clickedCell = ''
      D.editing = ''
      render()
    }

    function sheetTabs (): any {
      var sheets = D.book && Array.isArray(D.book.sheets) ? D.book.sheets : []
      var name = activeSheetName()
      return h('div', { class: 'xls2-tabs' },
        sheets.map(function (sheet: any) {
          return h('button', {
            class: 'xls2-tab' + (sheet.name === name ? ' active' : ''),
            title: sheet.name,
            onclick: function () { selectSheet(sheet.name) },
          }, sheet.name)
        }),
        h('div', { class: 'xls2-tabs-actions' },
          h('button', { class: 'btn small ghost', title: t('xls2.sheetAdd'), disabled: D.busy, onclick: addSheet }, '+'),
          h('button', { class: 'btn small ghost', title: t('xls2.sheetRename'), disabled: D.busy, onclick: renameSheet }, t('xls2.sheetRename')),
          h('button', { class: 'btn small ghost', title: t('xls2.sheetDuplicate'), disabled: D.busy, onclick: duplicateSheet }, t('xls2.sheetDuplicate')),
          h('button', { class: 'btn small ghost danger', title: t('xls2.sheetRemove'), disabled: D.busy, onclick: removeSheet }, '×')))
    }

    function addSheet (): void {
      act('project/sheet/add', {})
    }

    function renameSheet (): void {
      var sheet = sheetOf()
      if (!sheet) return
      var input = h('input', { type: 'text', class: 'xls2-modal-input', value: sheet.name, 'aria-label': t('xls2.sheetRename') })
      showModal(t('xls2.sheetRename'), h('div', { class: 'xls2-modal' }, input), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('common.save'), kind: 'primary', onClick: function (close: () => void) {
          var name = String(input.value || '').trim()
          if (!name) { toast(t('xls2.sheetNameEmpty'), 'error'); return }
          close()
          act('project/sheet/rename', { sheet: sheet.name, name: name }, function () { D.sheet = name })
        } },
      ])
    }

    function duplicateSheet (): void {
      var sheet = sheetOf()
      if (!sheet) return
      act('project/sheet/duplicate', { sheet: sheet.name })
    }

    async function removeSheet (): Promise<void> {
      var sheet = sheetOf()
      var sheets = D.book && Array.isArray(D.book.sheets) ? D.book.sheets : []
      if (!sheet) return
      if (sheets.length <= 1) { toast(t('xls2.sheetLast'), 'error'); return }
      if (!(await confirmDialog(t('xls2.sheetRemoveConfirm', { name: sheet.name }), { confirmLabel: t('common.delete') }))) return
      act('project/sheet/remove', { sheet: sheet.name }, function () { D.sheet = '' })
    }

    function sheetFrozenRows (): number {
      var sheet = sheetOf()
      return sheet && sheet.frozen ? Math.max(0, Math.floor(Number(sheet.frozen.rows) || 0)) : 0
    }

    function sheetFrozenColumns (): number {
      var sheet = sheetOf()
      return sheet && sheet.frozen ? Math.max(0, Math.floor(Number(sheet.frozen.columns) || 0)) : 0
    }

    /** 切换冻结首行 / 首列；保留另一轴的冻结状态。 */
    function toggleFreeze (axis: string): void {
      if (!D.book || !sheetOf()) return
      var rows = sheetFrozenRows()
      var columns = sheetFrozenColumns()
      if (axis === 'row') rows = rows ? 0 : 1
      else columns = columns ? 0 : 1
      act('project/freeze', { rows: rows, columns: columns })
    }

    /** 调用后端检查工作簿，把问题展示在 AI 侧栏，点击可跳到对应表和单元格。 */
    function runExcelCheck (): void {
      if (!D.book) return
      commitPending()
      var bookId = D.book.id
      run(api('project/check', { id: bookId }), function (result) {
        if (!D.book || D.book.id !== bookId) return
        D.checkIssues = result && Array.isArray(result.issues) ? result.issues : []
        D.checkCounts = result && result.counts ? result.counts : null
        D.checkDone = true
        D.aiOpen = true
        var counts = D.checkCounts || { error: 0, warning: 0, info: 0 }
        toast(D.checkIssues.length ? t('office.issueCount', { errors: counts.error || 0, warnings: counts.warning || 0, infos: counts.info || 0 }) : t('office.noIssues'), D.checkIssues.length ? 'error' : 'ok')
      })
    }

    function selectIssue (issue: any): void {
      if (!issue) return
      if (issue.sheet) D.sheet = String(issue.sheet)
      if (issue.cell) { D.cell = String(issue.cell); D.anchor = String(issue.cell) }
      D.editing = ''
      render()
      focusGrid()
    }

    /** 调用深度审计（错误值、循环引用、外部引用、重复表头等），结果与基础检查共用侧栏列表。 */
    function runExcelAudit (): void {
      if (!D.book) return
      commitPending()
      var bookId = D.book.id
      D.checkDone = true
      D.checkIssues = []
      D.checkCounts = null
      D.aiOpen = true
      run(api('audit', { id: bookId }), function (report) {
        if (!D.book || D.book.id !== bookId) return
        var rows = report && Array.isArray(report.issues) ? report.issues : []
        D.checkIssues = rows.map(function (issue: any) {
          return {
            level: issue.severity || 'info',
            path: String(issue.sheet || '') + (issue.cell ? '!' + String(issue.cell) : ''),
            sheet: issue.sheet,
            cell: issue.cell,
            message: String(issue.kind || '') + (issue.message ? ' · ' + String(issue.message) : ''),
          }
        })
        D.checkCounts = report && report.counts ? report.counts : null
        var counts = D.checkCounts || { error: 0, warning: 0, info: 0 }
        toast(D.checkIssues.length ? t('office.issueCount', { errors: counts.error || 0, warnings: counts.warning || 0, infos: counts.info || 0 }) : t('office.noIssues'), D.checkIssues.length ? 'error' : 'ok')
      })
    }

    /** AI 变更明细：按工作表 / 单元格展示前后值，点击可定位。 */
    function changesBox (): any {
      var changes = Array.isArray(D.aiChanges) ? D.aiChanges : []
      if (!changes.length) return null
      var brief = function (cell: any): string {
        if (!cell) return t('xls2.emptyCell')
        if (cell.formula) return '=' + cell.formula
        if (cell.value === null || cell.value === undefined || cell.value === '') return t('xls2.emptyCell')
        return String(cell.value).slice(0, 40)
      }
      return h('div', { class: 'office-changes-box' },
        h('strong', null, t('xls2.aiChanges')),
        changes.slice(0, 16).map(function (change: any) {
          return h('button', {
            class: 'office-change-row', type: 'button',
            onclick: function () {
              D.sheet = String(change.sheet || D.sheet)
              D.cell = String(change.cell || D.cell)
              D.anchor = D.cell
              render()
              focusGrid()
            },
            title: change.sheet + '!' + change.cell,
          },
          h('span', { class: 'office-change-ref' }, String(change.sheet) + '!' + String(change.cell)),
          h('span', { class: 'office-change-diff' }, brief(change.before) + ' → ' + brief(change.after)))
        }),
        changes.length > 16 ? h('div', { class: 'muted' }, t('xls2.moreChanges', { count: changes.length - 16 })) : null)
    }

    function issueBox (): any {
      var issues = Array.isArray(D.checkIssues) ? D.checkIssues : []
      if (!D.checkDone) return null
      var counts = D.checkCounts || {
        error: issues.filter(function (item: any) { return item.level === 'error' }).length,
        warning: issues.filter(function (item: any) { return item.level === 'warning' }).length,
        info: issues.filter(function (item: any) { return item.level === 'info' }).length,
      }
      return h('div', { class: 'office-check-box' },
        h('div', { class: 'office-check-head' },
          h('strong', null, t('office.issues')),
          h('div', { class: 'row' },
            h('button', { class: 'btn small ghost', disabled: D.busy, onclick: function () { runExcelCheck() } }, t('office.recheck')),
            h('button', { class: 'btn small ghost', disabled: D.busy, onclick: function () { runExcelAudit() } }, t('office.deepAudit')))),
        h('div', { class: 'office-check-counts' }, t('office.issueCount', { errors: counts.error || 0, warnings: counts.warning || 0, infos: counts.info || 0 })),
        issues.length
          ? h('div', { class: 'office-check-list' }, issues.slice(0, 12).map(function (issue: any) {
            return h('button', {
              class: 'office-check-row office-level-' + String(issue.level || 'info'),
              disabled: D.busy || !issue.sheet,
              title: issue.message || '',
              onclick: function () { selectIssue(issue) },
            }, h('span', { class: 'office-check-code' }, String(issue.path || '')), h('span', null, String(issue.message || '')))
          }), issues.length > 12 ? h('div', { class: 'muted' }, t('xls2.moreChanges', { count: issues.length - 12 })) : null)
          : h('div', { class: 'muted' }, t('office.noIssues')))
    }

    /** 名称管理器：查看、定义、更新、删除工作簿级名称。 */
    function openDefinedNamesDialog (): void {
      if (!D.book) return
      var book = D.book
      var names: Record<string, string> = Object.assign({}, book.definedNames || {})
      var nameInput = h('input', { type: 'text', placeholder: '名称，如 销售额' })
      var refInput = h('input', { type: 'text', placeholder: '引用，如 销售!$B$2:$B$100 或 =SUM(...)' })
      var listBox: any = h('div', { class: 'stack' })
      var drawList = function (): void {
        listBox.replaceChildren()
        var entries = Object.entries(names)
        if (!entries.length) listBox.appendChild(h('div', { class: 'muted' }, t('xls2.noNames')))
        entries.forEach(function (pair) {
          listBox.appendChild(h('div', { class: 'row-between' },
            h('span', null, h('strong', null, pair[0]), ' = ', pair[1]),
            h('button', {
              class: 'btn small danger',
              onclick: function () {
                api('defined-name', { id: book.id, name: pair[0], ref: '' }).then(function (next: any) {
                  if (next && next.sheets) D.book = next
                  delete names[pair[0]]
                  drawList()
                  render()
                }).catch(reportError)
              },
            }, t('common.delete'))))
        })
      }
      drawList()
      showModal(t('xls2.names'), h('div', { class: 'wrd-modal' },
        h('p', { class: 'muted' }, t('xls2.namesHint')),
        listBox,
        h('label', { class: 'field' }, h('span', null, t('xls2.name')), nameInput),
        h('label', { class: 'field' }, h('span', null, t('xls2.reference')), refInput)), [
        { label: t('common.close'), kind: 'ghost' },
        {
          label: t('common.save'), kind: 'primary',
          onClick: function (close: () => void) {
            var name = String(nameInput.value || '').trim()
            var ref = String(refInput.value || '').trim()
            if (!name || !ref) { toast(t('xls2.namesHint'), 'error'); return }
            api('defined-name', { id: book.id, name: name, ref: ref }).then(function (next: any) {
              if (next && next.sheets) D.book = next
              names[name] = ref
              nameInput.value = ''
              refInput.value = ''
              drawList()
              render()
              close()
            }).catch(reportError)
          },
        },
      ])
    }

    /** 设置单元格格式对话框：字体样式、颜色、对齐、数字格式。 */
    function openFormatCellsDialog (): void {
      if (!D.book) return
      var range = selectionRange()
      var current = cellAt(range.startRow, range.startColumn)
      var style = (current && current.style) || {}
      var bold = h('input', { type: 'checkbox', checked: style.bold === true, 'aria-label': t('wrd.bold') })
      var italic = h('input', { type: 'checkbox', checked: style.italic === true, 'aria-label': t('wrd.italic') })
      var underline = h('input', { type: 'checkbox', checked: style.underline === true, 'aria-label': t('wrd.underline') })
      var initialColor = style.color || '#111111'
      var initialFill = style.fill || '#ffffff'
      var color = h('input', { type: 'color', value: initialColor, 'aria-label': t('xls2.textColor') })
      var fill = h('input', { type: 'color', value: initialFill, 'aria-label': t('xls2.fillColor') })
      var align = h('select', { 'aria-label': t('xls2.align') },
        [['', t('xls2.formatGeneral')], ['left', t('wrd.alignLeft')], ['center', t('wrd.alignCenter')], ['right', t('wrd.alignRight')]].map(function (item: string[]) {
          return h('option', { value: item[0], selected: String(style.align || '') === item[0] }, item[1])
        }))
      var formats = ['', '0.00', '#,##0', '0%', '#,##0.00', 'm/d/yyyy', 'yyyy-mm-dd']
      var initialFormat = style.numberFormat || ''
      if (initialFormat && formats.indexOf(initialFormat) < 0) formats.push(initialFormat)
      var numberFormat = h('select', { 'aria-label': t('xls2.numberFormat') }, formats.map(function (item: string) {
        return h('option', { value: item, selected: item === initialFormat }, item || t('xls2.formatGeneral'))
      }))
      var field = function (label: string, control: any): any {
        return h('label', { class: 'office-field' }, h('span', null, label), control)
      }
      showModal(t('xls2.formatCells'), h('div', { class: 'office-modal-grid' },
        h('div', { class: 'office-check-row-inline' }, h('label', null, bold, ' ', t('wrd.bold')), h('label', null, italic, ' ', t('wrd.italic')), h('label', null, underline, ' ', t('wrd.underline'))),
        field(t('xls2.textColor'), color),
        field(t('xls2.fillColor'), fill),
        field(t('xls2.align'), align),
        field(t('xls2.numberFormat'), numberFormat)), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('common.save'), kind: 'primary', onClick: function (close: () => void) {
          var patch: any = {}
          if (bold.checked) patch.bold = true
          if (italic.checked) patch.italic = true
          if (underline.checked) patch.underline = true
          if (String(color.value).toLowerCase() !== initialColor.toLowerCase()) patch.color = String(color.value)
          if (String(fill.value).toLowerCase() !== initialFill.toLowerCase()) patch.fill = String(fill.value)
          if (align.value) patch.align = String(align.value)
          if (numberFormat.value && numberFormat.value !== initialFormat) patch.numberFormat = String(numberFormat.value)
          close()
          if (!Object.keys(patch).length) return
          styleSelection(patch)
        } },
      ])
    }

    /** 在当前工作表里查找下一个匹配单元格并选中。 */
    function findNextMatch (query: string, matchCase: boolean): void {
      var sheet = sheetOf()
      if (!sheet || !query) return
      var rows = Array.isArray(sheet.rows) ? sheet.rows : []
      var start = parseRef(D.cell) || { row: 1, column: 1 }
      var startIndex = start.row * MAX_COLUMNS + start.column
      var needle = matchCase ? query : query.toLowerCase()
      var matches: Array<{ row: number; column: number }> = []
      rows.forEach(function (line: any, rowIndex: number) {
        if (!Array.isArray(line)) return
        line.forEach(function (cell: any, columnIndex: number) {
          if (!cell) return
          var raw = cell.formula ? '=' + cell.formula : (cell.value === null || cell.value === undefined ? '' : String(cell.value))
          var haystack = matchCase ? raw : raw.toLowerCase()
          if (haystack.indexOf(needle) >= 0) matches.push({ row: rowIndex + 1, column: columnIndex + 1 })
        })
      })
      if (!matches.length) { toast(t('xls2.findNoMatch'), 'error'); return }
      matches.sort(function (a, b) { return (a.row * MAX_COLUMNS + a.column) - (b.row * MAX_COLUMNS + b.column) })
      var next = matches.filter(function (item) { return item.row * MAX_COLUMNS + item.column > startIndex })[0] || matches[0]
      var ref = columnName(next.column) + next.row
      D.cell = ref
      D.anchor = ref
      D.clickedCell = ''
      render()
      focusGrid()
    }

    /** 查找替换对话框：下一个匹配定位 + 全部替换（走后端操作协议）。 */
    function openFindReplaceDialog (): void {
      if (!D.book) return
      var find = h('input', { type: 'text', class: 'xls2-modal-input', placeholder: t('xls2.findPlaceholder'), 'aria-label': t('xls2.find') })
      var replace = h('input', { type: 'text', class: 'xls2-modal-input', placeholder: t('xls2.replacePlaceholder'), 'aria-label': t('xls2.replace') })
      var matchCase = h('input', { type: 'checkbox', 'aria-label': t('xls2.matchCase') })
      var field = function (label: string, control: any): any {
        return h('label', { class: 'office-field' }, h('span', null, label), control)
      }
      showModal(t('xls2.findReplace'), h('div', { class: 'xls2-modal office-modal-grid' },
        field(t('xls2.find'), find),
        field(t('xls2.replace'), replace),
        h('label', { class: 'office-check-row-inline' }, matchCase, ' ', t('xls2.matchCase'))), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('xls2.findNext'), onClick: function (close: () => void) {
          var query = String(find.value || '')
          if (!query) { toast(t('xls2.findPlaceholder'), 'error'); return }
          close()
          findNextMatch(query, matchCase.checked)
        } },
        { label: t('xls2.replaceAll'), kind: 'primary', onClick: function (close: () => void) {
          var query = String(find.value || '')
          if (!query) { toast(t('xls2.findPlaceholder'), 'error'); return }
          close()
          act('project/find-replace', { sheet: D.sheet, find: query, replace: String(replace.value || ''), matchCase: matchCase.checked }, function () {
            toast(t('xls2.replaceDone'), 'ok')
          })
        } },
      ])
    }

    function field (label: string, control: any): any {
      return h('label', { class: 'office-field' }, h('span', null, label), control)
    }

    function openValidationDialog (): void {
      if (!D.book) return
      var range = h('input', { type: 'text', class: 'xls2-modal-input', value: rangeText(selectionRange()), 'aria-label': t('xls2.validationRange') })
      var type = h('select', { class: 'xls2-ribbon-select', 'aria-label': t('xls2.validationType') }, [
        ['list', t('xls2.validationList')], ['whole', t('xls2.validationWhole')], ['decimal', t('xls2.validationDecimal')],
        ['textLength', t('xls2.validationTextLength')], ['custom', t('xls2.validationCustom')],
      ].map(function (item: string[]) { return h('option', { value: item[0] }, item[1]) }))
      var operator = h('select', { class: 'xls2-ribbon-select', 'aria-label': t('xls2.operator') }, [
        ['between', 'between'], ['notBetween', 'notBetween'], ['greaterThan', '>'], ['lessThan', '<'],
        ['greaterThanOrEqual', '≥'], ['lessThanOrEqual', '≤'], ['equal', '='], ['notEqual', '≠'],
      ].map(function (item: string[]) { return h('option', { value: item[0] }, item[1]) }))
      var values = h('input', { type: 'text', class: 'xls2-modal-input', placeholder: 'A,B,C', 'aria-label': t('xls2.values') })
      var formula1 = h('input', { type: 'text', class: 'xls2-modal-input', 'aria-label': t('xls2.formula1') })
      var formula2 = h('input', { type: 'text', class: 'xls2-modal-input', 'aria-label': t('xls2.formula2') })
      var allowBlank = h('input', { type: 'checkbox' })
      var error = h('input', { type: 'text', class: 'xls2-modal-input', 'aria-label': t('xls2.errorText') })
      showModal(t('xls2.validationTitle', { range: rangeText(selectionRange()) }), h('div', { class: 'xls2-modal office-modal-grid' },
        field(t('xls2.validationRange'), range),
        field(t('xls2.validationType'), type),
        field(t('xls2.operator'), operator),
        field(t('xls2.values'), values),
        field(t('xls2.formula1'), formula1),
        field(t('xls2.formula2'), formula2),
        field(t('xls2.errorText'), error),
        h('label', { class: 'office-check-row-inline' }, allowBlank, ' ', t('xls2.allowBlank'))), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('xls2.validationClear'), onClick: function (close: () => void) {
          var target = String(range.value || '').trim().toUpperCase()
          if (!target) { toast(t('xls2.cfRangeRequired'), 'error'); return }
          close()
          act('project/validation/clear', { range: target }, function () { toast(t('xls2.validationCleared'), 'ok') })
        } },
        { label: t('common.save'), kind: 'primary', onClick: function (close: () => void) {
          var target = String(range.value || '').trim().toUpperCase()
          if (!target) { toast(t('xls2.cfRangeRequired'), 'error'); return }
          var payload: any = {
            range: target, validationType: String(type.value), allowBlank: allowBlank.checked,
            error: String(error.value || ''),
          }
          if (type.value === 'list') payload.values = String(values.value || '').split(',').map(function (item: string) { return item.trim() }).filter(Boolean)
          else {
            payload.operator = String(operator.value)
            if (String(formula1.value || '').trim()) payload.formula1 = String(formula1.value).trim()
            if (String(formula2.value || '').trim()) payload.formula2 = String(formula2.value).trim()
          }
          close()
          act('project/validation', payload, function () { toast(t('xls2.validationSaved'), 'ok') })
        } },
      ])
    }

    function openFilterDialog (): void {
      if (!D.book) return
      var sheet = sheetOf()
      var existing = sheet && sheet.filter ? sheet.filter.rules || [] : []
      var firstRule = existing[0] || {}
      var range = h('input', { type: 'text', class: 'xls2-modal-input', value: (sheet && sheet.filter && sheet.filter.range) || rangeText(selectionRange()), 'aria-label': t('xls2.filterRange') })
      var column = h('input', { type: 'text', class: 'xls2-modal-input', value: String(firstRule.column || ''), placeholder: 'C', 'aria-label': t('xls2.filterColumn') })
      var operator = h('select', { class: 'xls2-ribbon-select', 'aria-label': t('xls2.filterOperator') }, [
        ['equals', '='], ['notEquals', '≠'], ['contains', 'contains'], ['greaterThan', '>'], ['lessThan', '<'],
        ['between', 'between'], ['notEmpty', 'notEmpty'], ['empty', 'empty'],
      ].map(function (item: string[]) { return h('option', { value: item[0], selected: item[0] === (firstRule.operator || 'equals') }, item[1]) }))
      var value = h('input', { type: 'text', class: 'xls2-modal-input', value: firstRule.value !== undefined ? String(firstRule.value) : '', 'aria-label': t('xls2.filterValue') })
      var value2 = h('input', { type: 'text', class: 'xls2-modal-input', value: firstRule.value2 !== undefined ? String(firstRule.value2) : '', 'aria-label': t('xls2.filterValue2') })
      showModal(t('xls2.filterTitle', { range: rangeText(selectionRange()) }), h('div', { class: 'xls2-modal office-modal-grid' },
        field(t('xls2.filterRange'), range),
        field(t('xls2.filterColumn'), column),
        field(t('xls2.filterOperator'), operator),
        field(t('xls2.filterValue'), value),
        field(t('xls2.filterValue2'), value2)), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('xls2.filterClear'), onClick: function (close: () => void) {
          close()
          act('project/filter/clear', { sheet: D.sheet }, function () { toast(t('xls2.filterCleared'), 'ok') })
        } },
        { label: t('xls2.filterApply'), kind: 'primary', onClick: function (close: () => void) {
          var targetRange = String(range.value || '').trim().toUpperCase()
          var col = String(column.value || '').trim().toUpperCase()
          if (!targetRange || !col) { toast(t('xls2.cfRangeRequired'), 'error'); return }
          var numeric = function (raw: string): any { return /^-?\d+(?:\.\d+)?$/.test(raw.trim()) ? Number(raw) : raw }
          var rule: any = { column: col, operator: String(operator.value) }
          var rawValue = String(value.value || '')
          if (operator.value !== 'notEmpty' && operator.value !== 'empty') rule.value = numeric(rawValue)
          if (operator.value === 'between') rule.value2 = numeric(String(value2.value || ''))
          close()
          run(kit.api('daily/excel/project/filter', { id: D.book.id, sheet: D.sheet, range: targetRange, rules: [rule] }), function (book: any) {
            if (book && Array.isArray(book.sheets)) D.book = book
            var sheetNow = sheetOf()
            toast(t('xls2.filterSaved', { count: sheetNow && Array.isArray(sheetNow.hiddenRows) ? sheetNow.hiddenRows.length : 0 }), 'ok')
          })
        } },
      ])
    }

    function openChartDialog (): void {
      if (!D.book) return
      var type = h('select', { class: 'xls2-ribbon-select', 'aria-label': t('xls2.chartType') }, [
        ['column', t('xls2.chartTypeColumn')], ['bar', t('xls2.chartTypeBar')], ['line', t('xls2.chartTypeLine')],
        ['pie', t('xls2.chartTypePie')], ['area', t('xls2.chartTypeArea')], ['scatter', t('xls2.chartTypeScatter')],
      ].map(function (item: string[]) { return h('option', { value: item[0] }, item[1]) }))
      var title = h('input', { type: 'text', class: 'xls2-modal-input', 'aria-label': t('xls2.chartTitle') })
      var category = h('input', { type: 'text', class: 'xls2-modal-input', value: 'A2:A10', 'aria-label': t('xls2.chartCategoryRange') })
      var series = h('input', { type: 'text', class: 'xls2-modal-input', value: 'B2:B10', 'aria-label': t('xls2.chartSeriesRange') })
      var seriesName = h('input', { type: 'text', class: 'xls2-modal-input', 'aria-label': t('xls2.chartSeriesName') })
      showModal(t('xls2.chartTitle'), h('div', { class: 'xls2-modal office-modal-grid' },
        field(t('xls2.chartType'), type),
        field(t('xls2.chartTitle'), title),
        field(t('xls2.chartCategoryRange'), category),
        field(t('xls2.chartSeriesRange'), series),
        field(t('xls2.chartSeriesName'), seriesName)), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('xls2.chartAdd'), kind: 'primary', onClick: function (close: () => void) {
          var cat = String(category.value || '').trim().toUpperCase()
          var val = String(series.value || '').trim().toUpperCase()
          if (!cat || !val) { toast(t('xls2.cfRangeRequired'), 'error'); return }
          close()
          act('project/chart/add', {
            chartType: String(type.value), title: String(title.value || ''),
            categoryRange: cat, series: [{ name: String(seriesName.value || ''), range: val }],
          }, function () { toast(t('xls2.chartSaved'), 'ok') })
        } },
      ])
    }

    function openPivotDialog (): void {
      if (!D.book) return
      var sourceRange = h('input', { type: 'text', class: 'xls2-modal-input', value: rangeText(selectionRange()), 'aria-label': t('xls2.pivotSourceRange') })
      var rows = h('input', { type: 'text', class: 'xls2-modal-input', 'aria-label': t('xls2.pivotRows') })
      var columns = h('input', { type: 'text', class: 'xls2-modal-input', 'aria-label': t('xls2.pivotColumns') })
      var valueColumn = h('input', { type: 'text', class: 'xls2-modal-input', 'aria-label': t('xls2.pivotValueColumn') })
      var aggregate = h('select', { class: 'xls2-ribbon-select', 'aria-label': t('xls2.pivotAggregate') },
        ['sum', 'count', 'avg', 'max', 'min'].map(function (item: string) { return h('option', { value: item }, item) }))
      var targetCell = h('input', { type: 'text', class: 'xls2-modal-input', value: 'A1', 'aria-label': t('xls2.pivotTarget') })
      // 已建透视表：给出刷新（源数据变了重算）与删除入口，避免只能建不能管。
      // 删除后要关掉弹层才能看到重算结果，所以行内按钮用弹层句柄关闭。
      var sheet = sheetOf()
      var existing = sheet && Array.isArray(sheet.pivotTables) ? sheet.pivotTables : []
      var modalHandle: { close: () => void } = { close: function () {} }
      var removePivot = function (pivotId: string): void {
        modalHandle.close()
        act('project/pivot/remove', { sheet: D.sheet, pivotId: pivotId }, function () { toast(t('xls2.pivotRemoved'), 'ok') })
      }
      var existingBox = existing.length
        ? h('div', { class: 'office-pivot-list' },
          h('strong', null, t('xls2.pivotExisting')),
          existing.map(function (pivot: any) {
            return h('div', { class: 'row-between' },
              h('span', null, String(pivot.name || pivot.id) + ' · ' + String(pivot.sourceRange || '') + ' → ' + String(pivot.targetSheet || '') + '!' + String(pivot.targetCell || '')),
              h('div', { class: 'toolbar' },
                h('button', { class: 'btn small', disabled: D.busy, onclick: function () {
                  act('project/pivot/refresh', { sheet: D.sheet, pivotId: pivot.id }, function () { toast(t('xls2.pivotRefreshed'), 'ok') })
                } }, t('xls2.pivotRefresh')),
                h('button', { class: 'btn small danger', disabled: D.busy, 'data-pivot-remove': pivot.id, onclick: function () { removePivot(pivot.id) } }, t('common.delete'))))
          }))
        : null
      modalHandle = showModal(t('xls2.pivotTitle'), h('div', { class: 'xls2-modal office-modal-grid' },
        field(t('xls2.pivotSourceRange'), sourceRange),
        field(t('xls2.pivotRows'), rows),
        field(t('xls2.pivotColumns'), columns),
        field(t('xls2.pivotValueColumn'), valueColumn),
        field(t('xls2.pivotAggregate'), aggregate),
        field(t('xls2.pivotTarget'), targetCell),
        existingBox), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('xls2.pivot'), kind: 'primary', onClick: function (close: () => void) {
          var src = String(sourceRange.value || '').trim().toUpperCase()
          var valueCol = String(valueColumn.value || '').trim().toUpperCase()
          if (!src || !valueCol) { toast(t('xls2.cfRangeRequired'), 'error'); return }
          var split = function (raw: string): string[] { return raw.split(',').map(function (item: string) { return item.trim().toUpperCase() }).filter(Boolean) }
          close()
          act('project/pivot/add', {
            sourceRange: src, rows: split(String(rows.value || '')), columns: split(String(columns.value || '')),
            values: [{ column: valueCol, aggregate: String(aggregate.value) }],
            targetCell: String(targetCell.value || 'A1').trim().toUpperCase() || 'A1',
          }, function () { toast(t('xls2.pivotSaved'), 'ok') })
        } },
      ])
    }

    function openCommentDialog (): void {
      if (!D.book) return
      var sheet = sheetOf()
      var pos = parseRef(D.cell)
      var cell = pos ? cellAt(pos.row, pos.column) : null
      var current = cell && cell.comment ? cell.comment : { text: '', author: '' }
      var text = h('textarea', { class: 'xls2-modal-input', rows: '4', value: String(current.text || ''), 'aria-label': t('xls2.commentText') })
      var author = h('input', { type: 'text', class: 'xls2-modal-input', value: String(current.author || ''), 'aria-label': t('xls2.commentAuthor') })
      showModal(t('xls2.commentTitle', { cell: D.cell }), h('div', { class: 'xls2-modal office-modal-grid' },
        field(t('xls2.commentText'), text),
        field(t('xls2.commentAuthor'), author)), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('xls2.commentRemove'), onClick: function (close: () => void) {
          close()
          act('project/comment/remove', { cell: D.cell }, function () { toast(t('xls2.commentSaved'), 'ok') })
        } },
        { label: t('common.save'), kind: 'primary', onClick: function (close: () => void) {
          var content = String(text.value || '').trim()
          if (!content) { toast(t('xls2.commentText'), 'error'); return }
          close()
          act('project/comment', { cell: D.cell, text: content, author: String(author.value || '') }, function () { toast(t('xls2.commentSaved'), 'ok') })
        } },
      ])
    }

    function rangeValues (sheet: any, range: string): Array<{ label: string; value: number }> {
      var parts = String(range || '').split(':')
      var start = parseRef(parts[0])
      var end = parseRef(parts[1] || parts[0])
      if (!start || !end) return []
      var out: Array<{ label: string; value: number }> = []
      for (var r = Math.min(start.row, end.row); r <= Math.max(start.row, end.row); r += 1) {
        for (var c = Math.min(start.column, end.column); c <= Math.max(start.column, end.column); c += 1) {
          var cell = sheet && Array.isArray(sheet.rows) && sheet.rows[r - 1] ? sheet.rows[r - 1][c - 1] : null
          var num = cell && typeof cell.value === 'number' ? cell.value : Number(cell && cell.value)
          out.push({ label: columnName(c) + r, value: isFinite(num) ? num : 0 })
        }
      }
      return out
    }

    function chartsBox (): any {
      var sheet = sheetOf()
      var charts = sheet && Array.isArray(sheet.charts) ? sheet.charts : []
      if (!charts.length) return null
      return h('div', { class: 'office-charts-box' },
        h('div', { class: 'office-chart-head' }, h('strong', null, t('xls2.charts'))),
        h('div', { class: 'office-chart-grid' }, charts.map(function (chart: any) {
          var first = chart.series && chart.series[0] ? rangeValues(sheet, chart.series[0].range) : []
          var max = Math.max(1, Math.max.apply(null, first.map(function (item) { return Math.abs(item.value) })))
          return h('div', { class: 'office-chart-card' },
            h('div', { class: 'office-chart-card-head' },
              h('strong', null, String(chart.title || chart.type)),
              h('button', { class: 'btn small ghost', disabled: D.busy, onclick: function () {
                act('project/chart/remove', { chartId: chart.id })
              } }, '×')),
            chart.type === 'pie'
              ? h('div', { class: 'office-pie', style: 'background:conic-gradient(' + first.map(function (item, index) {
                var total = Math.max(1, first.reduce(function (sum, row) { return sum + Math.abs(row.value) }, 0))
                return ['#4472c4', '#ed7d31', '#70ad47', '#7030a0', '#ffc000'][index % 5] + ' ' + (index ? (first.slice(0, index).reduce(function (s, row) { return s + Math.abs(row.value) }, 0) / total * 360) : 0) + 'deg ' + (first.slice(0, index + 1).reduce(function (s, row) { return s + Math.abs(row.value) }, 0) / total * 360) + 'deg'
              }).join(',') + ')' })
              : h('div', { class: 'office-chart-bars', style: chart.type === 'bar' ? 'flex-direction:column;align-items:stretch' : '' }, first.map(function (item, index) {
                return h('div', { class: 'office-chart-bar-item', title: item.label + ': ' + item.value },
                  h('span', { class: 'office-chart-bar' + (chart.type === 'bar' ? ' horizontal' : ''), style: (chart.type === 'bar' ? 'width:' : 'height:') + Math.max(4, Math.round(Math.abs(item.value) / max * 100)) + '%;background:' + ['#4472c4', '#ed7d31', '#70ad47', '#7030a0', '#ffc000'][index % 5] }))
              })))
        })))
    }

    function ribbonGroup (label: string, children: any[]): any {
      return h('div', { class: 'xls2-ribbon-group' },
        h('div', { class: 'xls2-ribbon-row' }, children),
        h('div', { class: 'xls2-ribbon-label' }, label))
    }

    /** 顶层标签页：与 Office 一致的固定页签，当前版本只有「开始」有内容。 */
    var EXCEL_TABS = ['home', 'insert', 'formula', 'data', 'ai']

    function ribbonTabs (): any {
      return h('div', { class: 'xls2-ribbon-tabs', role: 'tablist' }, EXCEL_TABS.map(function (id: string) {
        return h('button', {
          class: 'xls2-ribbon-tab' + (D.ribbonTab === id ? ' active' : ''),
          role: 'tab', 'aria-selected': D.ribbonTab === id ? 'true' : 'false',
          onclick: function () { D.ribbonTab = id; render() },
        }, t('xls2.tab' + id.charAt(0).toUpperCase() + id.slice(1)))
      }))
    }

    /**
     * 点击功能区「AI」：把当前工作簿交给宿主的三栏 AI Agent 并预填提示词。
     * 独立打开面板（没有宿主）时返回 false，调用方退回页内 AI 助手侧栏。
     */
    function askHostAi (): boolean {
      if (!D.book) { toast(t('xls2.noBook'), 'error'); return true }
      var prompt = t('xls2.aiAgentPrompt', { title: D.book.title || '', id: D.book.id })
      if (kit.askAiAgent && kit.askAiAgent({ kind: 'daily-excel', title: t('daily.excelTitle'), prompt: prompt, what: 'excel', id: D.book.id })) return true
      return false
    }

    /**
     * 把当前选区与修改要求交给宿主 AI 做编辑。
     * @param instruction - 用户的修改要求。
     * @param selection - 当前选区（可为空）。
     * @returns 是否成功交给宿主（没有宿主时返回 false，调用方退回页内 AI 助手）。
     */
    function askHostAiEdit (instruction: string, selection: string): boolean {
      if (!D.book) return false
      if (!kit.askAiAgentEdit) return false
      return kit.askAiAgentEdit({ kind: 'daily-excel', title: t('daily.excelTitle'), what: 'excel', id: D.book.id, instruction: instruction, selection: selection })
    }

    /** 当前选区文本（如 A1 或 A1:B2）。 */
    function currentSelectionText (): string {
      try {
        var range = selectionRange()
        return range ? rangeText(range) : ''
      } catch (error) {
        return ''
      }
    }

    /** 打开「AI 编辑」弹窗：收集修改要求后交给宿主 AI；没有宿主时退回页内 AI 助手。 */
    function openAiEditDialog (): void {
      if (!D.book) { toast(t('xls2.noBook'), 'error'); return }
      var selection = currentSelectionText()
      var children: any[] = []
      if (selection) {
        children.push(h('p', { class: 'muted' }, t('xls2.aiEditHint')))
        children.push(h('pre', { class: 'art-ocr-text' }, selection))
      }
      var closeDialog: () => void = function () {}
      var submit = function (): void {
        var node = document.getElementById('xls2-ai-edit-input') as any
        var value = String(node && node.value !== undefined ? node.value : '').trim()
        if (!value) { toast(t('xls2.aiEditNeedInstruction'), 'error'); return }
        closeDialog()
        if (!askHostAiEdit(value, selection)) { toast(t('xls2.aiEditLocalFallback')); toggleLocalAi() }
      }
      children.push(h('label', { class: 'field-label', 'for': 'xls2-ai-edit-input' }, t('xls2.aiEditInstruction')))
      children.push(h('input', {
        type: 'text',
        class: 'grow-input',
        id: 'xls2-ai-edit-input',
        value: '',
        placeholder: t('xls2.aiEditPlaceholder'),
        onkeydown: function (event: any) {
          if (!event || event.key !== 'Enter') return
          event.preventDefault()
          if (event.isComposing) return
          submit()
        },
      }))
      var modal = showModal(t('xls2.aiEdit'), h('div', { class: 'art-modal-form' }, children), [
        {
          label: t('common.ok'),
          kind: 'primary',
          onClick: function (close: () => void) {
            closeDialog = close
            submit()
          },
        },
      ])
      if (modal && typeof modal.close === 'function') closeDialog = modal.close
      setTimeout(function () {
        var node = document.getElementById('xls2-ai-edit-input')
        if (node && typeof node.focus === 'function') node.focus()
      }, 0)
    }

    /** 切换页内 AI 助手侧栏。 */
    function toggleLocalAi (): void {
      D.aiOpen = !D.aiOpen
      render()
      if (D.aiOpen) loadRevisions()
    }

    function ribbonButton (label: string, title: string, onclick: () => void, opts?: any): any {
      var options = opts || {}
      var children: any[] = []
      if (options.icon) children.push(iconOr(options.icon, options.iconFallback || ''))
      if (label) children.push(label)
      return h('button', {
        class: 'xls2-ribbon-btn' + (options.active ? ' active' : ''),
        title: title,
        'aria-label': title,
        disabled: options.disabled || D.busy,
        onclick: onclick,
      }, children)
    }

    /** 行列结构组：插入 / 删除行与列，各页签共用。 */
    function structureGroup (): any {
      return ribbonGroup(t('xls2.structure'), [
        ribbonButton(t('xls2.insertRow'), t('xls2.insertRow'), function () { insertRow() }, { icon: 'insertRow', iconFallback: '' }),
        ribbonButton(t('xls2.removeRow'), t('xls2.removeRow'), function () { removeRow() }, { icon: 'removeRow', iconFallback: '' }),
        ribbonButton(t('xls2.insertColumn'), t('xls2.insertColumn'), function () { insertColumn() }, { icon: 'plus', iconFallback: '' }),
        ribbonButton(t('xls2.removeColumn'), t('xls2.removeColumn'), function () { removeColumn() }, { icon: 'trash', iconFallback: '' }),
      ])
    }

    /** 样式组：加粗 / 斜体 / 下划线 / 对齐 / 填充 / 数字格式。 */
    function styleGroup (): any {
      return ribbonGroup(t('xls2.styleGroup'), [
        ribbonButton('B', t('wrd.bold'), function () { styleSelection({ bold: true }) }, { active: selectionStyle('bold') }),
        ribbonButton('I', t('wrd.italic'), function () { styleSelection({ italic: true }) }, { active: selectionStyle('italic') }),
        ribbonButton('U', t('wrd.underline'), function () { styleSelection({ underline: true }) }, { active: selectionStyle('underline') }),
        ribbonButton('', t('wrd.alignLeft'), function () { styleSelection({ align: 'left' }) }, { active: selectionStyle('align'), icon: 'alignLeft', iconFallback: '⯇' }),
        ribbonButton('', t('wrd.alignCenter'), function () { styleSelection({ align: 'center' }) }, { icon: 'alignCenter', iconFallback: '≡' }),
        ribbonButton('', t('wrd.alignRight'), function () { styleSelection({ align: 'right' }) }, { icon: 'alignRight', iconFallback: '⯈' }),
        h('input', {
          type: 'color', title: t('xls2.fillColor'), 'aria-label': t('xls2.fillColor'), value: '#fff2cc',
          onchange: function (event: any) { styleSelection({ fill: String(event.target.value) }) },
        }),
        h('select', {
          class: 'xls2-ribbon-select', title: t('xls2.numberFormat'),
          onchange: function (event: any) { styleSelection({ numberFormat: String(event.target.value) || undefined }) },
        }, [['', t('xls2.formatGeneral')], ['0.00', '0.00'], ['#,##0', '#,##0'], ['0%', '0%'], ['#,##0.00', '#,##0.00'], ['m/d/yyyy', 'm/d/yyyy']].map(function (item: string[]) {
          return h('option', { value: item[0] }, item[1])
        })),
      ])
    }

    function exportGroup (): any {
      return ribbonGroup(t('xls2.export'), [
        ribbonButton(t('xls2.exportXlsx'), t('xls2.exportXlsx'), function () { download('xlsx') }, { icon: 'download', iconFallback: '' }),
        ribbonButton(t('xls2.exportCsv'), t('xls2.exportCsv'), function () { download('csv') }, { icon: 'download', iconFallback: '' }),
        ribbonButton(t('xls2.exportPatch'), t('xls2.exportPatch'), function () { download('xlsx', true) }, { icon: 'download', iconFallback: '' }),
        ribbonButton(t('xls2.syncAsset'), t('xls2.syncAsset'), syncAsset, { icon: 'cloud', iconFallback: '' }),
        ribbonButton(t('xls2.nativeOpen'), t('xls2.nativeOpen'), openNative, { icon: 'upload', iconFallback: '' }),
      ])
    }

    function ribbon (): any {
      var groups: any[] = [
        // 撤销 / 重做按桌面习惯常驻在最左。
        ribbonGroup(t('xls2.history'), [
          ribbonButton('', t('xls2.undo'), function () { act('project/undo') }, { icon: 'undo', iconFallback: '↶' }),
          ribbonButton('', t('xls2.redo'), function () { act('project/redo') }, { icon: 'redo', iconFallback: '↷' }),
        ]),
      ]
      if (D.ribbonTab === 'home') {
        groups.push(structureGroup())
        groups.push(ribbonGroup(t('xls2.merge'), [
          ribbonButton(t('xls2.merge'), t('xls2.merge'), function () { mergeCells(true) }, { icon: 'merge', iconFallback: '' }),
          ribbonButton(t('xls2.unmerge'), t('xls2.unmerge'), function () { mergeCells(false) }, { icon: 'unmerge', iconFallback: '' }),
        ]))
        groups.push(styleGroup())
        groups.push(ribbonGroup(t('xls2.cellGroup'), [
          ribbonButton(t('xls2.autofit'), t('xls2.autofitTitle'), function () { autoFitColumns() }, { disabled: !!D.pasteState, icon: 'autofit', iconFallback: '' }),
          ribbonButton(t('xls2.formatCells'), t('xls2.formatCellsTitle'), openFormatCellsDialog),
          ribbonButton(t('xls2.findReplace'), t('xls2.findReplace'), openFindReplaceDialog, { icon: 'search', iconFallback: '' }),
          ribbonButton(t('xls2.checkBook'), t('xls2.checkBook'), function () { runExcelCheck() }, { icon: 'calculate', iconFallback: '' }),
        ]))
        groups.push(ribbonGroup(t('xls2.dataGroup'), [
          ribbonButton(t('xls2.validation'), t('xls2.validation'), openValidationDialog),
          ribbonButton(t('xls2.filter'), t('xls2.filter'), openFilterDialog),
          ribbonButton(t('xls2.chart'), t('xls2.chart'), openChartDialog),
          ribbonButton(t('xls2.pivot'), t('xls2.pivot'), openPivotDialog),
          ribbonButton(t('xls2.comment'), t('xls2.comment'), openCommentDialog),
        ]))
        groups.push(exportGroup())
      } else if (D.ribbonTab === 'insert') {
        groups.push(structureGroup())
        groups.push(ribbonGroup(t('xls2.sheetGroup'), [
          ribbonButton(t('xls2.sheetAdd'), t('xls2.sheetAdd'), function () { addSheet() }, { icon: 'plus', iconFallback: '' }),
          ribbonButton(t('xls2.sheetRename'), t('xls2.sheetRename'), function () { renameSheet() }),
          ribbonButton(t('xls2.sheetDuplicate'), t('xls2.sheetDuplicate'), function () { duplicateSheet() }, { icon: 'duplicate', iconFallback: '' }),
          ribbonButton(t('xls2.sheetRemove'), t('xls2.sheetRemove'), function () { removeSheet() }, { icon: 'trash', iconFallback: '' }),
        ]))
        groups.push(ribbonGroup(t('xls2.viewGroup'), [
          h('button', {
            class: 'xls2-ribbon-btn' + (sheetFrozenRows() ? ' active' : ''),
            title: t('xls2.freezeRowTitle'), 'aria-label': t('xls2.freezeRow'), disabled: D.busy || !D.book,
            onclick: function () { toggleFreeze('row') },
          }, t('xls2.freezeRow')),
          h('button', {
            class: 'xls2-ribbon-btn' + (sheetFrozenColumns() ? ' active' : ''),
            title: t('xls2.freezeColTitle'), 'aria-label': t('xls2.freezeCol'), disabled: D.busy || !D.book,
            onclick: function () { toggleFreeze('column') },
          }, t('xls2.freezeCol')),
          h('button', {
            class: 'xls2-ribbon-btn', title: t('xls2.unfreezeTitle'), 'aria-label': t('xls2.unfreeze'),
            disabled: D.busy || !D.book || (!sheetFrozenRows() && !sheetFrozenColumns()),
            onclick: function () { act('project/freeze', { rows: 0, columns: 0 }) },
          }, t('xls2.unfreeze')),
        ]))
      } else if (D.ribbonTab === 'formula') {
        groups.push(ribbonGroup(t('xls2.formulaGroup'), [
          ribbonButton(t('xls2.explain'), t('xls2.explainTitle'), explainSelected, { icon: 'calculate', iconFallback: '' }),
          ribbonButton(t('daily.excelRecalc'), t('daily.excelRecalc'), function () { recalculate() }, { icon: 'refresh', iconFallback: '' }),
        ]))
      } else if (D.ribbonTab === 'data') {
        groups.push(ribbonGroup(t('xls2.dataGroup'), [
          ribbonButton(t('xls2.sortAsc'), t('xls2.sortAscTitle'), function () { sortSelection('asc') }, { disabled: !!D.sortState, icon: 'sortAsc', iconFallback: '' }),
          ribbonButton(t('xls2.sortDesc'), t('xls2.sortDescTitle'), function () { sortSelection('desc') }, { disabled: !!D.sortState, icon: 'sortDesc', iconFallback: '' }),
          ribbonButton(t('xls2.conditionalFormat'), t('xls2.conditionalFormatTitle'), openConditionalFormatDialog, { icon: 'table', iconFallback: '' }),
          ribbonButton(t('xls2.clearConditional'), t('xls2.clearConditionalTitle'), function () {
            act('project/conditional-format/clear', { range: rangeText(selectionRange()) }, function () { toast(t('xls2.cfCleared'), 'ok') })
          }),
          ribbonButton(t('xls2.validation'), t('xls2.validation'), openValidationDialog),
          ribbonButton(t('xls2.filter'), t('xls2.filter'), openFilterDialog),
          ribbonButton(t('xls2.chart'), t('xls2.chart'), openChartDialog),
          ribbonButton(t('xls2.pivot'), t('xls2.pivot'), openPivotDialog),
          ribbonButton(t('xls2.comment'), t('xls2.comment'), openCommentDialog),
          ribbonButton(t('daily.excelRecalc'), t('daily.excelRecalc'), function () { recalculate() }, { icon: 'refresh', iconFallback: '' }),
        ]))
      }
      groups.push(ribbonGroup(t('xls2.ai'), [
        ribbonButton(t('xls2.aiButton'), t('xls2.aiAgentHint'), function () {
          if (!askHostAi()) toggleLocalAi()
        }, { icon: 'spark', iconFallback: '' }),
        ribbonButton(t('xls2.aiEdit'), t('xls2.aiEditHint'), openAiEditDialog, { disabled: !D.book, icon: 'spark', iconFallback: '✦' }),
        ribbonButton(t('xls2.ai'), t('xls2.ai'), toggleLocalAi, { active: D.aiOpen, icon: 'spark', iconFallback: '' }),
        ribbonButton(t('xls2.checkBook'), t('xls2.checkBook'), function () { runExcelCheck() }, { icon: 'calculate', iconFallback: '' }),
      ]))
      return h('div', { class: 'xls2-ribbon-box' }, ribbonTabs(), h('div', { class: 'xls2-ribbon' }, groups))
    }

    /**
     * 排序当前选区：按首列排序整行，客户端算好后逐格写回。
     * 后端没有排序动作，也不能一次写整片区域（range 只写同一个值），
     * 所以只写真正变化的单元格，并在状态栏报告进度；含公式的选区拒绝排序（相对引用不会跟着调整）。
     */
    /**
     * 自动列宽：按每列可见单元格里最长的文本估算宽度，一次性写回。
     * 列宽单位是字符数（后端按 8 起算），全角字符按两格计。
     */
    function autoFitColumns (): void {
      var sheet = sheetOf()
      if (!D.book || !sheet) return
      var rows = Array.isArray(sheet.rows) ? sheet.rows : []
      var rowCount = Math.min(MAX_ROWS, Math.max(1, rows.length))
      var width = 0
      rows.forEach(function (line: any[]) { if (Array.isArray(line)) width = Math.max(width, line.length) })
      var columns = Math.min(MAX_COLUMNS, Math.max(1, width))
      var widths: number[] = []
      for (var c = 1; c <= columns; c += 1) {
        var longest = columnName(c).length + 1
        for (var r = 1; r <= rowCount; r += 1) {
          var text = cellText(cellAt(r, c))
          if (!text) continue
          var size = 0
          for (var i = 0; i < text.length; i += 1) size += text.charCodeAt(i) > 0xff ? 2 : 1
          if (size > longest) longest = size
        }
        // 留一点内边距；后端会把宽度夹在 4..80。
        widths.push(Math.max(4, Math.min(80, Math.round((longest + 2) * 10) / 10)))
      }
      if (!widths.length) return
      D.columnWidths = widths.slice()
      act('project/widths', { widths: widths }, function () { toast(t('xls2.widthSaved'), 'ok') })
    }

    async function sortSelection (direction: 'asc' | 'desc'): Promise<void> {
      if (!D.book || D.sortState) return
      var range = selectionRange()
      if (range.endRow - range.startRow < 1) { toast(t('xls2.sortNeedsRange'), 'error'); return }
      var rows: any[] = []
      for (var r = range.startRow; r <= range.endRow; r += 1) {
        var line: any = { index: r, raw: [] as string[], key: '' }
        for (var c = range.startColumn; c <= range.endColumn; c += 1) {
          var cell = cellAt(r, c)
          if (cell && cell.formula) { toast(t('xls2.sortFormula'), 'error'); return }
          line.raw.push(cellRaw(cell))
        }
        line.key = line.raw[0]
        rows.push(line)
      }
      var sign = direction === 'asc' ? 1 : -1
      rows.sort(function (a: any, b: any): number {
        var aNum = a.key === '' ? NaN : Number(a.key)
        var bNum = b.key === '' ? NaN : Number(b.key)
        if (!isNaN(aNum) && !isNaN(bNum)) return (aNum - bNum) * sign
        var aText = String(a.key)
        var bText = String(b.key)
        // 空单元格无论升降序都排在最后，和桌面表格一致。
        if (!aText !== !bText) return !aText ? 1 : -1
        return aText.localeCompare(bText) * sign
      })
      var queue: any[] = []
      rows.forEach(function (line: any, offset: number) {
        line.raw.forEach(function (value: string, columnOffset: number) {
          var targetRow = range.startRow + offset
          var targetColumn = range.startColumn + columnOffset
          var current = cellRaw(cellAt(targetRow, targetColumn))
          if (current !== value) queue.push({ cell: columnName(targetColumn) + targetRow, value: value })
        })
      })
      if (!queue.length) { toast(t('xls2.sortNoChange'), 'ok'); return }
      if (!(await confirmDialog(t('xls2.sortConfirm', { range: rangeText(range), count: queue.length }), { confirmLabel: t('common.actionSort') }))) return
      writeSorted(queue, 0)
    }

    /** 逐格写回排序结果；每步都用最新工作簿，失败即停并保留已完成的部分。 */
    function writeSorted (queue: any[], index: number): void {
      if (!D.book) { D.sortState = ''; return }
      if (index >= queue.length) {
        D.sortState = ''
        toast(t('xls2.sortDone', { count: queue.length }), 'ok')
        render()
        return
      }
      var item = queue[index]
      D.sortState = (index + 1) + '/' + queue.length
      render()
      api('project/cell', { id: D.book.id, sheet: activeSheetName(), cell: item.cell, value: item.value }).then(function (book) {
        if (book && Array.isArray(book.sheets)) D.book = book
        writeSorted(queue, index + 1)
      }).catch(function (error) {
        D.sortState = ''
        D.error = errorText(error)
        toast(errorText(error), 'error')
        render()
      })
    }

    /** 让宿主 LibreOffice 引擎重算公式并回填缓存值。 */
    function recalculate (): void {
      if (!D.book) return
      act('project/recalculate', {}, function (book: any) {
        if (book && Array.isArray(book.sheets)) D.book = book
        toast(t('daily.excelRecalcDone'), 'ok')
      })
    }

    function insertRow (): void {
      var ref = parseRef(D.cell) || { row: 1, column: 1 }
      act('project/row/insert', { at: ref.row, count: 1 })
    }

    async function removeRow (): Promise<void> {
      var range = selectionRange()
      var count = range.endRow - range.startRow + 1
      if (!(await confirmDialog(t('xls2.removeRowConfirm', { count: count }), { confirmLabel: t('common.delete') }))) return
      act('project/row/remove', { at: range.startRow, count: count })
    }

    function insertColumn (): void {
      var ref = parseRef(D.cell) || { row: 1, column: 1 }
      act('project/column/insert', { at: ref.column, count: 1 })
    }

    async function removeColumn (): Promise<void> {
      var range = selectionRange()
      var count = range.endColumn - range.startColumn + 1
      if (!(await confirmDialog(t('xls2.removeColumnConfirm', { count: count }), { confirmLabel: t('common.delete') }))) return
      act('project/column/remove', { at: range.startColumn, count: count })
    }

    function mergeCells (merge: boolean): void {
      var range = selectionRange()
      if (range.startRow === range.endRow && range.startColumn === range.endColumn) {
        toast(t('xls2.mergeNeedsRange'), 'error')
        return
      }
      act(merge ? 'project/merge' : 'project/unmerge', { range: rangeText(range) })
    }

    /** 当前选区是否整体带某个样式（用于按钮按下状态）。 */
    function selectionStyle(key: string): boolean {
      var range = selectionRange()
      for (var r = range.startRow; r <= range.endRow; r += 1) {
        for (var c = range.startColumn; c <= range.endColumn; c += 1) {
          var cell = cellAt(r, c)
          if (!cell || !cell.style || cell.style[key] !== true) return false
        }
      }
      return true
    }

    /** 给当前选区设置样式：传 true 的布尔项切换，其余字段直接写入。 */
    function styleSelection(patch: any): void {
      if (!D.book) return
      var range = selectionRange()
      var next: any = {}
      Object.keys(patch).forEach(function (key) {
        if (patch[key] === undefined) return
        if (patch[key] === true) next[key] = !selectionStyle(key)
        else next[key] = patch[key]
      })
      act('project/style', { range: rangeText(range), style: next }, function (book) {
        if (book && Array.isArray(book.sheets)) D.book = book
      })
    }

    /** 从响应头里取下载文件名：优先 RFC 5987 的 UTF-8 文件名，其次普通 filename。 */
    function downloadName (header: string, fallback: string): string {
      var utf = /filename\*=UTF-8''([^;]+)/i.exec(header || '')
      if (utf) {
        try { return decodeURIComponent(utf[1]) } catch (error) { void error }
      }
      var plain = /filename="?([^";]+)"?/i.exec(header || '')
      return plain ? plain[1] : fallback
    }

    /** 触发浏览器保存 Blob 到本地（在 iframe / Electron 里也能触发下载）。 */
    function saveBlob (blob: Blob, filename: string): void {
      var href = URL.createObjectURL(blob)
      var link = document.createElement('a')
      link.href = href
      link.download = filename
      link.style.display = 'none'
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(function () { URL.revokeObjectURL(href) }, 1000)
    }

    function download (format: string, patch?: boolean): void {
      if (!D.book) return
      var url = '/api/intelligent-work/daily/download?what=excel&id=' + D.book.id + '&format=' + format + (patch ? '&patch=1' : '')
      if (format === 'csv' && D.sheet) url += '&sheet=' + encodeURIComponent(D.sheet)
      var ext = format === 'csv' ? '.csv' : '.xlsx'
      var fallback = (D.book.title || '工作簿') + (format === 'csv' && D.sheet ? '-' + D.sheet : '') + ext
      fetch(url).then(function (response) {
        if (!response.ok) throw new Error(t('common.error') + ' HTTP ' + response.status)
        var name = downloadName(response.headers.get('content-disposition') || '', fallback)
        return response.blob().then(function (blob) { saveBlob(blob, name) })
      }).catch(function (error) {
        toast(errorText(error), 'error')
        reportError(error)
      })
    }

    /* --------------------------------------------------- 网格与选择 */

    function cellAt (row: number, column: number): any {
      var sheet = sheetOf()
      var rows = sheet && Array.isArray(sheet.rows) ? sheet.rows : []
      var line = rows[row - 1]
      return line && line[column - 1] ? line[column - 1] : null
    }

    /** 单元格显示文本：公式优先显示缓存值，没有缓存值时显示公式。 */
    function cellText (cell: any): string {
      if (!cell) return ''
      if (cell.value !== null && cell.value !== undefined && cell.value !== '') return String(cell.value)
      if (cell.formula) return '=' + cell.formula
      return ''
    }

    /** 编写时的原始文本：公式写回 `=...`，其余是值。 */
    function cellRaw (cell: any): string {
      if (!cell) return ''
      if (cell.formula) return '=' + cell.formula
      return cell.value === null || cell.value === undefined ? '' : String(cell.value)
    }

    /** 状态栏数字：去掉浮点误差，最多保留 10 位小数。 */
    function roundNumber (value: number): number {
      if (!isFinite(value)) return value
      return Math.round(value * 1e10) / 1e10
    }

    function isSelected (row: number, column: number): boolean {
      var range = selectionRange()
      return row >= range.startRow && row <= range.endRow && column >= range.startColumn && column <= range.endColumn
    }

    function grid (): any {
      var sheet = sheetOf()
      if (!sheet) return h('div', { class: 'panel empty' }, t('xls2.noSheet'))
      var rows = Array.isArray(sheet.rows) ? sheet.rows : []
      var width = 0
      rows.forEach(function (line: any[]) { if (Array.isArray(line)) width = Math.max(width, line.length) })
      var columns = Math.min(MAX_COLUMNS, Math.max(1, width))
      var rowCount = Math.min(MAX_ROWS, Math.max(1, rows.length))
      var widths = Array.isArray(D.columnWidths) && D.columnWidths.length
        ? D.columnWidths
        : Array.isArray(sheet.columnWidths) ? sheet.columnWidths : []
      var merges = Array.isArray(sheet.merges) ? sheet.merges : []
      var head = [h('th', { class: 'xls2-corner' })]
      for (var c = 1; c <= columns; c += 1) {
        head.push(h('th', {
          class: 'xls2-col-head',
          style: widths[c - 1] ? 'min-width:' + Math.round(Number(widths[c - 1]) * 8) + 'px' : undefined,
          onmousedown: (function (column: number) { return function (event: any) { startColumnResize(event, column) } })(c),
        }, columnName(c)))
      }
      var covered = mergeCovered(merges)
      var duplicates = duplicateCounts(rows)
      var range = selectionRange()
      var handleRef = columnName(range.endColumn) + range.endRow
      var frozenRows = sheetFrozenRows()
      var frozenColumns = sheetFrozenColumns()
      var body: any[] = []
      function bodyCell (
        ref: string,
        cell: any,
        span: { rows: number; columns: number } | null,
        classes: string[],
        style: string,
        editing: boolean,
      ): any {
        if (editing) {
          return h('td', { class: classes.join(' '), 'data-ref': ref },
            h('input', {
              class: 'xls2-cell-input', value: D.editValue, 'aria-label': ref,
              oninput: function (event: any) { D.editValue = event.target.value },
              onkeydown: function (event: any) { onEditKey(event, ref) },
              onblur: function () { if (D.editing === ref) commitEdit('none') },
            }))
        }
        var attrs: any = {
          class: classes.concat(cell && cell.comment ? ['xls2-has-comment'] : []).join(' '), 'data-ref': ref, style: style,
          title: (cell && cell.comment ? String(cell.comment.text || '') : '') || (cell && cell.formula ? '=' + cell.formula : ''),
          onclick: function (event: any) {
            if (event && event.shiftKey) { D.clickedCell = ''; pickCell(ref, event); return }
            // 点一下选中，再点同一格进入编辑（不依赖浏览器双击计数，避免重绘丢目标）。
            if (D.clickedCell === ref) { D.clickedCell = ''; startEdit(ref, cellRaw(cell)); return }
            D.clickedCell = ref
            pickCell(ref, event)
          },
          ondblclick: function () { D.clickedCell = ''; startEdit(ref, cellRaw(cell)) },
        }
        if (span) { attrs.rowspan = span.rows; attrs.colspan = span.columns }
        if (ref === handleRef) {
          return h('td', attrs, [
            cellText(cell),
            h('span', {
              class: 'xls2-fill-handle', title: t('xls2.fillHandle'), 'aria-label': t('xls2.fillHandle'),
              onmousedown: function (event: any) { startFillHandle(event) },
              onclick: function (event: any) { event.stopPropagation(); event.preventDefault() },
            }),
          ])
        }
        return h('td', attrs, cellText(cell))
      }
      var hiddenRows = Array.isArray(sheet.hiddenRows) ? sheet.hiddenRows : []
      for (var r = 1; r <= rowCount; r += 1) {
        if (hiddenRows.indexOf(r) >= 0) {
          body.push(h('tr', { class: 'xls2-hidden-row', style: 'display:none' }, h('td', { colspan: columns + 1 })))
          continue
        }
        var cells: any[] = [h('th', { class: 'xls2-row-head' }, String(r))]
        for (var col = 1; col <= columns; col += 1) {
          var ref = columnName(col) + r
          if (covered[ref]) continue
          var span = mergeSpan(merges, r, col)
          var cell = cellAt(r, col)
          var selected = ref === D.cell
          var inRange = !selected && isSelected(r, col)
          var editing = D.editing === ref
          var classes = ['xls2-cell']
          if (cell && cell.formula) classes.push('formula')
          if (cell && cell.style) classes.push('styled')
          if (selected) classes.push('selected')
          else if (inRange) classes.push('in-range')
          if (editing) classes.push('editing')
          var style = cell && cell.style ? cellStyle(cell.style) : ''
          var conditional = conditionalStyleFor(sheet, r, col, cell, duplicates)
          if (conditional) {
            var conditionalCss = cellStyle(conditional)
            if (conditionalCss) style += (style ? ';' : '') + conditionalCss
          }
          if (frozenRows && r <= frozenRows) {
            classes.push('xls2-frozen-row')
            style += (style ? ';' : '') + 'position:sticky;top:' + (22 + (r - 1) * 25) + 'px;z-index:2;background:' + (cell && cell.style && cell.style.fill ? cell.style.fill : 'var(--in-panel)')
          }
          if (frozenColumns && col <= frozenColumns) {
            classes.push('xls2-frozen-col')
            var frozenLeft = 34
            for (var fc = 1; fc < col; fc += 1) frozenLeft += Math.round((Number(widths[fc - 1]) || 8.43) * 8)
            style += (style ? ';' : '') + 'position:sticky;left:' + frozenLeft + 'px;z-index:' + (frozenRows && r <= frozenRows ? '3' : '1') + ';background:' + (cell && cell.style && cell.style.fill ? cell.style.fill : 'var(--in-panel)')
          }
          cells.push(bodyCell(ref, cell, span, classes, style, editing))
        }
        body.push(h('tr', null, cells))
      }
      return h('div', { class: 'xls2-grid-wrap', id: 'xls2-grid', tabindex: 0, onkeydown: onGridKey, onpaste: onGridPaste,
        style: 'font-size:' + Math.round(12 * (D.zoom || 1)) + 'px',
      },
      sheet && sheet.filter ? h('div', { class: 'xls2-filter-chip' }, t('xls2.filterActive') + (hiddenRows.length ? ' · ' + hiddenRows.length : '')) : null,
      h('table', { class: 'xls2-grid' },
        h('thead', null, h('tr', null, head)),
        h('tbody', null, body)))
    }

    /** 合并区域：解析 A1:B2 记法成 1-based 行列。 */
    function mergeRect (merge: string): any {
      var parts = String(merge || '').split(':')
      var start = parseRef(parts[0])
      var end = parseRef(parts[1] || parts[0])
      if (!start || !end) return null
      return {
        startRow: Math.min(start.row, end.row), endRow: Math.max(start.row, end.row),
        startColumn: Math.min(start.column, end.column), endColumn: Math.max(start.column, end.column),
      }
    }

    /** 每个合并区域左上角单元格的跨度；非左上角返回 null。 */
    function mergeSpan (merges: string[], row: number, column: number): { rows: number; columns: number } | null {
      for (var i = 0; i < merges.length; i += 1) {
        var rect = mergeRect(merges[i])
        if (!rect || rect.startRow !== row || rect.startColumn !== column) continue
        return { rows: rect.endRow - rect.startRow + 1, columns: rect.endColumn - rect.startColumn + 1 }
      }
      return null
    }

    /** 被合并覆盖（非左上角）的单元格地址集合，渲染时跳过。 */
    function mergeCovered (merges: string[]): Record<string, boolean> {
      var out: Record<string, boolean> = {}
      merges.forEach(function (merge: string) {
        var rect = mergeRect(merge)
        if (!rect) return
        for (var r = rect.startRow; r <= rect.endRow; r += 1) {
          for (var c = rect.startColumn; c <= rect.endColumn; c += 1) {
            if (r === rect.startRow && c === rect.startColumn) continue
            out[columnName(c) + r] = true
          }
        }
      })
      return out
    }

    /**
     * 表头拖动改列宽：按下记录起点，移动时实时改列宽，松手写回工作簿。
     */
    function startColumnResize (event: any, column: number): void {
      event.preventDefault()
      var startX = Number(event.clientX) || 0
      var widths = Array.isArray(D.columnWidths) ? D.columnWidths.slice() : []
      var startWidth = Number(widths[column - 1]) || 10
      var header: any = event.currentTarget
      var move = function (moveEvent: any): void {
        var delta = ((Number(moveEvent.clientX) || 0) - startX) / 8
        var next = Math.max(4, Math.min(80, Math.round((startWidth + delta) * 10) / 10))
        widths[column - 1] = next
        D.columnWidths = widths.slice()
        if (header) header.style.minWidth = Math.round(next * 8) + 'px'
      }
      var up = function (): void {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        // 松手后写回工作簿：列宽是工作表属性，保存后重新打开仍然有效。
        act('project/widths', { widths: widths.slice() })
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    }

    function cellStyle (style: any): string {
      var parts: string[] = []
      if (style.bold) parts.push('font-weight:600')
      if (style.italic) parts.push('font-style:italic')
      if (style.underline) parts.push('text-decoration:underline')
      if (style.color) parts.push('color:' + style.color)
      if (style.fill) parts.push('background:' + style.fill)
      if (style.align) parts.push('text-align:' + style.align)
      return parts.join(';')
    }

    /** 重复值统计：同一张工作表内值出现次数（忽略空单元格）。 */
    function duplicateCounts (rows: any[]): Record<string, number> {
      var counts: Record<string, number> = {}
      rows.forEach(function (row: any) {
        if (!Array.isArray(row)) return
        row.forEach(function (cell: any) {
          if (!cell || cell.value === null || cell.value === undefined || cell.value === '') return
          var key = typeof cell.value + ':' + String(cell.value)
          counts[key] = (counts[key] || 0) + 1
        })
      })
      return counts
    }

    /** 计算某单元格命中的条件格式样式；多条规则按顺序合并，后面的覆盖前面的。 */
    function conditionalStyleFor (sheet: any, row: number, col: number, cell: any, duplicates: Record<string, number>): any {
      var rules = sheet && Array.isArray(sheet.conditionalFormats) ? sheet.conditionalFormats : []
      if (!rules.length) return null
      var merged: any = null
      var value = cell ? cell.value : null
      var text = value === null || value === undefined ? '' : String(value)
      var numeric = value === null || value === undefined || value === '' || typeof value === 'boolean' ? NaN : Number(value)
      rules.forEach(function (rule: any) {
        if (!rule) return
        var rect = mergeRect(rule.range)
        if (!rect || row < rect.startRow || row > rect.endRow || col < rect.startColumn || col > rect.endColumn) return
        var matched = false
        if (rule.condition === 'textContains') matched = Boolean(rule.text) && text.toLowerCase().indexOf(String(rule.text).toLowerCase()) >= 0
        else if (rule.condition === 'cellGreater') matched = isFinite(numeric) && isFinite(Number(rule.value)) && numeric > Number(rule.value)
        else if (rule.condition === 'cellLess') matched = isFinite(numeric) && isFinite(Number(rule.value)) && numeric < Number(rule.value)
        else if (rule.condition === 'cellEqual') matched = isFinite(numeric) && isFinite(Number(rule.value)) && numeric === Number(rule.value)
        else if (rule.condition === 'between') matched = isFinite(numeric) && numeric >= Number(rule.min) && numeric <= Number(rule.max)
        else if (rule.condition === 'duplicate') {
          if (value !== null && value !== undefined && value !== '') {
            var key = typeof value + ':' + String(value)
            matched = (duplicates[key] || 0) > 1
          }
        }
        if (matched && rule.style) merged = Object.assign({}, merged || {}, rule.style)
      })
      return merged
    }

    /** 条件格式设置弹窗：文本包含 / 数值比较 / 区间 / 重复值 + 高亮样式。 */
    function openConditionalFormatDialog (): void {
      if (!D.book) return
      var rangeLabel = rangeText(selectionRange())
      var conditions = [
        ['textContains', t('xls2.cfTextContains')],
        ['cellGreater', t('xls2.cfCellGreater')],
        ['cellLess', t('xls2.cfCellLess')],
        ['cellEqual', t('xls2.cfCellEqual')],
        ['between', t('xls2.cfBetween')],
        ['duplicate', t('xls2.cfDuplicate')],
      ]
      var condition = h('select', { 'aria-label': t('xls2.cfCondition') }, conditions.map(function (item: string[]) {
        return h('option', { value: item[0], selected: item[0] === 'textContains' }, item[1])
      }))
      var textInput = h('input', { type: 'text', class: 'xls2-modal-input', placeholder: t('xls2.cfTextPlaceholder'), 'aria-label': t('xls2.cfText') })
      var valueInput = h('input', { type: 'number', step: 'any', class: 'xls2-modal-input', 'aria-label': t('xls2.cfValue') })
      var minInput = h('input', { type: 'number', step: 'any', class: 'xls2-modal-input', 'aria-label': t('xls2.cfMin') })
      var maxInput = h('input', { type: 'number', step: 'any', class: 'xls2-modal-input', 'aria-label': t('xls2.cfMax') })
      var fillInput = h('input', { type: 'color', value: '#fff2cc', 'aria-label': t('xls2.fillColor') })
      var colorInput = h('input', { type: 'color', value: '#9c0006', 'aria-label': t('xls2.textColor') })
      var boldInput = h('input', { type: 'checkbox', 'aria-label': t('wrd.bold') })
      var field = function (label: string, control: any): any {
        return h('label', { class: 'office-field' }, h('span', null, label), control)
      }
      showModal(t('xls2.conditionalFormatTitle', { range: rangeLabel }), h('div', { class: 'xls2-modal office-modal-grid' },
        h('p', { class: 'muted' }, t('xls2.cfHint')),
        field(t('xls2.cfCondition'), condition),
        field(t('xls2.cfText'), textInput),
        field(t('xls2.cfValue'), valueInput),
        field(t('xls2.cfMin'), minInput),
        field(t('xls2.cfMax'), maxInput),
        h('div', { class: 'office-check-row-inline' },
          h('label', null, t('xls2.fillColor'), ' ', fillInput),
          h('label', null, t('xls2.textColor'), ' ', colorInput),
          h('label', null, boldInput, ' ', t('wrd.bold')))), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('common.save'), kind: 'primary', onClick: function (close: () => void) {
          var chosen = String(condition.value || 'textContains')
          var payload: any = {
            sheet: D.sheet, range: rangeLabel, condition: chosen,
            fill: String(fillInput.value || '#fff2cc'), color: String(colorInput.value || '#9c0006'), bold: boldInput.checked,
          }
          if (chosen === 'textContains') {
            var text = String(textInput.value || '').trim()
            if (!text) { toast(t('xls2.cfTextRequired'), 'error'); return }
            payload.text = text
          } else if (chosen === 'between') {
            if (minInput.value === '' || maxInput.value === '' || !isFinite(Number(minInput.value)) || !isFinite(Number(maxInput.value))) {
              toast(t('xls2.cfRangeRequired'), 'error'); return
            }
            payload.min = Number(minInput.value)
            payload.max = Number(maxInput.value)
          } else if (chosen !== 'duplicate') {
            if (valueInput.value === '' || !isFinite(Number(valueInput.value))) { toast(t('xls2.cfValueRequired'), 'error'); return }
            payload.value = Number(valueInput.value)
          }
          close()
          act('project/conditional-format', payload, function () { toast(t('xls2.cfSaved'), 'ok') })
        } },
      ])
    }

    /** 点选：普通点击重设锚点；Shift 点击扩展选区。 */
    function pickCell (ref: string, event: any): void {
      if (D.editing) commitPending()
      D.cell = ref
      if (!event || !event.shiftKey) D.anchor = ref
      render()
      focusGrid()
    }

    /** 选中区域右下角的填充柄：按住拖动复制到相邻单元格。 */
    function startFillHandle (event: any): void {
      if (!D.book) return
      event.preventDefault()
      event.stopPropagation()
      var source = selectionRange()
      var current = source
      function sameRange (target: any): boolean {
        return target.startRow === source.startRow && target.endRow === source.endRow &&
          target.startColumn === source.startColumn && target.endColumn === source.endColumn
      }
      function contains (range: any, row: number, col: number): boolean {
        return row >= range.startRow && row <= range.endRow && col >= range.startColumn && col <= range.endColumn
      }
      function paint (target: any): void {
        var node = target && target.closest ? target.closest('.xls2-cell[data-ref]') : null
        if (!node && document.elementFromPoint) {
          var under = document.elementFromPoint(Number(target && target.clientX) || 0, Number(target && target.clientY) || 0)
          node = under && under.closest ? under.closest('.xls2-cell[data-ref]') : null
        }
        if (!node) return
        var pos = parseRef(node.getAttribute('data-ref'))
        if (!pos) return
        current = {
          startRow: Math.min(source.startRow, pos.row),
          endRow: Math.max(source.endRow, pos.row),
          startColumn: Math.min(source.startColumn, pos.column),
          endColumn: Math.max(source.endColumn, pos.column),
        }
        if (contains(source, pos.row, pos.column)) current = source
        Array.prototype.forEach.call(document.querySelectorAll('.xls2-cell'), function (cell: any) {
          var cellPos = parseRef(cell.getAttribute('data-ref'))
          if (!cellPos) return
          var preview = !sameRange(current) &&
            contains(current, cellPos.row, cellPos.column) &&
            !contains(source, cellPos.row, cellPos.column)
          cell.classList.toggle('xls2-fill-preview', preview)
        })
      }
      function clearPreview (): void {
        Array.prototype.forEach.call(document.querySelectorAll('.xls2-fill-preview'), function (cell: any) { cell.classList.remove('xls2-fill-preview') })
      }
      function move (moveEvent: any): void { paint(moveEvent.target) }
      function up (): void {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        clearPreview()
        if (sameRange(current)) return
        D.anchor = columnName(current.startColumn) + current.startRow
        D.cell = columnName(current.endColumn) + current.endRow
        D.clickedCell = ''
        act('project/copy', { source: rangeText(source), target: rangeText(current) })
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    }

    function moveSelection (rowDelta: number, columnDelta: number, extend?: boolean): void {
      var current = parseRef(D.cell) || { row: 1, column: 1 }
      var sheet = sheetOf()
      var rows = sheet && Array.isArray(sheet.rows) ? sheet.rows : []
      var width = 0
      rows.forEach(function (line: any[]) { if (Array.isArray(line)) width = Math.max(width, line.length) })
      var maxRow = Math.min(MAX_ROWS, Math.max(1, rows.length))
      var maxColumn = Math.min(MAX_COLUMNS, Math.max(1, width))
      var row = Math.min(maxRow, Math.max(1, current.row + rowDelta))
      var column = Math.min(maxColumn, Math.max(1, current.column + columnDelta))
      D.cell = columnName(column) + row
      if (!extend) D.anchor = D.cell
      D.clickedCell = ''
      render()
      focusGrid()
    }

    function focusGrid (): void {
      var node = document.getElementById('xls2-grid')
      if (node) node.focus()
    }

    function onGridKey (event: any): void {
      if (event.target && event.target.tagName === 'INPUT') return
      var key = event.key
      // Ctrl+C 复制选区；粘贴走 paste 事件（浏览器不允许从按键里读剪贴板）。
      if ((event.ctrlKey || event.metaKey) && !event.altKey && String(key).toLowerCase() === 'c') {
        event.preventDefault()
        copySelection()
        return
      }
      if (key === 'ArrowUp') { event.preventDefault(); moveSelection(-1, 0, event.shiftKey) }
      else if (key === 'ArrowDown') { event.preventDefault(); moveSelection(1, 0, event.shiftKey) }
      else if (key === 'ArrowLeft') { event.preventDefault(); moveSelection(0, -1, event.shiftKey) }
      else if (key === 'ArrowRight') { event.preventDefault(); moveSelection(0, 1, event.shiftKey) }
      else if (key === 'Enter') { event.preventDefault(); moveSelection(1, 0) }
      else if (key === 'Tab') { event.preventDefault(); moveSelection(0, event.shiftKey ? -1 : 1) }
      else if (key === 'Delete' || key === 'Backspace') { event.preventDefault(); clearSelection() }
      else if (key === 'F2') {
        event.preventDefault()
        var ref = parseRef(D.cell) || { row: 1, column: 1 }
        startEdit(D.cell, cellRaw(cellAt(ref.row, ref.column)))
      }
      else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault()
        startEdit(D.cell, key)
      }
    }

    /** 网格上的粘贴：读到剪贴板文本后按 TSV 块从活动格开始写入。 */
    function onGridPaste (event: any): void {
      if (event.target && event.target.tagName === 'INPUT') return
      var data = event.clipboardData
      if (!data) return
      var text = String(data.getData('text/plain') || data.getData('text') || '')
      event.preventDefault()
      if (D.pasteState || D.sortState) return
      if (!text) return
      if (D.editing) commitPending()
      pasteBlock(text)
    }

    /* --------------------------------------------------- 复制 / 粘贴 */

    /** 选区导出成 TSV：行间 `\n`，列间 `\t`，和桌面表格的剪贴板格式一致。 */
    function selectionTsv (): string {
      var range = selectionRange()
      var lines: string[] = []
      for (var r = range.startRow; r <= range.endRow; r += 1) {
        var line: string[] = []
        for (var c = range.startColumn; c <= range.endColumn; c += 1) {
          // 显示文本：公式优先缓存值，粘贴到别处就是看到的内容。
          line.push(cellText(cellAt(r, c)).replace(/[\t\r\n]+/g, ' '))
        }
        lines.push(line.join('\t'))
      }
      return lines.join('\n')
    }

    function copySelection (): void {
      if (!D.book) return
      var text = selectionTsv()
      var done = function (): void { toast(t('xls2.copied', { range: rangeText(selectionRange()) }), 'ok') }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { copyFallback(text, done) })
      } else {
        copyFallback(text, done)
      }
    }

    /** 剪贴板 API 不可用（非安全上下文）时退回隐藏 textarea + execCommand。 */
    function copyFallback (text: string, done: () => void): void {
      var area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      var ok = false
      try { ok = document.execCommand('copy') } catch (error) { void error }
      document.body.removeChild(area)
      if (ok) done()
      else toast(t('xls2.copyFailed'), 'error')
    }

    /** 区域里是否已有内容（粘贴覆盖前确认用）。 */
    function rangeHasContent (range: any): boolean {
      for (var r = range.startRow; r <= range.endRow; r += 1) {
        for (var c = range.startColumn; c <= range.endColumn; c += 1) {
          if (cellRaw(cellAt(r, c)) !== '') return true
        }
      }
      return false
    }

    /** 解析 TSV：末尾空行忽略，短行用空串补齐到最宽的一行。 */
    function parseTsv (text: string): string[][] {
      var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n')
      while (lines.length && lines[lines.length - 1] === '') lines.pop()
      var rows = lines.map(function (line: string) { return line.split('\t') })
      var width = 0
      rows.forEach(function (line: string[]) { width = Math.max(width, line.length) })
      rows.forEach(function (line: string[]) { while (line.length < width) line.push('') })
      return rows
    }

    /**
     * 从活动格开始粘贴 TSV 块。
     * 后端 project/range 只能把同一个值写满整片区域，所以多值块只能逐格写；
     * 单值块直接整片提交。逐格写的时候用最新工作簿，并在状态栏报告进度。
     */
    async function pasteBlock (text: string): Promise<void> {
      if (!D.book) return
      var block = parseTsv(text)
      if (!block.length) return
      var origin = parseRef(D.cell) || { row: 1, column: 1 }
      var height = block.length
      var width = block[0].length
      var target = {
        startRow: origin.row, endRow: origin.row + height - 1,
        startColumn: origin.column, endColumn: origin.column + width - 1,
      }
      var targetLabel = rangeText(target)
      var flatten = function (rows: string[][]): string[] {
        var out: string[] = []
        rows.forEach(function (line: string[]) { line.forEach(function (value: string) { out.push(value) }) })
        return out
      }
      var values = flatten(block)
      var single = values.every(function (value: string) { return value === values[0] })
      // 粘贴会覆盖已有内容：目标区域里有非空单元格时先确认，和桌面表格一致。
      if (rangeHasContent(target) && !(await confirmDialog(t('xls2.pasteConfirm', { range: targetLabel, count: values.length }), { confirmLabel: t('common.actionPaste') }))) return
      D.anchor = columnName(target.startColumn) + target.startRow
      if (single) {
        act('project/range', { range: targetLabel, value: values[0] })
        return
      }
      var queue: any[] = []
      var index = 0
      for (var row = target.startRow; row <= target.endRow; row += 1) {
        for (var column = target.startColumn; column <= target.endColumn; column += 1) {
          queue.push({ cell: columnName(column) + row, value: values[index] })
          index += 1
        }
      }
      writePasted(queue, 0)
    }

    /** 逐格写回粘贴内容；每步都用最新工作簿，失败即停并保留已完成的部分。 */
    function writePasted (queue: any[], index: number): void {
      if (!D.book) { D.pasteState = ''; return }
      if (index >= queue.length) {
        D.pasteState = ''
        toast(t('xls2.pasteDone', { count: queue.length }), 'ok')
        render()
        return
      }
      var item = queue[index]
      D.pasteState = (index + 1) + '/' + queue.length
      render()
      api('project/cell', { id: D.book.id, sheet: activeSheetName(), cell: item.cell, value: item.value }).then(function (book) {
        if (book && Array.isArray(book.sheets)) D.book = book
        writePasted(queue, index + 1)
      }).catch(function (error) {
        D.pasteState = ''
        D.error = errorText(error)
        toast(errorText(error), 'error')
        render()
      })
    }

    /** 键盘绑定：Ctrl+Z / Ctrl+Y 走服务端撤销，焦点在表单里时让给输入框。 */
    function onKey (event: any): void {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      var key = String(event.key || '').toLowerCase()
      var target = event.target
      var tag = target && target.tagName ? String(target.tagName).toLowerCase() : ''
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return
      if (key === 'z' || key === 'y') {
        event.preventDefault()
        act(key === 'z' && !event.shiftKey ? 'project/undo' : 'project/redo')
      }
    }

    /* -------------------------------------------------------- 行内编辑 */

    function startEdit (ref: string, initial: string): void {
      if (!D.book) return
      D.clickedCell = ''
      D.editing = ref
      D.editValue = String(initial || '')
      render()
      var input: any = document.querySelector('.xls2-cell-input')
      if (input) {
        input.focus()
        var value = String(D.editValue)
        input.value = value
        try { input.setSelectionRange(value.length, value.length) } catch (error) { void error }
      }
    }

    function onEditKey (event: any, ref: string): void {
      if (event.key === 'Enter') { event.preventDefault(); commitEdit('down') }
      else if (event.key === 'Tab') { event.preventDefault(); commitEdit(event.shiftKey ? 'left' : 'right') }
      else if (event.key === 'Escape') { event.preventDefault(); cancelEdit() }
    }

    function cancelEdit (): void {
      D.editing = ''
      D.editValue = ''
      focusGrid()
      render()
    }

    /** 提交当前编辑；direction 决定提交后选中的下一格（down / right / left / none）。 */
    function commitEdit (direction: string): void {
      if (!D.editing || !D.book) return
      var ref = D.editing
      var value = String(D.editValue)
      var current = cellAt((parseRef(ref) || { row: 1, column: 1 }).row, (parseRef(ref) || { row: 1, column: 1 }).column)
      var unchanged = cellRaw(current) === value
      D.editing = ''
      D.editValue = ''
      if (unchanged) {
        if (direction === 'down') moveSelection(1, 0)
        else if (direction === 'right') moveSelection(0, 1)
        else if (direction === 'left') moveSelection(0, -1)
        else render()
        return
      }
      D.cell = ref
      act('project/cell', { cell: ref, value: value }, function () {
        if (direction === 'down') moveSelection(1, 0)
        else if (direction === 'right') moveSelection(0, 1)
        else if (direction === 'left') moveSelection(0, -1)
      })
    }

    /** 渲染 / 导航前把未提交的编辑写回，避免选中变化时丢改动。 */
    function commitPending (): void {
      if (!D.editing) return
      var ref = D.editing
      var value = String(D.editValue)
      var current = cellAt((parseRef(ref) || { row: 1, column: 1 }).row, (parseRef(ref) || { row: 1, column: 1 }).column)
      var unchanged = cellRaw(current) === value
      D.editing = ''
      D.editValue = ''
      if (unchanged || !D.book) return
      api('project/cell', { id: D.book.id, sheet: D.sheet, cell: ref, value: value }).then(function (book) {
        if (book && Array.isArray(book.sheets)) D.book = book
        render()
      }).catch(reportError)
    }

    /** 清空选区内的单元格（UI 只提示，逐个写入太慢时按区域提交）。 */
    async function clearSelection (): Promise<void> {
      var range = selectionRange()
      var rangeLabel = rangeText(range)
      if (range.startRow === range.endRow && range.startColumn === range.endColumn) {
        act('project/cell', { cell: rangeLabel, value: '' })
        return
      }
      if (!(await confirmDialog(t('xls2.clearConfirm', { range: rangeLabel }), { confirmLabel: t('common.delete') }))) return
      act('project/range', { range: rangeLabel, value: '' })
    }

    /* ------------------------------------------------- 公式栏 / 状态栏 */

    function formulaBar (): any {
      var ref = parseRef(D.cell) || { row: 1, column: 1 }
      var cell = cellAt(ref.row, ref.column)
      // 多格选区时名称框显示整片区域（A1:C4），和桌面表格一致。
      var index = h('input', {
        class: 'xls2-name-box', type: 'text', value: rangeText(selectionRange()), 'aria-label': t('xls2.nameBox'),
        onkeydown: function (event: any) {
          if (event.key !== 'Enter') return
          event.preventDefault()
          var next = String(event.target.value || '').trim().toUpperCase()
          var rect = parseRange(next)
          if (!rect) { toast(t('xls2.badRef'), 'error'); return }
          // 输入区域时选中整片：锚点在左上角，活动格在右下角。
          D.anchor = columnName(rect.startColumn) + rect.startRow
          D.cell = columnName(rect.endColumn) + rect.endRow
          render()
          focusGrid()
        },
      })
      var value = h('input', {
        class: 'xls2-formula-input', type: 'text', value: cellRaw(cell), placeholder: t('xls2.formulaHint'),
        'aria-label': t('xls2.formula'),
        onkeydown: function (event: any) {
          if (event.key === 'Enter') { event.preventDefault(); commitFormula(event.target.value) }
          else if (event.key === 'Escape') { event.preventDefault(); render() }
        },
      })
      return h('div', { class: 'xls2-formula-bar' },
        index,
        h('span', { class: 'xls2-fx' }, 'fx'),
        value,
        h('button', { class: 'btn small', disabled: D.busy, title: t('xls2.explainTitle'), onclick: explainSelected }, t('xls2.explain')))
    }

    /** 解释公式 / 反推公式：只读，结果放在 AI 面板的摘要区。 */
    function explainSelected (): void {
      if (!D.book) return
      var range = selectionRange()
      var isSingle = range.startRow === range.endRow && range.startColumn === range.endColumn
      D.busy = true
      render()
      api('project/explain', {
        id: D.book.id,
        sheet: D.sheet,
        ...(isSingle ? { cell: D.cell } : { range: rangeText(range) }),
      }).then(function (result) {
        D.aiOpen = true
        D.aiSummary = [String(result && result.explanation ? result.explanation : '')]
        loadRevisions()
      }).catch(function (error) {
        D.error = errorText(error)
        toast(errorText(error), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function commitFormula (value: string): void {
      var ref = D.cell
      act('project/cell', { cell: ref, value: String(value) })
    }

    function statusBar (): any {
      var range = selectionRange()
      var sum = 0
      var count = 0
      var numbers = 0
      var min = NaN
      var max = NaN
      for (var r = range.startRow; r <= Math.min(range.endRow, MAX_ROWS); r += 1) {
        for (var c = range.startColumn; c <= Math.min(range.endColumn, MAX_COLUMNS); c += 1) {
          var cell = cellAt(r, c)
          if (!cell || cell.value === null || cell.value === undefined || cell.value === '') continue
          count += 1
          var number = Number(cell.value)
          if (!isNaN(number) && typeof cell.value !== 'boolean') {
            sum += number
            numbers += 1
            if (isNaN(min) || number < min) min = number
            if (isNaN(max) || number > max) max = number
          }
        }
      }
      var sheet = sheetOf()
      var rows = sheet && Array.isArray(sheet.rows) ? sheet.rows.length : 0
      // 平均 / 最小 / 最大只在选区里至少有一个数字时出现，避免空选区刷出 NaN。
      var stats = numbers
        ? [
          h('span', { class: 'xls2-status-item' }, t('xls2.average') + ': ' + roundNumber(sum / numbers)),
          h('span', { class: 'xls2-status-item' }, t('xls2.min') + ': ' + roundNumber(min)),
          h('span', { class: 'xls2-status-item' }, t('xls2.max') + ': ' + roundNumber(max)),
        ]
        : []
      return h('div', { class: 'xls2-status' },
        h('span', { class: 'xls2-status-item' }, t('xls2.selection') + ': ' + rangeText(range)),
        h('span', { class: 'xls2-status-item' }, t('xls2.count') + ': ' + count),
        h('span', { class: 'xls2-status-item' }, t('xls2.sum') + ': ' + roundNumber(sum)),
        stats,
        h('span', { class: 'xls2-status-spacer' }),
        sheetFrozenRows() || sheetFrozenColumns()
          ? h('span', { class: 'xls2-status-item xls2-frozen-status' }, t('xls2.frozenStatus', { rows: sheetFrozenRows(), columns: sheetFrozenColumns() }))
          : null,
        h('span', { class: 'xls2-status-item xls2-zoom' },
          h('button', { class: 'btn small ghost', 'aria-label': t('pp2.zoomOut'), onclick: function () { D.zoom = Math.max(0.5, (D.zoom || 1) - 0.1); render() } }, '−'),
          h('span', null, Math.round((D.zoom || 1) * 100) + '%'),
          h('button', { class: 'btn small ghost', 'aria-label': t('pp2.zoomIn'), onclick: function () { D.zoom = Math.min(1.6, (D.zoom || 1) + 0.1); render() } }, '+')),
        D.sortState ? h('span', { class: 'xls2-status-item xls2-busy' }, t('xls2.sortProgress', { done: D.sortState })) : null,
        D.pasteState ? h('span', { class: 'xls2-status-item xls2-busy xls2-paste' }, t('xls2.pasteProgress', { done: D.pasteState })) : null,
        D.busy ? h('span', { class: 'xls2-status-item xls2-busy' }, t('xls2.busy')) : null)
    }

    /* ----------------------------------------------------------- AI 助手 */

    function aiPanel (): any {
      if (!D.aiOpen) return null
      var summary = Array.isArray(D.aiSummary) ? D.aiSummary : []
      var chips = [
        { key: 'xls2.chipCheck', prompt: '检查当前工作表的公式错误、占位文本、重复表头和空区域，并给出修复操作。' },
        { key: 'xls2.chipSummary', prompt: '给当前数据补一个汇总区：用公式计算合计、平均值和关键占比，并保留一位小数。' },
        { key: 'xls2.chipFormat', prompt: '统一当前表格格式：表头加粗并填浅色，金额保留两位小数，关键指标适度强调，保持可读性。' },
      ]
      return h('aside', { class: 'xls2-ai' },
        h('div', { class: 'xls2-ai-head' }, t('xls2.ai')),
        h('div', { class: 'office-quick-prompts', role: 'group', 'aria-label': t('office.quickPrompts') }, chips.map(function (chip: any) {
          return h('button', { class: 'office-chip', type: 'button', disabled: D.busy, onclick: function () { D.aiInstruction = chip.prompt; render() } }, t(chip.key))
        })),
        h('textarea', {
          class: 'xls2-ai-input', rows: 4, placeholder: t('xls2.aiHint'), 'aria-label': t('xls2.aiInstruction'),
          value: D.aiInstruction,
          oninput: function (event: any) { D.aiInstruction = event.target.value },
        }),
        h('label', { class: 'xls2-ai-scope' }, t('xls2.aiScope'),
          h('select', { onchange: function (event: any) { D.aiScope = event.target.value } },
            h('option', { value: 'range', selected: D.aiScope === 'range' }, t('xls2.aiScopeRange', { range: rangeText(selectionRange()) })),
            h('option', { value: 'sheet', selected: D.aiScope === 'sheet' }, t('xls2.aiScopeSheet')),
            h('option', { value: 'book', selected: D.aiScope === 'book' }, t('xls2.aiScopeBook')))),
        h('div', { class: 'xls2-ai-actions' },
          h('button', { class: 'btn small', disabled: D.busy, onclick: function () { applyInstruction(true) } }, t('xls2.aiPreview')),
          h('button', { class: 'btn small primary', disabled: D.busy, onclick: function () { applyInstruction(false) } }, t('xls2.aiApply')),
          h('button', { class: 'btn small', disabled: D.busy, onclick: addAiQueue }, t('office.queueAdd'))),
        summary.length
          ? h('div', { class: 'xls2-ai-summary' },
            h('strong', null, t('xls2.aiSummary')),
            summary.map(function (line: string) { return h('div', null, line) }))
          : null,
        changesBox(),
        issueBox(),
        aiQueueBox(),
        revisionsBox())
    }

    /** 把当前指令加入队列，稍后按需逐条执行。 */
    function addAiQueue (): void {
      var instruction = String(D.aiInstruction || '').trim()
      if (!instruction) { toast(t('xls2.aiNoInstruction'), 'error'); return }
      if (!Array.isArray(D.aiQueue)) D.aiQueue = []
      if (D.aiQueue.length >= 20) { toast(t('office.queueFull'), 'error'); return }
      D.aiQueue.push(instruction)
      D.aiInstruction = ''
      render()
    }

    function aiQueueBox (): any {
      var list = Array.isArray(D.aiQueue) ? D.aiQueue : []
      if (!list.length) return null
      return h('div', { class: 'office-queue-box' },
        h('div', { class: 'office-queue-head' }, h('strong', null, t('office.queueTitle')), h('span', { class: 'muted' }, String(list.length))),
        list.map(function (item: string, index: number) {
          return h('div', { class: 'office-queue-row' },
            h('span', { class: 'ellipsis', title: item }, String(index + 1) + '. ' + item),
            h('button', {
              class: 'btn small', disabled: D.busy,
              onclick: function () {
                if (D.busy) return
                var next = D.aiQueue.splice(index, 1)[0]
                if (typeof next !== 'string') return
                D.aiInstruction = next
                render()
                applyInstruction(false)
              },
            }, t('office.queueRun')),
            h('button', {
              class: 'btn small ghost', 'aria-label': t('common.delete'), disabled: D.busy,
              onclick: function () { D.aiQueue.splice(index, 1); render() },
            }, '×'))
        }))
    }

    /** AI 修订历史：每条是一次可撤销的 AI 修改，回退即撤销一步。 */
    function revisionsBox (): any {
      var list = Array.isArray(D.revisions) ? D.revisions : []
      return h('div', { class: 'xls2-ai-history' },
        h('div', { class: 'xls2-ai-history-head' },
          h('strong', null, t('xls2.aiHistory')),
          h('button', { class: 'btn small ghost', onclick: loadRevisions }, t('common.refresh'))),
        list.length
          ? list.map(function (item: any, index: number) {
            return h('div', { class: 'xls2-ai-history-row' },
              h('span', { class: 'ellipsis', title: item.instruction }, String(index + 1) + '. ' + String(item.instruction || item.label || '')),
              h('button', { class: 'btn small', disabled: D.busy, onclick: function () { revertRevision() } }, t('xls2.aiRevert')))
          })
          : h('div', { class: 'muted' }, t('xls2.aiHistoryEmpty')))
    }

    function loadRevisions (): void {
      if (!D.book) return
      api('project/revisions', { id: D.book.id }).then(function (rows) {
        D.revisions = Array.isArray(rows) ? rows : []
        render()
      }).catch(reportError)
    }

    /** 回退最近一次 AI 修改：撤销栈是线性的，只能从最新一步开始退。 */
    function revertRevision (): void {
      if (!D.book) return
      act('project/undo', {}, function () { loadRevisions() })
    }

    function applyInstruction (dryRun: boolean): void {
      if (!D.book) return
      var instruction = String(D.aiInstruction || '').trim()
      if (!instruction) { toast(t('xls2.aiNoInstruction'), 'error'); return }
      commitPending()
      var body: any = { id: D.book.id, instruction: instruction, dryRun: dryRun, baseRevision: D.book.revision }
      if (D.aiScope === 'range') {
        if (D.sheet) body.sheet = D.sheet
        body.range = rangeText(selectionRange())
      } else if (D.aiScope === 'sheet' && D.sheet) body.sheet = D.sheet
      run(api('project/apply', body), function (result) {
        if (!result) return
        D.aiSummary = Array.isArray(result.summary) ? result.summary : (result.summary ? [String(result.summary)] : [])
        D.aiChanges = Array.isArray(result.changes) ? result.changes : []
        if (!dryRun && result.workbook) {
          D.book = result.workbook
          toast(t('xls2.aiApplied'), 'ok')
        } else {
          toast(t('xls2.aiPreviewDone'), 'ok')
        }
      })
    }

    function docPage (): any {
      if (!D.book) return h('div', { class: 'page xls2-page' }, notice(), h('div', { class: 'panel' }, t('common.loading')))
      return h('div', { class: 'page xls2-page xls2-doc', onkeydown: onKey },
        h('div', { class: 'xls2-titlebar' },
          h('button', { class: 'btn small', onclick: function () { back() } }, [iconOr('arrowLeft', '← '), t('xls2.back')]),
          h('span', { class: 'office-badge office-badge-excel', 'aria-hidden': 'true' }, 'X'),
          h('input', {
            class: 'xls2-title-input', type: 'text', value: D.book.title, placeholder: t('xls2.titlePlaceholder'),
            onblur: renameBook,
          }),
          h('span', { class: 'xls2-save-state' }, D.busy ? t('xls2.busy') : t('xls2.saved'))),
        ribbon(),
        notice(),
        h('div', { class: 'xls2-main' + (D.aiOpen ? ' ai-open' : '') },
          h('div', { class: 'xls2-sheet-area' },
            formulaBar(),
            grid(),
            chartsBox(),
            sheetTabs()),
          aiPanel()),
        statusBar())
    }

    function page (): any {
      if (D.page === 'excel-project') return docPage()
      return listPage()
    }

    /**
     * 打开工作区里的一个表格文件：宿主导入成工作簿后进入编辑器。
     * @param request 文件在会话工作区里的相对路径与会话 id。
     */
    function openFile (request: { path: string; sessionId: string }): void {
      if (!request.sessionId) { toast(t('xls2.syncNeedSession'), 'error'); return }
      D.busy = true
      render()
      kit.api('import-workspace', { sessionId: request.sessionId, path: request.path }).then(function (result) {
        var book = result && result.doc
        if (!book || !book.id) throw new Error(t('xls2.openUnsupported'))
        D.book = book
        D.page = 'excel-project'
        D.sheet = book.sheets && book.sheets.length ? book.sheets[0].name : ''
      }).catch(function (error) {
        D.error = errorText(error)
        toast(errorText(error), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    return { page: page, back: back, openFile: openFile, openById: openExcel }
  }

  ;(window as any).AwbotdshInsightExcelEditor = { install: install }
})()
