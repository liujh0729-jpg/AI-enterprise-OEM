// Word 编辑器：A4 页面 + 功能区 + 大纲 + AI 助手。
// 独立脚本，由 app 命名空间安装；接口走 /api/intelligent-work/daily/word/*。
import type { PanelKit } from './types/kit.ts'

if (!(window as any).AwbotdshInsightWordEditor) (function () {
  'use strict'

  function install (kit: PanelKit): {
    page: () => any
    back: () => boolean
    openFile: (request: { path: string; sessionId: string }) => void
  } {
    var h = kit.h
    var t = kit.t
    var table = kit.table
    var toast = kit.toast
    var reportError = kit.reportError
    var formatTime = kit.formatTime
    var render = kit.render
    var showModal = kit.showModal

    /** 共享图标：图标库未加载时退回原字符/文案，保证脚本单独可用。 */
    function iconOr (name: string, fallback: string): any {
      var lib = (window as any).AwbotdshInsightIcons
      if (lib && typeof lib.icon === 'function') return lib.icon(name, 14)
      return fallback
    }

    /** 右栏 AI 表面里宽度只有约 500px：大纲默认收起，留出纸面宽度。 */
    var IN_AI_SIDE = (function () {
      try { return new URLSearchParams(window.location.search).get('aiSurface') === 'side' } catch (error) { return false }
    })()

    /** 面板请求统一带上 daily/ 前缀。 */
    function api (action: string, body?: unknown) { return kit.api('daily/word/' + action, body) }
    function apiGet (action: string, params?: Record<string, unknown>) { return kit.apiGet('daily/word/' + action, params) }

    var STYLES = ['normal', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'quote', 'bullet', 'number']

    /**
     * 样式主题库：提炼自公众号排版技能的主题组件库（references/theme-index.md）。
     * 每个主题带主色、适用场景、结构与配色规则，提交 AI 时作为排版指令。
     */
    var THEME_PRESETS = [
      { id: 'moyu-green', name: '摸鱼绿', accent: '#059669', scene: '教程、测评、清单、工具盘点', structure: '卡片丰富、信息密度高；章节编号 + 卡片式小节 + 列表清单。' },
      { id: 'red-white', name: '红白色系', accent: '#DC2626', scene: '深度分析、观点、力量感话题', structure: '经典编辑风：编号章节、引言卡、签名区，红色只做点睛。' },
      { id: 'graphite-minimal', name: '石墨极简风', accent: '#52525B', scene: '设计、科技评论、专业观点', structure: '极简克制、留白理性、全灰阶；少装饰，重层级。' },
      { id: 'zen-whitespace', name: '留白禅意风', accent: '#4A5D52', scene: '禅意、极简生活、深度随笔', structure: '呼吸感最强：大量留白、短段落、墨绿细线。' },
      { id: 'card-notes', name: '卡片笔记风', accent: '#6366F1', scene: '教程、知识整理、信息分块', structure: '卡片化、结构清晰；每节一个卡片，要点分块。' },
      { id: 'data-infographic', name: '数据信息图风', accent: '#0891B2', scene: '数据复盘、年度报告、增长分析', structure: 'KPI 大数字、进度条、柱状对比；先结论后数据。' },
      { id: 'editorial-feature', name: '杂志特稿风', accent: '#A87C4F', scene: '深度特稿、人物访谈、杂志叙事', structure: '衬线大标题、栏目线；慢叙事，场景开头。' },
      { id: 'indigo-business', name: '靛蓝商务风', accent: '#2563EB', scene: '专业商务、理性克制', structure: '清晰信息层级；概要 → 分析 → 结论。' },
      { id: 'emerald-tech', name: '绿色科技风', accent: '#10B981', scene: '科技杂志、产品评测', structure: 'Hero 封面 + 徽章列表；亮点先行。' },
      { id: 'terminal', name: '终端极客风', accent: '#3FB950', scene: '技术、极客、科技感', structure: '深色终端窗口风；代码块与命令清单。' },
      { id: 'morandi', name: '莫兰迪温柔风', accent: '#B5828C', scene: '低饱和柔和、知性话题', structure: '柔和灰调；平缓叙述，短句为主。' },
      { id: 'rose-pink', name: '玫瑰粉色系', accent: '#E11D48', scene: '时尚、生活方式', structure: '现代女性化美学；故事化开头 + 要点。' },
      { id: 'slate-minimal', name: '青石板极简风', accent: '#475569', scene: '极简、建筑感、高端质感', structure: '冷静克制；结构化的短段与小标题。' },
      { id: 'mist-blue', name: '雾蓝晴空风', accent: '#7C9EB2', scene: '清爽宁静、旅行随笔', structure: '大留白细线；第一人称随笔。' },
      { id: 'amber-orange', name: '琥珀橘色系', accent: '#EA580C', scene: '创意话题、品牌故事', structure: '温暖明快；故事 + 洞见 + 行动。' },
      { id: 'olive-journal', name: '橄榄手记', accent: '#ED7B2F', scene: '内刊手记、深度评测、案例复盘', structure: '编辑部内刊质感；分节形式多样，信息密度偏高。' },
    ]

    /**
     * 文章风格库：提炼自写作子包的风格索引（skills/khazix-writer/references/style-index.md）。
     * 每个风格描述语气、句式与结构模板，提交 AI 时作为写作指令。
     */
    var STYLE_PRESETS = [
      { id: 'khazix', name: '卡兹克风', scene: 'AI/科技深度长文、亲测体验', rules: '像有见识的普通人认真聊一件打动他的事：亲自下场、活人感、具体细节，不端着。' },
      { id: 'emotional', name: '情绪共鸣风', scene: '情感、职场、家庭、成长观点文', rules: '高情绪、强共鸣、冲突驱动；让读者觉得「对对对我也这么想」，给情绪出口再给观点。' },
      { id: 'sarcastic', name: '犀利吐槽风', scene: '商业观察、行业锐评、热点拆解', rules: '自嘲开场、犀利判断、敢揭底；但结论要站得住脚，有事实支撑。' },
      { id: 'feature', name: '深度特稿风', scene: '人物报道、品牌故事、非虚构', rules: '白描细节、慢叙事、人物弧光；让事实自己说话，少评论。' },
      { id: 'listicle', name: '干货清单风', scene: '教程、工具盘点、方法论、评测', rules: '结构清晰、每节可执行；信息密度高、少废话，多用清单和步骤。' },
      { id: 'warm', name: '温暖治愈风', scene: '生活感悟、情感疗愈、成长陪伴', rules: '温柔共情，故事 + 金句；读完心里一暖，不教训人。' },
      { id: 'analytical', name: '理性分析风', scene: '行业深度、商业分析、科技解读', rules: '克制冷静、逻辑严密、证据链说话；不煽情，结论先行的论证。' },
    ]

    var HIGHLIGHTS: Record<string, string> = {
      yellow: '#fff59d', green: '#c8e6c9', cyan: '#b2ebf2', magenta: '#f8bbd0',
      red: '#ffcdd2', blue: '#bbdefb', white: '#ffffff', black: '#000000',
    }

    var D: any = {
      page: 'word',
      doc: null,
      projects: null,
      projectsLoading: false,
      selected: '',
      dirty: {},
      saving: false,
      // 视图格式：同一份块模型，只换渲染方式与功能区工具（word / markdown / html）。
      docFormat: 'word',
      // 每个文档选过的发布平台：只存在面板状态里，不写后端。
      sendPlatforms: {},
      aiOpen: false,
      aiInstruction: '',
      aiScope: 'doc',
      aiTheme: '',
      aiStyle: '',
      aiPreview: null,
      aiFailures: [],
      revisions: [],
      floatNode: null,
      floatTimer: null,
      findOpen: false,
      findQuery: '',
      findAt: '',
      formatPainter: null,
      zoom: 1,
      sideTab: 'ai',
      ribbonTab: 'home',
      outlineOpen: !IN_AI_SIDE,
      flushPromise: null,
      saveState: '',
      busy: false,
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
     * 把当前文档导出到会话工作区并交给原生 Office 编辑器打开。
     * 原生修改保存在工作区文件里，不回写本插件的模型，因此要单独提示。
     */
    function openNative (): void {
      if (!D.doc) return
      if (!D.sessionId) { toast(t('wrd.syncNeedSession'), 'error'); return }
      if (!window.confirm(t('wrd.nativeConfirm'))) return
      D.busy = true
      render()
      kit.api('export-to-workspace', { sessionId: D.sessionId, what: 'word', id: D.doc.id }).then(function () {
        window.parent.postMessage({ type: 'awbotdsh-intelligent-work:open-office', what: 'word', id: D.doc.id }, window.location.origin)
      }).catch(function (error) {
        D.error = errorText(error)
        toast(errorText(error), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    /** 把当前文档导出并上传到平台数字资产；未绑定或没有会话时给出可行动提示。 */
    function syncAsset (): void {
      if (!D.linkBound) { openDeviceBinding(); return }
      if (!D.doc) return
      if (!D.sessionId) { toast(t('wrd.syncNeedSession'), 'error'); return }
      D.busy = true
      render()
      kit.api('sync-asset', { sessionId: D.sessionId, what: 'word', id: D.doc.id }).then(function (result) {
        var url = result && result.url ? String(result.url) : ''
        // 资产地址本身可当分享链接：复制成功只提示，失败就把地址显示出来让用户自己复制。
        if (url && navigator.clipboard) {
          navigator.clipboard.writeText(url).then(
            function () { toast(t('wrd.syncCopied'), 'ok') },
            function () { toast(t('wrd.syncDone') + ' ' + url, 'ok') })
        } else {
          toast(url ? t('wrd.syncDone') + ' ' + url : t('wrd.syncDone'), 'ok')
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

    function errorText (error: any): string {
      return error && error.message ? String(error.message) : String(error)
    }

    function findBlock (blockId: string): any {
      var blocks = D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      for (var i = 0; i < blocks.length; i += 1) if (blocks[i].id === blockId) return blocks[i]
      return null
    }

    function blockIndex (blockId: string): number {
      var blocks = D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      for (var i = 0; i < blocks.length; i += 1) if (blocks[i].id === blockId) return i
      return -1
    }

    function selectedBlock (): any {
      return D.selected ? findBlock(D.selected) : null
    }

    function blockText (block: any): string {
      if (!block) return ''
      if (block.type === 'paragraph') return (block.runs || []).map(function (run: any) { return run.text || '' }).join('')
      if (block.type === 'table') return (block.rows || []).map(function (row: string[]) { return (row || []).join(' ') }).join(' ')
      return ''
    }

    /** 字数：中日韩字符逐字计数，拉丁词按词计数（只统计正文，不含标记）。 */
    function countWords (): number {
      var text = (D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks : []).map(blockText).join(' ')
      var cjk = text.match(/[\u4e00-\u9fff]/g)
      var latin = text.match(/[A-Za-z0-9]+/g)
      return (cjk ? cjk.length : 0) + (latin ? latin.length : 0)
    }

    function setSaveState (text: string): void {
      D.saveState = text
      var node = document.getElementById('wrd-save-state')
      if (node) node.textContent = text
    }

    function notice (): any {
      if (!D.error) return null
      return h('div', { class: 'notice error has-actions', role: 'alert' },
        h('div', { class: 'notice-text' }, D.error),
        h('div', { class: 'notice-actions' },
          h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: function () { D.error = ''; render() } }, '×')))
    }

    /** 统一跑一个写请求：置忙、清错、成功后把返回的文档写回状态。 */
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

    /* ------------------------------------------------------- 保存队列 */

    function runSig (runs: any[]): string {
      return (runs || []).map(function (run: any) {
        return [run.text || '', run.bold ? 1 : 0, run.italic ? 1 : 0, run.underline ? 1 : 0, run.strike ? 1 : 0, run.href || ''].join('|')
      }).join('/')
    }

    /** 块内修改先入队，再串行提交：后到的修改不会覆盖先到的响应。 */
    function queuePatch (blockId: string, patch: any): void {
      if (!D.doc) return
      D.dirty[blockId] = Object.assign({}, D.dirty[blockId] || {}, patch)
      void flushDirty()
    }

    function flushDirty (): Promise<any> {
      if (!D.doc) return Promise.resolve()
      if (D.saving) return D.flushPromise || Promise.resolve()
      var ids = Object.keys(D.dirty)
      if (!ids.length) return Promise.resolve()
      var blockId = ids[0]
      var patch = D.dirty[blockId]
      delete D.dirty[blockId]
      D.saving = true
      setSaveState(t('wrd.saving'))
      var failed = false
      var body: any = { id: D.doc.id, blockId: blockId }
      Object.keys(patch).forEach(function (key) { body[key] = patch[key] })
      var request = api('block/update', body).then(function (doc) {
        D.doc = doc
        setSaveState(t('wrd.saved'))
      }).catch(function (error) {
        failed = true
        D.dirty[blockId] = patch
        D.error = errorText(error)
        reportError(error)
      })
      D.flushPromise = request.finally(function () {
        D.saving = false
        D.flushPromise = null
        if (!failed && Object.keys(D.dirty).length) return flushDirty()
      })
      return D.flushPromise
    }

    /** 渲染前捕获正在编辑的段落，避免焦点元素被替换时丢失未提交的修改。 */
    function captureActiveEdit (): void {
      var active: any = document.activeElement
      if (!active || !active.isContentEditable || !D.doc) return
      var blockId = active.getAttribute ? active.getAttribute('data-block') : ''
      if (!blockId) return
      var block = findBlock(blockId)
      if (!block || block.type !== 'paragraph') return
      var runs = serializeRuns(active)
      if (runSig(runs) !== runSig(block.runs)) D.dirty[blockId] = { runs: runs }
    }

    /** Markdown / HTML 源码视图里正在编辑的文本框：离开前把当前文本写回块模型。 */
    function captureSourceEdit (): void {
      var active: any = document.activeElement
      if (!active || !active.classList || !active.classList.contains('wrd-src')) return
      var blockId = active.getAttribute ? String(active.getAttribute('data-block') || '') : ''
      var block = blockId ? findBlock(blockId) : null
      if (!block) return
      var current = D.docFormat === 'markdown' ? blockMarkdown(block) : blockHtml(block)
      var next = String(active.value || '')
      if (next !== current) commitSource(block, next)
    }

    /* --------------------------------------------------- 行内序列化 */

    function sameFlags (run: any, flags: any): boolean {
      return Boolean(run.bold) === Boolean(flags.bold) && Boolean(run.italic) === Boolean(flags.italic) &&
        Boolean(run.underline) === Boolean(flags.underline) && Boolean(run.strike) === Boolean(flags.strike) &&
        String(run.href || '') === String(flags.href || '')
    }

    /** 把 contenteditable 的 DOM 还原成 runs：保留粗/斜/下划线/删除线，以及带 data-href 的链接。 */
    function serializeRuns (root: any): any[] {
      var runs: any[] = []
      function push (text: string, flags: any): void {
        if (!text) return
        var last = runs[runs.length - 1]
        if (last && sameFlags(last, flags)) { last.text += text; return }
        var run: any = { text: text }
        if (flags.bold) run.bold = true
        if (flags.italic) run.italic = true
        if (flags.underline) run.underline = true
        if (flags.strike) run.strike = true
        if (flags.href) run.href = String(flags.href)
        runs.push(run)
      }
      function walk (node: any, inherited: any): void {
        if (node.nodeType === 3) { push(node.nodeValue || '', inherited); return }
        if (node.nodeType !== 1) return
        var tag = String(node.tagName || '').toLowerCase()
        if (tag === 'br') { push('\n', inherited); return }
        if ((tag === 'div' || tag === 'p') && runs.length && !/\n$/.test(runs[runs.length - 1].text)) push('\n', inherited)
        var style = window.getComputedStyle(node)
        var decoration = String(style.textDecorationLine || style.textDecoration || '')
        var dataHref = node.getAttribute ? String(node.getAttribute('data-href') || '') : ''
        var flags = {
          bold: inherited.bold || tag === 'b' || tag === 'strong' || style.fontWeight === 'bold' || Number(style.fontWeight) >= 600,
          italic: inherited.italic || tag === 'i' || tag === 'em' || style.fontStyle === 'italic',
          underline: inherited.underline || tag === 'u' || decoration.indexOf('underline') >= 0,
          strike: inherited.strike || tag === 's' || tag === 'strike' || tag === 'del' || decoration.indexOf('line-through') >= 0,
          href: dataHref || inherited.href,
        }
        Array.prototype.forEach.call(node.childNodes, function (child: any) { walk(child, flags) })
      }
      // 从子节点开始：根节点自身的标题加粗 / 段落样式不应被写进 runs。
      Array.prototype.forEach.call(root.childNodes, function (child: any) {
        walk(child, { bold: false, italic: false, underline: false, strike: false, href: '' })
      })
      function trimEdges (run: any, fromStart: boolean): boolean {
        var text = run.text.replace(fromStart ? /^\n+/ : /\n+$/g, '')
        run.text = text
        return !text
      }
      while (runs.length && trimEdges(runs[0], true)) runs.shift()
      while (runs.length && trimEdges(runs[runs.length - 1], false)) runs.pop()
      return runs
    }

    function colorCss (value: string): string {
      if (/^#?[0-9a-fA-F]{6}$/.test(value)) return '#' + value.replace('#', '')
      return value
    }

    /** 当前焦点是否落在可编辑区域（链接只在非编辑时打开）。 */
    function isEditing (): boolean {
      var active: any = document.activeElement
      return Boolean(active && active.isContentEditable)
    }

    /** 超链接文字节点：蓝字下划线，带 data-href；非编辑状态下点击在新标签页打开。 */
    function hyperlinkNode (href: string, text: string, css?: string): any {
      var editing = false
      return h('span', {
        class: 'wrd-link',
        'data-href': href,
        title: href,
        style: (css || '') + 'color:#0563C1;text-decoration:underline;cursor:pointer;',
        onmousedown: function () { editing = isEditing() },
        onclick: function (event: any) {
          if (editing) return
          event.preventDefault()
          window.open(href, '_blank', 'noopener')
        },
      }, text)
    }

    function runNode (run: any): any {
      var css = ''
      if (run.bold) css += 'font-weight:700;'
      if (run.italic) css += 'font-style:italic;'
      var deco = ''
      if (run.underline) deco += 'underline'
      if (run.strike) deco += (deco ? ' ' : '') + 'line-through'
      if (deco) css += 'text-decoration:' + deco + ';'
      if (run.color) css += 'color:' + colorCss(String(run.color)) + ';'
      if (run.highlight) css += 'background-color:' + (HIGHLIGHTS[String(run.highlight)] || colorCss(String(run.highlight))) + ';'
      if (run.fontFamily) css += 'font-family:' + String(run.fontFamily) + ';'
      if (run.fontSize) css += 'font-size:' + Number(run.fontSize) + 'pt;'
      if (run.href) return hyperlinkNode(String(run.href), String(run.text || ''), css)
      return h('span', { style: css || null }, run.text || '')
    }

    /* ---------------------------------------- 多格式视图（Markdown / HTML） */

    /** 格式切换只换视图与功能区，块模型不变，因此不会丢内容。 */
    function setFormat (format: string): void {
      if (D.docFormat === format) return
      captureActiveEdit()
      void flushDirty()
      D.docFormat = format
      render()
    }

    function formatSwitch (): any {
      var formats = [['word', 'wrd.formatWord'], ['markdown', 'wrd.formatMarkdown'], ['html', 'wrd.formatHtml']]
      return h('div', { class: 'wrd-format-switch', role: 'tablist', 'aria-label': t('wrd.formatSwitch') }, formats.map(function (item: any) {
        return h('button', {
          class: 'wrd-format-btn' + (D.docFormat === item[0] ? ' active' : ''),
          role: 'tab', 'aria-selected': D.docFormat === item[0] ? 'true' : 'false',
          onclick: function () { setFormat(item[0]) },
        }, t(item[1]))
      }))
    }

    function escapeHtml (text: string): string {
      return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    }

    /** 行内 Markdown：只写能往返的标记（粗 / 斜 / 删除线 / 行内代码）。 */
    function inlineMarkdown (runs: any[]): string {
      return (runs || []).map(function (run: any) {
        var text = String(run.text || '')
        if (!text) return ''
        if (run.code) return '`' + text + '`'
        if (run.bold) text = '**' + text + '**'
        if (run.italic) text = '*' + text + '*'
        if (run.strike) text = '~~' + text + '~~'
        return text
      }).join('')
    }

    function blockMarkdown (block: any): string {
      if (block.type === 'table') {
        var rows = Array.isArray(block.rows) ? block.rows : []
        if (!rows.length) return ''
        var head = '| ' + rows[0].join(' | ') + ' |'
        var sep = '| ' + rows[0].map(function () { return '---' }).join(' | ') + ' |'
        return [head, sep].concat(rows.slice(1).map(function (row: string[]) {
          return '| ' + (row || []).join(' | ') + ' |'
        })).join('\n')
      }
      if (block.type === 'image') return '![image](data:' + (block.mime || 'image/png') + ';base64,…)'
      if (block.type === 'page-break') return '---'
      var body = inlineMarkdown(block.runs)
      var style = block.style || 'normal'
      if (/^h[1-6]$/.test(style)) return new Array(Number(style.slice(1)) + 1).join('#') + ' ' + body
      if (style === 'bullet') return '- ' + body
      if (style === 'number') return '1. ' + body
      if (style === 'quote') return '> ' + body
      return body
    }

    /** 行内 HTML：标签嵌套顺序固定，保证能再解析回来。 */
    function inlineHtml (runs: any[]): string {
      return (runs || []).map(function (run: any) {
        var text = escapeHtml(String(run.text || ''))
        if (!text) return ''
        if (run.code) text = '<code>' + text + '</code>'
        if (run.underline) text = '<u>' + text + '</u>'
        if (run.strike) text = '<s>' + text + '</s>'
        if (run.italic) text = '<em>' + text + '</em>'
        if (run.bold) text = '<strong>' + text + '</strong>'
        return text
      }).join('')
    }

    function blockHtml (block: any): string {
      if (block.type === 'table') {
        var rows = Array.isArray(block.rows) ? block.rows : []
        return '<table>' + rows.map(function (row: string[]) {
          return '<tr>' + (row || []).map(function (cell: string) { return '<td>' + escapeHtml(cell) + '</td>' }).join('') + '</tr>'
        }).join('') + '</table>'
      }
      if (block.type === 'image') return '<img src="data:' + (block.mime || 'image/png') + ';base64,…" alt="image">'
      if (block.type === 'page-break') return '<hr>'
      var body = inlineHtml(block.runs)
      var style = block.style || 'normal'
      if (/^h[1-6]$/.test(style)) return '<' + style + '>' + body + '</' + style + '>'
      if (style === 'bullet') return '<ul><li>' + body + '</li></ul>'
      if (style === 'number') return '<ol><li>' + body + '</li></ol>'
      if (style === 'quote') return '<blockquote>' + body + '</blockquote>'
      return '<p>' + body + '</p>'
    }

    /** 行内 Markdown 反解析：只认粗 / 斜 / 删除线 / 行内代码。 */
    function inlineMarkdownRuns (text: string): any[] {
      var runs: any[] = []
      function push (value: string, flags: any): void {
        if (!value) return
        var run: any = { text: value }
        Object.keys(flags).forEach(function (key) { if (flags[key]) run[key] = true })
        runs.push(run)
      }
      var pattern = /(\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|`[^`]+`|\*[^*]+\*|_[^_]+_)/g
      var last = 0
      var match
      while ((match = pattern.exec(text))) {
        push(text.slice(last, match.index), {})
        var token = match[0]
        var inner = token.slice(1, -1)
        if (token.indexOf('`') === 0) push(inner, { code: true })
        else if (token.indexOf('~~') === 0) push(inner, { strike: true })
        else if (token.indexOf('**') === 0 || token.indexOf('__') === 0) push(inner, { bold: true })
        else push(inner, { italic: true })
        last = match.index + token.length
      }
      push(text.slice(last), {})
      return runs
    }

    function parseMarkdownBlock (text: string): any {
      var style = 'normal'
      var body = String(text || '')
      var heading = /^(#{1,6})\s+(.*)$/.exec(body)
      if (heading) { style = 'h' + heading[1].length; body = heading[2] }
      else if (/^>\s?/.test(body)) { style = 'quote'; body = body.replace(/^>\s?/, '') }
      else if (/^[-*+]\s+/.test(body)) { style = 'bullet'; body = body.replace(/^[-*+]\s+/, '') }
      else if (/^\d+[.)]\s+/.test(body)) { style = 'number'; body = body.replace(/^\d+[.)]\s+/, '') }
      return { style: style, runs: inlineMarkdownRuns(body) }
    }

    /** 从 DOM 子树读行内格式；只认语义标签，样式属性不反推。 */
    function domInlineRuns (root: any): any[] {
      var runs: any[] = []
      function walk (node: any, flags: any): void {
        if (node.nodeType === 3) {
          var text = node.nodeValue || ''
          if (!text) return
          var run: any = { text: text }
          Object.keys(flags).forEach(function (key) { if (flags[key]) run[key] = true })
          runs.push(run)
          return
        }
        if (node.nodeType !== 1) return
        var tag = String(node.tagName || '').toLowerCase()
        if (tag === 'br') { runs.push({ text: '\n' }); return }
        var next = {
          bold: flags.bold || tag === 'strong' || tag === 'b',
          italic: flags.italic || tag === 'em' || tag === 'i',
          underline: flags.underline || tag === 'u',
          strike: flags.strike || tag === 's' || tag === 'strike' || tag === 'del',
          code: flags.code || tag === 'code',
        }
        Array.prototype.forEach.call(node.childNodes, function (child: any) { walk(child, next) })
      }
      Array.prototype.forEach.call(root.childNodes, function (child: any) { walk(child, {}) })
      return runs
    }

    /** HTML 反解析：只认 h1-h6 / p / ul / ol / blockquote / table / hr。 */
    function parseHtmlBlock (text: string): any {
      var box = document.createElement('div')
      box.innerHTML = String(text || '')
      var first: any = null
      Array.prototype.forEach.call(box.childNodes, function (node: any) {
        if (!first && node.nodeType === 1) first = node
      })
      if (!first) return { style: 'normal', runs: inlineMarkdownRuns(box.textContent || '') }
      var tag = String(first.tagName || '').toLowerCase()
      if (/^h[1-6]$/.test(tag)) return { style: tag, runs: domInlineRuns(first) }
      if (tag === 'blockquote') return { style: 'quote', runs: domInlineRuns(first) }
      if (tag === 'ul' || tag === 'ol') {
        var li = first.querySelector('li')
        return { style: tag === 'ul' ? 'bullet' : 'number', runs: domInlineRuns(li || first) }
      }
      if (tag === 'hr') return { style: 'normal', runs: [] }
      if (tag === 'img') return null
      return { style: 'normal', runs: domInlineRuns(first) }
    }

    /** 表格源码解析：Markdown 表格或 <table>。 */
    function parseTableSource (text: string): string[][] | null {
      if (D.docFormat === 'markdown') {
        var rows = String(text || '').split(/\r?\n/).filter(function (line: string) { return /^\s*\|/.test(line) })
        var out = rows.map(function (line: string) {
          return line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(function (cell: string) { return cell.trim() })
        }).filter(function (row: string[]) {
          return row.length && !row.every(function (cell: string) { return /^:?-{2,}:?$/.test(cell) })
        })
        return out.length ? out : null
      }
      var box = document.createElement('div')
      box.innerHTML = String(text || '')
      var trs = box.querySelectorAll('tr')
      if (!trs.length) return null
      return Array.prototype.map.call(trs, function (tr: any) {
        return Array.prototype.map.call(tr.children, function (cell: any) { return String(cell.textContent || '') })
      }) as string[][]
    }

    /** 源码视图的编辑结果写回块模型；不认识的语法按纯文本保留。 */
    function commitSource (block: any, text: string): void {
      if (block.type === 'table') {
        var rows = parseTableSource(text)
        if (rows) queuePatch(block.id, { rows: rows })
        return
      }
      if (block.type !== 'paragraph') return
      var patch = D.docFormat === 'markdown' ? parseMarkdownBlock(text) : parseHtmlBlock(text)
      if (patch) queuePatch(block.id, patch)
    }

    function sourceBlock (block: any, index: number): any {
      var value = D.docFormat === 'markdown' ? blockMarkdown(block) : blockHtml(block)
      var editable = block.type === 'paragraph' || block.type === 'table'
      var area = h('textarea', {
        class: 'wrd-src' + (editable ? '' : ' readonly'),
        id: 'wrd-src-' + block.id,
        'data-block': block.id,
        rows: Math.min(14, Math.max(1, String(value).split('\n').length)),
        readonly: !editable,
        spellcheck: 'false',
        value: value,
        onfocus: function () { selectBlock(block.id) },
        onblur: function (event: any) {
          var next = String(event.target.value || '')
          if (next !== value) commitSource(block, next)
        },
        onkeydown: function (event: any) {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') event.target.blur()
        },
      })
      return h('div', {
        class: 'wrd-block wrd-src-block', id: 'wrd-block-' + block.id, 'data-index': index,
        onfocusin: function () { selectBlock(block.id) },
      }, area, blockTools(block, index))
    }

    /** 当前源码编辑目标：优先聚焦的 textarea，否则用选中的块。 */
    function readTargetText (): { block: any; area: any; text: string; start: number; end: number } | null {
      var active: any = document.activeElement
      var blockId = active && active.getAttribute ? String(active.getAttribute('data-block') || '') : ''
      var block = blockId ? findBlock(blockId) : selectedBlock()
      var area: any = block ? document.getElementById('wrd-src-' + block.id) : null
      if (!block || !area) return null
      var value = String(area.value || '')
      var start = typeof area.selectionStart === 'number' ? Number(area.selectionStart) : 0
      var end = typeof area.selectionEnd === 'number' ? Number(area.selectionEnd) : 0
      if (end <= start) { start = 0; end = value.length }
      return { block: block, area: area, text: value, start: start, end: end }
    }

    /** 给选区（没有选区就整块）包上行内标记。 */
    function wrapSource (before: string, after: string): void {
      var picked = readTargetText()
      if (!picked) { toast(t('wrd.noBlockSelected'), 'error'); return }
      var selection = picked.text.slice(picked.start, picked.end)
      var next = picked.text.slice(0, picked.start) + before + selection + after + picked.text.slice(picked.end)
      picked.area.value = next
      commitSource(picked.block, next)
    }

    /** 行前缀：对选区每一行（没有选区就整块）加前缀。 */
    function prefixSource (prefix: string): void {
      var picked = readTargetText()
      if (!picked) { toast(t('wrd.noBlockSelected'), 'error'); return }
      var segment = picked.text.slice(picked.start, picked.end)
      var prefixed = segment.split('\n').map(function (line: string) {
        return line.trim() ? prefix + line : prefix.trim()
      }).join('\n')
      var next = picked.text.slice(0, picked.start) + prefixed + picked.text.slice(picked.end)
      picked.area.value = next
      commitSource(picked.block, next)
    }

    /** 代码块：把选区（或整块）包进围栏。 */
    function fenceSource (): void {
      var picked = readTargetText()
      if (!picked) { toast(t('wrd.noBlockSelected'), 'error'); return }
      var selection = picked.text.slice(picked.start, picked.end)
      var next = picked.text.slice(0, picked.start) + '\n```\n' + selection + '\n```\n' + picked.text.slice(picked.end)
      picked.area.value = next
      commitSource(picked.block, next)
    }

    /** 整块替换为模板（表格、图片、分隔线）。 */
    function setSourceText (text: string): void {
      var picked = readTargetText()
      if (!picked) { toast(t('wrd.noBlockSelected'), 'error'); return }
      picked.area.value = text
      commitSource(picked.block, text)
    }

    /** HTML 块级标签：整块换成目标标签，保留块内文字。 */
    function htmlBlockTag (tag: string): void {
      var picked = readTargetText()
      if (!picked) { toast(t('wrd.noBlockSelected'), 'error'); return }
      var inner = picked.text.trim().replace(/^<[^>]+>/, '').replace(/<[^>]+>$/, '')
      var next = '<' + tag + '>' + inner + '</' + tag + '>'
      picked.area.value = next
      commitSource(picked.block, next)
    }

    /** 简单 HTML 转 Markdown 文本：只为把 HTML 文件读进导入框，复杂结构按纯文本保留。 */
    function htmlToMarkdown (html: string): string {
      var box = document.createElement('div')
      box.innerHTML = String(html || '')
      var out: string[] = []
      function inlineText (node: any): string {
        if (node.nodeType === 3) return node.nodeValue || ''
        if (node.nodeType !== 1) return ''
        var tag = String(node.tagName || '').toLowerCase()
        var inner = Array.prototype.map.call(node.childNodes, inlineText).join('')
        if (tag === 'br') return '\n'
        if (tag === 'strong' || tag === 'b') return '**' + inner + '**'
        if (tag === 'em' || tag === 'i') return '*' + inner + '*'
        if (tag === 'code') return '`' + inner + '`'
        if (tag === 'a') return '[' + inner + '](' + (node.getAttribute('href') || '') + ')'
        if (tag === 'img') return '![' + (node.getAttribute('alt') || 'image') + '](' + (node.getAttribute('src') || '') + ')'
        return inner
      }
      function walk (node: any): void {
        Array.prototype.forEach.call(node.childNodes, function (child: any) {
          if (child.nodeType === 3) {
            var text = String(child.nodeValue || '').trim()
            if (text) out.push(text)
            return
          }
          if (child.nodeType !== 1) return
          var tag = String(child.tagName || '').toLowerCase()
          if (/^h[1-6]$/.test(tag)) { out.push(new Array(Number(tag.slice(1)) + 1).join('#') + ' ' + inlineText(child).trim()); return }
          if (tag === 'ul' || tag === 'ol') {
            Array.prototype.forEach.call(child.querySelectorAll('li'), function (li: any, index: number) {
              out.push((tag === 'ol' ? (index + 1) + '. ' : '- ') + inlineText(li).trim())
            })
            return
          }
          if (tag === 'blockquote') { out.push('> ' + inlineText(child).trim()); return }
          if (tag === 'table') {
            Array.prototype.forEach.call(child.querySelectorAll('tr'), function (tr: any) {
              var cells = Array.prototype.map.call(tr.children, function (cell: any) { return String(cell.textContent || '').trim() })
              out.push('| ' + cells.join(' | ') + ' |')
            })
            return
          }
          if (tag === 'hr') { out.push('---'); return }
          if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article' || tag === 'li') {
            var text = inlineText(child).trim()
            if (text) out.push(text)
            return
          }
          walk(child)
        })
      }
      walk(box)
      return out.join('\n\n')
    }

    /* ------------------------------------------------------- 列表页 */

    function ensureProjects (): void {
      if (D.projects || D.projectsLoading) return
      D.projectsLoading = true
      apiGet('projects').then(function (rows) {
        D.projects = Array.isArray(rows) ? rows : []
      }).catch(function (error) {
        D.projects = []
        D.error = errorText(error)
      }).then(function () {
        D.projectsLoading = false
        if (D.page === 'word') render()
      })
    }

    function createBlank (): void {
      run(api('project/create', {}), function (doc) {
        if (!doc || !doc.blocks) return
        D.doc = doc
        D.selected = doc.blocks.length ? doc.blocks[0].id : ''
        D.saveState = t('wrd.saved')
        D.page = 'word-project'
      })
    }

    function openProject (id: any): void {
      D.page = 'word-project'
      D.doc = null
      D.selected = ''
      D.error = ''
      D.aiPreview = null
      D.aiFailures = []
      render()
      apiGet('project', { id: id }).then(function (doc) {
        D.doc = doc
        D.selected = doc && Array.isArray(doc.blocks) && doc.blocks.length ? doc.blocks[0].id : ''
        D.saveState = t('wrd.saved')
        render()
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
        render()
      })
    }

    /** 读导入文件：HTML 先转成 Markdown 文本，其余按原样进文本框。 */
    function readImportFile (file: any, area: any): void {
      if (!file) return
      var reader = new FileReader()
      reader.onload = function () {
        var text = String(reader.result || '')
        if (/\.html?$/i.test(String(file.name || '')) || /text\/html/i.test(String(file.type || ''))) {
          text = htmlToMarkdown(text)
        }
        if (area) area.value = text
      }
      reader.onerror = function () { toast(t('common.error'), 'error') }
      reader.readAsText(file)
    }

    function listPage (): any {
      ensureProjects()
      var rows = D.projects || []
      var columns = [
        { title: t('wrd.colTitle'), render: function (row: any) {
          return h('a', { class: 'link', href: '#', onclick: function (event: any) { event.preventDefault(); openProject(row.id) } }, row.title || ('#' + row.id))
        } },
        { title: t('wrd.colBlocks'), render: function (row: any) { return String(row.blockCount || 0) } },
        { title: t('wrd.colUpdated'), render: function (row: any) { return formatTime(row.updatedAt) } },
        { title: t('common.actions'), render: function (row: any) {
          return h('div', { class: 'wrd-row-actions' },
            h('button', { class: 'btn small', onclick: function () { openProject(row.id) } }, t('wrd.open')),
            h('button', { class: 'btn small danger', onclick: function () {
              if (!window.confirm(t('wrd.deleteConfirm'))) return
              api('project/remove', { id: row.id }).then(function () { D.projects = null; render() }).catch(reportError)
            } }, t('common.delete')))
        } },
      ]
      return h('div', { class: 'page wrd-page' },
        h('div', { class: 'wrd-head' },
          h('div', null,
            h('h2', { class: 'wrd-head-title' }, t('wrd.title')),
            h('p', { class: 'muted' }, t('wrd.desc'))),
          h('div', { class: 'wrd-head-actions' },
            h('button', { class: 'btn primary', disabled: D.busy, onclick: createBlank }, t('wrd.new')))),
        notice(),
        h('div', { class: 'panel' },
          h('h3', null, t('wrd.projects')),
          D.projectsLoading && !D.projects
            ? h('div', { class: 'muted' }, t('common.loading'))
            : table(columns, rows, t('wrd.noProjects'))))
    }

    /* ------------------------------------------------------- 文档页 */

    function back (): boolean {
      if (D.page === 'word-project') {
        captureActiveEdit()
        void flushDirty()
        D.page = 'word'
        D.doc = null
        D.selected = ''
        D.projects = null
        D.aiPreview = null
        D.aiFailures = []
        D.error = ''
        render()
        return true
      }
      return false
    }

    function renameDoc (event: any): void {
      var title = String(event.target.value || '').trim()
      if (!D.doc || !title || title === D.doc.title) return
      api('project/update', { id: D.doc.id, title: title }).then(function (doc) {
        D.doc = doc
        setSaveState(t('wrd.saved'))
        toast(t('wrd.saved'), 'ok')
      }).catch(reportError)
    }

    /** 执行一个返回 WordDoc 的写动作（撤销 / 插入 / 移动 / 删除 / 导入…）。 */
    function act (action: string, body?: any): void {
      if (!D.doc) return
      captureActiveEdit()
      var payload: any = body && typeof body === 'object' ? Object.assign({}, body) : {}
      if (payload.id === undefined) payload.id = D.doc.id
      run(flushDirty().then(function () { return api(action, payload) }), function (result) {
        if (result && Array.isArray(result.blocks)) {
          D.doc = result
          D.saveState = t('wrd.saved')
          if (blockIndex(D.selected) < 0) D.selected = result.blocks.length ? result.blocks[0].id : ''
        }
      })
    }

    function selectBlock (blockId: string): void {
      D.selected = blockId
      var index = blockIndex(blockId)
      var node = document.getElementById('wrd-current')
      if (node) node.textContent = index >= 0 ? t('wrd.current') + ' #' + (index + 1) : t('wrd.selectHint')
      Array.prototype.forEach.call(document.querySelectorAll('.wrd-block.active'), function (item: any) { item.classList.remove('active') })
      var el = document.getElementById('wrd-block-' + blockId)
      if (el) el.classList.add('active')
    }

    function styleClass (style: string): string {
      return 'wrd-style-' + (style || 'normal')
    }

    function paragraphBlock (block: any): any {
      var text = h('div', {
        class: 'wrd-block-text ' + styleClass(block.style) + (block.align ? ' wrd-align-' + block.align : ''),
        contenteditable: 'true',
        spellcheck: 'false',
        'data-block': block.id,
        'data-block-id': block.id,
        onfocus: function () { selectBlock(block.id) },
        onmousedown: function () { if (D.formatPainter) setTimeout(function () { applyFormatPainter(block) }, 0) },
        onblur: function (event: any) {
          var runs = serializeRuns(event.target)
          if (runSig(runs) !== runSig(block.runs)) queuePatch(block.id, { runs: runs })
        },
      })
      // 查找命中时只改渲染：命中片段拆出来包一层 <mark>，不写回文档。
      var query = String(D.findQuery || '').trim().toLowerCase()
      ;(block.runs || []).forEach(function (run: any) {
        if (!query) { text.appendChild(runNode(run)); return }
        var value = String(run.text || '')
        var lower = value.toLowerCase()
        var cursor = 0
        var hit = lower.indexOf(query)
        while (hit >= 0) {
          if (hit > cursor) text.appendChild(runNode(Object.assign({}, run, { text: value.slice(cursor, hit) })))
          text.appendChild(h('mark', { class: 'wrd-find-hit' }, value.slice(hit, hit + query.length)))
          cursor = hit + query.length
          hit = lower.indexOf(query, cursor)
        }
        if (cursor < value.length) text.appendChild(runNode(Object.assign({}, run, { text: value.slice(cursor) })))
      })
      if (!block.runs || !block.runs.length) text.appendChild(document.createElement('br'))
      return text
    }

    function tableBlock (block: any): any {
      var rows: string[][] = (Array.isArray(block.rows) ? block.rows : []).map(function (row: string[]) { return (row || []).slice() })
      if (!rows.length) rows = [['', '']]
      var timer: any = 0
      function save (): void {
        clearTimeout(timer)
        timer = setTimeout(function () {
          queuePatch(block.id, { rows: rows.map(function (row: string[]) { return row.slice() }) })
        }, 250)
      }
      var wrap = h('div', { class: 'wrd-table-wrap' })
      function rebuild (): void {
        var grid = h('table', { class: 'wrd-table' })
        rows.forEach(function (row: string[], r: number) {
          var tr = h('tr')
          row.forEach(function (cell: string, c: number) {
            tr.appendChild(h('td', null, h('input', {
              class: 'wrd-table-cell',
              value: cell,
              oninput: function (event: any) { rows[r][c] = event.target.value; save() },
              onblur: save,
            })))
          })
          grid.appendChild(tr)
        })
        wrap.replaceChildren(
          grid,
          h('div', { class: 'wrd-table-tools' },
            h('button', { class: 'btn small', onclick: function () { rows.push(rows[0].map(function () { return '' })); rebuild(); save() } }, t('wrd.addRow')),
            h('button', { class: 'btn small', onclick: function () { rows.forEach(function (row: string[]) { row.push('') }); rebuild(); save() } }, t('wrd.addColumn')),
            h('button', { class: 'btn small danger', disabled: rows.length <= 1, onclick: function () { if (rows.length > 1) { rows.pop(); rebuild(); save() } } }, t('wrd.removeRow')),
            h('button', { class: 'btn small danger', disabled: !rows[0] || rows[0].length <= 1, onclick: function () {
              if (!rows[0] || rows[0].length <= 1) return
              rows.forEach(function (row: string[]) { row.pop() })
              rebuild()
              save()
            } }, t('wrd.removeColumn'))))
      }
      rebuild()
      return wrap
    }

    function imageBlock (block: any): any {
      return h('img', {
        class: 'wrd-image',
        src: 'data:' + (block.mime || 'image/png') + ';base64,' + (block.base64 || ''),
        alt: t('wrd.image'),
        style: 'width:' + (Number(block.width) || 480) + 'px',
      })
    }

    function blockTools (block: any, index: number): any {
      var count = D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks.length : 0
      return h('div', { class: 'wrd-block-tools' },
        h('button', {
          class: 'wrd-block-tool', title: t('wrd.moveUp'), disabled: index === 0,
          onclick: function () { act('block/move', { id: D.doc.id, blockId: block.id, direction: 'up' }) },
        }, '↑'),
        h('button', {
          class: 'wrd-block-tool', title: t('wrd.moveDown'), disabled: index >= count - 1,
          onclick: function () { act('block/move', { id: D.doc.id, blockId: block.id, direction: 'down' }) },
        }, '↓'),
        h('button', {
          class: 'wrd-block-tool', title: t('wrd.insertAfter'),
          onclick: function () { act('block/insert', { id: D.doc.id, index: index + 1, block: { type: 'paragraph', style: 'normal', runs: [] } }) },
        }, '＋'),
        h('button', {
          class: 'wrd-block-tool danger', title: t('common.delete'),
          onclick: function () {
            if (!window.confirm(t('wrd.deleteBlockConfirm'))) return
            act('block/remove', { id: D.doc.id, blockId: block.id })
          },
        }, '×'))
    }

    function blockShell (block: any, index: number): any {
      // Markdown / HTML 视图：同一块模型换成源码编辑，切回 Word 不丢内容。
      if (D.docFormat !== 'word') return sourceBlock(block, index)
      var body
      if (block.type === 'table') body = tableBlock(block)
      else if (block.type === 'image') body = imageBlock(block)
      else if (block.type === 'page-break') body = h('div', { class: 'wrd-pagebreak' }, t('wrd.pageBreak'))
      else body = paragraphBlock(block)
      return h('div', {
        class: 'wrd-block', id: 'wrd-block-' + block.id, 'data-index': index,
        style: block.type === 'paragraph' && Number(block.indent) ? 'margin-left:' + Number(block.indent) + 'pt' : null,
        onfocusin: function () { selectBlock(block.id) },
      }, body, blockTools(block, index))
    }

    function outlineItems (): any[] {
      var blocks = D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      var items: any[] = []
      blocks.forEach(function (block: any) {
        if (block.type !== 'paragraph' || !/^h[1-6]$/.test(block.style)) return
        items.push({
          id: block.id,
          level: Number(block.style.slice(1)),
          text: (block.runs || []).map(function (run: any) { return run.text || '' }).join('') || t('wrd.emptyDoc'),
        })
      })
      return items
    }

    function outlinePanel (): any {
      if (!D.outlineOpen) {
        return h('aside', { class: 'wrd-outline wrd-outline-collapsed' },
          h('button', {
            class: 'wrd-outline-toggle', title: t('wrd.outline'), 'aria-label': t('wrd.outline'),
            'aria-expanded': 'false', onclick: toggleOutline,
          }, iconOr('arrowRight', '»')))
      }
      var items = outlineItems()
      return h('aside', { class: 'wrd-outline' },
        h('div', { class: 'wrd-outline-head' },
          h('div', { class: 'wrd-outline-title' }, t('wrd.outline')),
          h('button', {
            class: 'wrd-outline-toggle', title: t('common.collapse'), 'aria-label': t('common.collapse'),
            'aria-expanded': 'true', onclick: toggleOutline,
          }, iconOr('arrowLeft', '«'))),
        items.length
          ? items.map(function (item: any) {
            return h('button', {
              class: 'wrd-outline-item',
              style: 'padding-left:' + (8 + (item.level - 1) * 12) + 'px',
              title: item.text,
              onclick: function () {
                var node = document.getElementById('wrd-block-' + item.id)
                if (node) node.scrollIntoView({ behavior: 'smooth', block: 'start' })
              },
            }, item.text)
          })
          : h('div', { class: 'wrd-outline-empty' }, t('wrd.noOutline')))
    }

    function toggleOutline (): void {
      D.outlineOpen = !D.outlineOpen
      render()
    }

    function canvas (): any {
      var blocks = D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      var page = D.doc.page || {}
      function margin (value: any): string {
        return Math.round((Number(value) || 0) * 96 / 72) + 'px'
      }
      return h('div', { class: 'wrd-canvas' },
        h('div', { class: 'wrd-page-column', style: 'max-width:' + Math.round(820 * (D.zoom || 1)) + 'px' },
          ruler(page),
          h('div', {
            class: 'wrd-paper',
            style: 'padding:' + margin(page.marginTop) + ' ' + margin(page.marginRight) + ' ' +
              margin(page.marginBottom) + ' ' + margin(page.marginLeft) + ';',
            onmouseup: function () { scheduleFloatingAi() },
            onkeyup: function () { scheduleFloatingAi() },
          }, blocks.map(function (block: any, index: number) { return blockShell(block, index) }))))
    }

    /** 标尺：按 96dpi 每英寸一格，左侧阴影表示页边距起止。 */
    function ruler (page: any): any {
      var left = Math.round((Number(page.marginLeft) || 0) * 96 / 72)
      var right = Math.round((Number(page.marginRight) || 0) * 96 / 72)
      var marks: any[] = []
      for (var inch = 0; inch <= 8; inch += 1) {
        marks.push(h('span', { class: 'wrd-ruler-mark', style: 'left:' + (inch * 96) + 'px' }, String(inch)))
      }
      return h('div', { class: 'wrd-ruler', 'aria-hidden': 'true' },
        h('span', { class: 'wrd-ruler-margin', style: 'left:0;width:' + left + 'px' }),
        h('span', { class: 'wrd-ruler-margin', style: 'right:0;width:' + right + 'px' }),
        marks)
    }

    /**
     * 选中文字后的浮动 AI 工具条。
     *
     * 浮层挂在 #app 之外，显示/隐藏不重绘页面，因此不会弄丢选区；
     * 位置取选区矩形（iframe 内的视口坐标）。选区折叠或不在文档块内时隐藏。
     */
    function scheduleFloatingAi (): void {
      if (D.floatTimer) clearTimeout(D.floatTimer)
      D.floatTimer = setTimeout(function () {
        D.floatTimer = null
        var node = ensureFloatNode()
        if (!currentSelection()) { node.style.display = 'none'; return }
        var selection = window.getSelection()
        var rect = selection && selection.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null
        if (!rect) { node.style.display = 'none'; return }
        node.style.display = 'flex'
        node.style.left = Math.max(8, Math.round(rect.left)) + 'px'
        node.style.top = Math.round(rect.bottom + 6) + 'px'
      }, 150)
    }

    /** 创建（或复用）浮动工具条节点；按钮只在第一次创建时绑定。 */
    function ensureFloatNode (): any {
      if (D.floatNode && document.body.contains(D.floatNode)) return D.floatNode
      var actions = [
        { label: t('wrd.aiRewrite'), instruction: '润色选中的内容，保持原意，语言更通顺简洁。' },
        { label: t('wrd.aiExpand'), instruction: '扩写选中的内容，补充细节与论据，避免空话。' },
        { label: t('wrd.aiShorten'), instruction: '精简选中的内容，保留关键信息。' },
        { label: t('wrd.aiTranslate'), instruction: '把选中的内容翻译成英文；如果原文是英文就翻译成中文。' },
      ]
      var node = h('div', {
        class: 'wrd-float-ai',
        // 按下时阻止默认行为，保持正文选区不被按钮夺走。
        onmousedown: function (event: any) { event.preventDefault() },
      }, actions.map(function (action: any) {
        return h('button', { class: 'btn small', onclick: function () { quickAi(action.instruction) } }, action.label)
      }))
      document.body.appendChild(node)
      D.floatNode = node
      return node
    }

    /** 选区快捷 AI：把动作写成指令，走同一个 apply 流程。 */
    function quickAi (instruction: string): void {
      if (D.floatNode) D.floatNode.style.display = 'none'
      D.aiInstruction = instruction
      D.aiOpen = true
      applyInstruction(false)
    }

    /** 取块的最新 runs：优先未落盘的 DOM 修改，避免点工具栏时用旧数据覆盖正文。 */
    function currentRuns (block: any): any[] {
      if (!block) return []
      var patch = D.dirty[block.id]
      if (patch && Array.isArray(patch.runs)) return patch.runs
      return Array.isArray(block.runs) ? block.runs : []
    }

    function runFlagOn (flag: string): boolean {
      var block = selectedBlock()
      if (!block || block.type !== 'paragraph') return false
      var runs = currentRuns(block)
      return runs.length > 0 && runs.every(function (run: any) { return run[flag] === true })
    }

    function toggleRunFlag (flag: string): void {
      var block = selectedBlock()
      if (!block || block.type !== 'paragraph') return
      captureActiveEdit()
      var runs = currentRuns(block)
      var target = !(runs.length > 0 && runs.every(function (run: any) { return run[flag] === true }))
      var next = runs.map(function (run: any) {
        var copy: any = {}
        Object.keys(run).forEach(function (key) { copy[key] = run[key] })
        copy[flag] = target
        return copy
      })
      queuePatch(block.id, { runs: next })
    }

    /** 给整块文字的每个片段设置字符格式（颜色 / 高亮 / 字体 / 字号）。 */
    function applyRunField (patch: any): void {
      var block = selectedBlock()
      if (!block || block.type !== 'paragraph') return
      captureActiveEdit()
      var runs = currentRuns(block).map(function (run: any) {
        var copy: any = {}
        Object.keys(run).forEach(function (key) { copy[key] = run[key] })
        Object.keys(patch).forEach(function (key) {
          if (patch[key] === undefined) delete copy[key]
          else copy[key] = patch[key]
        })
        return copy
      })
      queuePatch(block.id, { runs: runs })
    }

    function setStyle (style: string): void {
      var block = selectedBlock()
      if (!block || block.type !== 'paragraph') return
      captureActiveEdit()
      queuePatch(block.id, { style: style })
    }

    function setAlign (align: string): void {
      var block = selectedBlock()
      if (!block || block.type !== 'paragraph') return
      captureActiveEdit()
      queuePatch(block.id, { align: align })
    }

    /** 调整块左缩进（磅），不小于 0。 */
    function changeIndent(delta: number): void {
      var block = selectedBlock()
      if (!block || block.type !== 'paragraph') return
      captureActiveEdit()
      queuePatch(block.id, { indent: Math.max(0, (Number(block.indent) || 0) + delta) })
    }

    function insertAtSelection (block: any): void {
      var blocks = D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      var index = blocks.length
      var at = D.selected ? blockIndex(D.selected) : -1
      if (at >= 0) index = at + 1
      act('block/insert', { id: D.doc.id, index: index, block: block })
    }

    /** 选中的可编辑段落与其中的字符区间（左闭右开）；没有选区时返回 null。 */
    function editableSelection (): any {
      var selection = window.getSelection ? window.getSelection() : null
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
      var range = selection.getRangeAt(0)
      var findRoot = function (node: any): any {
        while (node && node.nodeType === 1) {
          if (node.getAttribute && node.getAttribute('data-block') && node.isContentEditable) return node
          node = node.parentNode
        }
        return null
      }
      var root = findRoot(range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentNode)
      var endRoot = findRoot(range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentNode)
      if (!root || root !== endRoot) return null
      var before = range.cloneRange()
      before.selectNodeContents(root)
      before.setEnd(range.startContainer, range.startOffset)
      var start = before.toString().length
      return { root: root, blockId: root.getAttribute('data-block'), start: start, end: start + range.toString().length }
    }

    /** 在片段区间 [start, end) 上换成新片段；区间外的文字原样保留。 */
    function replaceRangeRuns (runs: any[], start: number, end: number, inserted: any[]): any[] {
      var head: any[] = []
      var tail: any[] = []
      var offset = 0
      runs.forEach(function (run: any) {
        var runEnd = offset + String(run.text || '').length
        if (runEnd <= start) head.push(run)
        else if (offset >= end) tail.push(run)
        else {
          var from = Math.max(start, offset) - offset
          var to = Math.min(end, runEnd) - offset
          if (from > 0) head.push(Object.assign({}, run, { text: String(run.text).slice(0, from) }))
          if (to < String(run.text).length) tail.push(Object.assign({}, run, { text: String(run.text).slice(to) }))
        }
        offset = runEnd
      })
      return head.concat(inserted, tail)
    }

    /** 链接地址与 DOCX 导出保持同一规则：只收 http / https / mailto，最长 2000 字符。 */
    function normalizeHref (value: string): string {
      var href = String(value || '').trim()
      if (!href || href.length > 2000) return ''
      if (!/^(https?:\/\/|mailto:)/i.test(href)) return ''
      if (/[\s\u0000-\u0008\u000e-\u001f\u007f]/.test(href)) return ''
      return href
    }

    /** 超链接：有选区时给选中文字加链接，否则插入一段带链接的段落。 */
    function insertHyperlink (): void {
      if (!D.doc) return
      var picked = editableSelection()
      var current = window.getSelection ? window.getSelection() : null
      var selectedText = picked && current ? current.toString() : ''
      var textInput = h('input', { type: 'text', value: selectedText, placeholder: t('wrd.hyperlinkText'), 'aria-label': t('wrd.hyperlinkText') })
      var urlInput = h('input', { type: 'url', placeholder: 'https://', 'aria-label': t('wrd.hyperlinkUrl') })
      showModal(t('wrd.hyperlink'), h('div', { class: 'wrd-modal' },
        h('label', { class: 'field-label' }, t('wrd.hyperlinkText')), textInput,
        h('label', { class: 'field-label' }, t('wrd.hyperlinkUrl')), urlInput), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        {
          label: t('wrd.hyperlink'),
          kind: 'primary',
          onClick: function (close: () => void) {
            var text = String(textInput.value || '').trim()
            var href = normalizeHref(urlInput.value)
            if (!text) { toast(t('wrd.hyperlinkEmpty'), 'error'); return }
            if (!href) { toast(t('wrd.hyperlinkInvalid'), 'error'); return }
            close()
            var block = picked ? findBlock(picked.blockId) : selectedBlock()
            if (picked && block && block.type === 'paragraph') {
              var runs = replaceRangeRuns(block.runs || [], picked.start, picked.end, [{ text: text, href: href }])
              queuePatch(block.id, { runs: runs })
              return
            }
            insertAtSelection({ type: 'paragraph', style: 'normal', runs: [{ text: text, href: href }] })
          },
        },
      ])
    }

    /**
     * 插入思维导图图片：列出本机导图，选中后取 SVG 导出并作为图片块插入文档。
     *
     * SVG 用 image/svg+xml 保存；DOCX 导出只支持位图，因此这里提示导出时会跳过。
     */
    function insertMindmapImage (): void {
      kit.apiGet('daily/mindmap/list').then(function (rows: any[]) {
        var list = Array.isArray(rows) ? rows : []
        if (!list.length) { toast(t('wrd.diagramEmpty'), 'error'); return }
        var select = h('select', { class: 'wrd-ribbon-select' }, list.map(function (row: any) {
          return h('option', { value: String(row.id) }, String(row.title || row.id))
        }))
        showModal(t('wrd.insertDiagram'), h('div', { class: 'wrd-modal' },
          h('p', { class: 'muted' }, t('wrd.diagramHint')), select), [
          { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
          {
            label: t('wrd.insertDiagram'),
            kind: 'primary',
            onClick: function (close: () => void) {
              var id = String(select.value || '')
              close()
              if (!id) return
              kit.apiGet('daily/mindmap/svg', { id: id }).then(function (result: any) {
                var svg = result && result.svg ? String(result.svg) : ''
                if (!svg) throw new Error(t('wrd.diagramEmpty'))
                insertAtSelection({ type: 'image', mime: 'image/svg+xml', base64: window.btoa(unescape(encodeURIComponent(svg))), width: 520 })
              }).catch(reportError)
            },
          },
        ])
      }).catch(reportError)
    }

    function openImportModal (): void {
      if (!D.doc) return
      var area = h('textarea', { class: 'wrd-import-text', rows: 10, placeholder: t('wrd.importHint') })
      var fileInput = h('input', { type: 'file', accept: '.docx', 'aria-label': t('wrd.importDocx') })
      // HTML 文件没有专用导入接口：读成文本、转成简单 Markdown 后放进文本框，再走 Markdown 导入。
      var htmlInput = h('input', {
        type: 'file', accept: '.html,.htm', 'aria-label': t('wrd.importHtml'),
        onchange: function (event: any) { readImportFile(event.target.files && event.target.files[0], area) },
      })
      showModal(t('wrd.importTitle'), h('div', { class: 'wrd-modal' }, area,
        h('div', { class: 'wrd-import-file' }, h('span', { class: 'field-label' }, t('wrd.importDocx')), fileInput),
        h('div', { class: 'wrd-import-file' }, h('span', { class: 'field-label' }, t('wrd.importHtml')), htmlInput),
        h('p', { class: 'muted' }, t('wrd.importHtmlHint'))), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        {
          label: t('wrd.importDocxAction'),
          onClick: function (close: () => void) {
            var file = fileInput.files && fileInput.files[0]
            if (!file) { toast(t('wrd.importDocxEmpty'), 'error'); return }
            close()
            var reader = new FileReader()
            reader.onload = function () {
              var dataUrl = String(reader.result || '')
              var base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
              act('import-docx', { id: D.doc.id, base64: base64 })
            }
            reader.readAsDataURL(file)
          },
        },
        {
          label: t('wrd.import'),
          kind: 'primary',
          onClick: function (close: () => void) {
            var text = String(area.value || '')
            if (!text.trim()) { toast(t('wrd.importEmpty'), 'error'); return }
            close()
            act('import', { id: D.doc.id, text: text, format: 'markdown' })
          },
        },
      ])
    }

    /* ------------------------------------------------- 多平台发送 */

    // 与 AIPDD 浏览器扩展（PUBLISH_TARGETS）及后端发布渠道保持同一组编码。
    var SEND_PLATFORMS = [
      'weixin', 'weibo', 'xiaohongshu', 'douyin', 'zhihu', 'toutiao', 'kuaishou',
      'weixin_channels', 'zsxq', 'baijiahao', 'bilibili', 'jianshu', 'douban',
    ]

    function platformLabel (id: string): string {
      return t('wrd.platform.' + id)
    }

    /** 头部只放一个「多平台发送」按钮，点击打开渠道选择与发送弹窗。 */
    function sendGroup (): any {
      return h('button', {
        class: 'wrd-ribbon-btn wrd-send-btn',
        title: t('wrd.sendPlatforms'),
        onmousedown: keepSelection,
        onclick: openSendModal,
      }, t('wrd.sendPlatforms'))
    }

    function openSendModal (): void {
      if (!D.doc) return
      var docId = String(D.doc.id)
      var picked: Record<string, boolean> = {}
      var saved = D.sendPlatforms[docId] || []
      SEND_PLATFORMS.forEach(function (id: string) { picked[id] = saved.indexOf(id) >= 0 })
      var titleInput = h('input', {
        class: 'wrd-send-title', type: 'text', value: D.doc.title || '',
        placeholder: t('wrd.sendTitlePlaceholder'), 'aria-label': t('wrd.sendTitle'),
      })
      var status = h('div', { class: 'wrd-send-status muted' }, t('wrd.sendHint'))
      var resultBox = h('div', { class: 'wrd-send-results' })
      function syncPlatforms (): void {
        D.sendPlatforms[docId] = SEND_PLATFORMS.filter(function (id: string) { return picked[id] })
      }
      var platformRows = SEND_PLATFORMS.map(function (id: string) {
        var box = h('input', {
          type: 'checkbox', checked: picked[id],
          onchange: function (event: any) { picked[id] = Boolean(event.target.checked); syncPlatforms() },
        })
        return h('label', { class: 'wrd-send-check' }, box, platformLabel(id))
      })
      var busy = false
      function send (): void {
        if (busy) return
        syncPlatforms()
        var title = String(titleInput.value || '').trim()
        if (!title) { toast(t('wrd.sendTitleRequired'), 'error'); titleInput.focus(); return }
        var targets = SEND_PLATFORMS.filter(function (id: string) { return picked[id] })
        if (!targets.length) { toast(t('wrd.sendNoPlatform'), 'error'); return }
        busy = true
        status.textContent = t('wrd.sending')
        status.className = 'wrd-send-status'
        resultBox.replaceChildren()
        api('send', { id: D.doc.id, title: title, platforms: targets }).then(function (result: any) {
          var list = result && Array.isArray(result.results) ? result.results : []
          var ok = Boolean(result && result.ok)
          status.textContent = ok ? t('wrd.sendDone') : t('wrd.sendFailed')
          status.className = 'wrd-send-status ' + (ok ? 'ok' : 'error')
          resultBox.replaceChildren.apply(resultBox, list.map(function (item: any) {
            var detail = item.status === 'SUCCESS' ? t('wrd.sendSuccess')
              : item.status === 'FILLED' ? t('wrd.sendFilled')
                : t('wrd.sendFailItem', { reason: item.errorMsg || '' })
            return h('div', { class: 'wrd-send-result ' + (item.status === 'FAILED' ? 'error' : 'ok') },
              h('strong', null, item.name || platformLabel(item.platform)),
              h('span', null, detail),
              h('span', { class: 'muted' }, item.method === 'cdp' ? t('wrd.sendViaCdp') : t('wrd.sendViaExtension')))
          }))
          toast(status.textContent || '', ok ? 'ok' : 'error')
        }).catch(function (error: any) {
          var message = errorText(error)
          status.textContent = message
          status.className = 'wrd-send-status error'
          toast(message, 'error')
        }).finally(function () { busy = false })
      }
      showModal(t('wrd.sendPlatforms'), h('div', { class: 'wrd-modal wrd-send-modal' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('wrd.sendTitle')), titleInput),
        h('div', { class: 'wrd-send-hint muted' }, t('wrd.sendHint')),
        h('div', { class: 'wrd-send-platforms' }, platformRows),
        status,
        resultBox), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('wrd.send'), kind: 'primary', onClick: send },
      ], true)
    }

    /* ------------------------------------------------- 另存为本地 */

    /** 响应头里的文件名：优先 RFC 5987 的 UTF-8 文件名，其次普通 filename，缺省用标题 + 扩展名。 */
    function downloadName (header: string, fallback: string): string {
      var utf = /filename\*=UTF-8''([^;]+)/i.exec(header || '')
      if (utf && utf[1]) {
        try { return decodeURIComponent(utf[1].trim().replace(/^"|"$/g, '')) } catch (error) { void error }
      }
      var plain = /filename="?([^";]+)"?/i.exec(header || '')
      return plain && plain[1] ? plain[1].trim() : fallback
    }

    /** 没有响应头时的文件名：文档标题去掉非法字符，再补上对应扩展名。 */
    function exportFallbackName (title: any, format: string): string {
      var ext = format === 'markdown' ? '.md' : format === 'html' ? '.html' : '.docx'
      var base = String(title || '').replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 120) || t('wrd.exportFallbackName')
      return base + ext
    }

    /** 把 Blob 交给临时隐藏链接保存到本机；链接点击后立即移除并回收 ObjectURL。 */
    function saveBlob (blob: Blob, filename: string): void {
      var href = URL.createObjectURL(blob)
      var link = document.createElement('a')
      link.href = href
      link.download = filename
      link.rel = 'noopener'
      link.style.display = 'none'
      document.body.appendChild(link)
      try {
        link.click()
      } finally {
        link.remove()
        setTimeout(function () {
          if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(href)
        }, 1000)
      }
    }

    /** 导出当前文档到本地：先捕获并落盘未提交编辑，再用 fetch 取字节流交给隐藏链接下载。 */
    function downloadDocument (format: string): void {
      if (!D.doc) return
      var doc = D.doc
      captureSourceEdit()
      captureActiveEdit()
      var url = '/api/intelligent-work/daily/download?what=word&id=' + encodeURIComponent(String(doc.id)) + '&format=' + encodeURIComponent(format)
      flushDirty().then(function () {
        return fetch(url)
      }).then(function (response: any) {
        if (!response || !response.ok) {
          var status = response && response.status !== undefined ? String(response.status) : ''
          throw new Error(t('wrd.exportFailed') + (status ? ' (' + status + ')' : ''))
        }
        var header = response.headers && typeof response.headers.get === 'function' ? String(response.headers.get('content-disposition') || '') : ''
        var fallback = exportFallbackName(D.doc && D.doc.title !== undefined ? D.doc.title : doc.title, format)
        var filename = downloadName(header, fallback)
        return response.blob().then(function (blob: Blob) {
          saveBlob(blob, filename)
          toast(t('wrd.exportDone'), 'ok')
        })
      }).catch(function (error: any) {
        var message = errorText(error)
        toast(message, 'error')
        reportError(error)
      })
    }

    /** 功能区里的「另存为本地」：Word / Markdown / HTML 三种格式。 */
    function exportGroup (): any {
      return ribbonGroup(t('wrd.exportLocal'), [
        ribbonButton(t('wrd.exportDocxFile'), t('wrd.exportDocxFile'), function () { downloadDocument('docx') }, { icon: 'download', iconFallback: '' }),
        ribbonButton(t('wrd.exportMdFile'), t('wrd.exportMdFile'), function () { downloadDocument('markdown') }, { icon: 'download', iconFallback: '' }),
        ribbonButton(t('wrd.exportHtmlFile'), t('wrd.exportHtmlFile'), function () { downloadDocument('html') }, { icon: 'download', iconFallback: '' }),
      ])
    }

    function ribbonGroup (label: string, children: any[]): any {
      return h('div', { class: 'wrd-ribbon-group' },
        h('div', { class: 'wrd-ribbon-row' }, children),
        h('div', { class: 'wrd-ribbon-label' }, label))
    }

    /** 顶层标签页：与 Office 一致的固定页签，当前版本只有「开始」有内容。 */
    /** 页签定义：每个页签只放自己的工具组，切换时整条功能区换内容。 */
    var WORD_TABS = ['home', 'insert', 'layout', 'review', 'ai']

    function ribbonTabs (): any {
      return h('div', { class: 'wrd-ribbon-tabs', role: 'tablist' }, WORD_TABS.map(function (id: string) {
        return h('button', {
          class: 'wrd-ribbon-tab' + (D.ribbonTab === id ? ' active' : ''),
          role: 'tab', 'aria-selected': D.ribbonTab === id ? 'true' : 'false',
          onclick: function () { D.ribbonTab = id; render() },
        }, t('wrd.tab' + id.charAt(0).toUpperCase() + id.slice(1)))
      }))
    }

    function ribbonButton (label: string, title: string, onclick: () => void, opts?: any): any {
      var options = opts || {}
      var children: any[] = []
      if (options.icon) children.push(iconOr(options.icon, options.iconFallback || ''))
      if (label) children.push(label)
      return h('button', {
        class: 'wrd-ribbon-btn' + (options.active ? ' active' : ''),
        title: title,
        'aria-label': title,
        disabled: options.disabled,
        onmousedown: keepSelection,
        onclick: onclick,
      }, children)
    }

    function ribbon (): any {
      var block = selectedBlock()
      var hasBlock = Boolean(block && block.type === 'paragraph')
      var format = D.docFormat || 'word'
      // 样式库：与 Office 一样以预览样式排开，点击即应用。
      var styleGallery = h('div', { class: 'wrd-style-gallery' }, STYLES.map(function (style: string) {
        var active = hasBlock ? block.style === style : style === 'normal'
        return h('button', {
          class: 'wrd-style-card wrd-style-card-' + style + (active ? ' active' : ''),
          title: t('wrd.style' + style.charAt(0).toUpperCase() + style.slice(1)),
          disabled: !hasBlock,
          onmousedown: keepSelection,
          onclick: function () { setStyle(style) },
        }, t('wrd.style' + style.charAt(0).toUpperCase() + style.slice(1)))
      }))
      return h('div', { class: 'wrd-ribbon-box' },
        ribbonTabs(),
        h('div', { class: 'wrd-ribbon' },
          format === 'markdown' ? markdownRibbonGroups() : format === 'html' ? htmlRibbonGroups() : wordRibbonGroups(styleGallery, block, hasBlock),
          sendGroup(),
          D.ribbonTab === 'insert' ? insertTabGroups() : null,
          D.ribbonTab === 'layout' ? layoutTabGroups() : null,
          D.ribbonTab === 'review' ? reviewTabGroups() : null,
          D.ribbonTab === 'ai' ? aiTabGroups() : null))
    }

    /** Word 视图的功能区：原有富文本工具。 */
    function wordRibbonGroups (styleGallery: any, block: any, hasBlock: boolean): any {
      return h('div', { class: 'wrd-ribbon-groups' },
        ribbonGroup(t('wrd.history'), [
          ribbonButton('', t('wrd.undo'), function () { act('undo') }, { icon: 'undo', iconFallback: '↶' }),
          ribbonButton('', t('wrd.redo'), function () { act('redo') }, { icon: 'redo', iconFallback: '↷' }),
          ribbonButton(t('wrd.painter'), t('wrd.painter'), toggleFormatPainter, { active: Boolean(D.formatPainter), disabled: !hasBlock, icon: 'brush', iconFallback: '' }),
          ribbonButton(t('wrd.find'), t('wrd.find'), function () { D.findOpen = true; render() }, { icon: 'search', iconFallback: '' }),
        ]),
        ribbonGroup(t('wrd.clipboard'), [
          ribbonButton(t('wrd.cut'), t('wrd.cut'), function () { clipboardAction('cut') }, { icon: 'cut', iconFallback: '' }),
          ribbonButton(t('wrd.copy'), t('wrd.copy'), function () { clipboardAction('copy') }, { icon: 'copy', iconFallback: '' }),
          ribbonButton(t('wrd.paste'), t('wrd.paste'), function () { clipboardAction('paste') }, { icon: 'paste', iconFallback: '' }),
          ribbonButton(t('wrd.wordCount'), t('wrd.wordCount'), showWordCount),
          ribbonButton(t('wrd.print'), t('wrd.print'), function () { window.print() }, { icon: 'print', iconFallback: '' }),
        ]),
        ribbonGroup(t('wrd.style'), [styleGallery]),
        ribbonGroup(t('wrd.format'), [
          ribbonButton('B', t('wrd.bold'), function () { toggleRunFlag('bold') }, { active: runFlagOn('bold'), disabled: !hasBlock }),
          ribbonButton('I', t('wrd.italic'), function () { toggleRunFlag('italic') }, { active: runFlagOn('italic'), disabled: !hasBlock }),
          ribbonButton('U', t('wrd.underline'), function () { toggleRunFlag('underline') }, { active: runFlagOn('underline'), disabled: !hasBlock }),
          ribbonButton('S', t('wrd.strike'), function () { toggleRunFlag('strike') }, { active: runFlagOn('strike'), disabled: !hasBlock }),
          h('input', {
            type: 'color', title: t('wrd.color'), 'aria-label': t('wrd.color'), value: '#111111', disabled: !hasBlock,
            onchange: function (event: any) { applyRunField({ color: String(event.target.value).replace('#', '') }) },
          }),
          h('select', {
            class: 'wrd-ribbon-select', title: t('wrd.highlight'), disabled: !hasBlock,
            onchange: function (event: any) { applyRunField({ highlight: event.target.value || undefined }) },
          }, [['', t('wrd.highlightNone')]].concat(Object.keys(HIGHLIGHTS).map(function (key: string) { return [key, t('wrd.highlight.' + key)] })).map(function (item: any) {
            return h('option', { value: item[0] }, item[1])
          })),
          h('select', {
            class: 'wrd-ribbon-select', title: t('wrd.font'), disabled: !hasBlock,
            onchange: function (event: any) { applyRunField({ fontFamily: event.target.value || undefined }) },
          }, ['', '宋体', '黑体', '微软雅黑', '楷体', 'Times New Roman', 'Arial', 'Calibri'].map(function (name: string) {
            return h('option', { value: name }, name || t('wrd.fontDefault'))
          })),
          h('input', {
            type: 'number', min: '6', max: '72', value: '12', title: t('wrd.fontSize'), style: 'width:56px',
            disabled: !hasBlock, onchange: function (event: any) { applyRunField({ fontSize: Number(event.target.value) || undefined }) },
          }),
        ]),
        ribbonGroup(t('wrd.align'), [
          ribbonButton('', t('wrd.alignLeft'), function () { setAlign('left') }, { active: hasBlock && (!block.align || block.align === 'left'), disabled: !hasBlock, icon: 'alignLeft', iconFallback: '⇤' }),
          ribbonButton('', t('wrd.alignCenter'), function () { setAlign('center') }, { active: hasBlock && block.align === 'center', disabled: !hasBlock, icon: 'alignCenter', iconFallback: '↔' }),
          ribbonButton('', t('wrd.alignRight'), function () { setAlign('right') }, { active: hasBlock && block.align === 'right', disabled: !hasBlock, icon: 'alignRight', iconFallback: '⇥' }),
          ribbonButton('', t('wrd.alignJustify'), function () { setAlign('justify') }, { active: hasBlock && block.align === 'justify', disabled: !hasBlock, icon: 'alignJustify', iconFallback: '☰' }),
        ]),
        exportGroup())
    }

    /** Markdown 视图的功能区：对选区（无选区则整块）包 Markdown 语法。 */
    function markdownRibbonGroups (): any {
      return h('div', { class: 'wrd-ribbon-groups' },
        ribbonGroup(t('wrd.mdHeading'), [
          ribbonButton('#', t('wrd.styleH1'), function () { prefixSource('# ') }),
          ribbonButton('##', t('wrd.styleH2'), function () { prefixSource('## ') }),
          ribbonButton('###', t('wrd.styleH3'), function () { prefixSource('### ') }),
        ]),
        ribbonGroup(t('wrd.format'), [
          ribbonButton('B', t('wrd.bold'), function () { wrapSource('**', '**') }),
          ribbonButton('I', t('wrd.italic'), function () { wrapSource('*', '*') }),
          ribbonButton('S', t('wrd.strike'), function () { wrapSource('~~', '~~') }),
          ribbonButton('`', t('wrd.codeInline'), function () { wrapSource('`', '`') }),
          ribbonButton('', t('wrd.link'), function () { wrapSource('[', '](https://)') }, { icon: 'link', iconFallback: '🔗' }),
        ]),
        ribbonGroup(t('wrd.mdList'), [
          ribbonButton('', t('wrd.styleBullet'), function () { prefixSource('- ') }, { icon: 'bulletList', iconFallback: '•' }),
          ribbonButton('', t('wrd.styleNumber'), function () { prefixSource('1. ') }, { icon: 'numberList', iconFallback: '1.' }),
          ribbonButton('', t('wrd.styleQuote'), function () { prefixSource('> ') }, { icon: 'quote', iconFallback: '❝' }),
          ribbonButton('', t('wrd.codeBlock'), fenceSource, { icon: 'codeBlock', iconFallback: '```' }),
        ]),
        ribbonGroup(t('wrd.insert'), [
          ribbonButton(t('wrd.insertTable'), t('wrd.insertTable'), function () {
            setSourceText('| ' + t('wrd.tableHeader') + ' | ' + t('wrd.tableHeader') + ' |\n| --- | --- |\n|  |  |')
          }, { icon: 'table', iconFallback: '' }),
          ribbonButton('', t('wrd.undo'), function () { act('undo') }, { icon: 'undo', iconFallback: '↶' }),
          ribbonButton('', t('wrd.redo'), function () { act('redo') }, { icon: 'redo', iconFallback: '↷' }),
        ]),
        exportGroup())
    }

    /** HTML 视图的功能区：对选区（无选区则整块）包 HTML 标签。 */
    function htmlRibbonGroups (): any {
      return h('div', { class: 'wrd-ribbon-groups' },
        ribbonGroup(t('wrd.htmlBlock'), [
          ribbonButton(t('wrd.insertParagraph'), t('wrd.insertParagraph'), function () { htmlBlockTag('p') }),
          ribbonButton('H1', t('wrd.styleH1'), function () { htmlBlockTag('h1') }),
          ribbonButton('H2', t('wrd.styleH2'), function () { htmlBlockTag('h2') }),
          ribbonButton('H3', t('wrd.styleH3'), function () { htmlBlockTag('h3') }),
        ]),
        ribbonGroup(t('wrd.format'), [
          ribbonButton('B', t('wrd.bold'), function () { wrapSource('<strong>', '</strong>') }),
          ribbonButton('I', t('wrd.italic'), function () { wrapSource('<em>', '</em>') }),
          ribbonButton('U', t('wrd.underline'), function () { wrapSource('<u>', '</u>') }),
          ribbonButton('</>', t('wrd.codeInline'), function () { wrapSource('<code>', '</code>') }),
          ribbonButton('', t('wrd.link'), function () { wrapSource('<a href="https://">', '</a>') }, { icon: 'link', iconFallback: '🔗' }),
        ]),
        ribbonGroup(t('wrd.htmlList'), [
          ribbonButton('UL', 'ul', function () { htmlBlockTag('ul') }),
          ribbonButton('OL', 'ol', function () { htmlBlockTag('ol') }),
          ribbonButton('', t('wrd.styleQuote'), function () { htmlBlockTag('blockquote') }, { icon: 'quote', iconFallback: '❝' }),
        ]),
        ribbonGroup(t('wrd.insert'), [
          ribbonButton(t('wrd.insertTable'), t('wrd.insertTable'), function () {
            setSourceText('<table><tr><td>' + t('wrd.tableHeader') + '</td><td>' + t('wrd.tableHeader') + '</td></tr><tr><td></td><td></td></tr></table>')
          }, { icon: 'table', iconFallback: '' }),
          ribbonButton(t('wrd.insertImage'), t('wrd.insertImage'), pickImage, { icon: 'image', iconFallback: '' }),
          ribbonButton('hr', 'hr', function () { setSourceText('<hr>') }),
          ribbonButton('', t('wrd.undo'), function () { act('undo') }, { icon: 'undo', iconFallback: '↶' }),
          ribbonButton('', t('wrd.redo'), function () { act('redo') }, { icon: 'redo', iconFallback: '↷' }),
        ]),
        exportGroup())
    }

    /** 「插入」页签：段落、表格、分页、图片、思维导图与导入。 */
    function insertTabGroups (): any {
      return h('div', { class: 'wrd-ribbon-groups' },
        ribbonGroup(t('wrd.insert'), [
          ribbonButton(t('wrd.insertParagraph'), t('wrd.insertParagraph'), function () { insertAtSelection({ type: 'paragraph', style: 'normal', runs: [] }) }, { icon: 'text', iconFallback: '' }),
          ribbonButton(t('wrd.insertTable'), t('wrd.insertTable'), function () {
            insertAtSelection({ type: 'table', rows: [[t('wrd.tableHeader'), t('wrd.tableHeader')], ['', '']] })
          }, { icon: 'table', iconFallback: '' }),
          ribbonButton(t('wrd.insertPageBreak'), t('wrd.insertPageBreak'), function () { insertAtSelection({ type: 'page-break' }) }, { icon: 'pageBreak', iconFallback: '' }),
          ribbonButton('', t('wrd.hyperlink'), insertHyperlink, { icon: 'link', iconFallback: '🔗' }),
          ribbonButton(t('wrd.insertImage'), t('wrd.insertImage'), pickImage, { icon: 'image', iconFallback: '' }),
          ribbonButton(t('wrd.insertDiagram'), t('wrd.insertDiagram'), insertMindmapImage),
        ]),
        ribbonGroup(t('wrd.importTitle'), [
          ribbonButton(t('wrd.importMd'), t('wrd.importMd'), openImportModal, { icon: 'upload', iconFallback: '' }),
        ]))
    }

    /** 选一张本地图片并插入为图片块。 */
    function pickImage (): void {
      var input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif' })
      input.onchange = function () {
        var file = input.files && input.files[0]
        if (!file) return
        var reader = new FileReader()
        reader.onload = function () {
          var dataUrl = String(reader.result || '')
          var comma = dataUrl.indexOf(',')
          insertAtSelection({ type: 'image', mime: file.type || 'image/png', base64: dataUrl.slice(comma + 1), width: 480 })
        }
        reader.readAsDataURL(file)
      }
      input.click()
    }

    /** 「布局」页签：页边距、缩进、对齐偏好与缩放。 */
    function layoutTabGroups (): any {
      var page = (D.doc && D.doc.page) || {}
      return h('div', { class: 'wrd-ribbon-groups' },
        ribbonGroup(t('wrd.margins'), [
          h('select', {
            class: 'wrd-ribbon-select', title: t('wrd.margins'),
            onchange: function (event: any) {
              var margin = Number(event.target.value) || 72
              api('project/update', { id: D.doc.id, page: { marginTop: margin, marginRight: margin, marginBottom: margin, marginLeft: margin } }).then(function (doc: any) {
                if (doc && doc.blocks) D.doc = doc
                toast(t('wrd.saved'), 'ok')
                render()
              }).catch(reportError)
            },
          }, [72, 54, 36, 18].map(function (margin: number) {
            return h('option', { value: String(margin), selected: Number(page.marginTop) === margin }, t('wrd.marginOption', { margin: margin }))
          })),
        ]),
        ribbonGroup(t('wrd.indent'), [
          ribbonButton(t('wrd.indent'), t('wrd.indent'), function () { changeIndent(36) }, { disabled: !selectedBlock() }),
          ribbonButton(t('wrd.outdent'), t('wrd.outdent'), function () { changeIndent(-36) }, { disabled: !selectedBlock() }),
        ]),
        ribbonGroup(t('wrd.zoom'), [
          h('input', {
            type: 'range', min: '0.6', max: '1.6', step: '0.1', value: String(D.zoom || 1), class: 'wrd-zoom-range',
            title: t('wrd.zoom'), oninput: function (event: any) { setZoom(Number(event.target.value) || 1) },
          }),
        ]))
    }

    /** 「引用」页签：插入常见文档结构块。 */
    function reviewTabGroups (): any {
      return h('div', { class: 'wrd-ribbon-groups' },
        ribbonGroup(t('wrd.insert'), [
          ribbonButton(t('wrd.styleQuote'), t('wrd.styleQuote'), function () {
            insertAtSelection({ type: 'paragraph', style: 'quote', runs: [] })
          }),
          ribbonButton(t('wrd.styleBullet'), t('wrd.styleBullet'), function () {
            insertAtSelection({ type: 'paragraph', style: 'bullet', runs: [] })
          }),
          ribbonButton(t('wrd.styleNumber'), t('wrd.styleNumber'), function () {
            insertAtSelection({ type: 'paragraph', style: 'number', runs: [] })
          }),
        ]),
        ribbonGroup(t('wrd.history'), [
          ribbonButton('', t('wrd.undo'), function () { act('undo') }, { icon: 'undo', iconFallback: '↶' }),
          ribbonButton('', t('wrd.redo'), function () { act('redo') }, { icon: 'redo', iconFallback: '↷' }),
        ]))
    }

    /** 「AI」页签：助手开关与一键审阅。 */
    function aiTabGroups (): any {
      return h('div', { class: 'wrd-ribbon-groups' },
        ribbonGroup(t('wrd.ai'), [
          ribbonButton('', t('wrd.ai'), function () { D.aiOpen = !D.aiOpen; D.sideTab = 'ai'; render(); if (D.aiOpen) loadRevisions() }, { active: D.aiOpen, icon: 'spark', iconFallback: '✦' }),
          ribbonButton(t('wrd.aiCheck'), t('wrd.aiCheck'), function () { quickAi('检查全文：列出前后不一致、重复和缺失的地方，并给出修改建议。') }),
          ribbonButton(t('wrd.aiPolish'), t('wrd.aiPolish'), function () { quickAi('通读全文，统一语气与术语，润色表达，保持原意。') }),
        ]))
    }

    function aiPanel (): any {
      if (!D.aiOpen) return null
      var summary = Array.isArray(D.aiPreview) ? D.aiPreview : []
      var failures = Array.isArray(D.aiFailures) ? D.aiFailures : []
      return h('aside', { class: 'wrd-ai' },
        h('div', { class: 'wrd-ai-head' }, t('wrd.ai')),
        h('textarea', {
          class: 'wrd-ai-input', rows: 4, placeholder: t('wrd.aiHint'), 'aria-label': t('wrd.aiInstruction'),
          value: D.aiInstruction,
          oninput: function (event: any) { D.aiInstruction = event.target.value },
        }),
        h('label', { class: 'wrd-ai-scope' }, t('wrd.aiScope'),
          h('select', { onchange: function (event: any) { D.aiScope = event.target.value } },
            h('option', { value: 'block', selected: D.aiScope === 'block' }, t('wrd.aiScopeBlock')),
            h('option', { value: 'doc', selected: D.aiScope === 'doc' }, t('wrd.aiScopeDoc')))),
        // 样式主题库 / 文章风格库：选中的内容会拼进 AI 指令，生成与改写都受益。
        h('label', { class: 'wrd-ai-scope' }, t('wrd.aiTheme'),
          h('select', { onchange: function (event: any) { D.aiTheme = event.target.value } },
            h('option', { value: '' }, t('wrd.aiThemeNone')),
            THEME_PRESETS.map(function (theme: any) {
              return h('option', { value: theme.id, selected: D.aiTheme === theme.id }, theme.name + ' · ' + theme.scene)
            }))),
        h('label', { class: 'wrd-ai-scope' }, t('wrd.aiStyle'),
          h('select', { onchange: function (event: any) { D.aiStyle = event.target.value } },
            h('option', { value: '' }, t('wrd.aiStyleNone')),
            STYLE_PRESETS.map(function (style: any) {
              return h('option', { value: style.id, selected: D.aiStyle === style.id }, style.name + ' · ' + style.scene)
            }))),
        h('div', { class: 'wrd-ai-actions' },
          h('button', { class: 'btn small primary', disabled: D.busy, onclick: generateDraft }, t('wrd.aiGenerate')),
          h('button', { class: 'btn small', disabled: D.busy, onclick: function () { applyInstruction(true) } }, t('wrd.aiPreview')),
          h('button', { class: 'btn small primary', disabled: D.busy, onclick: function () { applyInstruction(false) } }, t('wrd.aiApply'))),
        summary.length
          ? h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.aiSummary')),
            summary.map(function (line: string) { return h('div', null, line) }))
          : null,
        failures.length
          ? h('div', { class: 'wrd-ai-failures' },
            h('strong', null, t('wrd.aiFailures')),
            failures.map(function (line: string) { return h('div', null, line) }))
          : null,
        revisionsBox())
    }

    /** AI 修订历史：每条是一次可撤销的 AI 修改，回退即撤销一步。 */
    function revisionsBox (): any {
      var list = Array.isArray(D.revisions) ? D.revisions : []
      return h('div', { class: 'wrd-ai-history' },
        h('div', { class: 'wrd-ai-history-head' },
          h('strong', null, t('wrd.aiHistory')),
          h('button', { class: 'btn small ghost', onclick: loadRevisions }, t('common.refresh'))),
        list.length
          ? list.map(function (item: any, index: number) {
            return h('div', { class: 'wrd-ai-history-row' },
              h('span', { class: 'ellipsis', title: item.instruction }, String(index + 1) + '. ' + String(item.instruction || item.label || '')),
              h('button', { class: 'btn small', disabled: D.busy, onclick: function () { revertRevision() } }, t('wrd.aiRevert')))
          })
          : h('div', { class: 'muted' }, t('wrd.aiHistoryEmpty')))
    }

    function loadRevisions (): void {
      if (!D.doc) return
      apiGet('revisions', { id: D.doc.id }).then(function (rows) {
        D.revisions = Array.isArray(rows) ? rows : []
        render()
      }).catch(reportError)
    }

    /** 回退最近一次 AI 修改：撤销栈是线性的，只能从最新一步开始退。 */
    function revertRevision (): void {
      if (!D.doc) return
      act('undo')
      setTimeout(loadRevisions, 50)
    }

    function generateDraft (): void {
      if (!D.doc) return
      captureActiveEdit()
      void flushDirty()
      run(api('generate', { id: D.doc.id, topic: D.doc.title, instruction: themedInstruction(String(D.aiInstruction || '')) }), function (result) {
        if (!result) return
        if (result.doc) D.doc = result.doc
        D.aiFailures = Array.isArray(result.failures) ? result.failures : []
        D.aiPreview = null
        D.saveState = t('wrd.saved')
        toast(t('wrd.saved'), 'ok')
      })
    }

    /**
     * 当前选区（只认块内文字）：块 id 与起止偏移，供 AI 只改选中的一段。
     * 没有选中文字时返回 null，调用方退回整块范围。
     */
    function currentSelection (): { blockId: string; start: number; end: number } | null {
      var selection = window.getSelection ? window.getSelection() : null
      if (!selection || !selection.rangeCount || selection.isCollapsed) return null
      var range = selection.getRangeAt(0)
      var host: any = range.startContainer
      while (host && host.nodeType !== 1) host = host.parentNode
      while (host && !host.getAttribute('data-block-id')) host = host.parentNode
      if (!host) return null
      var blockId = String((host as any).getAttribute('data-block-id') || '')
      if (!blockId) return null
      var block = findBlock(blockId)
      if (!block) return null
      var box = document.createRange()
      box.selectNodeContents(host)
      var beforeStart = box.cloneRange()
      beforeStart.setEnd(range.startContainer, range.startOffset)
      var beforeEnd = box.cloneRange()
      beforeEnd.setEnd(range.endContainer, range.endOffset)
      var start = String(beforeStart.toString() || '').length
      var end = String(beforeEnd.toString() || '').length
      return end > start ? { blockId: blockId, start: start, end: end } : null
    }

    /**
     * 把选中的主题 / 风格拼进指令：主题管排版与气质，风格管叙事结构。
     * 两者都是补充说明，不改变用户原话的意图。
     */
    function themedInstruction (instruction: string): string {
      var parts: string[] = [instruction]
      var theme = THEME_PRESETS.filter(function (item: any) { return item.id === D.aiTheme })[0]
      var style = STYLE_PRESETS.filter(function (item: any) { return item.id === D.aiStyle })[0]
      if (theme) {
        parts.push('排版主题：' + theme.name + '（主色 ' + theme.accent + '；' + theme.scene + '）。'
          + '请按该主题的气质组织结构：' + theme.structure)
      }
      if (style) {
        parts.push('文章风格：' + style.name + '（' + style.scene + '）。写作要求：' + style.rules)
      }
      return parts.join('\n\n')
    }

    function applyInstruction (dryRun: boolean): void {
      if (!D.doc) return
      var instruction = String(D.aiInstruction || '').trim()
      if (!instruction) { toast(t('wrd.aiNoInstruction'), 'error'); return }
      instruction = themedInstruction(instruction)
      var picked = currentSelection()
      var blockId = picked ? picked.blockId : (D.aiScope === 'block' ? D.selected : '')
      if (D.aiScope === 'block' && !blockId) { toast(t('wrd.noBlockSelected'), 'error'); return }
      captureActiveEdit()
      void flushDirty()
      run(api('apply', {
        id: D.doc.id,
        instruction: instruction,
        blockId: blockId || undefined,
        ...(picked ? { selection: { blockId: picked.blockId, start: picked.start, end: picked.end } } : {}),
        dryRun: dryRun,
      }), function (result) {
        if (!result) return
        D.aiPreview = Array.isArray(result.summary) ? result.summary : (result.summary ? [String(result.summary)] : [])
        D.aiFailures = []
        if (!dryRun && result.doc) {
          D.doc = result.doc
          D.saveState = t('wrd.saved')
          toast(t('wrd.saved'), 'ok')
        }
      })
    }

    function isFormTarget (target: any): boolean {
      if (!target || !target.tagName) return false
      var tag = String(target.tagName).toLowerCase()
      return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable === true
    }

    /* --------------------------------------------------- 查找 / 格式刷 / 剪贴板 */

    /** 全文命中数：只数段落块里不重叠的出现次数。 */
    function findMatches (): number {
      var query = String(D.findQuery || '').trim().toLowerCase()
      if (!query) return 0
      var total = 0
      var blocks = D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      blocks.forEach(function (block: any) {
        var text = blockText(block).toLowerCase()
        var index = text.indexOf(query)
        while (index >= 0) { total += 1; index = text.indexOf(query, index + query.length) }
      })
      return total
    }

    /** 查找栏：输入即高亮（只改渲染），上下按钮滚动到命中的块。 */
    function findBar (): any {
      if (!D.findOpen) return null
      var matches = findMatches()
      return h('div', { class: 'wrd-find-bar' },
        h('input', {
          type: 'search', placeholder: t('wrd.findPlaceholder'), value: D.findQuery, 'aria-label': t('wrd.findPlaceholder'),
          oninput: function (event: any) { D.findQuery = event.target.value; render() },
          onkeydown: function (event: any) { if (event.key === 'Escape') { D.findOpen = false; D.findQuery = ''; render() } },
        }),
        h('span', { class: 'muted' }, matches ? t('wrd.findCount', { count: matches }) : t('wrd.findNone')),
        h('button', { class: 'btn small', onclick: function () { jumpMatch(1) }, title: t('wrd.findAll') }, '↓'),
        h('button', { class: 'btn small ghost', 'aria-label': t('common.close'), onclick: function () { D.findOpen = false; D.findQuery = ''; render() } }, '×'))
    }

    /** 跳到下一个命中块（循环）。 */
    function jumpMatch (direction: number): void {
      var query = String(D.findQuery || '').trim().toLowerCase()
      if (!query) return
      var blocks = D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      var hits = blocks.filter(function (block: any) { return blockText(block).toLowerCase().indexOf(query) >= 0 })
      if (!hits.length) return
      var current = -1
      hits.forEach(function (block: any, index: number) { if (block.id === D.findAt) current = index })
      var next = (current + direction + hits.length) % hits.length
      D.findAt = hits[next].id
      var node = document.getElementById('wrd-block-' + D.findAt)
      if (node) node.scrollIntoView({ block: 'center' })
    }

    /** 点击格式刷按钮时不抢走正文焦点与选区。 */
    function keepSelection (event: any): void {
      if (event && event.preventDefault) event.preventDefault()
    }

    /** 格式刷：复制当前块的样式与片段格式，下一次点击块时应用。 */
    function toggleFormatPainter (): void {
      captureActiveEdit()
      var block = selectedBlock()
      if (!block || block.type !== 'paragraph') return
      if (D.formatPainter) { D.formatPainter = null; toast(t('wrd.painterOff'), 'ok'); render(); return }
      D.formatPainter = { style: block.style, runs: currentRuns(block).map(function (run: any) {
        var copy: any = {}
        Object.keys(run).forEach(function (key) { if (key !== 'text') copy[key] = run[key] })
        return copy
      }) }
      toast(t('wrd.painterOn'), 'ok')
      render()
    }

    /** 点击目标块时应用格式刷（一次性）。 */
    function applyFormatPainter (block: any): void {
      if (!D.formatPainter || !block || block.type !== 'paragraph') return
      captureActiveEdit()
      var source = D.formatPainter
      D.formatPainter = null
      var runs = currentRuns(block).map(function (run: any, index: number) {
        var sample = source.runs[index % Math.max(1, source.runs.length)] || {}
        return Object.assign({ text: run.text }, sample)
      })
      queuePatch(block.id, { style: source.style, runs: runs })
      render()
    }

    /** 剪贴板：优先 execCommand（保留编辑态），粘贴走异步剪贴板 API。 */
    function clipboardAction(action: 'cut' | 'copy' | 'paste'): void {
      if (action === 'paste') {
        if (!navigator.clipboard || !navigator.clipboard.readText) { toast(t('wrd.pasteBlocked'), 'error'); return }
        navigator.clipboard.readText().then(function (text) {
          if (!text) return
          insertAtSelection({ type: 'paragraph', style: 'normal', runs: [{ text: text }] })
        }).catch(function () { toast(t('wrd.pasteBlocked'), 'error') })
        return
      }
      try {
        if (!document.execCommand(action)) toast(t('wrd.clipboardBlocked'), 'error')
      } catch (error) { toast(t('wrd.clipboardBlocked'), 'error') }
    }

    /** 字数统计：字符、词、段落数。 */
    function showWordCount (): void {
      var blocks = D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      var text = blocks.map(blockText).join('\n')
      var words = countWords()
      toast(t('wrd.countToast', { chars: text.length, words: words, paragraphs: blocks.length }), 'ok')
    }

    function onKey (event: any): void {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      var key = String(event.key || '').toLowerCase()
      if (key === 'f') { event.preventDefault(); D.findOpen = true; render(); return }
      if (key === 'p') { event.preventDefault(); window.print(); return }
      var target = event.target
      if (target && target.isContentEditable && (key === 'b' || key === 'i' || key === 'u')) {
        event.preventDefault()
        try {
          document.execCommand(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline')
        } catch (error) { void error }
        return
      }
      if (!isFormTarget(target) && (key === 'z' || key === 'y')) {
        event.preventDefault()
        act(key === 'z' && !event.shiftKey ? 'undo' : 'redo')
      }
    }

    function statusBar (): any {
      var blocks = D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      return h('div', { class: 'wrd-status' },
        h('span', { class: 'wrd-status-item' }, t('wrd.blocks') + ': ' + blocks.length),
        h('span', { class: 'wrd-status-item' }, t('wrd.words') + ': ' + countWords()),
        h('span', { class: 'wrd-status-item' }, t('wrd.pageCount') + ': 1'),
        h('span', { class: 'wrd-status-item', id: 'wrd-current' }, D.selected ? t('wrd.current') : t('wrd.selectHint')),
        h('span', { class: 'wrd-status-spacer' }),
        h('span', { class: 'wrd-status-item wrd-zoom' },
          h('button', { class: 'btn small ghost', title: t('wrd.zoomOut'), 'aria-label': t('wrd.zoomOut'), onclick: function () { setZoom((D.zoom || 1) - 0.1) } }, '−'),
          h('span', null, Math.round((D.zoom || 1) * 100) + '%'),
          h('button', { class: 'btn small ghost', title: t('wrd.zoomIn'), 'aria-label': t('wrd.zoomIn'), onclick: function () { setZoom((D.zoom || 1) + 0.1) } }, '+')),
        D.busy ? h('span', { class: 'wrd-status-item wrd-busy' }, t('wrd.busy')) : null)
    }

    /** 纸面缩放：0.6–1.6，只改显示，不改文档。 */
    function setZoom(next: number): void {
      D.zoom = Math.max(0.6, Math.min(1.6, Math.round(next * 10) / 10))
      render()
    }

    function docPage (): any {
      if (!D.doc) return h('div', { class: 'page wrd-page' }, notice(), h('div', { class: 'panel' }, t('common.loading')))
      return h('div', { class: 'page wrd-page wrd-doc', onkeydown: onKey },
        findBar(),
        h('div', { class: 'wrd-titlebar' },
          h('button', { class: 'btn small', onclick: function () { back() } }, [iconOr('arrowLeft', '← '), t('wrd.back')]),
          h('span', { class: 'office-badge office-badge-word', 'aria-hidden': 'true' }, 'W'),
          h('input', {
            class: 'wrd-title-input', type: 'text', value: D.doc.title, placeholder: t('wrd.titlePlaceholder'),
            onblur: renameDoc,
          }),
          h('span', { class: 'wrd-save-state', id: 'wrd-save-state' }, D.saveState || t('wrd.saved'))),
        formatSwitch(),
        ribbon(),
        notice(),
        h('div', { class: 'wrd-main' + (D.aiOpen ? ' ai-open' : '') }, outlinePanel(), canvas(), sidePanel()),
        statusBar())
    }

    /** 右侧栏：Office 式的多页签面板（AI 助手 / 属性），默认收起。 */
    function sidePanel (): any {
      if (!D.aiOpen) return null
      var tabs = [
        { id: 'ai', label: t('wrd.ai') },
        { id: 'props', label: t('wrd.properties') },
      ]
      var current = D.sideTab === 'props' ? 'props' : 'ai'
      return h('aside', { class: 'wrd-side' },
        h('div', { class: 'wrd-side-tabs', role: 'tablist' }, tabs.map(function (tab: any) {
          return h('button', {
            class: 'wrd-side-tab' + (tab.id === current ? ' active' : ''),
            role: 'tab', 'aria-selected': tab.id === current ? 'true' : 'false',
            onclick: function () { D.sideTab = tab.id; render(); if (tab.id === 'ai') loadRevisions() },
          }, tab.label)
        })),
        current === 'props' ? propertiesPanel() : aiPanel())
    }

    /** 属性页：页面设置与当前块信息，改完立即生效。 */
    function propertiesPanel (): any {
      var page = (D.doc && D.doc.page) || {}
      var block = selectedBlock()
      return h('div', { class: 'wrd-props' },
        h('h4', null, t('wrd.pageSetup')),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('wrd.margins')),
          h('div', { class: 'wrd-props-grid' }, ['marginTop', 'marginRight', 'marginBottom', 'marginLeft'].map(function (key: string) {
            return h('label', { class: 'wrd-props-cell' },
              h('span', null, t('wrd.' + key)),
              h('input', {
                type: 'number', min: '0', max: '216', value: String(Number(page[key]) || 0),
                onchange: function (event: any) {
                  var value = Math.max(0, Math.min(216, Number(event.target.value) || 0))
                  var next = Object.assign({}, page)
                  next[key] = value
                  api('project/update', { id: D.doc.id, page: next }).then(function (doc: any) {
                    if (doc && doc.blocks) D.doc = doc
                    render()
                  }).catch(reportError)
                },
              }))
          }))),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('wrd.zoom')),
          h('input', {
            type: 'range', min: '0.6', max: '1.6', step: '0.1', value: String(D.zoom || 1),
            oninput: function (event: any) { setZoom(Number(event.target.value) || 1) },
          })),
        block ? h('div', { class: 'wrd-props-block' },
          h('h4', null, t('wrd.currentBlock')),
          h('div', { class: 'muted' }, block.type + (block.type === 'paragraph' ? ' · ' + block.style : '')),
          block.type === 'paragraph'
            ? h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('wrd.indent')),
              h('input', {
                type: 'number', min: '0', max: '360', value: String(Number(block.indent) || 0),
                onchange: function (event: any) { queuePatch(block.id, { indent: Math.max(0, Number(event.target.value) || 0) }) },
              }))
            : null)
          : null)
    }

    function page (): any {
      if (D.page === 'word-project') return docPage()
      return listPage()
    }

    /**
     * 打开工作区里的一个文件：宿主先导入成 Word 文档，再进入编辑器。
     * @param request 文件在会话工作区里的相对路径与会话 id。
     */
    function openFile (request: { path: string; sessionId: string }): void {
      if (!request.sessionId) { toast(t('wrd.syncNeedSession'), 'error'); return }
      D.busy = true
      render()
      kit.api('import-workspace', { sessionId: request.sessionId, path: request.path }).then(function (result) {
        var doc = result && result.doc
        if (!doc || !doc.id) throw new Error(t('wrd.openUnsupported'))
        D.doc = doc
        D.page = 'word-project'
        D.selected = doc.blocks && doc.blocks.length ? doc.blocks[0].id : ''
        D.saveState = t('wrd.saved')
      }).catch(function (error) {
        D.error = errorText(error)
        toast(errorText(error), 'error')
      }).finally(function () {
        D.busy = false
        render()
      })
    }

    return { page: page, back: back, openFile: openFile }
  }

  ;(window as any).AwbotdshInsightWordEditor = { install: install }
})()
