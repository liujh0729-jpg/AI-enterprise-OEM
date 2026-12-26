// PPT 编辑器：列表页 + 演示页外壳（标题栏 / 功能区 / 缩略图条 / 16:9 占位 / 状态栏）。
// 画布与 AI 面板在后续步骤实现；本文件只负责页面骨架。
// 独立脚本，由 daily-views 安装；接口走 /api/intelligent-work/daily/ppt/*。
import type { PanelKit } from './types/kit.ts'

if (!(window as any).AwbotdshInsightPptEditor) (function () {
  'use strict'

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

    /** 是否在右栏「AI 处理」页面里：Agent 工具改完文档后据此自动刷新。 */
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

    /** 本域接口统一挂在 daily/ppt/ 下。 */
    function api (action: string, body?: unknown) { return kit.api('daily/ppt/' + action, body) }
    function apiGet (action: string, params?: Record<string, unknown>) { return kit.apiGet('daily/ppt/' + action, params) }

    var D: any = {
      page: 'ppt',
      decks: null,
      styles: null,
      deck: null,
      slideId: '',
      selected: '',
      editingElement: '',
      editText: '',
      aiOpen: false,
      aiInstruction: '',
      aiScope: 'slide',
      aiPreview: null,
      aiQueue: [],
      checkIssues: [],
      checkCounts: null,
      checkDone: false,
      revisions: [],
      aiTopic: '',
      aiPages: '',
      nudgeTimer: null,
      nudgePending: null,
      savePromise: null,
      exporting: false,
      ribbonTab: 'home',
      leftView: 'thumbs',
      // 备注栏默认展开；切换效果只存在于本面板（后端没有字段）。
      notesOpen: true,
      transition: 'none',
      presentFade: false,
      presenterMode: false,
      presentTimer: null,
      // 排练计时：每页停留秒数，按演示 id 存在 localStorage；画笔只在放映时生效。
      rehearsal: null,
      slideEnteredAt: null,
      penMode: false,
      penColor: '#e11d48',
      newSlideTemplate: 'title',
      dragSlideId: '',
      presentNode: null,
      zoom: 1,
      busy: false,
      error: '',
      // 宿主下发的会话：导出到工作区、同步数字资产都要用它。
      sessionId: '',
    }

    window.addEventListener('message', function (event) {
      if (event.origin !== window.location.origin) return
      var data = event.data
      if (!data || typeof data !== 'object') return
      if (data.type === 'awbotdsh-intelligent-work:session') D.sessionId = typeof data.sessionId === 'string' ? data.sessionId : ''
    })
    try {
      if (window.parent && window.parent !== window) window.parent.postMessage({ type: 'awbotdsh-intelligent-work:need-session' }, window.location.origin)
    } catch (error) { /* 独立打开面板时没有宿主。 */ }

    var listLoading = false

    /* ------------------------------------------------------------ 通用 */

    /** 错误提示统一格式：消息 + 服务端给的可行动建议（guidance）。 */
    function errorText (error: any): string {
      var message = error && error.message ? String(error.message) : String(error)
      var guidance = error && error.guidance ? String(error.guidance) : ''
      return guidance && message.indexOf(guidance) < 0 ? message + ' ' + guidance : message
    }

    /**
     * 样式对象转内联样式串：kit.h 只接受字符串 style（对象会被 String() 成 [object Object] 丢掉），
     * 空值跳过，数字按 px 处理。
     */
    function css (style: any): string | undefined {
      if (!style) return undefined
      if (typeof style === 'string') return style
      var parts: string[] = []
      Object.keys(style).forEach(function (key) {
        var value = style[key]
        if (value === undefined || value === null || value === false || value === '') return
        var prop = key.replace(/[A-Z]/g, function (letter) { return '-' + letter.toLowerCase() })
        parts.push(prop + ':' + (typeof value === 'number' ? value + 'px' : String(value)))
      })
      return parts.length ? parts.join(';') : undefined
    }

    function notice (): any {
      if (!D.error) return null
      return h('div', { class: 'notice error has-actions', role: 'alert' },
        h('div', { class: 'notice-text' }, D.error),
        h('div', { class: 'notice-actions' },
          D.deck ? h('button', { class: 'btn small', onclick: function () { D.error = ''; openDeck(D.deck.id) } }, t('common.retry')) : null,
          h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: function () { D.error = ''; render() } }, '×')))
    }

    /* ---------------------------------------------------------- 数据读取 */

    function slides (): any[] {
      return D.deck && Array.isArray(D.deck.slides) ? D.deck.slides : []
    }

    function currentSlide (): any {
      var list = slides()
      for (var i = 0; i < list.length; i += 1) if (list[i] && list[i].id === D.slideId) return list[i]
      return list.length ? list[0] : null
    }

    function slideIndex (): number {
      var list = slides()
      for (var i = 0; i < list.length; i += 1) if (list[i] && list[i].id === D.slideId) return i
      return -1
    }

    /** 页面标题：取第一个有文字内容的文本元素。 */
    function slideText (slide: any): string {
      var elements = slide && Array.isArray(slide.elements) ? slide.elements : []
      for (var i = 0; i < elements.length; i += 1) {
        var element = elements[i]
        if (element && element.type === 'text' && String(element.text || '').trim()) return String(element.text).trim()
      }
      return ''
    }

    function elementCount (slide: any): number {
      return slide && Array.isArray(slide.elements) ? slide.elements.length : 0
    }

    function keepSlide (): void {
      var list = slides()
      for (var i = 0; i < list.length; i += 1) if (list[i] && list[i].id === D.slideId) return
      D.slideId = list.length ? list[0].id : ''
    }

    /** 按相对位置切页（PageUp/PageDown 用）：越界时不动，并清掉选区。 */
    function goToSlide (delta: number): void {
      var list = slides()
      if (!list.length) return
      var index = slideIndex()
      if (index < 0) index = 0
      var next = index + delta
      if (next < 0 || next >= list.length) return
      D.slideId = list[next].id
      D.selected = ''
      D.editingElement = ''
      render()
    }

    /* ---------------------------------------------------------- 列表页 */

    function ensureList (): void {
      if (D.decks !== null || listLoading) return
      listLoading = true
      var tasks: Promise<any>[] = [
        apiGet('projects').then(function (rows) {
          D.decks = Array.isArray(rows) ? rows : []
        }).catch(function (error) {
          D.decks = []
          D.error = errorText(error)
        }),
      ]
      if (D.styles === null) {
        tasks.push(apiGet('styles').then(function (rows) {
          D.styles = Array.isArray(rows) ? rows : []
        }).catch(function () { D.styles = [] }))
      }
      Promise.all(tasks).then(function () {
        listLoading = false
        if (D.page === 'ppt') render()
      })
    }

    function createDeck (): void {
      if (D.busy) return
      D.busy = true
      D.error = ''
      render()
      api('project/create', {}).then(function (deck) {
        D.busy = false
        if (!deck || deck.id === undefined) { render(); return }
        D.decks = null
        openDeck(deck.id)
      }).catch(function (error) {
        D.busy = false
        D.error = errorText(error)
        reportError(error)
        render()
      })
    }

    /** 打开本地演示：.pptx 解析为画布模型，.json 读取 v2 项目文件。 */
    function importPptxFile (file: any): void {
      if (!file || D.busy) return
      var name = String(file.name || '')
      var isJson = /\.json$/i.test(name)
      if (!isJson && !/\.pptx?$/i.test(name)) {
        toast(t('pp2.importPptxFailed'), 'error')
        return
      }
      D.busy = true
      D.error = ''
      render()
      var reader = new FileReader()
      reader.onerror = function () {
        D.busy = false
        D.error = t('pp2.importPptxFailed')
        render()
      }
      if (isJson) {
        reader.onload = function () {
          api('import', { doc: String(reader.result || '') }).then(function (deck: any) {
            D.busy = false
            D.decks = null
            if (deck && deck.id) openDeck(deck.id)
            else render()
          }).catch(function (error) {
            D.busy = false
            D.error = errorText(error)
            reportError(error)
            render()
          })
        }
        reader.readAsText(file)
        return
      }
      reader.onload = function () {
        var dataUrl = String(reader.result || '')
        var base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
        api('import-pptx', { base64: base64, title: name.replace(/\.[^.]+$/, ''), filename: name }).then(function (deck) {
          D.busy = false
          D.decks = null
          if (deck && deck.id) openDeck(deck.id)
          else render()
        }).catch(function (error) {
          D.busy = false
          D.error = errorText(error)
          reportError(error)
          render()
        })
      }
      reader.readAsDataURL(file)
    }

    /**
     * 从本地 .pptx 提取主题（配色与字体）保存为自定义风格，并把当前演示切到该风格。
     * 独立风格存在服务端，风格下拉与新建演示都能继续选用。
     */
    function importStyleFile (file: any): void {
      if (!file || D.busy || !D.deck) return
      var name = String(file.name || '')
      if (!/\.pptx?$/i.test(name)) { toast(t('pp2.styleImportFailed'), 'error'); return }
      var deckId = D.deck.id
      D.busy = true
      D.error = ''
      render()
      var reader = new FileReader()
      reader.onerror = function () {
        D.busy = false
        D.error = t('pp2.styleImportFailed')
        render()
      }
      reader.onload = function () {
        var dataUrl = String(reader.result || '')
        var base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
        api('style/import', { base64: base64, name: name.replace(/\.[^.]+$/, ''), filename: name }).then(function (result: any) {
          var newStyle = result && result.style ? result.style : null
          return apiGet('styles').then(function (rows: any) {
            D.styles = Array.isArray(rows) ? rows : []
            if (newStyle && newStyle.id) {
              return api('project/update', { id: deckId, styleId: newStyle.id }).then(function (deck: any) {
                if (deck && Array.isArray(deck.slides)) D.deck = deck
              })
            }
          })
        }).then(function () {
          D.busy = false
          toast(t('pp2.styleImported'), 'ok')
          render()
        }).catch(function (error) {
          D.busy = false
          D.error = errorText(error)
          reportError(error)
          render()
        })
      }
      reader.readAsDataURL(file)
    }

    /** 删除当前自定义风格，并切回默认风格。 */
    function removeCustomStyle (): void {
      if (!D.deck || D.busy) return
      var deckId = D.deck.id
      var styleId = String(D.deck.styleId || '')
      if (styleId.indexOf('custom-') !== 0) return
      if (!window.confirm(t('pp2.styleRemoveConfirm'))) return
      D.busy = true
      D.error = ''
      render()
      api('style/remove', { id: styleId }).then(function () {
        return apiGet('styles')
      }).then(function (rows: any) {
        D.styles = Array.isArray(rows) ? rows : []
        // 优先切回默认内置风格（与后端 pptStyleOf 的缺省一致）；列表里找不到时退到最后一个内置风格。
        var fallback = ''
        var builtins = D.styles.filter(function (style: any) { return style && String(style.id || '').indexOf('custom-') !== 0 })
        var defaultStyle = builtins.filter(function (style: any) { return String(style.id) === 'swiss-minimal' })[0]
        var picked = defaultStyle || builtins[0] || D.styles[D.styles.length - 1]
        if (picked) fallback = String(picked.id)
        return fallback ? api('project/update', { id: deckId, styleId: fallback }) : null
      }).then(function (deck: any) {
        if (deck && Array.isArray(deck.slides)) D.deck = deck
        toast(t('pp2.styleRemoved'), 'ok')
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    async function removeDeck (deck: any): Promise<void> {
      if (!deck) return
      if (!(await confirmDialog(t('pp2.deleteConfirm'), { confirmLabel: t('common.delete') }))) return
      api('project/remove', { id: deck.id }).then(function () {
        D.decks = null
        ensureList()
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
        render()
      })
    }

    function listPage (): any {
      ensureList()
      var rows = D.decks || []
      var columns = [
        { title: t('pp2.colTitle'), render: function (row: any) {
          return h('a', { class: 'link', href: '#', onclick: function (event: any) { event.preventDefault(); openDeck(row.id) } }, row.title || ('#' + row.id))
        } },
        { title: t('pp2.colStyle'), render: function (row: any) { return row.styleName || row.styleId || '' } },
        { title: t('pp2.colSlides'), render: function (row: any) { return String(row.slideCount || 0) } },
        { title: t('pp2.colUpdated'), render: function (row: any) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row: any) {
          return h('div', { class: 'pp2-row-actions' },
            h('button', { class: 'btn small', onclick: function () { openDeck(row.id) } }, t('pp2.open')),
            h('button', { class: 'btn small', onclick: function () {
              var raw = window.prompt(t('pp2.mergeInto'))
              var otherId = Number(raw)
              if (!otherId) return
              api('merge', { id: row.id, otherId: otherId }).then(function () { D.decks = null; render() }).catch(reportError)
            } }, t('pp2.merge')),
            h('button', { class: 'btn small danger', onclick: function () { removeDeck(row) } }, t('common.delete')))
        } },
      ]
      var body
      if (D.decks === null) body = h('div', { class: 'muted' }, t('common.loading'))
      else if (D.error && !rows.length) {
        body = h('div', { class: 'notice error has-actions', role: 'alert' },
          h('div', { class: 'notice-text' }, D.error),
          h('div', { class: 'notice-actions' },
            h('button', { class: 'btn small', onclick: function () { D.error = ''; D.decks = null; ensureList() } }, t('common.retry'))))
      } else body = table(columns, rows, t('pp2.noProjects'))
      return h('div', { class: 'page pp2-page' },
        h('div', { class: 'pp2-head' },
          h('div', null,
            h('h2', { class: 'pp2-head-title' }, t('pp2.title')),
            h('p', { class: 'muted' }, t('pp2.desc'))),
          h('div', { class: 'pp2-head-actions' },
            h('button', { class: 'btn primary', disabled: D.busy, onclick: createDeck }, t('pp2.newBlank')),
            h('label', { class: 'btn' }, t('pp2.open'),
              h('input', {
                type: 'file', class: 'file-input-hidden', accept: '.pptx,.ppt,.json',
                onchange: function (event: any) {
                  var input = event.target
                  var file = input.files && input.files[0]
                  input.value = ''
                  if (file) importPptxFile(file)
                },
              })))),
        notice(),
        h('div', { class: 'panel' }, body))
    }

    /* ---------------------------------------------------------- 演示页 */

    function openDeck (id: any): void {
      D.page = 'ppt-project'
      D.deck = null
      D.slideId = ''
      D.error = ''
      render()
      if (D.styles === null) {
        apiGet('styles').then(function (rows) { D.styles = Array.isArray(rows) ? rows : []; render() }).catch(function () { D.styles = [] })
      }
      apiGet('project', { id: id }).then(function (deck) {
        D.deck = deck
        var list = slides()
        D.slideId = list.length ? list[0].id : ''
        render()
        scheduleSideRefresh()
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
        render()
      })
    }

    /**
     * 右栏「AI 处理」页面里定时检查当前演示是否有外部修改（Agent 通过工具改完后自动刷新）。
     * 只在右栏、页面可见、没有弹窗且不忙时轮询；比较 updatedAt，变化时保留当前选中页。
     */
    function scheduleSideRefresh (): void {
      if (!IN_AI_SIDE) return
      if (D.sideRefreshTimer) clearInterval(D.sideRefreshTimer)
      D.sideRefreshTimer = setInterval(function () {
        if (!D.deck || D.page !== 'ppt-project' || D.busy || D.presenting || D.presentNode || D.editingElement) return
        if (document.hidden) return
        var modalRoot = document.getElementById('modal-root')
        if (modalRoot && modalRoot.childElementCount > 0) return
        var deckId = D.deck.id
        var knownUpdatedAt = D.deck.updatedAt
        apiGet('project', { id: deckId }).then(function (fresh: any) {
          if (!D.deck || D.deck.id !== deckId || !fresh || !Array.isArray(fresh.slides)) return
          if (fresh.updatedAt === knownUpdatedAt) return
          var slideId = D.slideId
          D.deck = fresh
          D.slideId = fresh.slides.some(function (slide: any) { return slide.id === slideId })
            ? slideId
            : (fresh.slides.length ? fresh.slides[0].id : '')
          render()
        }).catch(function () { /* 轮询失败不打扰用户，下一轮再试。 */ })
      }, SIDE_REFRESH_MS)
    }

    function back (): boolean {
      if (D.page === 'ppt-project') {
        if (D.sideRefreshTimer) { clearInterval(D.sideRefreshTimer); D.sideRefreshTimer = null }
        D.page = 'ppt'
        D.deck = null
        D.slideId = ''
        D.error = ''
        render()
        return true
      }
      return false
    }

    function applyDeck (result: any): void {
      if (!result || !Array.isArray(result.slides)) return
      D.deck = result
      keepSlide()
    }

    /** 执行一个返回 PptDeck 的写动作（撤销 / 重做 / 增删移页）。 */
    function act (action: string, body?: any): void {
      if (!D.deck || D.busy) return
      var payload: any = { id: D.deck.id }
      if (body) Object.keys(body).forEach(function (key) { payload[key] = body[key] })
      D.busy = true
      D.error = ''
      render()
      api(action, payload).then(function (result) {
        applyDeck(result)
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    /** 切换当前页的快速版式。 */
    function setSlideKind (kind: string): void {
      if (!currentSlide()) return
      saveSlide({ kind: kind })
    }

    /** 设置当前页背景色（#RRGGBB）。 */
    function setSlideBackground (color: string): void {
      if (!currentSlide()) return
      saveSlide({ background: color })
    }

    /** 设计页签：改整份演示文稿的主题风格（ppt/project/update）。 */
    function setDeckStyle (styleId: string): void {
      if (!D.deck || D.busy || !styleId || styleId === D.deck.styleId) return
      D.busy = true
      render()
      api('project/update', { id: D.deck.id, styleId: styleId }).then(function (deck) {
        if (deck && Array.isArray(deck.slides)) D.deck = deck
        else D.deck.styleId = styleId
        toast(t('pp2.saved'), 'ok')
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    /**
     * 结构化版式：新建页时按模板在客户端播种元素，再整页保存。
     * 坐标基于 960x540 逻辑画布；颜色取自当前主题。
     */
    function templateElements (template: string, kind: string | null): any[] {
      var colors = styleColors()
      var accent = colors.accent || '#5ba0ff'
      var text = colors.text || '#111111'
      var muted = colors.muted || '#555555'
      var n = 0
      var el = function (x: number, y: number, w: number, h: number, content: string, style: any): any {
        n += 1
        return {
          id: 'el-' + Date.now().toString(36) + '-' + n,
          type: 'text', x: x, y: y, w: w, h: h, rotation: 0, z: n, text: content,
          style: Object.assign({ fontFamily: 'inherit', fontSize: 18, bold: false, italic: false, underline: false, align: 'left', color: text }, style),
        }
      }
      if (template === 'title') {
        return [
          el(90, 170, 780, 110, t('pp2.tplTitleText'), { fontSize: 44, bold: true, align: 'center' }),
          el(90, 290, 780, 50, t('pp2.tplSubtitleText'), { fontSize: 20, align: 'center', color: muted }),
        ]
      }
      if (template === 'section') {
        return [
          el(90, 200, 60, 60, t('pp2.tplSectionNo'), { fontSize: 36, bold: true, color: accent }),
          el(90, 270, 780, 80, t('pp2.tplSectionTitle'), { fontSize: 34, bold: true }),
        ]
      }
      if (template === 'two') {
        return [
          el(70, 40, 820, 70, t('pp2.tplContentTitle'), { fontSize: 30, bold: true }),
          el(70, 140, 390, 300, t('pp2.tplLeftText'), { fontSize: 18 }),
          el(500, 140, 390, 300, t('pp2.tplRightText'), { fontSize: 18 }),
        ]
      }
      if (template === 'content') {
        return [
          el(70, 40, 820, 70, t('pp2.tplContentTitle'), { fontSize: 30, bold: true }),
          el(70, 140, 820, 300, t('pp2.tplBodyText'), { fontSize: 18 }),
        ]
      }
      return []
    }

    var SLIDE_TEMPLATES: Array<{ id: string; kind: string }> = [
      { id: 'title', kind: 'cover' },
      { id: 'section', kind: 'section' },
      { id: 'content', kind: 'content' },
      { id: 'two', kind: 'content' },
      { id: 'blank', kind: 'blank' },
    ]

    /**
     * 把 Markdown 大纲追加成新页面：`## 标题` 或 `## N. 标题` 开一页，
     * 其后的普通行作正文要点，`> 备注：` 写进演讲者备注。
     */
    function importOutlineIntoDeck (markdown: string): void {
      if (!D.deck || D.busy) return
      var pages: Array<{ title: string; bullets: string[]; notes: string }> = []
      var current: { title: string; bullets: string[]; notes: string } | null = null
      String(markdown).replace(/\r\n?/g, '\n').split('\n').forEach(function (line: string) {
        var heading = /^##\s+(?:\d+[.、]\s*)?(.+)$/.exec(line.trim())
        if (heading) {
          current = { title: (heading[1] || '').trim().slice(0, 120), bullets: [], notes: '' }
          pages.push(current)
          return
        }
        if (!current) return
        var note = /^>\s*备注[：:]\s*(.*)$/.exec(line.trim())
        if (note) { current.notes = (current.notes ? current.notes + '\n' : '') + (note[1] || ''); return }
        var text = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '').trim()
        if (text && !/^#\s/.test(line) && !/^---$/.test(text)) current.bullets.push(text)
      })
      if (!pages.length) { toast(t('pp2.outlineImportEmpty'), 'error'); return }
      var deckId = D.deck.id
      D.busy = true
      D.error = ''
      render()
      var chain = Promise.resolve()
      pages.slice(0, 60).forEach(function (page) {
        chain = chain.then(function () {
          return api('slide/add', { id: deckId }).then(function (deck: any) {
            applyDeck(deck)
            var list = slides()
            var added: any = list.length ? list[list.length - 1] : null
            if (!added) return
            var elements: any[] = [{
              type: 'text', x: 64, y: 48, w: 832, h: 64, text: page.title,
              style: { fontSize: 32, bold: true, italic: false, underline: false, align: 'left', color: '#1A1A1A' },
            }]
            if (page.bullets.length) {
              elements.push({
                type: 'text', x: 64, y: 140, w: 832, h: 320, text: page.bullets.join('\n'),
                style: { fontSize: 18, bold: false, italic: false, underline: false, align: 'left', color: '#333333' },
              })
            }
            return api('slide/update', {
              id: deckId, slideId: added.id, kind: 'content',
              ...(page.notes ? { speakerNotes: page.notes } : {}),
              elements: elements,
            }).then(function (next: any) { applyDeck(next); D.slideId = added.id })
          })
        })
      })
      chain.then(function () {
        toast(t('pp2.outlineImported', { count: pages.length }), 'ok')
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    /** 按所选模板新建一页：先建空页，再播种元素与页型。 */    function addSlide (): void {
      if (!D.deck || D.busy) return
      var template = D.newSlideTemplate || 'blank'
      var seed: any[] = []
      for (var i = 0; i < SLIDE_TEMPLATES.length; i += 1) {
        if (SLIDE_TEMPLATES[i].id === template) seed = templateElements(template, SLIDE_TEMPLATES[i].kind)
      }
      var kind = 'blank'
      for (var j = 0; j < SLIDE_TEMPLATES.length; j += 1) if (SLIDE_TEMPLATES[j].id === template) kind = SLIDE_TEMPLATES[j].kind
      D.busy = true
      D.error = ''
      render()
      api('slide/add', { id: D.deck.id, afterId: D.slideId || undefined }).then(function (deck) {
        applyDeck(deck)
        var list = slides()
        var added: any = null
        if (D.slideId) {
          for (var k = 0; k < list.length; k += 1) if (list[k] && list[k].id === D.slideId) added = k + 1 < list.length ? list[k + 1] : null
        } else added = list.length ? list[list.length - 1] : null
        if (!added) return
        D.slideId = added.id
        var patch: any = { id: D.deck.id, slideId: added.id, kind: kind }
        if (seed.length) patch.elements = seed
        return api('slide/update', patch).then(function (next) { applyDeck(next) })
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    async function removeSlide (): Promise<void> {
      if (!D.slideId) return
      if (!(await confirmDialog(t('pp2.removeSlideConfirm'), { confirmLabel: t('common.delete') }))) return
      act('slide/remove', { slideId: D.slideId })
    }

    function renameDeck (event: any): void {
      if (!D.deck) return
      var title = String(event.target.value || '').trim()
      if (!title || title === D.deck.title) return
      api('project/update', { id: D.deck.id, title: title }).then(function (deck) {
        if (deck && Array.isArray(deck.slides)) D.deck = deck
        else D.deck.title = title
        toast(t('pp2.saved'), 'ok')
        render()
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
        render()
      })
    }

    /**
     * 同源下载：先 fetch 字节流再走临时 <a download>，避免 iframe / Electron 里
     * 直接改 location 不落盘（或被沙箱拦截）。文件名优先取 Content-Disposition。
     */
    function exportDeck (format: string, patch?: boolean): void {
      if (!D.deck || D.exporting) return
      var deckId = D.deck.id
      var requested = format === 'markdown' || format === 'md' ? 'markdown' : 'pptx'
      var fallbackName = exportFilename(D.deck.title, requested)
      D.exporting = true
      D.error = ''
      render()
      flushEdits().then(function () {
        return fetch('/api/intelligent-work/daily/download?what=ppt&id=' + encodeURIComponent(String(deckId)) + '&format=' + encodeURIComponent(requested) + (patch ? '&patch=1' : ''), { credentials: 'same-origin' })
      }).then(function (response) {
        if (!response || !response.ok) {
          var read = response && typeof response.text === 'function' ? response.text() : Promise.resolve('')
          return Promise.resolve(read).then(function (text) {
            var message = ''
            try {
              var data = JSON.parse(String(text || ''))
              if (data && data.error) message = String(data.error)
            } catch (error) {
              message = String(text || '').trim().slice(0, 200)
            }
            throw new Error(message || ('HTTP ' + (response ? response.status : '')))
          }, function () { throw new Error('HTTP ' + (response ? response.status : '')) })
        }
        var header = response.headers && typeof response.headers.get === 'function' ? response.headers.get('Content-Disposition') : ''
        var filename = filenameFromDisposition(header) || fallbackName
        return response.blob().then(function (blob) { triggerBlobDownload(blob, filename) })
      }).catch(function (error) {
        var message = errorText(error) || t('common.error')
        D.error = message
        reportError(error)
        toast(t('common.labelValue', { label: t('common.error'), value: message }), 'error')
      }).finally(function () {
        D.exporting = false
        render()
      })
    }

    /** 导出文件名兜底：标题清洗后拼扩展名，标题为空时用 deck。<ext>。 */
    function exportFilename (title: any, format: string): string {
      var extension = format === 'markdown' ? '.md' : '.pptx'
      var base = String(title || '').replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 120)
      return (base || 'deck') + extension
    }

    /** 从 Content-Disposition 解析文件名：优先 filename*=UTF-8''，其次 filename=。 */
    function filenameFromDisposition (header: string | null): string {
      if (!header) return ''
      var star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header)
      if (star && star[1]) {
        var encoded = star[1].trim().replace(/^"|"$/g, '')
        try { return decodeURIComponent(encoded) } catch (error) { return encoded }
      }
      var plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header)
      if (plain && plain[1]) {
        var raw = plain[1].trim()
        try { return decodeURIComponent(raw) } catch (error) { return raw }
      }
      return ''
    }

    /** 用临时隐藏 <a download> 把 Blob 存到本地，随后回收 Object URL。 */
    function triggerBlobDownload (blob: Blob, filename: string): void {
      var url = URL.createObjectURL(blob)
      var link = document.createElement('a')
      link.href = url
      link.download = filename
      link.style.display = 'none'
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(function () {
        if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
      }, 1000)
    }

    /** 导出前落盘未提交的修改：等待进行中的保存、立即执行待触发的微调/拖动保存、提交内联编辑。 */
    function flushEdits (): Promise<void> {
      var waiting: Promise<void> = D.savePromise ? Promise.resolve(D.savePromise).then(function () {}, function () {}) : Promise.resolve()
      return waiting.then(function () {
        if (!D.nudgePending) return undefined
        return runNudge().then(function () {}, function () {})
      }).then(function () {
        if (!D.savePromise) return undefined
        return Promise.resolve(D.savePromise).then(function () {}, function () {})
      }).then(function () {
        if (!D.editingElement) return undefined
        return commitEdit().then(function () {}, function () {})
      }).then(function () {}, function () {})
    }

    /** 触发待执行的微调 / 拖动保存（清除 400ms 延迟定时器），返回保存 Promise。 */
    function runNudge (): Promise<void> {
      if (D.nudgeTimer) { clearTimeout(D.nudgeTimer); D.nudgeTimer = null }
      var pending = D.nudgePending
      D.nudgePending = null
      if (!pending) return Promise.resolve()
      try {
        var result = pending()
        return result && typeof result.then === 'function' ? result : Promise.resolve()
      } catch (error) {
        return Promise.reject(error)
      }
    }

    /**
     * 把当前演示文稿导出到会话工作区并交给原生 Office 编辑器打开；原生修改不回写模型。
     */
    async function openNative (): Promise<void> {
      if (!D.deck) return
      if (!D.sessionId) { toast(t('pp2.syncNeedSession'), 'error'); return }
      if (!(await confirmDialog(t('pp2.nativeConfirm'), { confirmLabel: t('common.actionOverwrite') }))) return
      exportToWorkspace()
    }

    /** 导出到工作区后再请宿主打开原生编辑器（与 export-to-workspace 同一条链路）。 */
    function exportToWorkspace (): void {
      if (!D.deck || D.busy) return
      D.busy = true
      render()
      kit.api('export-to-workspace', { sessionId: D.sessionId, what: 'ppt', id: D.deck.id }).then(function () {
        window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-office', what: 'ppt', id: D.deck.id }, window.location.origin)
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    /** 同步到平台数字资产并复制分享链接。 */
    function syncAsset (): void {
      if (!D.deck) return
      if (!D.sessionId) { toast(t('pp2.syncNeedSession'), 'error'); return }
      D.busy = true
      render()
      kit.api('sync-asset', { sessionId: D.sessionId, what: 'ppt', id: D.deck.id }).then(function (result) {
        var url = result && result.url ? String(result.url) : ''
        if (url && navigator.clipboard) {
          navigator.clipboard.writeText(url).then(
            function () { toast(t('pp2.syncCopied'), 'ok') },
            function () { toast(t('pp2.syncDone') + ' ' + url, 'ok') })
        } else {
          toast(url ? t('pp2.syncDone') + ' ' + url : t('pp2.syncDone'), 'ok')
        }
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    function ribbonGroup (label: string, children: any[]): any {
      return h('div', { class: 'pp2-ribbon-group' },
        h('div', { class: 'pp2-ribbon-row' }, children),
        h('div', { class: 'pp2-ribbon-label' }, label))
    }

    /** 顶层标签页：与 Office 一致的固定页签，当前版本只有「开始」有内容。 */
    var PPT_TABS = ['home', 'insert', 'design', 'animate', 'ai']

    function ribbonTabs (): any {
      return h('div', { class: 'pp2-ribbon-tabs', role: 'tablist' }, PPT_TABS.map(function (id: string) {
        return h('button', {
          class: 'pp2-ribbon-tab' + (D.ribbonTab === id ? ' active' : ''),
          role: 'tab', 'aria-selected': D.ribbonTab === id ? 'true' : 'false',
          onclick: function () { D.ribbonTab = id; render() },
        }, t('pp2.tab' + id.charAt(0).toUpperCase() + id.slice(1)))
      }))
    }

    /**
     * 点击功能区「AI」：把当前演示交给宿主的三栏 AI Agent 并预填提示词。
     * 独立打开面板（没有宿主）时返回 false，调用方退回页内 AI 助手侧栏。
     */
    function askHostAi (): boolean {
      if (!D.deck) { toast(t('pp2.noDeck'), 'error'); return true }
      var prompt = t('pp2.aiAgentPrompt', { title: D.deck.title || '', id: D.deck.id })
      if (kit.askAiAgent && kit.askAiAgent({ kind: 'daily-ppt', title: t('daily.pptTitle'), prompt: prompt, what: 'ppt', id: D.deck.id })) return true
      return false
    }

    /**
     * 把当前选中元素与修改要求交给宿主 AI 做编辑。
     * @param instruction - 用户的修改要求。
     * @param selection - 当前选中元素的文本（可为空）。
     * @returns 是否成功交给宿主（没有宿主时返回 false，调用方退回页内 AI 助手）。
     */
    function askHostAiEdit (instruction: string, selection: string): boolean {
      if (!D.deck) return false
      if (!kit.askAiAgentEdit) return false
      return kit.askAiAgentEdit({ kind: 'daily-ppt', title: t('daily.pptTitle'), what: 'ppt', id: D.deck.id, instruction: instruction, selection: selection })
    }

    /** 当前选中元素的文本（没有选中或不是文本元素时为空）。 */
    function currentSelectionText (): string {
      try {
        var element = selectedElement()
        if (!element) return ''
        return typeof element.text === 'string' ? element.text : ''
      } catch (error) {
        return ''
      }
    }

    /** 打开「AI 编辑」弹窗：收集修改要求后交给宿主 AI；没有宿主时退回页内 AI 助手。 */
    function openAiEditDialog (): void {
      if (!D.deck) { toast(t('pp2.noDeck'), 'error'); return }
      var selection = currentSelectionText()
      var children: any[] = []
      if (selection) {
        children.push(h('p', { class: 'muted' }, t('pp2.aiEditHint')))
        children.push(h('pre', { class: 'art-ocr-text' }, selection))
      }
      var closeDialog: () => void = function () {}
      var submit = function (): void {
        var node = document.getElementById('ppt2-ai-edit-input') as any
        var value = String(node && node.value !== undefined ? node.value : '').trim()
        if (!value) { toast(t('pp2.aiEditNeedInstruction'), 'error'); return }
        closeDialog()
        if (!askHostAiEdit(value, selection)) { toast(t('pp2.aiEditLocalFallback')); toggleLocalAi() }
      }
      children.push(h('label', { class: 'field-label', 'for': 'ppt2-ai-edit-input' }, t('pp2.aiEditInstruction')))
      children.push(h('input', {
        type: 'text',
        class: 'grow-input',
        id: 'ppt2-ai-edit-input',
        value: '',
        placeholder: t('pp2.aiEditPlaceholder'),
        onkeydown: function (event: any) {
          if (!event || event.key !== 'Enter') return
          event.preventDefault()
          if (event.isComposing) return
          submit()
        },
      }))
      var modal = showModal(t('pp2.aiEdit'), h('div', { class: 'art-modal-form' }, children), [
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
        var node = document.getElementById('ppt2-ai-edit-input')
        if (node && typeof node.focus === 'function') node.focus()
      }, 0)
    }

    /** 切换页内 AI 助手侧栏。 */
    function toggleLocalAi (): void {
      D.aiOpen = !D.aiOpen
      render()
      if (D.aiOpen) loadRevisions()
    }

    function ribbonButton (label: string, title: string, onclick: () => void, disabledOrOpts?: any): any {
      var options = disabledOrOpts && typeof disabledOrOpts === 'object' ? disabledOrOpts : { disabled: Boolean(disabledOrOpts) }
      var children: any[] = []
      if (options.icon) children.push(iconOr(options.icon, options.iconFallback || ''))
      if (label) children.push(label)
      return h('button', {
        class: 'pp2-ribbon-btn' + (options.active ? ' active' : ''),
        title: title,
        'aria-label': title,
        disabled: Boolean(options.disabled),
        onclick: onclick,
      }, children)
    }

    function ribbon (): any {
      var hasSlide = Boolean(currentSlide())
      var busy = D.busy
      var groups: any[] = [
        ribbonGroup(t('pp2.history'), [
          ribbonButton('', t('pp2.undo'), function () { act('undo') }, { disabled: busy || !D.deck, icon: 'undo', iconFallback: '↶' }),
          ribbonButton('', t('pp2.redo'), function () { act('redo') }, { disabled: busy || !D.deck, icon: 'redo', iconFallback: '↷' }),
        ]),
      ]
      if (D.ribbonTab === 'home') {
        groups.push(ribbonGroup(t('pp2.slides'), [
          h('select', {
            class: 'pp2-ribbon-select', title: t('pp2.newSlideTemplate'), 'aria-label': t('pp2.newSlideTemplate'),
            disabled: busy || !D.deck,
            onchange: function (event: any) { D.newSlideTemplate = String(event.target.value); render() },
          }, SLIDE_TEMPLATES.map(function (item) {
            return h('option', { value: item.id, selected: D.newSlideTemplate === item.id }, t('pp2.tpl.' + item.id))
          })),
          ribbonButton(t('pp2.addSlide'), t('pp2.addSlide'), addSlide, { disabled: busy || !D.deck, icon: 'plus', iconFallback: '' }),
          ribbonButton(t('pp2.duplicateSlide'), t('pp2.duplicateSlide'), function () { if (D.slideId) act('slide/duplicate', { slideId: D.slideId }) }, { disabled: busy || !hasSlide, icon: 'duplicate', iconFallback: '' }),
          ribbonButton(t('pp2.removeSlide'), t('pp2.removeSlide'), removeSlide, { disabled: busy || !hasSlide, icon: 'trash', iconFallback: '' }),
          ribbonButton('', t('pp2.moveUp'), function () { act('slide/move', { slideId: D.slideId, direction: 'up' }) }, { disabled: busy || !hasSlide, icon: 'arrowUp', iconFallback: '↑' }),
          ribbonButton('', t('pp2.moveDown'), function () { act('slide/move', { slideId: D.slideId, direction: 'down' }) }, { disabled: busy || !hasSlide, icon: 'arrowDown', iconFallback: '↓' }),
        ]))
        groups.push(ribbonGroup(t('pp2.export'), [
          ribbonButton(t('pp2.present'), t('pp2.presentTitle'), function () {
            D.presenting = true
            D.presentStartedAt = Date.now()
            D.slideEnteredAt = Date.now()
            D.rehearsal = loadRehearsal()
            var list = slides()
            if (!D.slideId && list.length) D.slideId = list[0].id
            render()
          }, { disabled: busy || !hasSlide, icon: 'play', iconFallback: '▶' }),
          ribbonButton(t('pp2.exportPptx'), t('pp2.exportPptx'), function () { exportDeck('pptx') }, { disabled: busy || D.exporting, icon: 'download', iconFallback: '' }),
          ribbonButton(t('pp2.exportMd'), t('pp2.exportMd'), function () { exportDeck('markdown') }, { disabled: busy || D.exporting, icon: 'download', iconFallback: '' }),
          ribbonButton(t('pp2.exportPatch'), t('pp2.exportPatch'), function () { exportDeck('pptx', true) }, { disabled: busy || D.exporting, icon: 'download', iconFallback: '' }),
          ribbonButton(t('pp2.syncAsset'), t('pp2.syncAsset'), syncAsset, { disabled: busy, icon: 'cloud', iconFallback: '' }),
          ribbonButton(t('pp2.nativeOpen'), t('pp2.nativeOpen'), openNative, { disabled: busy, icon: 'upload', iconFallback: '' }),
        ]))
      } else if (D.ribbonTab === 'design') {
        groups.push(ribbonGroup(t('pp2.layoutGroup'), [
          h('select', {
            class: 'pp2-ribbon-select', title: t('pp2.themeStyle'), 'aria-label': t('pp2.themeStyle'),
            disabled: busy || !D.deck,
            onchange: function (event: any) { setDeckStyle(String(event.target.value)) },
          }, (D.styles || []).map(function (style: any) {
            return h('option', { value: style.id, title: style.desc || '', selected: D.deck && D.deck.styleId === style.id }, style.name || style.id)
          })),
          h('select', {
            class: 'pp2-ribbon-select', title: t('pp2.layoutGroup'), disabled: busy || !hasSlide,
            onchange: function (event: any) { setSlideKind(String(event.target.value)) },
          }, ['cover', 'section', 'content', 'blank'].map(function (kind: string) {
            var slide = currentSlide()
            return h('option', { value: kind, selected: slide && slide.kind === kind }, t('pp2.kind.' + kind))
          })),
          h('input', {
            type: 'color', title: t('pp2.background'), 'aria-label': t('pp2.background'),
            value: (currentSlide() && currentSlide().background) || '#ffffff', disabled: busy || !hasSlide,
            onchange: function (event: any) { setSlideBackground(String(event.target.value)) },
          }),
          ribbonButton(t('pp2.master'), t('pp2.master'), openMasterDialog, { disabled: busy || !D.deck }),
        ]))
      } else if (D.ribbonTab === 'insert') {
        groups.push(ribbonGroup(t('pp2.insertGroup'), [
          ribbonButton(t('pp2.addText'), t('pp2.addText'), function () { addElement('text') }, { disabled: busy || !hasSlide, icon: 'text', iconFallback: '' }),
          ribbonButton(t('pp2.addRect'), t('pp2.addRect'), function () { addElement('rect') }, { disabled: busy || !hasSlide, icon: 'rect', iconFallback: '' }),
          ribbonButton(t('pp2.addEllipse'), t('pp2.addEllipse'), function () { addElement('ellipse') }, { disabled: busy || !hasSlide, icon: 'ellipse', iconFallback: '' }),
          ribbonButton(t('pp2.addTable'), t('pp2.addTable'), function () { addElement('table') }, { disabled: busy || !hasSlide, icon: 'table', iconFallback: '' }),
          ribbonButton(t('pp2.addChart'), t('pp2.addChart'), openChartDialog, { disabled: busy || !hasSlide, icon: 'table', iconFallback: '' }),
          ribbonButton(t('pp2.moreShapes'), t('pp2.moreShapes'), openShapesDialog, { disabled: busy || !hasSlide, icon: 'rect', iconFallback: '' }),
          ribbonButton(t('pp2.addImage'), t('pp2.addImage'), addImage, { disabled: busy || !hasSlide, icon: 'image', iconFallback: '' }),
        ]))
      } else if (D.ribbonTab === 'animate') {
        groups.push(ribbonGroup(t('pp2.present'), [
          h('select', {
            class: 'pp2-ribbon-select', title: t('pp2.transition'), 'aria-label': t('pp2.transition'),
            value: (currentSlide() && currentSlide().transition) || 'none',
            onchange: function (event: any) {
              if (!currentSlide()) return
              var next = String(event.target.value)
              saveSlide({ transition: next === 'none' ? '' : next })
            },
          }, ['none', 'fade', 'push', 'wipe'].map(function (id: string) {
            return h('option', { value: id, selected: ((currentSlide() && currentSlide().transition) || 'none') === id }, t('pp2.transition.' + id))
          })),
          h('span', { class: 'pp2-ribbon-hint' }, t('pp2.transitionHint')),
          ribbonButton(t('pp2.animations'), t('pp2.animations'), openAnimationDialog, { disabled: busy || !hasSlide }),
          ribbonButton(t('pp2.present'), t('pp2.present'), function () { startPresent(false) }, { disabled: busy || !hasSlide, icon: 'play', iconFallback: '▶' }),
          ribbonButton(t('pp2.presenter'), t('pp2.presenter'), function () { startPresent(true) }, { disabled: busy || !hasSlide, icon: 'play', iconFallback: '▶' }),
        ]))
      } else if (D.ribbonTab === 'ai') {
        groups.push(ribbonGroup(t('pp2.ai'), [
          ribbonButton(t('pp2.aiButton'), t('pp2.aiAgentHint'), function () {
            if (!askHostAi()) toggleLocalAi()
          }, { disabled: busy || !D.deck, icon: 'spark', iconFallback: '' }),
          ribbonButton(t('pp2.aiEdit'), t('pp2.aiEditHint'), openAiEditDialog, { disabled: busy || !D.deck, icon: 'spark', iconFallback: '✦' }),
          ribbonButton(t('pp2.ai'), t('pp2.ai'), toggleLocalAi, { active: D.aiOpen, disabled: busy || !D.deck, icon: 'spark', iconFallback: '' }),
          ribbonButton(t('pp2.checkLayout'), t('pp2.checkLayout'), function () { runPptCheck() }, { disabled: busy || !D.deck, icon: 'search', iconFallback: '' }),
          ribbonButton(t('pp2.fixLayout'), t('pp2.fixLayout'), function () { fixPptLayout() }, { disabled: busy || !D.deck, icon: 'brush', iconFallback: '' }),
        ]))
      }
      return h('div', { class: 'pp2-ribbon-box' }, ribbonTabs(), h('div', { class: 'pp2-ribbon' }, groups))
    }

    /**
     * 放映：画布全屏显示当前页，Esc 或点击退出。
     * 空格 / PageDown 前进，PageUp 后退，方向键左右上下切页；切换效果只是前端的淡入动画。
     */
    function startPresent (presenter?: boolean): void {
      var slide = currentSlide()
      if (!slide) return
      if (presenter !== undefined) D.presenterMode = presenter === true
      var isPresenter = D.presenterMode === true
      var transition = slide.transition || 'none'
      var fade = D.presentFade && transition !== 'none'
      D.presentFade = false
      if (D.presentTimer) { clearInterval(D.presentTimer); D.presentTimer = null }
      var list = slides()
      var index = Math.max(0, slideIndex())
      var nextSlide = list[index + 1] || null
      var nextElements = nextSlide
        ? elementsOf(nextSlide).sort(function (a: any, b: any) { return (Number(a.z) || 0) - (Number(b.z) || 0) })
        : []
      var renderOverlay = function (): void {
        var current = currentSlide()
        if (!current) return
        var notes = isPresenter
          ? h('aside', { class: 'pp2-presenter-panel' },
            h('div', { class: 'pp2-presenter-block' },
              h('strong', null, t('pp2.presenterTimer')),
              h('span', { id: 'pp2-presenter-timer', class: 'pp2-presenter-timer' }, '00:00')),
            h('div', { class: 'pp2-presenter-block' },
              h('strong', null, t('pp2.presenterNotes')),
              h('div', { class: 'pp2-presenter-notes' }, String(current.speakerNotes || '').trim() || t('pp2.presenterNoNotes'))),
            h('div', { class: 'pp2-presenter-block' },
              h('strong', null, t('pp2.presenterNext')),
              nextSlide
                ? h('div', { class: 'pp2-presenter-thumb', style: 'background:' + (nextSlide.background || styleColors().background || '#ffffff') },
                  nextElements.map(thumbElement))
                : h('div', { class: 'muted' }, '—')))
          : null
        var overlay = h('div', {
          class: 'pp2-present' + (isPresenter ? ' pp2-present-mode-presenter' : ''), tabindex: 0,
          onclick: function () { if (!isPresenter) stopPresent() },
          onkeydown: function (event: any) {
            if (event.key === 'Escape') { event.preventDefault(); stopPresent(); return }
            if (event.key === ' ' || event.key === 'Spacebar' || event.key === 'PageDown' || event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'Enter') {
              event.preventDefault(); nextPresent(1); return
            }
            if (event.key === 'PageUp' || event.key === 'ArrowLeft' || event.key === 'ArrowUp' || event.key === 'Backspace') {
              event.preventDefault(); nextPresent(-1)
            }
          },
        },
        h('div', { class: 'pp2-present-stage' },
          h('div', { class: 'pp2-present-slide' },
            h('div', { class: 'pp2-present-canvas' + (fade ? ' pp2-fade' : ''), style: css({ background: current.background || styleColors().background || '#ffffff' }) },
              elementsOf(current).sort(function (a: any, b: any) { return (Number(a.z) || 0) - (Number(b.z) || 0) }).map(elementNode))),
          notes),
        h('div', { class: 'pp2-present-footer' },
          h('span', { class: 'pp2-present-page' }, t('pp2.presentPage', { index: Math.max(0, slideIndex()) + 1, total: slides().length })),
          h('span', { class: 'pp2-present-hint' }, t('pp2.presentHint'))))
        document.body.appendChild(overlay)
        D.presentNode = overlay
        if (isPresenter) {
          var started = Date.now()
          D.presentTimer = setInterval(function () {
            var node = document.getElementById('pp2-presenter-timer')
            if (!node) return
            var seconds = Math.floor((Date.now() - started) / 1000)
            var mins = String(Math.floor(seconds / 60)).padStart(2, '0')
            var secs = String(seconds % 60).padStart(2, '0')
            node.textContent = mins + ':' + secs
          }, 1000)
        }
        overlay.focus()
      }
      renderOverlay()
    }

    function nextPresent(delta: number): void {
      var list = slides()
      var index = slideIndex()
      var next = Math.max(0, Math.min(list.length - 1, index + delta))
      if (next === index || !list[next]) return
      D.slideId = list[next].id
      D.presentFade = true
      render()
      if (D.presentNode && document.body.contains(D.presentNode)) {
        D.presentNode.remove()
        D.presentNode = null
        startPresent(undefined)
      }
    }

    function stopPresent (): void {
      if (D.presentTimer) { clearInterval(D.presentTimer); D.presentTimer = null }
      if (D.presentNode) D.presentNode.remove()
      D.presentNode = null
      D.presenterMode = false
    }

    /** AI 预览 / 应用：dryRun 只显示摘要，应用后刷新整套文档。 */
    function runPptAi (dryRun: boolean): void {
      if (!D.deck || D.busy) return
      var instruction = String(D.aiInstruction || '').trim()
      if (!instruction) { toast(t('pp2.aiNeedInstruction'), 'error'); return }
      D.busy = true
      D.error = ''
      render()
      var body: any = { id: D.deck.id, instruction: instruction, dryRun: dryRun }
      if (D.aiScope === 'slide' && D.slideId) body.slideId = D.slideId
      api('apply', body).then(function (result) {
        if (result && result.deck) applyDeck(result.deck)
        D.aiPreview = Array.isArray(result && result.summary) ? result.summary : []
        if (result && Array.isArray(result.issues)) {
          D.checkIssues = result.issues
          D.checkCounts = null
          D.checkDone = true
        }
        if (!dryRun) toast(t('pp2.aiApplied'), 'ok')
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    /** 调用后端检查版式，把问题展示在 AI 侧栏；点击问题可定位到页与元素。 */
    function runPptCheck (): void {
      if (!D.deck || D.busy) return
      var deckId = D.deck.id
      D.busy = true
      D.error = ''
      render()
      api('check', { id: deckId }).then(function (result) {
        if (!D.deck || D.deck.id !== deckId) return
        D.checkIssues = result && Array.isArray(result.issues) ? result.issues : []
        D.checkCounts = result && result.counts ? result.counts : null
        D.checkDone = true
        D.aiOpen = true
        var counts = D.checkCounts || { error: 0, warning: 0, info: 0 }
        toast(D.checkIssues.length ? t('office.issueCount', { errors: counts.error || 0, warnings: counts.warning || 0, infos: counts.info || 0 }) : t('office.noIssues'), D.checkIssues.length ? 'error' : 'ok')
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    /** 按后端返回的 suggest 一键修复版式，可撤销。 */
    function fixPptLayout (): void {
      if (!D.deck || D.busy) return
      var deckId = D.deck.id
      D.busy = true
      D.error = ''
      render()
      api('fix', { id: deckId }).then(function (result) {
        if (!D.deck || D.deck.id !== deckId) return
        if (result && result.deck) applyDeck(result.deck)
        D.checkIssues = result && Array.isArray(result.issues) ? result.issues : []
        D.checkCounts = null
        D.checkDone = true
        D.aiOpen = true
        var fixed = result && Array.isArray(result.fixed) ? result.fixed.length : 0
        toast(fixed ? t('pp2.fixDone', { count: fixed }) : t('pp2.fixNone'), fixed ? 'ok' : 'info')
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        render()
      })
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
            h('button', { class: 'btn small ghost', disabled: D.busy, onclick: function () { runPptCheck() } }, t('office.recheck')),
            h('button', { class: 'btn small ghost', disabled: D.busy, onclick: function () { fixPptLayout() } }, t('pp2.fixLayout')))),
        h('div', { class: 'office-check-counts' }, t('office.issueCount', { errors: counts.error || 0, warnings: counts.warning || 0, infos: counts.info || 0 })),
        issues.length
          ? h('div', { class: 'office-check-list' }, issues.slice(0, 12).map(function (issue: any) {
            return h('button', {
              class: 'office-check-row office-level-' + String(issue.level || 'info'),
              disabled: D.busy || !issue.slideId,
              title: issue.message || '',
              onclick: function () {
                if (!issue.slideId) return
                D.slideId = String(issue.slideId)
                D.selected = issue.elementId ? String(issue.elementId) : ''
                D.editingElement = ''
                render()
              },
            }, h('span', { class: 'office-check-code' }, String(issue.path || '')), h('span', null, String(issue.message || '')))
          }))
          : h('div', { class: 'muted' }, t('office.noIssues')))
    }

    /** 生成整套初稿：主题 + 页数，AI 新建页面后保留可用页面。 */
    function generateDeck (): void {
      if (!D.deck || D.busy) return
      D.busy = true
      D.error = ''
      render()
      api('generate', {
        id: D.deck.id,
        topic: String(D.aiTopic || '').trim() || undefined,
        pageTarget: Number(D.aiPages) || undefined,
        instruction: String(D.aiInstruction || '').trim() || undefined,
      }).then(function (result) {
        if (result && result.deck) applyDeck(result.deck)
        D.checkIssues = result && Array.isArray(result.issues) ? result.issues : []
        D.checkCounts = null
        D.checkDone = true
        var failures = result && Array.isArray(result.failures) ? result.failures : []
        toast(failures.length ? t('pp2.aiPartial', { count: failures.length }) : t('pp2.aiGenerated'), failures.length ? 'error' : 'ok')
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    /** 把当前指令加入队列，稍后按需逐条执行。 */
    function addAiQueue (): void {
      var instruction = String(D.aiInstruction || '').trim()
      if (!instruction) { toast(t('pp2.aiNeedInstruction'), 'error'); return }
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
                runPptAi(false)
              },
            }, t('office.queueRun')),
            h('button', {
              class: 'btn small ghost', 'aria-label': t('common.delete'), disabled: D.busy,
              onclick: function () { D.aiQueue.splice(index, 1); render() },
            }, '×'))
        }))
    }

    function aiPanel (): any {
      if (!D.aiOpen) return null
      var chips = [
        { key: 'pp2.chipBeautify', prompt: '美化当前页：统一字体与配色，调整层级和间距，避免元素重叠与越界。' },
        { key: 'pp2.chipShorten', prompt: '精简当前页文字：保留结论与关键数字，删掉重复和空话。' },
        { key: 'pp2.chipStructure', prompt: '给当前页补一个清晰的结构：标题、三到五条要点与一句结论。' },
      ]
      return h('aside', { class: 'pp2-ai' },
        h('h4', null, t('pp2.aiTitle')),
        h('div', { class: 'office-quick-prompts', role: 'group', 'aria-label': t('office.quickPrompts') }, chips.map(function (chip: any) {
          return h('button', { class: 'office-chip', type: 'button', disabled: D.busy, onclick: function () { D.aiInstruction = chip.prompt; render() } }, t(chip.key))
        })),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('pp2.aiInstruction')),
          h('textarea', {
            rows: 3, value: D.aiInstruction,
            oninput: function (event: any) { D.aiInstruction = event.target.value },
          })),
        h('div', { class: 'row' },
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('pp2.aiScope')),
            h('select', { onchange: function (event: any) { D.aiScope = event.target.value } },
              h('option', { value: 'slide', selected: D.aiScope === 'slide' }, t('pp2.aiScopeSlide')),
              h('option', { value: 'deck', selected: D.aiScope === 'deck' }, t('pp2.aiScopeDeck'))))),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn small', disabled: D.busy, onclick: function () { runPptAi(true) } }, t('pp2.aiPreview')),
          h('button', { class: 'btn small primary', disabled: D.busy, onclick: function () { runPptAi(false) } }, t('pp2.aiApply')),
          h('button', { class: 'btn small', disabled: D.busy, onclick: addAiQueue }, t('office.queueAdd'))),
        D.aiPreview && D.aiPreview.length
          ? h('div', { class: 'pp2-ai-summary' }, D.aiPreview.map(function (line: string) { return h('div', null, line) }))
          : null,
        issueBox(),
        aiQueueBox(),
        h('hr'),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('pp2.aiTopic')),
          h('input', { type: 'text', value: D.aiTopic, oninput: function (event: any) { D.aiTopic = event.target.value } })),
        h('div', { class: 'row' },
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('pp2.aiPages')),
            h('input', { type: 'number', value: D.aiPages, class: 'w-130', oninput: function (event: any) { D.aiPages = event.target.value } })),
          h('button', { class: 'btn small primary', disabled: D.busy, onclick: generateDeck }, t('pp2.aiGenerate'))),
        revisionsBox())
    }

    /** AI 修订历史：每条是一次可撤销的 AI 修改，回退即撤销一步。 */
    function revisionsBox (): any {
      var list = Array.isArray(D.revisions) ? D.revisions : []
      return h('div', { class: 'pp2-ai-history' },
        h('div', { class: 'pp2-ai-history-head' },
          h('strong', null, t('pp2.aiHistory')),
          h('button', { class: 'btn small ghost', onclick: loadRevisions }, t('common.refresh'))),
        list.length
          ? list.map(function (item: any, index: number) {
            return h('div', { class: 'pp2-ai-history-row' },
              h('span', { class: 'ellipsis', title: item.label }, String(index + 1) + '. ' + String(item.label || '')),
              h('button', { class: 'btn small', disabled: D.busy, onclick: revertRevision }, t('pp2.aiRevert')))
          })
          : h('div', { class: 'muted' }, t('pp2.aiHistoryEmpty')))
    }

    function loadRevisions (): void {
      if (!D.deck) return
      api('revisions', { id: D.deck.id }).then(function (rows) {
        D.revisions = Array.isArray(rows) ? rows : []
        render()
      }).catch(reportError)
    }

    /** 回退最近一次 AI 修改：撤销栈是线性的，只能从最新一步开始退。 */
    function revertRevision (): void {
      if (!D.deck) return
      act('undo')
      setTimeout(loadRevisions, 50)
    }

    /** 缩略图里的单个元素：只画静态外观，不带交互，字号按缩略图宽度等比。 */
    function thumbElement (element: any): any {
      if (!element) return null
      var style: any = {
        position: 'absolute', boxSizing: 'border-box',
        left: ((Number(element.x) || 0) / 960 * 100) + '%',
        top: ((Number(element.y) || 0) / 540 * 100) + '%',
        width: (Math.max(4, Number(element.w) || 0) / 960 * 100) + '%',
        height: (Math.max(4, Number(element.h) || 0) / 540 * 100) + '%',
        overflow: 'hidden',
      }
      if (element.rotation) style.transform = 'rotate(' + Number(element.rotation) + 'deg)'
      if (element.type === 'image') {
        return h('img', {
          style: css(style), alt: '',
          src: 'data:' + String(element.mime || 'image/png') + ';base64,' + String(element.base64 || ''),
        })
      }
      if (element.type === 'shape') {
        var shape = element.shape || 'rect'
        Object.assign(style, shapeVisual(shape))
        style.background = shape === 'line' ? 'transparent' : (element.fill || 'transparent')
        if (shape === 'line') style.borderTop = '2px solid ' + String(element.stroke || '#333')
        else if (Number(element.strokeWidth) && !SHAPE_CLIPS[shape]) style.border = String(Number(element.strokeWidth)) + 'px solid ' + String(element.stroke || '#333')
        return h('div', { style: css(style) })
      }
      if (element.type === 'chart') {
        style.background = 'transparent'
        return h('div', { style: css(style) }, chartView(element, true))
      }
      if (element.type === 'table') {
        var tableRows = Array.isArray(element.rows) ? element.rows : []
        style.background = (element.style && element.style.fill) || '#ffffff'
        style.color = (element.style && element.style.color) || '#111'
        style.fontSize = 'max(4px, ' + (Math.max(6, Number(element.style && element.style.fontSize) || 14) * 0.14) + 'px)'
        style.lineHeight = '1.25'
        style.whiteSpace = 'pre-wrap'
        style.border = '1px solid #cbd5e1'
        return h('div', { style: css(style) }, tableRows.map(function (row: any) { return Array.isArray(row) ? row.join(' | ') : '' }).join('\n'))
      }
      var text = element.style || {}
      style.color = text.color || '#111'
      style.background = text.fill || 'transparent'
      style.fontFamily = text.fontFamily || undefined
      // 缩略图宽约 140px：字号按 960 画布到缩略图的同一比例缩小。
      style.fontSize = 'max(4px, ' + (Math.max(6, Number(text.fontSize) || 18) * 0.14) + 'px)'
      style.fontWeight = text.bold ? '700' : '400'
      style.fontStyle = text.italic ? 'italic' : 'normal'
      style.textDecoration = text.underline ? 'underline' : 'none'
      style.textAlign = text.align || 'left'
      style.lineHeight = '1.2'
      style.whiteSpace = 'pre-wrap'
      style.wordBreak = 'break-word'
      return h('div', { style: css(style) }, String(element.text || ''))
    }

    /** 缩略图：按 16:9 缩小的真实预览（背景 + 按 z 排序的元素），不是只显示标题。 */
    function slideThumb (slide: any): any {
      var colors = styleColors()
      return h('div', {
        class: 'pp2-thumb',
        style: css({ background: (slide && slide.background) || colors.background || '#ffffff' }),
      }, elementsOf(slide)
        .sort(function (a: any, b: any) { return (Number(a.z) || 0) - (Number(b.z) || 0) })
        .map(thumbElement)
        .filter(Boolean))
    }

    /** 左侧栏：缩略图 / 大纲两种视图，与 Office 的切换一致。 */
    function slideStrip (): any {
      var list = slides()
      var isOutline = D.leftView === 'outline'
      var hasSlide = Boolean(currentSlide())
      var busy = D.busy
      return h('div', { class: 'pp2-strip' },
        h('div', { class: 'pp2-strip-tabs' },
          h('button', { class: 'pp2-strip-tab' + (!isOutline ? ' active' : ''), onclick: function () { D.leftView = 'thumbs'; render() } }, t('pp2.viewThumbs')),
          h('button', { class: 'pp2-strip-tab' + (isOutline ? ' active' : ''), onclick: function () { D.leftView = 'outline'; render() } }, t('pp2.viewOutline'))),
        h('div', { class: 'pp2-slide-actions', role: 'toolbar', 'aria-label': t('pp2.slides') },
          h('button', { class: 'pp2-slide-action', title: t('pp2.addSlide'), 'aria-label': t('pp2.addSlide'), disabled: busy || !D.deck, onclick: addSlide }, iconOr('plus', '+')),
          h('button', { class: 'pp2-slide-action', title: t('pp2.duplicateSlide'), 'aria-label': t('pp2.duplicateSlide'), disabled: busy || !hasSlide, onclick: function () { if (D.slideId) act('slide/duplicate', { slideId: D.slideId }) } }, iconOr('duplicate', '⧉')),
          h('button', { class: 'pp2-slide-action', title: t('pp2.removeSlide'), 'aria-label': t('pp2.removeSlide'), disabled: busy || !hasSlide, onclick: removeSlide }, iconOr('trash', '🗑')),
          h('button', { class: 'pp2-slide-action', title: t('pp2.moveUp'), 'aria-label': t('pp2.moveUp'), disabled: busy || !hasSlide, onclick: function () { act('slide/move', { slideId: D.slideId, direction: 'up' }) } }, iconOr('arrowUp', '↑')),
          h('button', { class: 'pp2-slide-action', title: t('pp2.moveDown'), 'aria-label': t('pp2.moveDown'), disabled: busy || !hasSlide, onclick: function () { act('slide/move', { slideId: D.slideId, direction: 'down' }) } }, iconOr('arrowDown', '↓'))),
        isOutline
          ? h('div', { class: 'pp2-outline-wrap' },
            h('div', { class: 'pp2-outline-tools' },
              h('button', {
                class: 'btn small', disabled: busy || !D.deck,
                title: t('pp2.outlineImportTitle'),
                onclick: function () {
                  if (!D.deck) return
                  var raw = window.prompt(t('pp2.outlineImportHint'), '')
                  if (!raw || !raw.trim()) return
                  importOutlineIntoDeck(raw)
                },
              }, t('pp2.outlineImport'))),
            h('div', { class: 'pp2-outline-list' }, list.map(function (slide: any, index: number) {
              var level = slide && slide.kind === 'section' ? 1 : 0
              return h('button', {
                class: 'pp2-outline-item' + (slide && slide.id === D.slideId ? ' active' : '') + (level ? ' level1' : ''),
                onclick: function () { D.slideId = slide.id; render() },
              }, String(index + 1) + '. ' + (slideText(slide) || t('pp2.emptySlide')))
            })))
          : list.map(function (slide: any, index: number) {
            return h('button', {
              class: 'pp2-strip-thumb' + (slide && slide.id === D.slideId ? ' active' : ''),
              title: slideText(slide) || t('pp2.emptySlide'),
              draggable: 'true',
              onclick: function () { D.slideId = slide.id; render() },
              ondragstart: function (event: any) {
                D.dragSlideId = slide.id
                if (event.dataTransfer) {
                  try { event.dataTransfer.setData('text/plain', slide.id) } catch (error) { /* 忽略不支持的环境 */ }
                  event.dataTransfer.effectAllowed = 'move'
                }
              },
              ondragover: function (event: any) {
                if (!D.dragSlideId || D.dragSlideId === slide.id) return
                if (event.preventDefault) event.preventDefault()
              },
              ondrop: function (event: any) {
                if (event.preventDefault) event.preventDefault()
                if (event.stopPropagation) event.stopPropagation()
                var source = D.dragSlideId
                D.dragSlideId = ''
                if (source && source !== slide.id) act('slide/reorder', { slideId: source, targetId: slide.id, position: 'before' })
              },
              ondragend: function () { D.dragSlideId = '' },
            },
            slideThumb(slide),
            h('span', { class: 'pp2-strip-index' }, String(index + 1)))
          }))
    }

    /** 当前风格：配色与字体取自 ppt/styles 列表，找不到就用默认值。 */
    function currentStyle (): any {
      var styles = D.styles || []
      var deck = D.deck || {}
      for (var i = 0; i < styles.length; i += 1) if (styles[i].id === deck.styleId) return styles[i]
      return styles[0] || {}
    }

    function styleColors (): any {
      var style = currentStyle()
      var colors = Object.assign({}, (style && style.colors) || {})
      var master = D.deck && D.deck.master ? D.deck.master : null
      if (master && master.background) colors.background = master.background
      if (master && master.accentColor) colors.accent = master.accentColor
      if (master && master.primaryColor) colors.primary = master.primaryColor
      if (master && master.secondaryColor) colors.secondary = master.secondaryColor
      if (master && master.textColor) colors.text = master.textColor
      return colors
    }

    function elementsOf (slide: any): any[] {
      return slide && Array.isArray(slide.elements) ? slide.elements.slice() : []
    }

    function elementById (id: string): any {
      var list = elementsOf(currentSlide())
      for (var i = 0; i < list.length; i += 1) if (list[i] && list[i].id === id) return list[i]
      return null
    }

    /** 元素几何：960x540 逻辑坐标换算成百分比，画布缩放时整体等比。 */
    function elementBox (element: any): any {
      var percent = function (value: number, total: number): string { return (value / total * 100) + '%' }
      return {
        left: percent(Number(element.x) || 0, 960),
        top: percent(Number(element.y) || 0, 540),
        width: percent(Math.max(8, Number(element.w) || 0), 960),
        height: percent(Math.max(8, Number(element.h) || 0), 540),
        transform: element.rotation ? 'rotate(' + Number(element.rotation) + 'deg)' : undefined,
        zIndex: String(Number(element.z) || 0),
      }
    }

    /** 字号随画布缩放：以容器宽度为基准的 cqw 单位。 */
    function scaledFont (size: number): string {
      return (Math.max(6, size) / 960 * 100) + 'cqw'
    }

    /**
     * 自动适配字号：按元素宽度与高度估算能放下的最大字号。
     *
     * 中文按 1 字号宽、拉丁按 0.55，行高按 1.35 估算；结果限定在 8-96 之间。
     * 这是估算而不是测量（画布可能尚未布局），因此只在用户点“适配字号”时应用。
     */
    function fitFontSize (element: any): number {
      var text = String(element.text || '')
      var width = Math.max(8, Number(element.w) || 0)
      var height = Math.max(8, Number(element.h) || 0)
      var requested = Math.max(8, Number(element.style && element.style.fontSize) || 18)
      var lines = text.split('\n').length || 1
      var longest = text.split('\n').reduce(function (max: number, line: string) {
        var units = 0
        for (var i = 0; i < line.length; i += 1) units += /[\u4e00-\u9fff]/.test(line.charAt(i)) ? 1 : 0.55
        return Math.max(max, units)
      }, 1)
      var byWidth = width / Math.max(1, longest)
      var byHeight = height / (lines * 1.35)
      return Math.max(8, Math.min(96, Math.floor(Math.min(requested, byWidth, byHeight))))
    }

    /** 对当前页的所有文本元素做字号适配并保存。 */
    function fitAllFonts (): void {
      var slide = currentSlide()
      if (!slide) return
      var changed = false
      var elements = elementsOf(slide).map(function (element: any) {
        if (!element || element.type !== 'text') return element
        var size = fitFontSize(element)
        if (size === Number(element.style && element.style.fontSize)) return element
        changed = true
        return Object.assign({}, element, { style: Object.assign({}, element.style || {}, { fontSize: size }) })
      })
      if (changed) saveElements(elements)
      else toast(t('pp2.fitNoChange'), 'ok')
    }

    var SHAPE_CLIPS: Record<string, string> = {
      triangle: 'polygon(50% 0,100% 100%,0 100%)',
      diamond: 'polygon(50% 0,100% 50%,50% 100%,0 50%)',
      hexagon: 'polygon(25% 0,75% 0,100% 50%,75% 100%,25% 100%,0 50%)',
      pentagon: 'polygon(50% 0,100% 38%,82% 100%,18% 100%,0 38%)',
      star: 'polygon(50% 0,61% 35%,98% 35%,68% 57%,79% 91%,50% 70%,21% 91%,32% 57%,2% 35%,39% 35%)',
      arrow: 'polygon(0 25%,65% 25%,65% 0,100% 50%,65% 100%,65% 75%,0 75%)',
      chevron: 'polygon(0 0,75% 0,100% 50%,75% 100%,0 100%,25% 50%)',
      parallelogram: 'polygon(20% 0,100% 0,80% 100%,0 100%)',
      trapezoid: 'polygon(20% 0,80% 0,100% 100%,0 100%)',
    }

    function shapeVisual (shape: string): any {
      if (shape === 'ellipse') return { borderRadius: '50%' }
      if (shape === 'roundRect') return { borderRadius: '16%' }
      if (shape === 'cloud') return { borderRadius: '50% 40% 55% 45%' }
      if (SHAPE_CLIPS[shape]) return { clipPath: SHAPE_CLIPS[shape] }
      return {}
    }

    function chartView (element: any, compact?: boolean): any {
      var series = Array.isArray(element.series) ? element.series : []
      var categories = Array.isArray(element.categories) ? element.categories : []
      var values = series[0] && Array.isArray(series[0].values) ? series[0].values : []
      var max = Math.max(1, Math.max.apply(null, values.map(function (value: number) { return Math.abs(Number(value) || 0) })))
      var palette = ['#4472c4', '#ed7d31', '#70ad47', '#7030a0', '#ffc000', '#00b0f0']
      var content: any
      if (element.chartType === 'pie' || element.chartType === 'doughnut') {
        var total = Math.max(1, values.reduce(function (sum: number, value: number) { return sum + Math.abs(Number(value) || 0) }, 0))
        var stops: string[] = []
        var offset = 0
        values.forEach(function (value: number, index: number) {
          var span = Math.abs(Number(value) || 0) / total * 360
          stops.push(palette[index % palette.length] + ' ' + offset + 'deg ' + (offset + span) + 'deg')
          offset += span
        })
        content = h('div', {
          class: 'pp2-chart-pie',
          style: 'background:conic-gradient(' + (stops.join(',') || '#e5e7eb 0deg 360deg') + ');' + (element.chartType === 'doughnut' ? 'mask:radial-gradient(circle,transparent 45%,#000 46%);-webkit-mask:radial-gradient(circle,transparent 45%,#000 46%);' : ''),
        })
      } else {
        content = h('div', { class: 'pp2-chart-bars' }, values.map(function (value: number, index: number) {
          return h('div', { class: 'pp2-chart-bar-col', title: String(categories[index] || index + 1) + ': ' + value },
            h('span', {
              class: 'pp2-chart-bar',
              style: 'height:' + Math.max(3, Math.round(Math.abs(Number(value) || 0) / max * 100)) + '%;background:' + palette[index % palette.length],
            }),
            compact ? null : h('span', { class: 'pp2-chart-label' }, String(categories[index] || '')))
        }))
      }
      return h('div', { class: 'pp2-chart' },
        h('div', { class: 'pp2-chart-title' }, String(element.title || '')),
        content)
    }

    /** 单个元素：文本 / 形状 / 图片；点击选中。 */
    function elementNode (element: any): any {
      var selected = D.selected === element.id
      var base = elementBox(element)
      var classes = 'pp2-element pp2-element-' + String(element.type || 'shape') + (selected ? ' pp2-element-selected' : '')
      var onclick = function (event: any) {
        event.stopPropagation()
        if (D.editingElement === element.id) return
        // 文本元素：已选中时再次单击直接进入编辑，不必依赖双击（单击会重绘节点，dblclick 可能落空）。
        if (D.selected === element.id && element.type === 'text') { startEdit(element.id); return }
        D.selected = element.id
        render()
      }
      // 文本元素按下先准备拖动，位移超过阈值才真正拖动；否则交给 click 选中或进入编辑，
      // 避免 mousedown 里的 preventDefault / 拖动监听吞掉点击。其它元素保持原行为。
      var onmousedown = function (event: any) {
        if (event.button !== 0 || D.editingElement === element.id) return
        event.stopPropagation()
        if (element.type === 'text') { startElementDrag(event, element, 'move', true); return }
        event.preventDefault()
        D.selected = element.id
        startElementDrag(event, element, 'move')
      }
      if (element.type === 'text' && D.editingElement === element.id) {
        var editStyle = element.style || {}
        return h('textarea', {
          id: 'pp2-edit-' + element.id,
          class: 'pp2-element-edit', style: css(Object.assign({}, base, {
            color: editStyle.color || '#111',
            fontFamily: editStyle.fontFamily || undefined,
            fontSize: scaledFont(Number(editStyle.fontSize) || 18),
            fontWeight: editStyle.bold ? '700' : '400',
            textAlign: editStyle.align || 'left',
          })),
          value: D.editText,
          oninput: function (event: any) { D.editText = event.target.value },
          onblur: commitEdit,
          onclick: function (event: any) { event.stopPropagation() },
          onmousedown: function (event: any) { event.stopPropagation() },
          onkeydown: function (event: any) {
            if (event.key === 'Escape') { event.preventDefault(); cancelEdit() }
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); commitEdit() }
          },
        })
      }
      if (element.type === 'text') {
        var style = element.style || {}
        return h('div', {
          class: classes, style: css(Object.assign({}, base, {
            color: style.color || '#111',
            background: style.fill || 'transparent',
            fontFamily: style.fontFamily || undefined,
            fontSize: scaledFont(Number(style.fontSize) || 18),
            fontWeight: style.bold ? '700' : '400',
            fontStyle: style.italic ? 'italic' : 'normal',
            textDecoration: style.underline ? 'underline' : 'none',
            textAlign: style.align || 'left',
            whiteSpace: 'pre-wrap',
          })),
          onclick: onclick, onmousedown: onmousedown, ondblclick: function (event: any) { event.stopPropagation(); startEdit(element.id) },
        }, String(element.text || ''),
        selected ? h('span', { class: 'pp2-resize-handle', onmousedown: function (event: any) { event.stopPropagation(); event.preventDefault(); startElementDrag(event, element, 'resize') } }) : null)
      }
      if (element.type === 'image') {
        return h('img', {
          class: classes, style: css(base), alt: '', onclick: onclick, onmousedown: onmousedown,
          src: 'data:' + String(element.mime || 'image/png') + ';base64,' + String(element.base64 || ''),
        })
      }
      if (element.type === 'table') {
        var tableStyle = element.style || {}
        var tableRows = Array.isArray(element.rows) ? element.rows : []
        var tableCols = Math.max(1, tableRows.reduce(function (max: number, row: any) {
          return Math.max(max, Array.isArray(row) ? row.length : 0)
        }, 0))
        var headerRow = tableStyle.headerRow !== false
        var cellSize = scaledFont(Number(tableStyle.fontSize) || 14)
        return h('div', {
          class: classes + ' pp2-element-table',
          style: css(Object.assign({}, base, {
            display: 'grid',
            gridTemplateColumns: 'repeat(' + tableCols + ', minmax(0, 1fr))',
            gridAutoRows: 'minmax(0, 1fr)',
            overflow: 'hidden',
            background: tableStyle.fill || '#ffffff',
            color: tableStyle.color || '#1a1a1a',
            fontSize: cellSize,
            textAlign: tableStyle.align || 'left',
          })),
          onclick: onclick, onmousedown: onmousedown,
          ondblclick: function (event: any) { event.stopPropagation(); openTableEditor(element.id) },
        }, tableRows.map(function (row: any, rowIndex: number) {
          var cells = Array.isArray(row) ? row : []
          return Array.from({ length: tableCols }, function (_, columnIndex: number) {
            var isHeader = headerRow && rowIndex === 0
            return h('div', {
              class: 'pp2-table-cell' + (isHeader ? ' pp2-table-head' : ''),
              style: css({
                padding: '4px 6px',
                border: '1px solid ' + String(tableStyle.borderColor || '#cbd5e1'),
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'pre-wrap',
                background: isHeader ? String(tableStyle.headerFill || '#eef2f6') : (tableStyle.fill || '#ffffff'),
                fontWeight: isHeader ? '700' : '400',
                display: 'flex', alignItems: 'center',
              }),
            }, String(cells[columnIndex] ?? ''))
          })
        }),
        selected ? h('span', { class: 'pp2-resize-handle', onmousedown: function (event: any) { event.stopPropagation(); event.preventDefault(); startElementDrag(event, element, 'resize') } }) : null)
      }
      if (element.type === 'chart') {
        return h('div', {
          class: classes + ' pp2-element-chart',
          style: css(Object.assign({}, base, { background: 'transparent', overflow: 'hidden' })),
          onclick: onclick, onmousedown: onmousedown,
        }, chartView(element, true),
        selected ? h('span', { class: 'pp2-resize-handle', onmousedown: function (event: any) { event.stopPropagation(); event.preventDefault(); startElementDrag(event, element, 'resize') } }) : null)
      }
      var shape = element.shape || 'rect'
      return h('div', {
        class: classes, style: css(Object.assign({}, base, shapeVisual(shape), {
          background: shape === 'line' ? 'transparent' : (element.fill || 'transparent'),
          border: shape === 'line'
            ? '2px solid ' + String(element.stroke || '#333')
            : (Number(element.strokeWidth) && !SHAPE_CLIPS[shape] ? String(Number(element.strokeWidth)) + 'px solid ' + String(element.stroke || '#333') : undefined),
        })),
        onclick: onclick, onmousedown: onmousedown,
      }, selected ? h('span', { class: 'pp2-resize-handle', onmousedown: function (event: any) { event.stopPropagation(); event.preventDefault(); startElementDrag(event, element, 'resize') } }) : null)
    }

    /** 清除拖拽时显示的智能参考线。 */
    function clearSmartGuides (canvasNode: any): void {
      if (!canvasNode || !canvasNode.querySelectorAll) return
      var nodes = canvasNode.querySelectorAll('.pp2-smart-guide')
      for (var i = 0; i < nodes.length; i += 1) if (nodes[i].parentNode) nodes[i].parentNode.removeChild(nodes[i])
    }

    /** 在画布上绘制水平 / 垂直参考线（按 960×540 百分比定位）。 */
    function paintSmartGuides (canvasNode: any, guideX: number | null, guideY: number | null): void {
      clearSmartGuides(canvasNode)
      if (!canvasNode || !canvasNode.appendChild) return
      if (guideX !== null) {
        canvasNode.appendChild(h('span', { class: 'pp2-smart-guide pp2-smart-guide-v', style: 'left:' + (guideX / 960 * 100) + '%', 'aria-hidden': 'true' }))
      }
      if (guideY !== null) {
        canvasNode.appendChild(h('span', { class: 'pp2-smart-guide pp2-smart-guide-h', style: 'top:' + (guideY / 540 * 100) + '%', 'aria-hidden': 'true' }))
      }
    }

    /** 拖动吸附：与其他元素或画布中线/边缘对齐，阈值 6px。 */
    function snapElementPosition (
      slide: any,
      element: any,
      rawX: number,
      rawY: number,
    ): { x: number; y: number; guideX: number | null; guideY: number | null } {
      var targetsX = [0, 480, 960]
      var targetsY = [0, 270, 540]
      elementsOf(slide).forEach(function (other: any) {
        if (!other || other.id === element.id) return
        var ox = Number(other.x) || 0
        var oy = Number(other.y) || 0
        var ow = Number(other.w) || 0
        var oh = Number(other.h) || 0
        targetsX.push(ox, ox + ow / 2, ox + ow)
        targetsY.push(oy, oy + oh / 2, oy + oh)
      })
      var threshold = 6
      var snapAxis = function (start: number, size: number, targets: number[]): { value: number; guide: number | null } {
        var edges = [start, start + size / 2, start + size]
        var bestAbs = threshold + 1
        var bestDelta = 0
        var bestGuide: number | null = null
        edges.forEach(function (edge) {
          targets.forEach(function (target) {
            var delta = target - edge
            if (Math.abs(delta) <= threshold && Math.abs(delta) < bestAbs) {
              bestAbs = Math.abs(delta)
              bestDelta = delta
              bestGuide = target
            }
          })
        })
        return bestGuide !== null ? { value: start + bestDelta, guide: bestGuide } : { value: start, guide: null }
      }
      var sx = snapAxis(rawX, Number(element.w) || 0, targetsX)
      var sy = snapAxis(rawY, Number(element.h) || 0, targetsY)
      return { x: sx.value, y: sy.value, guideX: sx.guide, guideY: sy.guide }
    }

    /**
     * 拖动 / 缩放元素：按画布实际像素与 960x540 逻辑坐标的比例换算位移。
     * 松手后排队保存整页，过程中只改本地模型以便即时反馈。
     */
    function startElementDrag (event: any, element: any, mode: string, defer?: boolean): void {
      var canvasNode = document.querySelector('.pp2-canvas') as any
      var scale = canvasNode && canvasNode.getBoundingClientRect ? (canvasNode.getBoundingClientRect().width || 960) / 960 : 1
      var startX = Number(event.clientX) || 0
      var startY = Number(event.clientY) || 0
      var origin = { x: Number(element.x) || 0, y: Number(element.y) || 0, w: Number(element.w) || 0, h: Number(element.h) || 0 }
      var slide = currentSlide()
      if (!slide) return
      // 拖动前快照：move 会就地改 element（也在 slide.elements 里），保存补丁需要旧值做差异。
      var before = elementsOf(slide).map(function (item: any) { return item ? Object.assign({}, item) : item })
      var dragging = !defer
      var move = function (moveEvent: any): void {
        var rawX = (Number(moveEvent.clientX) || 0) - startX
        var rawY = (Number(moveEvent.clientY) || 0) - startY
        // 延迟模式：位移不足 3px 仍视为点击，不进入拖动，也不阻止 click 进入编辑。
        if (!dragging) {
          if (Math.abs(rawX) < 3 && Math.abs(rawY) < 3) return
          dragging = true
          D.selected = element.id
          render()
        }
        var dx = rawX / (scale || 1)
        var dy = rawY / (scale || 1)
        var guideX: number | null = null
        var guideY: number | null = null
        if (mode === 'resize') {
          element.w = Math.max(16, Math.min(960, Math.round(origin.w + dx)))
          element.h = Math.max(16, Math.min(540, Math.round(origin.h + dy)))
        } else {
          var snapped = snapElementPosition(slide, element, origin.x + dx, origin.y + dy)
          guideX = snapped.guideX
          guideY = snapped.guideY
          element.x = Math.max(0, Math.min(960 - (element.w || 0), Math.round(snapped.x)))
          element.y = Math.max(0, Math.min(540 - (element.h || 0), Math.round(snapped.y)))
        }
        paintSmartGuides(canvasNode, guideX, guideY)
        var node = document.querySelector('.pp2-element-selected') as any
        if (node) {
          node.style.left = ((element.x / 960) * 100) + '%'
          node.style.top = ((element.y / 540) * 100) + '%'
          node.style.width = ((element.w / 960) * 100) + '%'
          node.style.height = ((element.h / 540) * 100) + '%'
        }
      }
      var up = function (): void {
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        clearSmartGuides(canvasNode)
        if (!dragging) return
        var elements = before.map(function (item: any) {
          return item && item.id === element.id ? Object.assign({}, item, { x: element.x, y: element.y, w: element.w, h: element.h }) : item
        })
        if (D.nudgeTimer) clearTimeout(D.nudgeTimer)
        D.nudgePending = function () {
          var patch = elementPatch(before, elements)
          if (!patch.removeElementIds && !patch.updateElements && !patch.addElements && !patch.order) return Promise.resolve()
          return saveSlide(patch)
        }
        D.nudgeTimer = setTimeout(function () { D.nudgeTimer = null; runNudge() }, 400)
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    }

    /** 进入内联文本编辑：单击已选中的文本或双击文本后换成 textarea，失焦或 Ctrl+Enter 提交。 */
    function startEdit (elementId: string): void {
      var element = elementById(elementId)
      if (!element || element.type !== 'text') return
      D.selected = elementId
      D.editingElement = elementId
      D.editText = String(element.text || '')
      render()
      var node = document.getElementById('pp2-edit-' + elementId) as any
      if (node) {
        node.focus()
        if (typeof node.select === 'function') node.select()
      }
    }

    /** 提交内联编辑：改写该元素的 text 并整页保存（只带差异补丁）。 */
    function commitEdit (): Promise<void> {
      var elementId = D.editingElement
      if (!elementId) return Promise.resolve()
      var text = String(D.editText)
      D.editingElement = ''
      var slide = currentSlide()
      if (!slide) { render(); return Promise.resolve() }
      var before = elementsOf(slide)
      var elements = before.map(function (element: any) {
        return element && element.id === elementId ? Object.assign({}, element, { text: text }) : element
      })
      var patch = elementPatch(before, elements)
      if (!patch.removeElementIds && !patch.updateElements && !patch.addElements && !patch.order) { render(); return Promise.resolve() }
      if (D.busy) { render(); return Promise.resolve() }
      return saveSlide(patch)
    }

    function cancelEdit (): void {
      D.editingElement = ''
      D.editText = ''
      render()
    }

    /** 保存当前页的补丁（元素、备注、背景、页型）并刷新整套文档；返回保存完成的 Promise。 */
    function saveSlide (patch: any): Promise<void> {
      var slide = currentSlide()
      if (!slide || D.busy) return Promise.resolve()
      D.busy = true
      // 立即重绘以退出编辑态 / 禁用按钮，响应回来后由 finally 再刷新整套文档。
      render()
      var payload: any = { id: D.deck.id, slideId: slide.id }
      Object.keys(patch || {}).forEach(function (key) { payload[key] = patch[key] })
      var pending: Promise<void> = api('slide/update', payload).then(function (deck) {
        applyDeck(deck)
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
      }).finally(function () {
        D.busy = false
        if (D.savePromise === pending) D.savePromise = null
        render()
      })
      D.savePromise = pending
      return pending
    }

    /**
     * 两版元素列表的差异补丁：只发 updateSlide 认识的字段
     * （removeElementIds / updateElements / addElements / order）。
     * 更新元素只带改动的字段；只有相对顺序真的变了才带 order（否则服务端会重排 z）。
     */
    function elementPatch (before: any[], next: any[]): any {
      var beforeById: any = {}
      before.forEach(function (item: any) { if (item && item.id) beforeById[item.id] = item })
      var nextIds: any = {}
      next.forEach(function (item: any) { if (item && item.id) nextIds[item.id] = true })
      var patch: any = {}
      var removed = before.filter(function (item: any) { return item && item.id && !nextIds[item.id] })
        .map(function (item: any) { return String(item.id) })
      if (removed.length) patch.removeElementIds = removed
      var update: any[] = []
      var add: any[] = []
      next.forEach(function (item: any) {
        if (!item || !item.id) return
        var old = beforeById[item.id]
        if (!old) { add.push(item); return }
        var diff: any = { id: item.id }
        var changed = false
        Object.keys(item).forEach(function (key) {
          if (JSON.stringify(old[key]) === JSON.stringify(item[key])) return
          diff[key] = item[key]
          changed = true
        })
        if (changed) update.push(diff)
      })
      if (update.length) patch.updateElements = update
      if (add.length) patch.addElements = add
      var idOf = function (item: any): string { return item && item.id ? String(item.id) : '' }
      var zOf = function (item: any): number { return Number(item.z) || 0 }
      var beforeOrder = before.slice()
        .sort(function (a: any, b: any) { return zOf(a) - zOf(b) })
        .map(function (item: any) { return idOf(item) + '@' + zOf(item) }).join('|')
      var nextOrder = next.map(function (item: any) { return idOf(item) + '@' + zOf(item) }).join('|')
      // 删除后剩余元素顺序没变时，服务端过滤已足够，不必再带 order。
      if (beforeOrder !== nextOrder && (!removed.length || next.map(idOf).join('|') !== before.filter(function (item: any) { return nextIds[item.id] }).sort(function (a: any, b: any) { return zOf(a) - zOf(b) }).map(idOf).join('|'))) {
        patch.order = next.map(idOf).filter(Boolean)
      }
      return patch
    }

    /** 用目标元素列表保存当前页：差异自动转成增删改排的补丁。 */
    function saveElements (next: any[]): Promise<void> {
      var patch = elementPatch(elementsOf(currentSlide()), next)
      if (!patch.removeElementIds && !patch.updateElements && !patch.addElements && !patch.order) return Promise.resolve()
      return saveSlide(patch)
    }

    /** 新元素：文本 / 矩形 / 椭圆，追加到当前页并保存。 */
    function addElement (type: string): void {
      var slide = currentSlide()
      if (!slide) return
      var colors = styleColors()
      var z = elementsOf(slide).reduce(function (max: number, element: any) { return Math.max(max, Number(element.z) || 0) }, 0) + 1
      var element = type === 'text'
        ? {
          id: 'el-' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
          type: 'text', x: 80, y: 80, w: 400, h: 80, rotation: 0, z: z, text: t('pp2.newText'),
          style: { fontFamily: 'inherit', fontSize: 24, bold: false, italic: false, underline: false, align: 'left', color: colors.text || '#111111' },
        }
        : type === 'table'
          ? {
            id: 'el-' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
            type: 'table', x: 120, y: 120, w: 520, h: 220, rotation: 0, z: z,
            rows: [[t('pp2.tableHeader'), t('pp2.tableHeader')], ['', ''], ['', '']],
            style: { fontSize: 14, headerRow: true, align: 'left', color: colors.text || '#111111' },
          }
          : {
            id: 'el-' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
            type: 'shape',
            shape: type.indexOf('shape:') === 0 ? type.slice(6) : (type === 'ellipse' ? 'ellipse' : 'rect'),
            x: 120, y: 120, w: 200, h: 120, rotation: 0, z: z,
            fill: colors.accent || '#5ba0ff', stroke: colors.primary || '#333333', strokeWidth: 0,
          }
      saveElements(elementsOf(slide).concat([element]))
    }

    /**
     * 插入图片：读本地文件为 base64 存进元素模型。
     * 只接受常见位图（与 PPTX 导出支持的格式一致），超过 8MB 拒绝。
     */
    function addImage (): void {
      var slide = currentSlide()
      if (!slide) return
      var input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp' })
      input.onchange = function () {
        var file = input.files && input.files[0]
        if (!file) return
        if (file.size > 8 * 1024 * 1024) { toast(t('pp2.imageTooLarge'), 'error'); return }
        var reader = new FileReader()
        reader.onload = function () {
          var dataUrl = String(reader.result || '')
          var base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
          var z = elementsOf(slide).reduce(function (max: number, element: any) { return Math.max(max, Number(element.z) || 0) }, 0) + 1
          saveElements(elementsOf(slide).concat([{
            id: 'el-' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
            type: 'image', x: 140, y: 120, w: 320, h: 200, rotation: 0, z: z,
            mime: file.type || 'image/png', base64: base64,
          }]))
        }
        reader.readAsDataURL(file)
      }
      input.click()
    }

    /** 更多形状选择弹窗。 */
    function openShapesDialog (): void {
      if (!currentSlide()) return
      var kinds = ['roundRect', 'triangle', 'diamond', 'hexagon', 'pentagon', 'star', 'arrow', 'chevron', 'cloud', 'parallelogram', 'trapezoid', 'line']
      var select = h('select', { class: 'pp2-ribbon-select', 'aria-label': t('pp2.shapesTitle') }, kinds.map(function (kind: string) {
        return h('option', { value: kind }, t('pp2.shape' + kind.charAt(0).toUpperCase() + kind.slice(1)))
      }))
      showModal(t('pp2.shapesTitle'), h('div', { class: 'office-modal-grid' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('pp2.shapesTitle')), select)), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('common.save'), kind: 'primary', onClick: function (close: () => void) {
          var kind = String(select.value || 'rect')
          close()
          addElement('shape:' + kind)
          toast(t('pp2.shapeSaved'), 'ok')
        } },
      ])
    }

    /** 图表弹窗：分类逗号分隔，系列每行「名称=值1,值2」。 */
    function openChartDialog (): void {
      if (!currentSlide()) return
      var type = h('select', { class: 'pp2-ribbon-select', 'aria-label': t('pp2.chartType') },
        ['column', 'bar', 'line', 'pie', 'area', 'doughnut'].map(function (id: string) { return h('option', { value: id }, id) }))
      var title = h('input', { type: 'text', class: 'pp2-ribbon-select', 'aria-label': t('pp2.chartTitle') })
      var categories = h('input', { type: 'text', class: 'pp2-ribbon-select', value: 'Q1,Q2,Q3,Q4', 'aria-label': t('pp2.chartCategories') })
      var series = h('textarea', { class: 'pp2-table-editor', rows: '3', value: '系列1=10,20,30,40', 'aria-label': t('pp2.chartSeries') })
      showModal(t('pp2.chartTitle'), h('div', { class: 'office-modal-grid' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('pp2.chartType')), type),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('pp2.chartTitle')), title),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('pp2.chartCategories')), categories),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('pp2.chartSeries')), series)), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('pp2.addChart'), kind: 'primary', onClick: function (close: () => void) {
          var cats = String(categories.value || '').split(',').map(function (item: string) { return item.trim() }).filter(Boolean)
          var list = String(series.value || '').replace(/\r/g, '').split('\n').map(function (line: string) {
            var parts = line.split('=')
            var name = (parts[0] || '').trim()
            var values = (parts[1] || '').split(',').map(function (item: string) { return Number(item.trim()) }).filter(function (num: number) { return isFinite(num) })
            return values.length ? { name: name || '系列', values: values } : null
          }).filter(Boolean)
          if (!list.length) { toast(t('pp2.chartSeries'), 'error'); return }
          close()
          var slide = currentSlide()
          if (!slide) return
          D.busy = true
          render()
          api('chart/add', {
            id: D.deck.id, slideId: slide.id, chartType: String(type.value), title: String(title.value || t('pp2.chartTitle')),
            categories: cats, series: list, x: 120, y: 100, w: 520, h: 300,
          }).then(function (deck: any) {
            applyDeck(deck)
            toast(t('pp2.chartSaved'), 'ok')
          }).catch(reportError).finally(function () { D.busy = false; render() })
        } },
      ])
    }

    /**
     * 母版编辑弹窗：背景、主题配色、标题/正文字体、页脚与标识。
     * 修改立即应用到所有页面与 PPTX 导出；「恢复默认」清空母版覆盖。
     */
    function openMasterDialog (): void {
      if (!D.deck) return
      var master = D.deck.master || {}
      var style = currentStyle() || {}
      var styleColorsMap = style.colors || {}
      var colorInput = function (key: string, label: string, fallback: string): any {
        return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label),
          h('input', { type: 'color', value: String(master[key] || fallback), 'aria-label': label }))
      }
      var background = colorInput('background', t('pp2.masterBackground'), styleColorsMap.background || '#ffffff')
      var primary = colorInput('primaryColor', t('pp2.masterPrimary'), styleColorsMap.primary || '#111111')
      var secondary = colorInput('secondaryColor', t('pp2.masterSecondary'), styleColorsMap.secondary || '#555555')
      var accent = colorInput('accentColor', t('pp2.masterAccent'), styleColorsMap.accent || '#e0322b')
      var textColor = colorInput('textColor', t('pp2.masterText'), styleColorsMap.text || '#1a1a1a')
      var headingFont = h('input', { type: 'text', class: 'pp2-ribbon-select', value: String(master.headingFont || style.fonts?.heading || ''), 'aria-label': t('pp2.masterHeadingFont') })
      var bodyFont = h('input', { type: 'text', class: 'pp2-ribbon-select', value: String(master.bodyFont || style.fonts?.body || ''), 'aria-label': t('pp2.masterBodyFont') })
      var footer = h('input', { type: 'text', class: 'pp2-ribbon-select', value: String(master.footer || ''), 'aria-label': t('pp2.masterFooter') })
      var logo = h('input', { type: 'text', class: 'pp2-ribbon-select', value: String(master.logoText || ''), 'aria-label': t('pp2.masterLogo') })
      var showFooter = h('input', { type: 'checkbox', checked: master.showFooter !== false })
      var modal: { close?: () => void } | null = null
      var save = function (patch: Record<string, any>, closeAfter?: boolean): void {
        D.busy = true
        render()
        api('master', Object.assign({ id: D.deck.id }, patch)).then(function (deck: any) {
          applyDeck(deck)
          toast(t('pp2.masterSaved'), 'ok')
          if (closeAfter && modal && typeof modal.close === 'function') modal.close()
        }).catch(reportError).finally(function () { D.busy = false; render() })
      }
      modal = showModal(t('pp2.masterTitle'), h('div', { class: 'office-modal-grid' },
        h('span', { class: 'field-label' }, t('pp2.masterColors')),
        background, primary, secondary, accent, textColor,
        headingFont, bodyFont, footer, logo,
        h('label', { class: 'office-check-row-inline' }, showFooter, ' ', t('pp2.masterShowFooter')),
        h('div', { class: 'toolbar' },
          h('button', { class: 'btn small', onclick: function () {
            save({
              background: String(styleColorsMap.background || ''), primaryColor: String(styleColorsMap.primary || ''),
              secondaryColor: String(styleColorsMap.secondary || ''), accentColor: String(styleColorsMap.accent || ''),
              textColor: String(styleColorsMap.text || ''),
              headingFont: String(style.fonts?.heading || ''), bodyFont: String(style.fonts?.body || ''),
            }, true)
          } }, t('pp2.masterApplyStyle')),
          h('button', { class: 'btn small danger', onclick: function () {
            save({ background: '', accentColor: '', primaryColor: '', secondaryColor: '', textColor: '', headingFont: '', bodyFont: '', footer: '', logoText: '' }, true)
          } }, t('pp2.masterReset')))), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('common.save'), kind: 'primary', onClick: function (close: () => void) {
          close()
          save({
            background: String(background.querySelector('input')?.value || ''),
            primaryColor: String(primary.querySelector('input')?.value || ''),
            secondaryColor: String(secondary.querySelector('input')?.value || ''),
            accentColor: String(accent.querySelector('input')?.value || ''),
            textColor: String(textColor.querySelector('input')?.value || ''),
            headingFont: String(headingFont.value || ''), bodyFont: String(bodyFont.value || ''),
            footer: String(footer.value || ''), logoText: String(logo.value || ''), showFooter: showFooter.checked,
          })
        } },
      ])
    }

    /** 动画时间轴弹窗：增删、调整效果与顺序。 */
    function openAnimationDialog (): void {
      var slide = currentSlide()
      if (!slide || !D.deck) return
      var animations: any[] = Array.isArray(slide.animations)
        ? slide.animations.map(function (item: any) { return Object.assign({}, item) })
        : []
      var list = h('div', { class: 'office-check-list' })
      var elements = elementsOf(slide)
      var target = h('select', { class: 'pp2-ribbon-select', 'aria-label': t('pp2.animationTarget') }, elements.map(function (element: any, index: number) {
        var label = element.type === 'text' ? String(element.text || '').slice(0, 20) : String(element.type) + ' ' + String(index + 1)
        return h('option', { value: String(element.id) }, label)
      }))
      var effect = h('select', { class: 'pp2-ribbon-select', 'aria-label': t('pp2.animationEffect') },
        ['appear', 'fade', 'flyIn', 'zoom', 'wipe', 'floatIn'].map(function (id: string) {
          return h('option', { value: id }, t('pp2.effect' + id.charAt(0).toUpperCase() + id.slice(1)))
        }))
      var trigger = h('select', { class: 'pp2-ribbon-select', 'aria-label': t('pp2.animationTrigger') },
        ['click', 'withPrevious', 'afterPrevious'].map(function (id: string) {
          return h('option', { value: id }, t('pp2.trigger' + id.charAt(0).toUpperCase() + id.slice(1)))
        }))
      var duration = h('input', { type: 'number', class: 'pp2-ribbon-select', value: '500', min: '1', max: '60000', 'aria-label': t('pp2.animationDuration') })
      var delay = h('input', { type: 'number', class: 'pp2-ribbon-select', value: '0', min: '0', max: '60000', 'aria-label': t('pp2.animationDelay') })
      var modal: any
      var save = function (): void {
        api('animations', { id: D.deck.id, slideId: slide.id, animations: animations }).then(function (deck: any) {
          applyDeck(deck)
          toast(t('pp2.animationSaved'), 'ok')
          render()
        }).catch(reportError)
      }
      var renderList = function (): void {
        if (!animations.length) { list.replaceChildren(h('div', { class: 'muted' }, t('pp2.animationsEmpty'))); return }
        list.replaceChildren.apply(list, animations.map(function (item: any, index: number) {
          var el = elementsOf(slide).filter(function (candidate: any) { return candidate.id === item.elementId })[0]
          return h('div', { class: 'office-check-row' },
            h('div', null,
              h('strong', null, String(index + 1) + '. ' + t('pp2.effect' + String(item.effect || 'fade').charAt(0).toUpperCase() + String(item.effect || 'fade').slice(1))),
              h('div', { class: 'muted' }, (el && el.type === 'text' ? String(el.text || '').slice(0, 20) : String(item.elementId)) + ' · ' + String(item.trigger) + ' · ' + String(item.duration) + 'ms +' + String(item.delay) + 'ms')),
            h('div', { class: 'row' },
              h('button', { class: 'btn small', disabled: index === 0, onclick: function () { var moved = animations.splice(index, 1)[0]; animations.splice(index - 1, 0, moved); save(); renderList() } }, '↑'),
              h('button', { class: 'btn small', disabled: index >= animations.length - 1, onclick: function () { var moved = animations.splice(index, 1)[0]; animations.splice(index + 1, 0, moved); save(); renderList() } }, '↓'),
              h('button', { class: 'btn small danger', onclick: function () { animations.splice(index, 1); save(); renderList() } }, '×')))
        }))
      }
      renderList()
      var form = h('div', { class: 'office-modal-grid' },
        h('div', { class: 'row' }, target, effect, trigger),
        h('div', { class: 'row' }, duration, delay,
          h('button', { class: 'btn small primary', disabled: !elements.length, onclick: function () {
            if (!String(target.value || '')) { toast(t('pp2.animationTarget'), 'error'); return }
            animations.push({
              id: 'anim-' + Date.now().toString(36) + Math.random().toString(16).slice(2, 6),
              elementId: String(target.value), effect: String(effect.value), trigger: String(trigger.value),
              duration: Math.max(1, Number(duration.value) || 500), delay: Math.max(0, Number(delay.value) || 0),
            })
            save(); renderList()
          } }, t('pp2.addAnimation'))),
        h('hr'), list)
      modal = showModal(t('pp2.animationsTitle'), form, [
        { label: t('common.close'), onClick: function (close: () => void) { close() } },
      ])
      if (modal && modal.close) { /* 保留引用 */ }
    }

    /** 表格编辑弹窗：每行一条、单元格用制表符分隔；双击表格或点击“编辑表格”打开。 */
    function openTableEditor (elementId: string): void {
      var slide = currentSlide()
      var element = elementById(elementId)
      if (!slide || !element || element.type !== 'table') return
      var rows = Array.isArray(element.rows) ? element.rows : []
      var area = h('textarea', {
        class: 'pp2-table-editor', rows: String(Math.min(14, Math.max(3, rows.length + 2))),
        value: rows.map(function (row: any) { return Array.isArray(row) ? row.join('\t') : '' }).join('\n'),
        'aria-label': t('pp2.editTable'),
      })
      showModal(t('pp2.editTableTitle'), h('div', { class: 'office-modal-grid' },
        h('p', { class: 'muted' }, t('pp2.editTableHint')), area), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('common.save'), kind: 'primary', onClick: function (close: () => void) {
          var lines = String(area.value || '').replace(/\r/g, '').split('\n')
          var nextRows = lines
            .map(function (line: string) { return line.split('\t').map(function (cell: string) { return cell.trim() }) })
            .filter(function (row: string[]) { return row.some(function (cell: string) { return cell !== '' }) })
          if (!nextRows.length) { toast(t('pp2.editTableEmpty'), 'error'); return }
          close()
          var columns = Math.max(1, nextRows.reduce(function (max: number, row: string[]) { return Math.max(max, row.length) }, 1))
          nextRows = nextRows.map(function (row: string[]) {
            return Array.from({ length: columns }, function (_, index: number) { return row[index] ?? '' })
          })
          var next = elementsOf(slide).map(function (item: any) {
            return item && item.id === elementId ? Object.assign({}, item, { rows: nextRows }) : item
          })
          saveElements(next)
        } },
      ])
    }

    /** 删除所选元素。 */
    function removeSelected (): void {
      var slide = currentSlide()
      if (!slide || !D.selected) return
      var elements = elementsOf(slide).filter(function (element: any) { return element.id !== D.selected })
      D.selected = ''
      saveElements(elements)
    }

    /**
     * 调整所选元素层级：forward 上移一层，backward 下移一层。
     * 直接发 order（数组顺序即自下而上的叠放顺序），由服务端统一重排 z。
     */
    function reorderSelected (forward: boolean): void {
      var slide = currentSlide()
      if (!slide || !D.selected) return
      var elements = elementsOf(slide).sort(function (a: any, b: any) { return (Number(a.z) || 0) - (Number(b.z) || 0) })
      var index = -1
      for (var i = 0; i < elements.length; i += 1) if (elements[i].id === D.selected) index = i
      var swap = forward ? index + 1 : index - 1
      if (index < 0 || swap < 0 || swap >= elements.length) return
      var moved = elements[index]
      elements[index] = elements[swap]
      elements[swap] = moved
      saveSlide({ order: elements.map(function (element: any) { return String(element.id) }) })
    }

    /** 改所选元素的样式字段（字号 / 加粗 / 斜体 / 颜色 / 对齐）并保存。 */
    function patchSelectedStyle (patch: any): void {
      var slide = currentSlide()
      if (!slide || !D.selected) return
      var elements = elementsOf(slide).map(function (element: any) {
        if (!element || element.id !== D.selected) return element
        return Object.assign({}, element, { style: Object.assign({}, element.style || {}, patch) })
      })
      saveElements(elements)
    }

    /** 数值属性格：失焦 / 回车时把值钳位后写回。 */
    function propNumber (label: string, value: number, min: number, max: number, apply: (next: number) => void): any {
      return h('label', { class: 'pp2-prop' }, h('span', null, label),
        h('input', {
          type: 'number', min: String(min), max: String(max), value: String(Math.round(value) || 0),
          onchange: function (event: any) {
            var next = Number(event.target.value)
            if (!isFinite(next)) return
            apply(Math.max(min, Math.min(max, Math.round(next))))
          },
        }))
    }

    /** 元素属性行：几何 / 层级对所有元素生效，文字样式只在文本元素上出现。 */
    function styleToolbar (): any {
      var element = selectedElement()
      if (!element) return null
      var style = element.type === 'text' || element.type === 'table' ? (element.style || {}) : null
      var maxZ = elementsOf(currentSlide()).reduce(function (max: number, item: any) { return Math.max(max, Number(item.z) || 0) }, 0)
      return h('div', { class: 'pp2-element-toolbar pp2-props' },
        propNumber(t('pp2.propX'), Number(element.x) || 0, 0, 960, function (next) { patchSelected({ x: next }) }),
        propNumber(t('pp2.propY'), Number(element.y) || 0, 0, 540, function (next) { patchSelected({ y: next }) }),
        propNumber(t('pp2.propW'), Number(element.w) || 0, 8, 960, function (next) { patchSelected({ w: next }) }),
        propNumber(t('pp2.propH'), Number(element.h) || 0, 8, 540, function (next) { patchSelected({ h: next }) }),
        propNumber(t('pp2.rotation'), Number(element.rotation) || 0, -180, 180, function (next) { patchSelected({ rotation: next }) }),
        propNumber(t('pp2.propZ'), Number(element.z) || 0, 0, maxZ + 1, function (next) { patchSelected({ z: next }) }),
        style ? h('label', { class: 'pp2-inline-field' }, t('pp2.fontSize'),
          h('input', {
            type: 'number', min: '6', max: '200', value: String(Number(style.fontSize) || 18), style: 'width:64px',
            onchange: function (event: any) {
              patchSelectedStyle({ fontSize: Math.max(6, Math.min(200, Number(event.target.value) || 18)) })
            },
          })) : null,
        style && element.type === 'text' ? h('button', { class: 'btn small' + (style.bold ? ' active' : ''), title: t('wrd.bold'), onclick: function () { patchSelectedStyle({ bold: !style.bold }) } }, 'B') : null,
        style && element.type === 'text' ? h('button', { class: 'btn small' + (style.italic ? ' active' : ''), title: t('wrd.italic'), onclick: function () { patchSelectedStyle({ italic: !style.italic }) } }, 'I') : null,
        style && element.type === 'text' ? h('button', { class: 'btn small' + (style.underline ? ' active' : ''), title: t('wrd.underline'), onclick: function () { patchSelectedStyle({ underline: !style.underline }) } }, 'U') : null,
        style ? h('label', { class: 'pp2-inline-field' }, t('pp2.color'),
          h('input', { type: 'color', value: String(style.color || '#111111'), onchange: function (event: any) { patchSelectedStyle({ color: event.target.value }) } })) : null,
        style ? h('label', { class: 'pp2-inline-field' }, t('pp2.textFill'),
          h('input', { type: 'color', value: String(style.fill || '#ffffff'), onchange: function (event: any) { patchSelectedStyle({ fill: event.target.value }) } })) : null,
        style ? h('button', { class: 'btn small', title: t('wrd.alignLeft'), onclick: function () { patchSelectedStyle({ align: 'left' }) } }, iconOr('alignLeft', '⇤')) : null,
        style ? h('button', { class: 'btn small', title: t('wrd.alignCenter'), onclick: function () { patchSelectedStyle({ align: 'center' }) } }, iconOr('alignCenter', '↔')) : null,
        style ? h('button', { class: 'btn small', title: t('wrd.alignRight'), onclick: function () { patchSelectedStyle({ align: 'right' }) } }, iconOr('alignRight', '⇥')) : null,
        element.type === 'table' ? h('button', { class: 'btn small', title: t('pp2.editTableTitle'), onclick: function () { openTableEditor(element.id) } }, [iconOr('table', ''), t('pp2.editTable')]) : null,
        element.type === 'shape' ? h('label', { class: 'pp2-inline-field' }, t('pp2.shapeFill'),
          h('input', { type: 'color', value: String(element.fill || '#dddddd'), onchange: function (event: any) { patchSelected({ fill: event.target.value }) } })) : null,
        element.type === 'shape' ? h('label', { class: 'pp2-inline-field' }, t('pp2.shapeStroke'),
          h('input', { type: 'color', value: String(element.stroke || '#333333'), onchange: function (event: any) { patchSelected({ stroke: event.target.value }) } })) : null,
        element.type === 'shape' ? propNumber(t('pp2.strokeWidth'), Number(element.strokeWidth) || 0, 0, 40, function (next) { patchSelected({ strokeWidth: next }) }) : null)
    }

    /** 所选元素（任意类型）。 */
    function selectedElement (): any {
      return D.selected ? elementById(D.selected) : null
    }

    /** 改所选元素的顶层字段（位置 / 尺寸 / 旋转）并保存。 */
    function patchSelected (patch: any): void {
      var slide = currentSlide()
      if (!slide || !D.selected) return
      var elements = elementsOf(slide).map(function (element: any) {
        return element && element.id === D.selected ? Object.assign({}, element, patch) : element
      })
      saveElements(elements)
    }

    function elementToolbar (): any {
      var disabled = D.busy || !currentSlide()
      return h('div', { class: 'pp2-element-toolbars' },
        h('div', { class: 'pp2-element-toolbar' },
          h('button', { class: 'btn small', disabled: disabled, onclick: function () { addElement('text') } }, [iconOr('text', ''), t('pp2.addText')]),
          h('button', { class: 'btn small', disabled: disabled, onclick: function () { addElement('rect') } }, [iconOr('rect', ''), t('pp2.addRect')]),
          h('button', { class: 'btn small', disabled: disabled, onclick: function () { addElement('ellipse') } }, [iconOr('ellipse', ''), t('pp2.addEllipse')]),
          h('button', { class: 'btn small', disabled: disabled, onclick: openShapesDialog }, [iconOr('rect', ''), t('pp2.moreShapes')]),
          h('button', { class: 'btn small', disabled: disabled, onclick: openChartDialog }, [iconOr('table', ''), t('pp2.addChart')]),
          h('button', { class: 'btn small', disabled: disabled, onclick: function () { addElement('table') } }, [iconOr('table', ''), t('pp2.addTable')]),
          h('button', { class: 'btn small', disabled: disabled, onclick: addImage }, [iconOr('image', ''), t('pp2.addImage')]),
          h('button', { class: 'btn small', disabled: disabled || !D.selected, onclick: function () { reorderSelected(true) } }, [iconOr('arrowUp', ''), t('pp2.bringForward')]),
          h('button', { class: 'btn small', disabled: disabled || !D.selected, onclick: function () { reorderSelected(false) } }, [iconOr('arrowDown', ''), t('pp2.sendBackward')]),
          h('button', { class: 'btn small danger', disabled: disabled || !D.selected, onclick: removeSelected }, [iconOr('trash', ''), t('pp2.removeElement')])),
        h('div', { class: 'pp2-element-toolbar' },
          h('button', { class: 'btn small', disabled: disabled, title: t('pp2.fitTitle'), onclick: fitAllFonts }, [iconOr('autofit', ''), t('pp2.fitFonts')]),
          h('button', { class: 'btn small', disabled: disabled || !currentSlide(), title: t('pp2.checkLayout'), onclick: function () { runPptCheck() } }, [iconOr('search', ''), t('pp2.checkLayout')]),
          h('button', { class: 'btn small', disabled: disabled || !currentSlide(), onclick: function () { quickAi('压缩这一页的文字：保留结论与关键数字，删掉重复和空话。') } }, [iconOr('spark', ''), t('pp2.aiShortenPage')]),
          h('button', { class: 'btn small', disabled: disabled || !currentSlide(), onclick: function () { quickAi('给这一页补一条有数据支撑的结论要点。') } }, [iconOr('spark', ''), t('pp2.aiAddPoint')])),
        styleToolbar())
    }

    /** 选区/页面快捷 AI：自动打开助手并执行一条预设指令。 */
    function quickAi (instruction: string): void {
      D.aiInstruction = instruction
      D.aiOpen = true
      runPptAi(false)
    }

    /** 演讲者备注：画布下方的可折叠面板，失焦保存。 */
    function notesPane (): any {
      var slide = currentSlide()
      if (!slide) return null
      var open = D.notesOpen
      return h('div', { class: 'pp2-notes' + (open ? ' open' : '') },
        h('button', {
          class: 'pp2-notes-head', 'aria-expanded': open ? 'true' : 'false',
          onclick: function () { D.notesOpen = !D.notesOpen; render() },
        },
        h('span', { class: 'pp2-notes-chevron' }, open ? '▾' : '▸'),
        h('span', null, t('pp2.notes'))),
        open
          ? h('textarea', {
            class: 'pp2-notes-text', rows: 3, value: slide.speakerNotes || '',
            onblur: function (event: any) {
              var value = String(event.target.value || '')
              if (value === String(slide.speakerNotes || '')) return
              saveSlide({ speakerNotes: value })
            },
          })
          : null)
    }

    /** 画布：按容器宽度缩放 960x540，元素绝对定位。 */
    /** 母版元素在当前画布上的预览：左上标识与底部页脚（导出 PPTX 时也会写入每页）。 */
    function masterOverlay (): any[] {
      var master = D.deck && D.deck.master ? D.deck.master : null
      if (!master) return []
      var nodes: any[] = []
      if (String(master.logoText || '').trim()) {
        nodes.push(h('div', {
          class: 'pp2-master-overlay pp2-master-logo',
          style: css({ color: master.accentColor || styleColors().accent || '#e0322b' }),
        }, String(master.logoText)))
      }
      if (String(master.footer || '').trim() && master.showFooter !== false) {
        nodes.push(h('div', { class: 'pp2-master-overlay pp2-master-footer' }, String(master.footer)))
      }
      return nodes
    }

    function canvas (): any {
      var slide = currentSlide()
      if (!slide) return h('div', { class: 'pp2-canvas-wrap' }, h('div', { class: 'pp2-canvas-empty' }, t('pp2.noSlide')))
      var colors = styleColors()
      var elements = elementsOf(slide).sort(function (a: any, b: any) { return (Number(a.z) || 0) - (Number(b.z) || 0) })
      return h('div', { class: 'pp2-canvas-wrap' },
        h('div', {
          class: 'pp2-canvas',
          tabindex: 0,
          style: css({
            background: slide.background || colors.background || '#ffffff', color: colors.text || '#111',
            maxWidth: Math.round(Math.min(960, 960 * (D.zoom || 1))) + 'px',
          }),
          onclick: function () { if (D.selected) { D.selected = ''; render() } },
          onkeydown: canvasKeydown,
        }, elements.map(elementNode), masterOverlay()))
    }

    /**
     * 画布键盘：PageUp/PageDown 切页、Ctrl+D 复制页（无需选中元素），
     * 方向键微调所选元素（1px，Shift 加速到 10px），Delete 删除所选元素。
     * 移动只改本地模型，停止按键 400ms 后整页保存，避免每按一下发一次请求。
     */
    function canvasKeydown (event: any): void {
      if (D.editingElement) return
      if (event.key === 'PageUp' || event.key === 'PageDown') {
        event.preventDefault()
        goToSlide(event.key === 'PageUp' ? -1 : 1)
        return
      }
      if ((event.ctrlKey || event.metaKey) && (event.key === 'd' || event.key === 'D')) {
        event.preventDefault()
        if (D.slideId) act('slide/duplicate', { slideId: D.slideId })
        return
      }
      if (!D.selected) return
      var keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']
      if (keys.indexOf(event.key) < 0) {
        if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeSelected() }
        return
      }
      event.preventDefault()
      var step = event.shiftKey ? 10 : 1
      var dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
      var dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
      var slide = currentSlide()
      if (!slide) return
      var before = elementsOf(slide)
      var elements = before.map(function (element: any) {
        if (!element || element.id !== D.selected) return element
        return Object.assign({}, element, { x: Math.max(0, (Number(element.x) || 0) + dx), y: Math.max(0, (Number(element.y) || 0) + dy) })
      })
      // 先就地更新模型让重绘立即反馈，再按移动前的快照生成差异补丁保存。
      slide.elements = elements
      render()
      if (D.nudgeTimer) clearTimeout(D.nudgeTimer)
      D.nudgePending = function () {
        var patch = elementPatch(before, elements)
        if (!patch.removeElementIds && !patch.updateElements && !patch.addElements && !patch.order) return Promise.resolve()
        return saveSlide(patch)
      }
      D.nudgeTimer = setTimeout(function () {
        D.nudgeTimer = null
        runNudge()
      }, 400)
    }

    function statusBar (): any {
      var list = slides()
      var index = slideIndex()
      var slide = currentSlide()
      return h('div', { class: 'pp2-status' },
        h('span', { class: 'pp2-status-item' }, t('pp2.statusSlide', { index: index >= 0 ? index + 1 : 0, total: list.length })),
        h('span', { class: 'pp2-status-item' }, t('pp2.statusElements', { count: elementCount(slide) })),
        h('span', { class: 'pp2-status-spacer' }),
        h('span', { class: 'pp2-status-item pp2-zoom' },
          h('button', { class: 'btn small ghost', 'aria-label': t('pp2.zoomOut'), onclick: function () { D.zoom = Math.max(0.5, (D.zoom || 1) - 0.1); render() } }, '−'),
          h('span', null, Math.round((D.zoom || 1) * 100) + '%'),
          h('button', { class: 'btn small ghost', 'aria-label': t('pp2.zoomIn'), onclick: function () { D.zoom = Math.min(1.6, (D.zoom || 1) + 0.1); render() } }, '+')),
        D.busy ? h('span', { class: 'pp2-status-item pp2-busy' }, t('pp2.busy')) : null)
    }

    function deckPage (): any {
      if (!D.deck) return h('div', { class: 'page pp2-page' }, notice(), h('div', { class: 'panel' }, t('common.loading')))
      return h('div', { class: 'page pp2-page pp2-deck' },
        h('div', { class: 'pp2-titlebar' },
          h('button', { class: 'btn small', onclick: function () { back() } }, [iconOr('arrowLeft', '← '), t('pp2.back')]),
          h('span', { class: 'office-badge office-badge-ppt', 'aria-hidden': 'true' }, 'P'),
          h('input', {
            class: 'pp2-title-input', type: 'text', value: D.deck.title || '',
            placeholder: t('pp2.titlePlaceholder'), onblur: renameDeck,
          }),
          h('label', { class: 'pp2-style' }, t('pp2.style'),
            h('select', {
              class: 'pp2-style-select', disabled: D.busy,
              onchange: function (event: any) { setDeckStyle(String(event.target.value)) },
            }, (D.styles || []).map(function (style: any) {
              return h('option', { value: style.id, title: style.desc || '', selected: D.deck.styleId === style.id }, style.name || style.id)
            })),
            h('label', { class: 'btn small ghost pp2-style-import', title: t('pp2.styleImportHint') },
              t('pp2.styleImport'),
              h('input', {
                type: 'file', accept: '.pptx,.ppt', class: 'file-input-hidden', 'aria-label': t('pp2.styleImport'),
                onchange: function (event: any) {
                  var file = event.target.files && event.target.files[0]
                  importStyleFile(file)
                  event.target.value = ''
                },
              })),
            String(D.deck.styleId || '').indexOf('custom-') === 0
              ? h('button', { class: 'btn small danger', disabled: D.busy, title: t('pp2.styleRemoveConfirm'), onclick: removeCustomStyle }, t('pp2.styleRemove'))
              : null)),
        ribbon(),
        notice(),
        h('div', { class: 'pp2-main' }, slideStrip(), h('div', { class: 'pp2-canvas-column' },
          elementToolbar(),
          canvas(),
          notesPane()),
        aiPanel()),
        statusBar())
    }

    /* ------------------------------------------------------------ 出口 */

    function page (): any {
      if (D.presenting) return presentPage()
      if (D.page === 'ppt-project') return deckPage()
      return listPage()
    }

    /** 排练计时存在本机：键是演示 id，值是每页累计秒数。 */
    function rehearsalKey (): string {
      return 'pp2.rehearsal.' + String(D.deck ? D.deck.id : '')
    }

    function loadRehearsal (): Record<string, number> {
      try {
        var raw = window.localStorage.getItem(rehearsalKey())
        var parsed = raw ? JSON.parse(raw) : null
        return parsed && typeof parsed === 'object' ? parsed : {}
      } catch (error) {
        return {}
      }
    }

    function saveRehearsal (record: Record<string, number>): void {
      try { window.localStorage.setItem(rehearsalKey(), JSON.stringify(record)) } catch (error) { /* 隐私模式下写不进也不影响放映。 */ }
    }

    /** 把当前页停留的时间累加进排练计时（切换页或退出前调用）。 */
    function commitSlideTime (): void {
      if (!D.slideEnteredAt || !D.slideId || !D.rehearsal) return
      var seconds = Math.max(0, Math.round((Date.now() - D.slideEnteredAt) / 1000))
      D.rehearsal[D.slideId] = (D.rehearsal[D.slideId] || 0) + seconds
      D.slideEnteredAt = Date.now()
      saveRehearsal(D.rehearsal)
    }

    /**
     * 放映模式：全屏画布 + 键盘翻页 + 演讲者视图（备注、下一页预览、计时）。
     * Esc 退出，←/→ 或 PageUp/PageDown 翻页；排练计时按页累计并保存在本机，画笔可圈画重点。
     */
    function presentPage (): any {
      var list = slides()
      var index = Math.max(0, list.findIndex(function (slide: any) { return slide.id === D.slideId }))
      var slide = list[index]
      if (!slide) { D.presenting = false; return deckPage() }
      if (D.rehearsal === null) D.rehearsal = loadRehearsal()
      if (!D.slideEnteredAt) D.slideEnteredAt = Date.now()
      var next = list[index + 1]
      var stage = function (target: any, className: string): any {
        if (!target) return h('div', { class: className + ' pp2-present-empty' }, t('pp2.endOfDeck'))
        var colors = styleColors()
        var elements = elementsOf(target).sort(function (a: any, b: any) { return (Number(a.z) || 0) - (Number(b.z) || 0) })
        return h('div', {
          class: className,
          style: css({ background: target.background || colors.background || '#ffffff', color: colors.text || '#111' }),
        }, elements.map(elementNode))
      }
      var goTo = function (target: any): void {
        if (!target) return
        commitSlideTime()
        D.slideId = target.id
        D.penMode = false
        render()
      }
      var exit = function (): void {
        commitSlideTime()
        D.presenting = false
        D.slideEnteredAt = null
        D.penMode = false
        render()
      }
      var elapsed = Math.max(0, Math.round((Date.now() - (D.presentStartedAt || Date.now())) / 1000))
      var recorded = D.rehearsal[slide.id] || 0
      var recordedTotal = Object.keys(D.rehearsal).reduce(function (sum: number, key: string) { return sum + (D.rehearsal[key] || 0) }, 0)
      var transition = slide.transition || 'none'
      var penOverlay = function (): any {
        return h('canvas', {
          class: 'pp2-pen-layer' + (D.penMode ? ' active' : ''),
          onpointerdown: function (event: any) {
            if (!D.penMode) return
            var canvas: any = event.target
            var rect = canvas.getBoundingClientRect()
            var context = canvas.getContext('2d')
            canvas.width = Math.round(rect.width)
            canvas.height = Math.round(rect.height)
            context.strokeStyle = D.penColor
            context.lineWidth = 3
            context.lineCap = 'round'
            context.beginPath()
            context.moveTo(event.clientX - rect.left, event.clientY - rect.top)
            canvas.__drawing = true
          },
          onpointermove: function (event: any) {
            var canvas: any = event.target
            if (!D.penMode || !canvas.__drawing) return
            var rect = canvas.getBoundingClientRect()
            var context = canvas.getContext('2d')
            context.lineTo(event.clientX - rect.left, event.clientY - rect.top)
            context.stroke()
          },
          onpointerup: function (event: any) { event.target.__drawing = false },
        })
      }
      return h('div', {
        class: 'pp2-present',
        tabindex: 0,
        onkeydown: function (event: any) {
          if (event.key === 'Escape') { event.preventDefault(); exit(); return }
          if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') {
            event.preventDefault()
            goTo(next)
            return
          }
          if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
            event.preventDefault()
            goTo(list[index - 1])
          }
        },
      },
      h('div', { class: 'pp2-present-main' },
        h('div', { class: 'pp2-present-stage-wrap' + (transition !== 'none' ? ' pp2-transition-' + transition : '') },
          stage(slide, 'pp2-present-stage'),
          penOverlay())),
      h('aside', { class: 'pp2-present-side' },
        h('div', { class: 'pp2-present-head' },
          h('strong', null, t('pp2.presenting', { current: index + 1, total: list.length })),
          h('span', { class: 'muted' }, formatClock(elapsed)),
          h('button', { class: 'btn small', onclick: exit }, t('pp2.exitPresent'))),
        h('div', { class: 'pp2-present-timing' },
          h('div', { class: 'row-between' },
            h('span', { class: 'muted' }, t('pp2.rehearsalThis', { time: formatClock(recorded) })),
            h('span', { class: 'muted' }, t('pp2.rehearsalTotal', { time: formatClock(recordedTotal) }))),
          h('div', { class: 'row' },
            h('button', { class: 'btn small' + (D.penMode ? ' primary' : ''), onclick: function () { D.penMode = !D.penMode; render() } }, t('pp2.pen')),
            h('input', {
              type: 'color', value: D.penColor, title: t('pp2.penColor'), 'aria-label': t('pp2.penColor'),
              onchange: function (event: any) { D.penColor = String(event.target.value) },
            }),
            h('button', { class: 'btn small ghost', onclick: function () { D.rehearsal = {}; saveRehearsal({}); render() } }, t('pp2.rehearsalReset')))),
        h('div', { class: 'pp2-present-notes' },
          h('h4', null, t('pp2.speakerNotes')),
          h('div', null, slide.speakerNotes || t('pp2.noNotes'))),
        h('div', { class: 'pp2-present-next' },
          h('h4', null, t('pp2.nextSlide')),
          stage(next, 'pp2-present-thumb'))),
      h('div', { class: 'pp2-present-controls' },
        h('button', { class: 'btn small', disabled: index === 0, onclick: function () { goTo(list[index - 1]) } }, '←'),
        h('span', null, t('pp2.presenting', { current: index + 1, total: list.length })),
        h('button', { class: 'btn small', disabled: !next, onclick: function () { goTo(next) } }, '→')))
    }

    function formatClock (seconds: number): string {
      var minutes = Math.floor(seconds / 60)
      return (minutes < 10 ? '0' : '') + minutes + ':' + (seconds % 60 < 10 ? '0' : '') + (seconds % 60)
    }

    /**
     * 打开工作区里的一个演示文件（v2 JSON）：宿主导入成演示后进入编辑器。
     * @param request 文件在会话工作区里的相对路径与会话 id。
     */
    function openFile (request: { path: string; sessionId: string }): void {
      if (!request.sessionId) { toast(t('pp2.syncNeedSession'), 'error'); return }
      D.busy = true
      render()
      kit.api('import-workspace', { sessionId: request.sessionId, path: request.path }).then(function (result) {
        var deck = result && result.doc
        if (!deck || !deck.id) throw new Error(t('pp2.openUnsupported'))
        D.deck = deck
        D.page = 'ppt-project'
        D.slideId = deck.slides && deck.slides.length ? deck.slides[0].id : ''
      }).catch(function (error) {
        D.error = errorText(error)
        toast(errorText(error), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    return { page: page, back: back, openFile: openFile, openById: openDeck }
  }

  ;(window as any).AwbotdshInsightPptEditor = { install: install }
})()
