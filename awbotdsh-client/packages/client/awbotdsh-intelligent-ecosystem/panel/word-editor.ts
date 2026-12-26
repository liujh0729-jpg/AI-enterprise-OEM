// Word 编辑器：A4 页面 + 功能区 + 大纲 + AI 助手。
// 独立脚本，由 app 命名空间安装；接口走 /api/intelligent-work/daily/word/*。
import type { PanelKit } from './types/kit.ts'

if (!(window as any).AwbotdshInsightWordEditor) (function () {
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
    // 整页重绘会移除旧的 contenteditable 并触发 blur：重绘期间屏蔽失焦同步，避免把旧 DOM 写回模型。
    var renderRaw = kit.render
    var render = function (): void {
      D.tearingDown = true
      try { renderRaw() } finally { D.tearingDown = false }
    }
    var showModal = kit.showModal
    var confirmDialog = kit.confirmDialog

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
      aiQueue: [],
      // 小说创作：6 问定位、规划结果、写章提示词与机检结果；只存在面板状态里。
      novelOpen: false,
      novelGene: { emotion: '', genre: '', lead: '', twist: '', conflict: '', targetWords: 150000 },
      novelPlan: null,
      novelChapter: 1,
      novelOutline: '',
      novelPrevious: '',
      novelPrompt: '',
      novelCheck: null,
      novelMarkdown: '',
      // 小说工作流：故事圣经、卷规划与九维审查的最近结果；只存在面板状态里。
      novelBible: '',
      novelVolume: '',
      novelVolumeFrom: 1,
      novelVolumeTo: 10,
      novelReview: null,
      // 写作工具箱：输入、结果与忙碌标记；只存在面板状态里。
      writerAction: 'summarize',
      writerText: '',
      writerInput: {},
      writerResult: null,
      writerBusy: false,
      checkIssues: [],
      checkCounts: null,
      checkDone: false,
      revisions: [],
      floatNode: null,
      floatTimer: null,
      findOpen: false,
      findQuery: '',
      replaceText: '',
      findAt: '',
      formatPainter: null,
      zoom: 1,
      sideTab: 'ai',
      ribbonTab: 'home',
      outlineOpen: !IN_AI_SIDE,
      flushPromise: null,
      saveTimer: null,
      docDirty: false,
      docSeq: 0,
      savedBlocks: null,
      lastSelection: null,
      tearingDown: false,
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
    async function openNative (): Promise<void> {
      if (!D.doc) return
      if (!D.sessionId) { toast(t('wrd.syncNeedSession'), 'error'); return }
      if (!(await confirmDialog(t('wrd.nativeConfirm'), { confirmLabel: t('common.actionOverwrite') }))) return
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

    /** 错误提示统一格式：消息 + 服务端给的可行动建议（guidance）。 */
    function errorText (error: any): string {
      var message = error && error.message ? String(error.message) : String(error)
      var guidance = error && error.guidance ? String(error.guidance) : ''
      return guidance && message.indexOf(guidance) < 0 ? message + ' ' + guidance : message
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
      if (block.type === 'toc') return (block.entries || []).map(function (entry: any) { return entry.text || '' }).join(' ')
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
          D.doc ? h('button', { class: 'btn small', onclick: function () { D.error = ''; openProject(D.doc.id) } }, t('common.retry')) : null,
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

    /* --------------------------------------------------- 连续编辑保存 */

    function formatKey (run: any): string {
      return [
        run && run.bold ? 1 : 0,
        run && run.italic ? 1 : 0,
        run && run.underline ? 1 : 0,
        run && run.strike ? 1 : 0,
        run && run.href ? String(run.href) : '',
        run && run.color ? String(run.color) : '',
        run && run.highlight ? String(run.highlight) : '',
        run && run.fontFamily ? String(run.fontFamily) : '',
        run && run.fontSize ? String(run.fontSize) : '',
      ].join('|')
    }

    function runSig (runs: any[]): string {
      return (runs || []).map(function (run: any) {
        return String(run && run.text ? run.text : '') + '|' + formatKey(run)
      }).join('/')
    }

    function snapshotBlocks (blocks: any): any[] {
      return (Array.isArray(blocks) ? blocks : []).map(function (block: any) {
        if (!block || typeof block !== 'object') return block
        if (block.type === 'paragraph') {
          return Object.assign({}, block, {
            runs: (Array.isArray(block.runs) ? block.runs : []).map(function (run: any) { return Object.assign({}, run) }),
          })
        }
        if (block.type === 'table') {
          return Object.assign({}, block, {
            rows: (Array.isArray(block.rows) ? block.rows : []).map(function (row: any) {
              return (Array.isArray(row) ? row : []).slice()
            }),
            style: block.style ? Object.assign({}, block.style) : undefined,
          })
        }
        if (block.type === 'image') {
          return { id: block.id, type: 'image', mime: block.mime, base64: block.base64, width: block.width }
        }
        if (block.type === 'toc') {
          return {
            id: block.id, type: 'toc', title: block.title, minLevel: block.minLevel, maxLevel: block.maxLevel,
            entries: (Array.isArray(block.entries) ? block.entries : []).map(function (entry: any) {
              return Object.assign({}, entry)
            }),
          }
        }
        return { id: block.id, type: 'page-break' }
      })
    }

    function sameBlock (left: any, right: any): boolean {
      if (!left || !right || left.id !== right.id || left.type !== right.type) return false
      if (left.type === 'paragraph') {
        return (left.style || 'normal') === (right.style || 'normal') &&
          (left.align || '') === (right.align || '') &&
          (Number(left.indent) || 0) === (Number(right.indent) || 0) &&
          (Number(left.firstLineIndent) || 0) === (Number(right.firstLineIndent) || 0) &&
          (Number(left.lineSpacing) || 0) === (Number(right.lineSpacing) || 0) &&
          runSig(left.runs) === runSig(right.runs)
      }
      if (left.type === 'table') {
        return JSON.stringify(left.rows || []) === JSON.stringify(right.rows || []) &&
          JSON.stringify(left.style || null) === JSON.stringify(right.style || null)
      }
      if (left.type === 'image') return Number(left.width) === Number(right.width) && String(left.base64 || '') === String(right.base64 || '')
      return true
    }

    function blocksEqual (left: any, right: any): boolean {
      if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
      for (var i = 0; i < left.length; i += 1) if (!sameBlock(left[i], right[i])) return false
      return true
    }

    /** 对比上一次已保存快照与当前块列表：单块改动发 block/update，其余整篇提交。 */
    function diffBlocks (before: any[], after: any[]): any {
      if (!Array.isArray(before) || !Array.isArray(after)) return { kind: 'replace' }
      if (before.length !== after.length) return { kind: 'replace' }
      var changed: number[] = []
      for (var i = 0; i < after.length; i += 1) {
        var oldBlock = before[i]
        var current = after[i]
        if (!oldBlock || !current || oldBlock.id !== current.id || oldBlock.type !== current.type) return { kind: 'replace' }
        if (!sameBlock(oldBlock, current)) changed.push(i)
      }
      if (!changed.length) return null
      if (changed.length === 1) {
        var index = changed[0] as number
        var oldOne = before[index]
        var nextOne = after[index]
        if (nextOne.type === 'paragraph') {
          var patch: any = {}
          if ((oldOne.style || 'normal') !== (nextOne.style || 'normal')) patch.style = nextOne.style || 'normal'
          if (runSig(oldOne.runs) !== runSig(nextOne.runs)) patch.runs = nextOne.runs
          if ((oldOne.align || '') !== (nextOne.align || '')) patch.align = nextOne.align || null
          if ((Number(oldOne.indent) || 0) !== (Number(nextOne.indent) || 0)) patch.indent = Number(nextOne.indent) || 0
          if ((Number(oldOne.firstLineIndent) || 0) !== (Number(nextOne.firstLineIndent) || 0)) {
            patch.firstLineIndent = Number(nextOne.firstLineIndent) || 0
          }
          if ((Number(oldOne.lineSpacing) || 0) !== (Number(nextOne.lineSpacing) || 0)) {
            patch.lineSpacing = Number(nextOne.lineSpacing) || 0
          }
          if (Object.keys(patch).length) return { kind: 'single', blockId: nextOne.id, patch: patch }
        } else if (nextOne.type === 'table') {
          if (JSON.stringify(oldOne.rows || []) !== JSON.stringify(nextOne.rows || [])) {
            return { kind: 'single', blockId: nextOne.id, patch: { rows: nextOne.rows } }
          }
        } else if (nextOne.type === 'image') {
          if (Number(oldOne.width) !== Number(nextOne.width)) return { kind: 'single', blockId: nextOne.id, patch: { width: nextOne.width } }
        }
      }
      return { kind: 'replace' }
    }

    function adoptDoc (doc: any): void {
      D.doc = doc
      D.savedBlocks = snapshotBlocks(doc && doc.blocks)
      D.docDirty = false
      D.lastSelection = null
      D.checkIssues = []
      D.checkCounts = null
      D.checkDone = false
      if (D.saveTimer) { clearTimeout(D.saveTimer); D.saveTimer = null }
      if (!D.selected || blockIndex(D.selected) < 0) D.selected = doc && Array.isArray(doc.blocks) && doc.blocks.length ? doc.blocks[0].id : ''
    }

    function clearSaveTimer (): void {
      if (D.saveTimer) { clearTimeout(D.saveTimer); D.saveTimer = null }
    }

    /** 标记文档有未落盘修改：默认 350ms 合并一次，强制时立即提交。 */
    function markDocDirty (immediate?: boolean): void {
      if (!D.doc) return
      D.docSeq += 1
      D.docDirty = true
      setSaveState(t('wrd.saving'))
      clearSaveTimer()
      if (immediate) { void flushDirty(); return }
      D.saveTimer = setTimeout(function () {
        D.saveTimer = null
        void flushDirty()
      }, 350)
    }

    /** 单块补丁动作仍走这里：直接改本地模型并立即保存。 */
    function queuePatch (blockId: string, patch: any): void {
      if (!D.doc) return
      var block = findBlock(blockId)
      if (!block) return
      if (block.type === 'paragraph') {
        if (patch.style !== undefined) block.style = patch.style
        if (patch.runs !== undefined) block.runs = patch.runs
        if (patch.align !== undefined) {
          if (patch.align) block.align = patch.align
          else delete block.align
        }
        if (patch.indent !== undefined) block.indent = patch.indent
      } else if (block.type === 'table') {
        if (patch.rows !== undefined) block.rows = patch.rows
      } else if (block.type === 'image') {
        if (patch.width !== undefined) block.width = patch.width
      }
      markDocDirty(true)
    }

    function flushDirty (): Promise<any> {
      if (!D.doc) return Promise.resolve()
      clearSaveTimer()
      if (D.saving) return D.flushPromise || Promise.resolve()
      if (!D.docDirty) return Promise.resolve()
      var seq = D.docSeq
      var blocks = snapshotBlocks(D.doc.blocks)
      var diff = diffBlocks(D.savedBlocks || [], blocks)
      if (!diff) {
        D.docDirty = false
        setSaveState(t('wrd.saved'))
        return Promise.resolve()
      }
      D.saving = true
      setSaveState(t('wrd.saving'))
      var failed = false
      var request: Promise<any>
      if (diff.kind === 'single') {
        request = api('block/update', Object.assign({ id: D.doc.id, blockId: diff.blockId }, diff.patch))
      } else {
        request = api('blocks/replace', { id: D.doc.id, blocks: blocks })
      }
      request = request.then(function (doc: any) {
        if (!doc || !Array.isArray(doc.blocks)) doc = Object.assign({}, D.doc, { blocks: blocks })
        D.savedBlocks = snapshotBlocks(doc.blocks)
        if (!D.doc || D.page !== 'word-project') return
        if (seq === D.docSeq) {
          D.doc = doc
          D.docDirty = false
          setSaveState(t('wrd.saved'))
        } else if (doc.updatedAt) {
          D.doc.updatedAt = doc.updatedAt
        }
      }).catch(function (error: any) {
        failed = true
        D.docDirty = true
        D.error = errorText(error)
        reportError(error)
        setSaveState(t('wrd.saveFailed'))
      })
      D.flushPromise = request.finally(function () {
        D.saving = false
        D.flushPromise = null
        if (!failed && D.docDirty && D.docSeq !== seq) return flushDirty()
      })
      return D.flushPromise
    }

    function editorEl (): any {
      return document.getElementById('wrd-editor')
    }

    /** 渲染或执行动作前把连续编辑区的最新 DOM 同步回模型；源码视图则提交 textarea。 */
    function captureActiveEdit (): void {
      if (!D.doc) return
      if (D.docFormat === 'word') {
        if (editorEl()) syncEditorToModel()
        return
      }
      captureSourceEdit()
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
      return formatKey(run) === formatKey(flags)
    }

    /** 将 CSS 颜色（#rgb / #rrggbb / rgb()/rgba()）转成六位大写十六进制；透明返回空。 */
    function cssColorHex (value: any): string {
      var raw = String(value || '').trim()
      if (!raw || raw === 'transparent') return ''
      if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw.slice(1).toUpperCase()
      if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
        return raw.slice(1).split('').map(function (ch: string) { return ch + ch }).join('').toUpperCase()
      }
      var match = raw.match(/^rgba?\(([^)]+)\)$/i)
      if (!match) return ''
      var parts = String(match[1] || '').split(/[\s,/]+/).filter(Boolean).map(Number)
      if (parts.length < 3) return ''
      if (parts.length >= 4 && parts[3] === 0) return ''
      return parts.slice(0, 3).map(function (n: number) {
        var v = Math.max(0, Math.min(255, Math.round(Number(n) || 0)))
        return (v < 16 ? '0' : '') + v.toString(16)
      }).join('').toUpperCase()
    }

    function highlightFromCss (value: any): string {
      var hex = cssColorHex(value)
      if (!hex) return ''
      var keys = Object.keys(HIGHLIGHTS)
      for (var i = 0; i < keys.length; i += 1) {
        if (cssColorHex(HIGHLIGHTS[keys[i] as string]) === hex) return keys[i] as string
      }
      return hex
    }

    function cssFontSizePt (value: any): number {
      var raw = String(value || '').trim()
      var match = raw.match(/^([0-9.]+)\s*(pt|px)$/i)
      if (!match) return 0
      var number = Number(match[1]) || 0
      if (!number) return 0
      var pt = (match[2] as string).toLowerCase() === 'px' ? number * 0.75 : number
      return Math.round(pt * 100) / 100
    }

    /** 把 contenteditable 的 DOM 还原成 runs：保留字符样式、颜色、高亮、字体、字号与链接。 */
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
        if (flags.color) run.color = String(flags.color)
        if (flags.highlight) run.highlight = String(flags.highlight)
        if (flags.fontFamily) run.fontFamily = String(flags.fontFamily)
        if (flags.fontSize) run.fontSize = Number(flags.fontSize)
        runs.push(run)
      }
      function walk (node: any, inherited: any): void {
        if (node.nodeType === 3) { push(node.nodeValue || '', inherited); return }
        if (node.nodeType !== 1) return
        var tag = String(node.tagName || '').toLowerCase()
        if (tag === 'br') { push('\n', inherited); return }
        if ((tag === 'div' || tag === 'p') && runs.length && !/\n$/.test(runs[runs.length - 1].text)) push('\n', inherited)
        var style = node.style || {}
        var decoration = String(style.textDecorationLine || style.textDecoration || '')
        var weight = String(style.fontWeight || '').trim().toLowerCase()
        var numericWeight = Number(weight)
        var dataHref = node.getAttribute ? String(node.getAttribute('data-href') || '') : ''
        var linkHref = tag === 'a' && node.getAttribute ? String(node.getAttribute('href') || '') : ''
        var familyRaw = style.fontFamily ? String(style.fontFamily).replace(/["']/g, '').split(',')[0].trim() : ''
        var colorHex = cssColorHex(style.color)
        var backgroundHex = highlightFromCss(style.backgroundColor)
        var sizePt = cssFontSizePt(style.fontSize)
        var flags = {
          bold: inherited.bold || tag === 'b' || tag === 'strong' || weight === 'bold' || weight === 'bolder' || numericWeight >= 600,
          italic: inherited.italic || tag === 'i' || tag === 'em' || style.fontStyle === 'italic' || style.fontStyle === 'oblique',
          underline: inherited.underline || tag === 'u' || decoration.indexOf('underline') >= 0,
          strike: inherited.strike || tag === 's' || tag === 'strike' || tag === 'del' || decoration.indexOf('line-through') >= 0,
          href: dataHref || linkHref || inherited.href,
          color: colorHex || inherited.color,
          highlight: backgroundHex || inherited.highlight,
          fontFamily: familyRaw || inherited.fontFamily,
          fontSize: sizePt || inherited.fontSize,
        }
        Array.prototype.forEach.call(node.childNodes, function (child: any) { walk(child, flags) })
      }
      // 从子节点开始：根节点自身的标题加粗 / 段落样式不应被写进 runs。
      Array.prototype.forEach.call(root.childNodes, function (child: any) {
        walk(child, { bold: false, italic: false, underline: false, strike: false, href: '', color: '', highlight: '', fontFamily: '', fontSize: 0 })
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

    /** 超链接文字节点：编辑中可直接改写；Ctrl / Cmd + 点击在新标签页打开。 */
    function hyperlinkNode (href: string, text: string, css?: string): any {
      return h('span', {
        class: 'wrd-link',
        'data-href': href,
        title: href,
        style: (css || '') + 'color:#0563C1;text-decoration:underline;',
        onmousedown: function (event: any) {
          if (!event || !(event.ctrlKey || event.metaKey)) return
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
      if (block.type === 'toc') {
        return '**' + String(block.title || t('wrd.blockToc')) + '**\n\n' + (Array.isArray(block.entries) ? block.entries : []).map(function (entry: any) {
          return '  '.repeat(Math.max(0, Number(entry.level || 1) - 1)) + '- ' + String(entry.text || '')
        }).join('\n')
      }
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
      if (block.type === 'toc') {
        return '<nav class="toc"><strong>' + escapeHtml(String(block.title || t('wrd.blockToc'))) + '</strong><ul>' +
          (Array.isArray(block.entries) ? block.entries : []).map(function (entry: any) {
            return '<li style="margin-left:' + (Math.max(0, Number(entry.level || 1) - 1) * 20) + 'px">' + escapeHtml(String(entry.text || '')) + '</li>'
          }).join('') + '</ul></nav>'
      }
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
        adoptDoc(doc)
        D.selected = doc.blocks.length ? doc.blocks[0].id : ''
        D.saveState = t('wrd.saved')
        D.page = 'word-project'
      })
    }

    function openProject (id: any): void {
      clearSaveTimer()
      D.page = 'word-project'
      D.doc = null
      D.savedBlocks = null
      D.docDirty = false
      D.lastSelection = null
      D.selected = ''
      D.error = ''
      D.aiPreview = null
      D.aiFailures = []
      render()
      apiGet('project', { id: id }).then(function (doc) {
        adoptDoc(doc)
        D.selected = doc && Array.isArray(doc.blocks) && doc.blocks.length ? doc.blocks[0].id : ''
        D.saveState = t('wrd.saved')
        render()
        scheduleSideRefresh()
      }).catch(function (error) {
        D.error = errorText(error)
        reportError(error)
        render()
      })
    }

    /**
     * 右栏「AI 处理」页面里定时检查当前文档是否有外部修改（Agent 通过工具改完后自动刷新）。
     * 只在右栏、页面可见、没有弹窗、没有本地未保存修改且不忙时轮询；比较 updatedAt。
     */
    function scheduleSideRefresh (): void {
      if (!IN_AI_SIDE) return
      if (D.sideRefreshTimer) clearInterval(D.sideRefreshTimer)
      D.sideRefreshTimer = setInterval(function () {
        if (!D.doc || D.page !== 'word-project' || D.busy || D.docDirty || D.writerBusy) return
        if (document.hidden) return
        var modalRoot = document.getElementById('modal-root')
        if (modalRoot && modalRoot.childElementCount > 0) return
        var docId = D.doc.id
        var knownUpdatedAt = D.doc.updatedAt
        apiGet('project', { id: docId }).then(function (fresh: any) {
          if (!D.doc || D.doc.id !== docId || !fresh || !Array.isArray(fresh.blocks)) return
          if (fresh.updatedAt === knownUpdatedAt) return
          var selected = D.selected
          adoptDoc(fresh)
          if (selected && fresh.blocks.some(function (block: any) { return block.id === selected })) D.selected = selected
          D.saveState = t('wrd.saved')
          render()
        }).catch(function () { /* 轮询失败不打扰用户，下一轮再试。 */ })
      }, 3000)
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

    /** 打开本地文档：按扩展名创建项目并导入，成功后直接进入编辑器。 */
    function openLocalFile (file: any): void {
      if (!file || D.busy) return
      var name = String(file.name || '')
      var dot = name.lastIndexOf('.')
      var ext = dot >= 0 ? name.slice(dot).toLowerCase() : ''
      var isDocx = ext === '.docx' || ext === '.doc'
      var isPdf = ext === '.pdf'
      var isHtml = ext === '.html' || ext === '.htm'
      var isText = ext === '.md' || ext === '.markdown' || ext === '.txt'
      if (!isDocx && !isPdf && !isHtml && !isText) {
        toast(t('wrd.openUnsupported'), 'error')
        return
      }
      var title = dot > 0 ? name.slice(0, dot) : name
      var createdId = 0
      D.busy = true
      D.error = ''
      render()
      api('project/create', { title: title }).then(function (doc: any) {
        if (!doc || !doc.id) throw new Error(t('wrd.openUnsupported'))
        createdId = doc.id
        return new Promise<any>(function (resolve, reject) {
          var reader = new FileReader()
          reader.onerror = function () { reject(new Error(t('common.error'))) }
          if (isDocx || isPdf) {
            reader.onload = function () {
              var dataUrl = String(reader.result || '')
              var base64 = dataUrl.indexOf(',') >= 0 ? dataUrl.slice(dataUrl.indexOf(',') + 1) : ''
              resolve({ id: createdId, base64: base64 })
            }
            reader.readAsDataURL(file)
          } else {
            reader.onload = function () { resolve({ id: createdId, text: String(reader.result || '') }) }
            reader.readAsText(file)
          }
        })
      }).then(function (payload: any) {
        if (isDocx) return api('import-docx', { id: payload.id, base64: payload.base64, filename: name })
        if (isPdf) return api('import-pdf', { id: payload.id, base64: payload.base64 })
        return api('import', {
          id: payload.id, text: payload.text,
          format: isHtml ? 'html' : (ext === '.txt' ? 'text' : 'markdown'),
        })
      }).then(function (doc: any) {
        D.busy = false
        if (!doc || !Array.isArray(doc.blocks)) throw new Error(t('wrd.openUnsupported'))
        adoptDoc(doc)
        D.page = 'word-project'
        D.selected = doc.blocks.length ? doc.blocks[0].id : ''
        D.saveState = t('wrd.saved')
        D.projects = null
        render()
      }).catch(function (error: any) {
        D.busy = false
        D.error = errorText(error)
        toast(errorText(error), 'error')
        if (createdId) api('project/remove', { id: createdId }).catch(function () { return null })
        render()
      })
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
            h('button', { class: 'btn small', onclick: function () {
              var raw = window.prompt(t('wrd.mergeInto'))
              var otherId = Number(raw)
              if (!otherId) return
              api('merge', { id: row.id, otherId: otherId }).then(function () { D.projects = null; render() }).catch(reportError)
            } }, t('wrd.merge')),
            h('button', { class: 'btn small danger', onclick: async function () {
              if (!(await confirmDialog(t('wrd.deleteConfirm'), { confirmLabel: t('common.delete') }))) return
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
            h('button', { class: 'btn primary', disabled: D.busy, onclick: createBlank }, t('wrd.new')),
            h('label', { class: 'btn' }, t('wrd.open'),
              h('input', {
                type: 'file', class: 'file-input-hidden', accept: '.docx,.doc,.pdf,.html,.htm,.md,.markdown,.txt',
                onchange: function (event: any) {
                  var input = event.target
                  var file = input.files && input.files[0]
                  input.value = ''
                  if (file) openLocalFile(file)
                },
              })))),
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
        clearSaveTimer()
        if (D.sideRefreshTimer) { clearInterval(D.sideRefreshTimer); D.sideRefreshTimer = null }
        D.page = 'word'
        D.doc = null
        D.savedBlocks = null
        D.docDirty = false
        D.lastSelection = null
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
      captureActiveEdit()
      var docId = D.doc.id
      flushDirty().then(function () {
        return api('project/update', { id: docId, title: title })
      }).then(function (doc) {
        if (!D.doc || D.doc.id !== docId) return
        adoptDoc(doc)
        setSaveState(t('wrd.saved'))
        toast(t('wrd.saved'), 'ok')
      }).catch(reportError)
    }

    /** 执行一个返回 WordDoc 的写动作（撤销 / 插入 / 移动 / 删除 / 导入…）。 */
    function act (action: string, body?: any, done?: (result: any) => void): void {
      if (!D.doc) return
      captureActiveEdit()
      var payload: any = body && typeof body === 'object' ? Object.assign({}, body) : {}
      if (payload.id === undefined) payload.id = D.doc.id
      run(flushDirty().then(function () { return api(action, payload) }), function (result) {
        if (result && Array.isArray(result.blocks)) {
          adoptDoc(result)
          D.saveState = t('wrd.saved')
          if (blockIndex(D.selected) < 0) D.selected = result.blocks.length ? result.blocks[0].id : ''
        }
        if (done) done(result)
      })
    }

    function selectBlock (blockId: string): void {
      D.selected = blockId
      var index = blockIndex(blockId)
      var node = document.getElementById('wrd-current')
      if (node) node.textContent = index >= 0 ? t('wrd.current') + ' #' + (index + 1) : t('wrd.selectHint')
    }

    function styleClass (style: string): string {
      return 'wrd-style-' + (style || 'normal')
    }

    function newBlockId (): string {
      try {
        if (window.crypto && typeof (window.crypto as any).randomUUID === 'function') return String((window.crypto as any).randomUUID())
      } catch (error) { /* 回退到时间戳 id。 */ }
      return 'b-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
    }

    /** 段落 DOM 内容：按 runs 渲染行内节点；查找命中只包一层 mark，不写回模型。 */
    function paragraphContent (block: any): any[] {
      var nodes: any[] = []
      var query = String(D.findQuery || '').trim().toLowerCase()
      ;(block.runs || []).forEach(function (run: any) {
        if (!query) { nodes.push(runNode(run)); return }
        var value = String(run.text || '')
        var lower = value.toLowerCase()
        var cursor = 0
        var hit = lower.indexOf(query)
        while (hit >= 0) {
          if (hit > cursor) nodes.push(runNode(Object.assign({}, run, { text: value.slice(cursor, hit) })))
          nodes.push(h('mark', { class: 'wrd-find-hit' }, value.slice(hit, hit + query.length)))
          cursor = hit + query.length
          hit = lower.indexOf(query, cursor)
        }
        if (cursor < value.length) nodes.push(runNode(Object.assign({}, run, { text: value.slice(cursor) })))
      })
      return nodes
    }

    function createParagraphElement (block: any): any {
      var style = block.style || 'normal'
      var align = block.align || ''
      var indent = Number(block.indent) || 0
      var firstLineIndent = Number(block.firstLineIndent) || 0
      var lineSpacing = Number(block.lineSpacing) || 0
      var classes = 'wrd-block wrd-p wrd-block-text ' + styleClass(style) + (align ? ' wrd-align-' + align : '')
      var css = ''
      if (indent) css += 'margin-left:' + indent + 'pt;'
      if (firstLineIndent) css += 'text-indent:' + firstLineIndent + 'pt;'
      if (lineSpacing) css += 'line-height:' + lineSpacing + 'pt;'
      var node = h('div', {
        class: classes,
        id: 'wrd-block-' + block.id,
        'data-block': block.id,
        'data-block-id': block.id,
        'data-type': 'paragraph',
        'data-style': style,
        'data-align': align,
        'data-indent': String(indent),
        'data-first-line-indent': String(firstLineIndent),
        'data-line-spacing': String(lineSpacing),
        style: css || null,
        onblur: function () { onEditorBlur() },
      }, paragraphContent(block || { runs: [] }))
      if (!node.childNodes.length) node.appendChild(document.createElement('br'))
      return node
    }

    function paragraphBlock (block: any): any {
      return createParagraphElement(block)
    }

    function readTableRows (wrap: any): string[][] | null {
      if (!wrap) return null
      var trs = wrap.querySelectorAll ? wrap.querySelectorAll('tr') : []
      if (!trs || !trs.length) return null
      return Array.prototype.map.call(trs, function (tr: any) {
        var cells = tr.querySelectorAll ? tr.querySelectorAll('.wrd-table-cell') : tr.children
        return Array.prototype.map.call(cells, function (cell: any) {
          return cell && 'value' in cell ? String(cell.value || '') : String(cell.textContent || '')
        })
      }) as string[][]
    }

    function tableBlock (block: any): any {
      var rows: string[][] = (Array.isArray(block.rows) ? block.rows : []).map(function (row: string[]) { return (row || []).slice() })
      if (!rows.length) rows = [['', '']]
      var tableStyle = block.style || {}
      var wrap = h('div', {
        class: 'wrd-block wrd-table-wrap wrd-atomic',
        contenteditable: 'false',
        'data-block': block.id,
        'data-block-id': block.id,
        'data-type': 'table',
      })
      function cellAlign (r: number, c: number, text: string): string {
        var alignment = tableStyle.alignment
        if (alignment === 'left' || alignment === 'center' || alignment === 'right') return alignment
        if (alignment !== 'smart') return ''
        if (r === 0) return 'center'
        if (text.indexOf('合计') >= 0 || text.indexOf('总计') >= 0) return 'center'
        var header = rows[0] || []
        for (var index = 0; index < header.length; index += 1) {
          if ((header[index] || '').indexOf('序号') >= 0 && index === c) return 'center'
        }
        if (/^[-+]?(?:\d+(?:\.\d+)?|\.\d+)%?$/.test(text.trim())) return 'right'
        return text.trim().length <= 4 ? 'center' : 'left'
      }
      function refresh (): void {
        syncEditorToModel()
        updateStatusLive()
      }
      function rebuild (): void {
        var grid = h('table', { class: 'wrd-table' })
        rows.forEach(function (row: string[], r: number) {
          var tr = h('tr')
          row.forEach(function (cell: string, c: number) {
            var cellCss: string[] = []
            var font = r === 0 ? (tableStyle.headerFontFamily || tableStyle.fontFamily) : tableStyle.fontFamily
            if (font) cellCss.push('font-family:' + font)
            if (Number(tableStyle.fontSize)) cellCss.push('font-size:' + Number(tableStyle.fontSize) + 'pt')
            if (r === 0 && tableStyle.headerBold !== false) cellCss.push('font-weight:600')
            var align = cellAlign(r, c, cell)
            if (align) cellCss.push('text-align:' + align)
            tr.appendChild(h('td', null, h('input', {
              class: 'wrd-table-cell',
              value: cell,
              'data-row': String(r),
              'data-col': String(c),
              style: cellCss.join(';') || null,
              oninput: function (event: any) {
                rows[r][c] = String(event.target.value || '')
                refresh()
              },
              onblur: function () {
                syncEditorToModel()
                void flushDirty()
              },
            })))
          })
          grid.appendChild(tr)
        })
        wrap.replaceChildren(
          grid,
          h('div', { class: 'wrd-table-tools' },
            h('button', {
              class: 'btn small', onmousedown: keepSelection,
              onclick: function () { rows.push(rows[0].map(function () { return '' })); rebuild(); refresh() },
            }, t('wrd.addRow')),
            h('button', {
              class: 'btn small', onmousedown: keepSelection,
              onclick: function () { rows.forEach(function (row: string[]) { row.push('') }); rebuild(); refresh() },
            }, t('wrd.addColumn')),
            h('button', {
              class: 'btn small danger', disabled: rows.length <= 1, onmousedown: keepSelection,
              onclick: function () { if (rows.length > 1) { rows.pop(); rebuild(); refresh() } },
            }, t('wrd.removeRow')),
            h('button', {
              class: 'btn small danger', disabled: !rows[0] || rows[0].length <= 1, onmousedown: keepSelection,
              onclick: function () {
                if (!rows[0] || rows[0].length <= 1) return
                rows.forEach(function (row: string[]) { row.pop() })
                rebuild()
                refresh()
              },
            }, t('wrd.removeColumn'))))
      }
      rebuild()
      return wrap
    }

    function imageBlock (block: any): any {
      return h('div', {
        class: 'wrd-block wrd-atomic wrd-image-block',
        contenteditable: 'false',
        'data-block': block.id,
        'data-block-id': block.id,
        'data-type': 'image',
      }, h('img', {
        class: 'wrd-image',
        src: 'data:' + (block.mime || 'image/png') + ';base64,' + (block.base64 || ''),
        alt: t('wrd.image'),
        style: 'width:' + (Number(block.width) || 480) + 'px',
      }))
    }

    function pageBreakBlock (block: any): any {
      return h('div', {
        class: 'wrd-block wrd-atomic wrd-pagebreak',
        contenteditable: 'false',
        'data-block': block.id,
        'data-block-id': block.id,
        'data-type': 'page-break',
      }, t('wrd.pageBreak'))
    }

    function tocBlock (block: any): any {
      var entries = Array.isArray(block.entries) ? block.entries : []
      return h('div', {
        class: 'wrd-block wrd-atomic wrd-toc-block',
        contenteditable: 'false',
        'data-block': block.id,
        'data-block-id': block.id,
        'data-type': 'toc',
      },
      h('div', { class: 'wrd-toc-head' },
        h('strong', null, String(block.title || t('wrd.blockToc'))),
        h('button', {
          class: 'btn small', disabled: D.busy,
          onclick: function (event: any) {
            event.stopPropagation()
            run(api('toc', { id: D.doc.id, action: 'update', blockId: block.id }), function (doc: any) {
              if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
              toast(t('wrd.tocUpdate'), 'ok')
              render()
            })
          },
        }, t('wrd.tocUpdate'))),
      entries.length
        ? h('div', { class: 'wrd-toc-list' }, entries.map(function (entry: any) {
          return h('div', { class: 'wrd-toc-item', style: 'padding-left:' + (Math.max(0, Number(entry.level || 1) - 1) * 18) + 'px' }, String(entry.text || ''))
        }))
        : h('div', { class: 'muted' }, t('wrd.tocHint')))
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
          onclick: async function () {
            if (!(await confirmDialog(t('wrd.deleteBlockConfirm'), { confirmLabel: t('common.delete') }))) return
            act('block/remove', { id: D.doc.id, blockId: block.id })
          },
        }, '×'))
    }

    function blockShell (block: any, index: number): any {
      // Markdown / HTML 视图：同一块模型换成源码编辑，切回 Word 不丢内容。
      if (D.docFormat !== 'word') return sourceBlock(block, index)
      if (block.type === 'table') return tableBlock(block)
      if (block.type === 'image') return imageBlock(block)
      if (block.type === 'toc') return tocBlock(block)
      if (block.type === 'page-break') return pageBreakBlock(block)
      return paragraphBlock(block)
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
          },
          page.header ? h('div', { class: 'wrd-header-preview' }, String(page.header)) : null,
          h('div', {
            class: 'wrd-editor',
            id: 'wrd-editor',
            contenteditable: 'true',
            spellcheck: 'false',
            role: 'textbox',
            'aria-multiline': 'true',
            'aria-label': (D.doc && D.doc.title) || t('wrd.titlePlaceholder'),
            oninput: onEditorInput,
            onkeydown: onEditorKeyDown,
            onpaste: onEditorPaste,
            onblur: function () { onEditorBlur() },
            onmousedown: onEditorMouseDown,
            onclick: onEditorClick,
            onmouseup: onEditorGestureEnd,
            onkeyup: onEditorGestureEnd,
            onfocusin: onEditorFocusIn,
          }, blocks.map(function (block: any, index: number) { return blockShell(block, index) })),
          page.footer ? h('div', { class: 'wrd-footer-preview' }, String(page.footer)) : null)))
    }

    /* --------------------------------------------- 连续富文本编辑层 */

    function closestWrdBlock (node: any): any {
      var root = editorEl()
      var current = node
      while (current && current !== root) {
        if (current.nodeType === 1 && current.getAttribute && current.getAttribute('data-block')) return current
        current = current.parentNode
      }
      return null
    }

    function isParagraphNode (node: any): boolean {
      return Boolean(node && node.nodeType === 1 && node.getAttribute && node.getAttribute('data-type') === 'paragraph')
    }

    function offsetFromPoint (block: any, container: any, offset: number): number {
      try {
        var range = document.createRange()
        range.selectNodeContents(block)
        range.setEnd(container, offset)
        return String(range.toString() || '').length
      } catch (error) {
        return 0
      }
    }

    function textNodesIn (root: any): any[] {
      var nodes: any[] = []
      function walk (node: any): void {
        if (node.nodeType === 3) { nodes.push(node); return }
        if (node.nodeType !== 1) return
        var tag = String(node.tagName || '').toLowerCase()
        if (tag === 'br') return
        Array.prototype.forEach.call(node.childNodes, function (child: any) { walk(child) })
      }
      Array.prototype.forEach.call(root.childNodes, function (child: any) { walk(child) })
      return nodes
    }

    function locateOffset (block: any, offset: number): { node: any; offset: number } {
      var nodes = textNodesIn(block)
      var remaining = Math.max(0, Number(offset) || 0)
      var last: any = null
      for (var i = 0; i < nodes.length; i += 1) {
        var node = nodes[i]
        var length = String(node.nodeValue || '').length
        if (remaining <= length) return { node: node, offset: remaining }
        remaining -= length
        last = node
      }
      if (last) return { node: last, offset: String(last.nodeValue || '').length }
      return { node: block, offset: 0 }
    }

    function blockNearRootPoint (root: any, offset: number, preferNext: boolean): any {
      var children = Array.prototype.filter.call(root.children || [], function (child: any) { return isParagraphNode(child) })
      if (!children.length) return null
      var raw = preferNext ? offset : offset - 1
      var index = Math.max(0, Math.min(children.length - 1, raw))
      return children[index] || null
    }

    function readSelectionModel (): any {
      var root = editorEl()
      if (!root) return null
      var selection = window.getSelection ? window.getSelection() : null
      if (!selection || !selection.rangeCount) return null
      var range = selection.getRangeAt(0)
      if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
      var startBlock = closestWrdBlock(range.startContainer)
      if (!startBlock && range.startContainer === root) startBlock = blockNearRootPoint(root, range.startOffset, true)
      var endBlock = closestWrdBlock(range.endContainer)
      if (!endBlock && range.endContainer === root) endBlock = blockNearRootPoint(root, range.endOffset, false)
      if (!isParagraphNode(startBlock) || !isParagraphNode(endBlock)) return null
      return {
        startBlockId: String(startBlock.getAttribute('data-block') || ''),
        startOffset: offsetFromPoint(startBlock, range.startContainer, range.startOffset),
        endBlockId: String(endBlock.getAttribute('data-block') || ''),
        endOffset: offsetFromPoint(endBlock, range.endContainer, range.endOffset),
      }
    }

    function rememberSelection (): any {
      var model = readSelectionModel()
      if (model) {
        D.lastSelection = model
        if (model.startBlockId) D.selected = model.startBlockId
      }
      return model
    }

    function findBlockEl (root: any, blockId: string): any {
      if (!root || !blockId) return null
      var nodes = root.querySelectorAll ? root.querySelectorAll('[data-block]') : []
      for (var i = 0; i < nodes.length; i += 1) {
        if (String(nodes[i].getAttribute('data-block') || '') === blockId) return nodes[i]
      }
      return null
    }

    function restoreSelectionModel (model: any): void {
      if (!model) return
      var root = editorEl()
      if (!root) return
      var startEl = findBlockEl(root, model.startBlockId)
      if (!startEl) return
      var endEl = findBlockEl(root, model.endBlockId) || startEl
      var startPos = locateOffset(startEl, model.startOffset)
      var endPos = locateOffset(endEl, model.endOffset)
      try { (root as any).focus({ preventScroll: true }) } catch (error) { try { root.focus() } catch (err) { void err } }
      var range = document.createRange()
      try {
        range.setStart(startPos.node, startPos.offset)
        range.setEnd(endPos.node, endPos.offset)
      } catch (error) { return }
      var selection = window.getSelection ? window.getSelection() : null
      if (selection) {
        selection.removeAllRanges()
        selection.addRange(range)
      }
      D.selected = model.startBlockId
      D.lastSelection = model
      updateStatusLive()
    }

    function activeSelection (): any {
      var current = rememberSelection()
      if (current) return current
      var saved = D.lastSelection
      if (saved && findBlock(saved.startBlockId) && findBlock(saved.endBlockId)) return saved
      return null
    }

    function stripDirectBr (el: any): void {
      var children = Array.prototype.slice.call(el.childNodes)
      children.forEach(function (child: any) {
        if (child.nodeType === 1 && String(child.tagName || '').toLowerCase() === 'br') el.removeChild(child)
      })
    }

    /** 保证段落至少有一个占位 br；有真实文字时去掉占位 br。 */
    function normalizeParagraphElement (el: any): void {
      if (!el) return
      var hasText = String(el.textContent || '').length > 0
      if (hasText) stripDirectBr(el)
      if (!el.childNodes.length) el.appendChild(document.createElement('br'))
    }

    function setCaretInBlock (block: any, offset: number): void {
      if (!block) return
      var root = editorEl()
      var pos = locateOffset(block, offset)
      var range = document.createRange()
      range.setStart(pos.node, pos.offset)
      range.collapse(true)
      if (root) {
        try { (root as any).focus({ preventScroll: true }) } catch (error) { try { root.focus() } catch (err) { void err } }
      }
      var selection = window.getSelection ? window.getSelection() : null
      if (selection) {
        selection.removeAllRanges()
        selection.addRange(range)
      }
      var id = block.getAttribute ? String(block.getAttribute('data-block') || '') : ''
      if (id) D.selected = id
    }

    function applyBlockStyleToElement (el: any, style: string): void {
      if (!el) return
      var align = el.getAttribute ? String(el.getAttribute('data-align') || '') : ''
      el.className = 'wrd-block wrd-p wrd-block-text ' + styleClass(style) + (align ? ' wrd-align-' + align : '')
      el.setAttribute('data-style', style)
    }

    /** 把浏览器可能插出的游离节点收敛成顶层块元素。 */
    function ensureEditorStructure (root: any): void {
      if (!root) return
      var nodes = Array.prototype.slice.call(root.childNodes)
      nodes.forEach(function (node: any) {
        if (node.nodeType === 1 && node.getAttribute && node.getAttribute('data-block')) return
        if (node.nodeType === 1 && /^(div|p)$/i.test(String(node.tagName || ''))) {
          var id = newBlockId()
          node.className = 'wrd-block wrd-p wrd-block-text wrd-style-normal'
          node.id = 'wrd-block-' + id
          node.setAttribute('data-block', id)
          node.setAttribute('data-block-id', id)
          node.setAttribute('data-type', 'paragraph')
          node.setAttribute('data-style', 'normal')
          node.setAttribute('data-align', '')
          node.setAttribute('data-indent', '0')
          node.removeAttribute('contenteditable')
          if (node.style && node.style.cssText) node.style.cssText = ''
          normalizeParagraphElement(node)
          return
        }
        var reference = node.nextSibling
        var paragraph = createParagraphElement({ id: newBlockId(), type: 'paragraph', style: 'normal', runs: [] })
        stripDirectBr(paragraph)
        if (node.parentNode === root) root.removeChild(node)
        paragraph.appendChild(node)
        normalizeParagraphElement(paragraph)
        root.insertBefore(paragraph, reference)
      })
      if (!root.children || !root.children.length) {
        root.appendChild(createParagraphElement({ id: newBlockId(), type: 'paragraph', style: 'normal', runs: [] }))
      }
    }

    /** 连续编辑区 DOM -> 块模型；只更新本地状态并标记待保存，不触发整页渲染。 */
    function syncEditorToModel (): boolean {
      if (!D.doc) return false
      var root = editorEl()
      if (!root) return false
      var existing: Record<string, any> = {}
      ;(Array.isArray(D.doc.blocks) ? D.doc.blocks : []).forEach(function (block: any) {
        if (block && block.id) existing[block.id] = block
      })
      var next: any[] = []
      Array.prototype.forEach.call(root.children, function (el: any) {
        if (!el || el.nodeType !== 1 || !el.getAttribute) return
        var type = String(el.getAttribute('data-type') || '')
        if (!type && el.getAttribute('data-block')) type = 'paragraph'
        var id = String(el.getAttribute('data-block') || el.getAttribute('data-block-id') || '')
        if (type === 'paragraph') {
          if (!id) {
            id = newBlockId()
            el.setAttribute('data-block', id)
            el.setAttribute('data-block-id', id)
            el.id = 'wrd-block-' + id
          }
          var block: any = {
            id: id,
            type: 'paragraph',
            style: String(el.getAttribute('data-style') || 'normal'),
            runs: serializeRuns(el),
          }
          var align = String(el.getAttribute('data-align') || '')
          if (align) block.align = align
          var indent = Number(el.getAttribute('data-indent') || 0)
          if (indent > 0) block.indent = indent
          var firstLineIndent = Number(el.getAttribute('data-first-line-indent') || 0)
          if (firstLineIndent > 0) block.firstLineIndent = firstLineIndent
          var lineSpacing = Number(el.getAttribute('data-line-spacing') || 0)
          if (lineSpacing > 0) block.lineSpacing = lineSpacing
          next.push(block)
        } else if (type === 'table') {
          var oldTable = existing[id]
          var rows = readTableRows(el) || (oldTable && oldTable.type === 'table' ? oldTable.rows : null) || [['', '']]
          next.push(Object.assign({ id: id || (oldTable && oldTable.id) || newBlockId(), type: 'table', rows: rows }, oldTable && oldTable.style ? { style: oldTable.style } : {}))
        } else if (type === 'image') {
          var oldImage = existing[id]
          if (oldImage && oldImage.type === 'image') next.push(oldImage)
        } else if (type === 'page-break') {
          var oldBreak = existing[id]
          if (oldBreak && oldBreak.type === 'page-break') next.push(oldBreak)
        }
      })
      if (!next.length) next.push({ id: newBlockId(), type: 'paragraph', style: 'normal', runs: [] })
      var changed = !blocksEqual(D.doc.blocks, next)
      if (changed) {
        D.doc.blocks = next
        markDocDirty()
        if (!D.selected || blockIndex(D.selected) < 0) D.selected = next.length ? next[0].id : ''
      }
      return changed
    }

    function updateStatusLive (): void {
      if (!D.doc) return
      var blocks = Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      var blockNode = document.getElementById('wrd-status-blocks')
      if (blockNode) blockNode.textContent = t('wrd.blocks') + ': ' + blocks.length
      var wordNode = document.getElementById('wrd-status-words')
      if (wordNode) wordNode.textContent = t('wrd.words') + ': ' + countWords()
      var current = document.getElementById('wrd-current')
      if (current && D.selected) {
        var index = blockIndex(D.selected)
        current.textContent = index >= 0 ? t('wrd.current') + ' #' + (index + 1) : t('wrd.selectHint')
      }
    }

    function refreshOutlineDom (): void {
      if (!D.doc || D.docFormat !== 'word') return
      var old = document.querySelector('.wrd-main > .wrd-outline')
      if (!old || !old.parentNode) return
      old.parentNode.replaceChild(outlinePanel(), old)
    }

    function currentRangeInEditor (): any {
      var root = editorEl()
      if (!root) return null
      var selection = window.getSelection ? window.getSelection() : null
      if (!selection || !selection.rangeCount) return null
      var range = selection.getRangeAt(0)
      if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
      return range
    }

    function afterEditorMutation (): void {
      rememberSelection()
      updateStatusLive()
    }

    function mergeParagraphElement (target: any, source: any): number {
      stripDirectBr(target)
      stripDirectBr(source)
      var boundary = String(target.textContent || '').length
      while (source.firstChild) target.appendChild(source.firstChild)
      if (source.parentNode) source.parentNode.removeChild(source)
      normalizeParagraphElement(target)
      return boundary
    }

    function deleteRangeAcrossBlocks (range: any, startBlock: any, endBlock: any, quiet?: boolean): boolean {
      if (!range || !startBlock || !endBlock || startBlock === endBlock) return false
      if (!isParagraphNode(startBlock) || !isParagraphNode(endBlock)) return false
      var startOffset = offsetFromPoint(startBlock, range.startContainer, range.startOffset)
      var headRange = document.createRange()
      headRange.setStart(range.startContainer, range.startOffset)
      headRange.setEnd(startBlock, startBlock.childNodes.length)
      headRange.deleteContents()
      var tailRange = document.createRange()
      try {
        tailRange.setStart(endBlock, 0)
        tailRange.setEnd(range.endContainer, range.endOffset)
        tailRange.deleteContents()
      } catch (error) { /* 尾部节点可能随整块删除失效。 */ }
      var node = startBlock.nextSibling
      while (node && node !== endBlock) {
        var next = node.nextSibling
        if (node.parentNode === startBlock.parentNode) node.parentNode.removeChild(node)
        node = next
      }
      stripDirectBr(startBlock)
      stripDirectBr(endBlock)
      while (endBlock.firstChild) startBlock.appendChild(endBlock.firstChild)
      if (endBlock.parentNode) endBlock.parentNode.removeChild(endBlock)
      normalizeParagraphElement(startBlock)
      if (!quiet) syncEditorToModel()
      setCaretInBlock(startBlock, startOffset)
      if (!quiet) afterEditorMutation()
      return true
    }

    function crossBlockParagraphs (range: any): any {
      if (!range || range.collapsed) return null
      var startBlock = closestWrdBlock(range.startContainer)
      var endBlock = closestWrdBlock(range.endContainer)
      if (!startBlock || !endBlock || startBlock === endBlock) return null
      if (!isParagraphNode(startBlock) || !isParagraphNode(endBlock)) return null
      return { start: startBlock, end: endBlock }
    }

    function splitParagraphAtCaret (): void {
      var range = currentRangeInEditor()
      if (!range) return
      if (!range.collapsed) {
        var across = crossBlockParagraphs(range)
        if (across) {
          deleteRangeAcrossBlocks(range, across.start, across.end, true)
          range = currentRangeInEditor()
          if (!range) return
        } else if (!range.collapsed) {
          range.deleteContents()
        }
      }
      var currentBlock = closestWrdBlock(range.startContainer)
      if (!isParagraphNode(currentBlock)) return
      var style = String(currentBlock.getAttribute('data-style') || 'normal')
      if ((style === 'bullet' || style === 'number') && String(currentBlock.textContent || '').trim() === '') {
        applyBlockStyleToElement(currentBlock, 'normal')
        syncEditorToModel()
        setCaretInBlock(currentBlock, 0)
        afterEditorMutation()
        return
      }
      var align = String(currentBlock.getAttribute('data-align') || '')
      var indent = Number(currentBlock.getAttribute('data-indent') || 0)
      var nextStyle = /^h[1-6]$/.test(style) ? 'normal' : style
      var tailRange = document.createRange()
      tailRange.setStart(range.startContainer, range.startOffset)
      tailRange.setEnd(currentBlock, currentBlock.childNodes.length)
      var fragment = tailRange.extractContents()
      normalizeParagraphElement(currentBlock)
      var nextBlock = createParagraphElement({ id: newBlockId(), type: 'paragraph', style: nextStyle, align: align, indent: indent, runs: [] })
      stripDirectBr(nextBlock)
      nextBlock.style.marginLeft = indent ? indent + 'pt' : ''
      nextBlock.appendChild(fragment)
      normalizeParagraphElement(nextBlock)
      currentBlock.parentNode.insertBefore(nextBlock, currentBlock.nextSibling)
      syncEditorToModel()
      setCaretInBlock(nextBlock, 0)
      afterEditorMutation()
    }

    function insertLineBreakAtCaret (): void {
      var range = currentRangeInEditor()
      if (!range) return
      if (!range.collapsed) range.deleteContents()
      var block = closestWrdBlock(range.startContainer)
      if (!isParagraphNode(block)) return
      var textNode = document.createTextNode('\n')
      range.insertNode(textNode)
      normalizeParagraphElement(block)
      syncEditorToModel()
      setCaretInBlock(block, offsetAfterNode(block, textNode))
      afterEditorMutation()
    }

    function offsetAfterNode (block: any, node: any): number {
      var parent = node && node.parentNode
      if (!parent) return String(block && block.textContent || '').length
      var index = Array.prototype.indexOf.call(parent.childNodes, node) + 1
      return offsetFromPoint(block, parent, index)
    }

    function insertPlainTextAtCaret (text: string): void {
      if (!D.doc || !text) return
      var root = editorEl()
      if (!root) return
      var range = currentRangeInEditor()
      if (!range) {
        var last = root.lastElementChild
        if (!isParagraphNode(last)) {
          last = createParagraphElement({ id: newBlockId(), type: 'paragraph', style: 'normal', runs: [] })
          root.appendChild(last)
        }
        setCaretInBlock(last, String(last.textContent || '').length)
        range = currentRangeInEditor()
        if (!range) return
      }
      if (!range.collapsed) {
        var across = crossBlockParagraphs(range)
        if (across) {
          deleteRangeAcrossBlocks(range, across.start, across.end, true)
          range = currentRangeInEditor()
        } else {
          range.deleteContents()
        }
        if (!range) return
      }
      var block = closestWrdBlock(range.startContainer)
      if (!isParagraphNode(block)) return
      var content = String(text).replace(/\r\n?/g, '\n')
      var lines = content.split('\n')
      if (lines.length === 1) {
        if (lines[0]) {
          var node = document.createTextNode(lines[0])
          range.insertNode(node)
          normalizeParagraphElement(block)
          syncEditorToModel()
          setCaretInBlock(block, offsetAfterNode(block, node))
          afterEditorMutation()
        }
        return
      }
      var style = String(block.getAttribute('data-style') || 'normal')
      var align = String(block.getAttribute('data-align') || '')
      var indent = Number(block.getAttribute('data-indent') || 0)
      var nextStyle = /^h[1-6]$/.test(style) ? 'normal' : style
      var tailRange = range.cloneRange()
      tailRange.setEnd(block, block.childNodes.length)
      var tailFragment = tailRange.extractContents()
      if (lines[0]) {
        var firstNode = document.createTextNode(lines[0])
        range.insertNode(firstNode)
      }
      normalizeParagraphElement(block)
      var reference = block
      var lastBlock = block
      var lastOffset = String(block.textContent || '').length
      for (var index = 1; index < lines.length; index += 1) {
        var extra = createParagraphElement({ id: newBlockId(), type: 'paragraph', style: nextStyle, align: align, indent: indent, runs: [] })
        stripDirectBr(extra)
        if (lines[index]) extra.appendChild(document.createTextNode(lines[index]))
        if (index === lines.length - 1 && tailFragment.childNodes.length) extra.appendChild(tailFragment)
        normalizeParagraphElement(extra)
        reference.parentNode.insertBefore(extra, reference.nextSibling)
        reference = extra
        lastBlock = extra
        lastOffset = String(lines[index] || '').length
      }
      syncEditorToModel()
      setCaretInBlock(lastBlock, lastOffset)
      afterEditorMutation()
    }

    function onEditorInput (): void {
      if (!D.doc || D.docFormat !== 'word') return
      var root = editorEl()
      if (!root) return
      var active: any = document.activeElement
      var inTable = Boolean(active && active.closest && active.closest('.wrd-table-wrap'))
      if (!inTable) ensureEditorStructure(root)
      syncEditorToModel()
      updateStatusLive()
      rememberSelection()
    }

    function onEditorBlur (event?: any): void {
      if (!D.doc || D.docFormat !== 'word' || D.tearingDown) return
      var root = editorEl()
      if (event && event.target && root && event.target !== root) return
      syncEditorToModel()
      refreshOutlineDom()
      void flushDirty()
    }

    function onEditorKeyDown (event: any): void {
      var target: any = event.target
      if (target && target.closest && target.closest('.wrd-table-wrap')) return
      if (target && /^(INPUT|TEXTAREA|SELECT)$/i.test(String(target.tagName || ''))) return
      if (event.isComposing || event.keyCode === 229) return
      var key = String(event.key || '')
      if (key === 'Enter' && !event.altKey && !(event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        if (event.shiftKey) insertLineBreakAtCaret()
        else splitParagraphAtCaret()
        return
      }
      if (key === 'Backspace') {
        handleBoundaryDeleteKey(event, true)
        return
      }
      if (key === 'Delete') {
        handleBoundaryDeleteKey(event, false)
      }
    }

    function handleBoundaryDeleteKey (event: any, backward: boolean): boolean {
      var range = currentRangeInEditor()
      if (!range) return false
      if (!range.collapsed) {
        var across = crossBlockParagraphs(range)
        if (across) {
          event.preventDefault()
          deleteRangeAcrossBlocks(range, across.start, across.end)
          return true
        }
        return false
      }
      var block = closestWrdBlock(range.startContainer)
      if (!isParagraphNode(block)) return false
      var textLength = String(block.textContent || '').length
      var offset = offsetFromPoint(block, range.startContainer, range.startOffset)
      if (backward) {
        if (offset !== 0) return false
        var style = String(block.getAttribute('data-style') || 'normal')
        if ((style === 'bullet' || style === 'number') && String(block.textContent || '') === '') {
          event.preventDefault()
          applyBlockStyleToElement(block, 'normal')
          syncEditorToModel()
          setCaretInBlock(block, 0)
          afterEditorMutation()
          return true
        }
        var previous = block.previousElementSibling
        if (!previous) return false
        event.preventDefault()
        if (isParagraphNode(previous)) {
          var boundary = mergeParagraphElement(previous, block)
          syncEditorToModel()
          setCaretInBlock(previous, boundary)
          afterEditorMutation()
          return true
        }
        if (previous.parentNode) previous.parentNode.removeChild(previous)
        syncEditorToModel()
        setCaretInBlock(block, 0)
        afterEditorMutation()
        return true
      }
      if (offset !== textLength) return false
      var next = block.nextElementSibling
      if (!next) return false
      event.preventDefault()
      if (isParagraphNode(next)) {
        var boundaryEnd = mergeParagraphElement(block, next)
        syncEditorToModel()
        setCaretInBlock(block, boundaryEnd)
        afterEditorMutation()
        return true
      }
      if (next.parentNode) next.parentNode.removeChild(next)
      syncEditorToModel()
      setCaretInBlock(block, textLength)
      afterEditorMutation()
      return true
    }

    function onEditorPaste (event: any): void {
      var target: any = event.target
      if (target && target.closest && target.closest('.wrd-table-wrap')) return
      var clipboard = event.clipboardData || (window as any).clipboardData
      if (!clipboard || typeof clipboard.getData !== 'function') return
      var text = ''
      try { text = String(clipboard.getData('text/plain') || '') } catch (error) { text = '' }
      if (!text) return
      event.preventDefault()
      insertPlainTextAtCaret(text)
    }

    function onEditorMouseDown (event: any): void {
      var root = editorEl()
      if (!root) return
      if (event.target !== root) return
      event.preventDefault()
      var last = root.lastElementChild
      if (!isParagraphNode(last)) {
        last = createParagraphElement({ id: newBlockId(), type: 'paragraph', style: 'normal', runs: [] })
        root.appendChild(last)
        syncEditorToModel()
      }
      setCaretInBlock(last, String(last.textContent || '').length)
    }

    function onEditorClick (event: any): void {
      if (!D.formatPainter) return
      var blockEl = closestWrdBlock(event.target)
      if (!blockEl) return
      var block = findBlock(String(blockEl.getAttribute('data-block') || ''))
      if (!block || block.type !== 'paragraph') return
      applyFormatPainter(block)
    }

    function onEditorGestureEnd (): void {
      rememberSelection()
      scheduleFloatingAi()
    }

    function onEditorFocusIn (event: any): void {
      var blockEl = closestWrdBlock(event.target)
      if (blockEl) selectBlock(String(blockEl.getAttribute('data-block') || ''))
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

    /** 取块的最新 runs：模型在输入时已同步，直接返回即可。 */
    function currentRuns (block: any): any[] {
      return block && Array.isArray(block.runs) ? block.runs : []
    }

    function clampBlockOffset (block: any, value: any): number {
      return Math.max(0, Math.min(blockText(block).length, Number(value) || 0))
    }

    /** 把选区拆成每个段落上的局部字符区间；折叠选区按当前段落整段处理。 */
    function selectionTargets (sel: any): any[] {
      if (!D.doc || !sel) return []
      var blocks = Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      var startIndex = blockIndex(sel.startBlockId)
      var endIndex = blockIndex(sel.endBlockId)
      if (startIndex < 0 || endIndex < 0) return []
      var startOffset = Number(sel.startOffset) || 0
      var endOffset = Number(sel.endOffset) || 0
      if (startIndex > endIndex) {
        var tempIndex = startIndex
        startIndex = endIndex
        endIndex = tempIndex
        var tempOffset = startOffset
        startOffset = endOffset
        endOffset = tempOffset
      }
      var collapsed = sel.startBlockId === sel.endBlockId && startOffset === endOffset
      if (collapsed) {
        var current = blocks[startIndex]
        if (!current || current.type !== 'paragraph') return []
        return [{ block: current, start: 0, end: blockText(current).length }]
      }
      var targets: any[] = []
      for (var i = startIndex; i <= endIndex; i += 1) {
        var block = blocks[i]
        if (!block || block.type !== 'paragraph') continue
        var from = i === startIndex ? clampBlockOffset(block, startOffset) : 0
        var to = i === endIndex ? clampBlockOffset(block, endOffset) : blockText(block).length
        if (to > from) targets.push({ block: block, start: from, end: to })
      }
      return targets
    }

    function selectionParagraphBlocks (sel: any): any[] {
      if (!D.doc || !sel) return []
      var blocks = Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      var startIndex = blockIndex(sel.startBlockId)
      var endIndex = blockIndex(sel.endBlockId)
      if (startIndex < 0 || endIndex < 0) return []
      if (startIndex > endIndex) { var swap = startIndex; startIndex = endIndex; endIndex = swap }
      var out: any[] = []
      for (var i = startIndex; i <= endIndex; i += 1) {
        var block = blocks[i]
        if (block && block.type === 'paragraph') out.push(block)
      }
      return out
    }

    function fallbackBlockSelection (): any {
      var block = selectedBlock()
      if (!block || block.type !== 'paragraph') return null
      return {
        startBlockId: block.id,
        startOffset: 0,
        endBlockId: block.id,
        endOffset: blockText(block).length,
      }
    }

    function mergeAdjacentRuns (runs: any[]): any[] {
      var out: any[] = []
      runs.forEach(function (run: any) {
        if (!run || !run.text) return
        var last = out[out.length - 1]
        if (last && formatKey(last) === formatKey(run)) { last.text += String(run.text); return }
        out.push(Object.assign({}, run))
      })
      return out
    }

    function mapRunsRange (runs: any[], start: number, end: number, mutate: (run: any) => void): any[] {
      var out: any[] = []
      var offset = 0
      ;(runs || []).forEach(function (run: any) {
        var text = String(run.text || '')
        var length = text.length
        if (!length) return
        var runStart = offset
        var runEnd = offset + length
        var from = Math.max(start, runStart)
        var to = Math.min(end, runEnd)
        if (to <= from) {
          out.push(run)
        } else {
          if (from > runStart) out.push(Object.assign({}, run, { text: text.slice(0, from - runStart) }))
          var middle: any = Object.assign({}, run, { text: text.slice(from - runStart, to - runStart) })
          mutate(middle)
          out.push(middle)
          if (to < runEnd) out.push(Object.assign({}, run, { text: text.slice(to - runStart) }))
        }
        offset = runEnd
      })
      return mergeAdjacentRuns(out)
    }

    function selectedRunsAllFlag (targets: any[], flag: string): boolean {
      var any = false
      var all = true
      targets.forEach(function (target: any) {
        var offset = 0
        ;(target.block.runs || []).forEach(function (run: any) {
          var length = String(run.text || '').length
          var from = Math.max(target.start, offset)
          var to = Math.min(target.end, offset + length)
          if (to > from) {
            any = true
            if (!run[flag]) all = false
          }
          offset += length
        })
      })
      return any && all
    }

    function afterModelFormat (sel: any): void {
      if (sel) {
        D.selected = sel.startBlockId
        D.lastSelection = sel
      }
      markDocDirty(true)
      render()
      if (sel) restoreSelectionModel(sel)
    }

    function runFlagOn (flag: string): boolean {
      var block = selectedBlock()
      if (!block || block.type !== 'paragraph') return false
      var runs = currentRuns(block)
      return runs.length > 0 && runs.every(function (run: any) { return run[flag] === true })
    }

    function toggleRunFlag (flag: string): void {
      captureActiveEdit()
      var sel = activeSelection() || fallbackBlockSelection()
      if (!sel) return
      var targets = selectionTargets(sel)
      if (!targets.length) return
      var turnOn = !selectedRunsAllFlag(targets, flag)
      targets.forEach(function (target: any) {
        target.block.runs = mapRunsRange(target.block.runs || [], target.start, target.end, function (run: any) {
          if (turnOn) run[flag] = true
          else delete run[flag]
        })
      })
      afterModelFormat(sel)
    }

    /** 给选中的文字片段设置字符格式（颜色 / 高亮 / 字体 / 字号）。 */
    function applyRunField (patch: any): void {
      captureActiveEdit()
      var sel = activeSelection() || fallbackBlockSelection()
      if (!sel) return
      var targets = selectionTargets(sel)
      if (!targets.length) return
      targets.forEach(function (target: any) {
        target.block.runs = mapRunsRange(target.block.runs || [], target.start, target.end, function (run: any) {
          Object.keys(patch).forEach(function (key) {
            if (patch[key] === undefined) delete run[key]
            else run[key] = patch[key]
          })
        })
      })
      afterModelFormat(sel)
    }

    function setStyle (style: string): void {
      captureActiveEdit()
      var sel = activeSelection() || fallbackBlockSelection()
      if (!sel) return
      var blocks = selectionParagraphBlocks(sel)
      if (!blocks.length) return
      blocks.forEach(function (block: any) { block.style = style })
      afterModelFormat(sel)
    }

    function setAlign (align: string): void {
      captureActiveEdit()
      var sel = activeSelection() || fallbackBlockSelection()
      if (!sel) return
      var blocks = selectionParagraphBlocks(sel)
      if (!blocks.length) return
      blocks.forEach(function (block: any) {
        if (align) block.align = align
        else delete block.align
      })
      afterModelFormat(sel)
    }

    /** 调整块左缩进（磅），不小于 0。 */
    function changeIndent (delta: number): void {
      captureActiveEdit()
      var sel = activeSelection() || fallbackBlockSelection()
      if (!sel) return
      var blocks = selectionParagraphBlocks(sel)
      if (!blocks.length) return
      blocks.forEach(function (block: any) {
        block.indent = Math.max(0, Math.min(360, (Number(block.indent) || 0) + delta))
      })
      afterModelFormat(sel)
    }

    function insertAtSelection (block: any): void {
      if (!D.doc) return
      captureActiveEdit()
      var blocks = Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      var headingIndex = blocks.length
      var sel = activeSelection()
      var at = sel && sel.startBlockId ? blockIndex(sel.startBlockId) : (D.selected ? blockIndex(D.selected) : -1)
      if (at >= 0) headingIndex = at + 1
      act('block/insert', { id: D.doc.id, index: headingIndex, block: block })
    }

    /** 选中的可编辑段落与其中的字符区间（左闭右开）；没有选区时返回 null。 */
    function editableSelection (): any {
      var picked = activeSelection()
      if (!picked) return null
      if (picked.startBlockId === picked.endBlockId) {
        if (picked.endOffset <= picked.startOffset) return null
        return { blockId: picked.startBlockId, start: picked.startOffset, end: picked.endOffset }
      }
      var block = findBlock(picked.startBlockId)
      if (!block || block.type !== 'paragraph') return null
      return { blockId: picked.startBlockId, start: picked.startOffset, end: blockText(block).length }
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
      captureActiveEdit()
      var picked = activeSelection()
      var startBlock = picked ? findBlock(picked.startBlockId) : null
      var selectedText = ''
      if (picked && startBlock && startBlock.type === 'paragraph') {
        var endAt = picked.startBlockId === picked.endBlockId ? picked.endOffset : picked.startOffset
        selectedText = blockText(startBlock).slice(
          Math.max(0, Math.min(blockText(startBlock).length, picked.startOffset)),
          Math.max(0, Math.min(blockText(startBlock).length, endAt)),
        )
      }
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
            var block = picked ? findBlock(picked.startBlockId) : selectedBlock()
            if (picked && block && block.type === 'paragraph') {
              var textLength = blockText(block).length
              var start = Math.max(0, Math.min(textLength, picked.startOffset))
              var end = picked.startBlockId === picked.endBlockId ? Math.max(start, Math.min(textLength, picked.endOffset)) : start
              block.runs = replaceRangeRuns(block.runs || [], start, end, [{ text: text, href: href }])
              D.selected = block.id
              D.lastSelection = picked
              afterModelFormat(picked)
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

    /** 去AI味：先展示分级检测报告，用户确认后再按等级受控改写，可撤销。 */
    function openAiToneDialog (): void {
      if (!D.doc) return
      captureActiveEdit()
      var docId = D.doc.id
      var levels: Record<string, boolean> = { A: true, B: true, F: true }
      var busy = false
      var currentReport: any = null
      var container = h('div', { class: 'wrd-tone-report' }, h('div', { class: 'muted' }, t('wrd.aiToneLoading')))
      var body = h('div', { class: 'office-modal-grid wrd-tone-modal' }, container)
      var modal = showModal(t('wrd.aiToneTitle'), body, [
        { label: t('common.close'), onClick: function (close: () => void) { close() } },
      ], true)

      var selectedLevels = function (): string[] {
        var list: string[] = []
        if (levels.A) list.push('A')
        if (levels.B) list.push('B')
        if (levels.F) list.push('F')
        return list
      }
      var renderReport = function (report: any): void {
        currentReport = report
        var counts = report && report.counts ? report.counts : {}
        var metrics = report && report.metrics ? report.metrics : {}
        var issues = report && Array.isArray(report.issues) ? report.issues : []
        var gradeKey = report && report.grade === 'high' ? 'high' : report && report.grade === 'medium' ? 'medium' : 'low'
        var rewriteCount = issues.filter(function (issue: any) { return issue && (issue.level === 'A' || issue.level === 'B' || issue.level === 'F') }).length
        var nodes: any[] = [
          h('div', { class: 'office-check-box' },
            h('div', { class: 'office-check-head' },
              h('strong', null, t('wrd.aiToneScore') + ': ' + String(report && report.score !== undefined ? report.score : 0)),
              h('span', { class: 'muted' }, t('wrd.aiToneGrade.' + gradeKey))),
            h('div', { class: 'office-check-counts' }, t('wrd.aiToneMetrics', {
              chars: metrics.chars || 0, paragraphs: metrics.paragraphs || 0,
              cv: metrics.sentenceLengthCv === null || metrics.sentenceLengthCv === undefined ? '-' : metrics.sentenceLengthCv,
              dash: metrics.dashPerThousand || 0,
            })),
            h('div', { class: 'office-check-counts' }, t('wrd.aiToneCounts', {
              a: counts.A || 0, b: counts.B || 0, c: counts.C || 0, f: counts.F || 0, h: counts.H || 0, x: counts.X || 0,
            })),
            h('div', { class: 'office-check-row-inline' }, ['A', 'B', 'F'].map(function (level: string) {
              var key = level === 'A' ? 'wrd.aiToneLevelA' : level === 'B' ? 'wrd.aiToneLevelB' : 'wrd.aiToneLevelF'
              return h('label', null,
                h('input', { type: 'checkbox', checked: levels[level] === true, onchange: function (event: any) { levels[level] = event.target.checked } }),
                ' ', t(key))
            }))),
        ]
        if (issues.length) {
          nodes.push(h('div', { class: 'office-check-list' }, issues.filter(function (issue: any) { return issue.level !== 'X' }).slice(0, 30).map(function (issue: any) {
            return h('div', { class: 'office-check-row office-level-' + String(issue.level || 'info').toLowerCase() },
              h('div', null,
                h('div', null, h('strong', null, String(issue.level || '') + ' · ' + String(issue.label || '')), ' ', h('span', { class: 'muted' }, String(issue.path || ''))),
                h('div', null, String(issue.excerpt || '')),
                h('div', { class: 'muted' }, String(issue.advice || ''))))
          })))
        } else {
          nodes.push(h('div', { class: 'muted' }, t('wrd.aiToneNoIssues')))
        }
        nodes.push(h('div', { class: 'row' },
          h('button', { class: 'btn small', disabled: busy, onclick: function () { load() } }, t('wrd.aiToneRedetect')),
          h('button', {
            class: 'btn small primary', disabled: busy || rewriteCount === 0,
            onclick: function () { rewrite() },
          }, t('wrd.aiToneRewrite') + '（' + rewriteCount + '）')))
        container.replaceChildren.apply(container, nodes)
      }
      var load = function (): void {
        container.replaceChildren(h('div', { class: 'muted' }, t('wrd.aiToneLoading')))
        api('ai-tone', { id: docId, action: 'detect' }).then(function (report) {
          if (!D.doc || D.doc.id !== docId) return
          renderReport(report)
        }).catch(function (error) {
          container.replaceChildren(h('div', { class: 'notice error' }, errorText(error)))
          reportError(error)
        })
      }
      var rewrite = function (): void {
        if (busy) return
        var picked = selectedLevels()
        if (!picked.length) { toast(t('wrd.aiTonePickLevel'), 'error'); return }
        busy = true
        container.replaceChildren(h('div', { class: 'muted' }, t('wrd.aiToneRewriting')))
        api('ai-tone', { id: docId, action: 'rewrite', levels: picked }).then(function (result) {
          busy = false
          if (!D.doc || D.doc.id !== docId) return
          if (result && result.doc && Array.isArray(result.doc.blocks)) adoptDoc(result.doc)
          D.aiPreview = result && Array.isArray(result.changes) ? result.changes : []
          D.aiOpen = true
          D.sideTab = 'ai'
          D.saveState = t('wrd.saved')
          modal.close()
          toast(t('wrd.aiToneDone', { count: D.aiPreview.length }), 'ok')
          render()
        }).catch(function (error) {
          busy = false
          reportError(error)
          if (currentReport) renderReport(currentReport)
          toast(errorText(error), 'error')
        })
      }
      load()
    }

    /** 批注：列出文档批注，支持对选中段落新增、解决/重开与删除。 */
    function openCommentsDialog (): void {
      if (!D.doc) return
      captureActiveEdit()
      var docId = D.doc.id
      var block = selectedBlock()
      var author = h('input', { type: 'text', class: 'wrd-ribbon-select', placeholder: t('wrd.commentAuthor'), 'aria-label': t('wrd.commentAuthor') })
      var text = h('textarea', { class: 'wrd-tone-textarea', rows: '3', placeholder: t('wrd.commentText'), 'aria-label': t('wrd.commentText') })
      var list = h('div', { class: 'office-check-list' })
      var modal: any
      var refresh = function (): void {
        var comments = D.doc && Array.isArray(D.doc.comments) ? D.doc.comments : []
        var rows: any[] = []
        if (!comments.length) rows.push(h('div', { class: 'muted' }, t('wrd.commentEmpty')))
        comments.forEach(function (comment: any) {
          var targetBlock = findBlock(comment.blockId)
          rows.push(h('div', { class: 'office-check-row' + (comment.resolved ? ' office-level-info' : ' office-level-warning') },
            h('div', null,
              h('div', null, h('strong', null, String(comment.author || '')), ' ', h('span', { class: 'muted' }, String(comment.quote || '')), comment.resolved ? ' ✓' : ''),
              h('div', null, String(comment.text || ''))),
            h('div', { class: 'row' },
              h('button', {
                class: 'btn small', disabled: D.busy || !targetBlock,
                onclick: function () { selectBlock(comment.blockId); modal.close(); render() },
              }, t('wrd.comments')),
              h('button', {
                class: 'btn small', disabled: D.busy,
                onclick: function () {
                  api('comment', { id: docId, action: 'update', commentId: comment.id, resolved: !comment.resolved }).then(function (doc: any) {
                    if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
                    refresh(); render()
                  }).catch(reportError)
                },
              }, comment.resolved ? t('wrd.commentReopen') : t('wrd.commentResolve')),
              h('button', {
                class: 'btn small danger', disabled: D.busy,
                onclick: function () {
                  api('comment', { id: docId, action: 'remove', commentId: comment.id }).then(function (doc: any) {
                    if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
                    refresh(); render()
                  }).catch(reportError)
                },
              }, t('wrd.commentRemove')))))
        })
        list.replaceChildren.apply(list, rows)
      }
      refresh()
      var form = h('div', { class: 'office-modal-grid' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('wrd.commentAuthor')), author),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('wrd.commentText')), text),
        h('div', { class: 'row' },
          h('button', {
            class: 'btn small primary', disabled: !block,
            onclick: function () {
              if (!block || !String(text.value || '').trim()) { toast(t('wrd.commentText'), 'error'); return }
              api('comment', { id: docId, action: 'add', blockId: block.id, text: String(text.value || ''), author: String(author.value || '') }).then(function (doc: any) {
                if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
                text.value = ''
                toast(t('wrd.commentSaved'), 'ok')
                refresh(); render()
              }).catch(reportError)
            },
          }, t('wrd.commentAdd')),
          block ? h('span', { class: 'muted' }, blockText(block).slice(0, 40)) : null),
        h('hr'),
        list)
      modal = showModal(t('wrd.comments'), h('div', { class: 'office-modal-grid' }, form), [
        { label: t('common.close'), onClick: function (close: () => void) { close() } },
      ])
    }

    /** 修订审阅：开关修订模式，逐条接受或拒绝。 */
    function openRevisionsDialog (): void {
      if (!D.doc) return
      captureActiveEdit()
      var docId = D.doc.id
      var list = h('div', { class: 'office-check-list' })
      var trackBox = h('input', { type: 'checkbox', checked: D.doc.trackChanges === true })
      var modal: any
      var refresh = function (): void {
        apiGet('revisions', { id: docId }).then(function (rows: any) {
          var items = Array.isArray(rows) ? rows : []
          var nodes: any[] = []
          if (!items.length) nodes.push(h('div', { class: 'muted' }, t('wrd.revisionsEmpty')))
          items.forEach(function (revision: any) {
            nodes.push(h('div', { class: 'office-check-row office-level-' + (revision.status === 'pending' ? 'warning' : 'info') },
              h('div', null,
                h('div', null, h('strong', null, String(revision.kind || '')), ' ', h('span', { class: 'muted' }, String(revision.status || '') + ' · ' + String(revision.author || '') + ' · ' + String(revision.createdAt || ''))),
                h('div', null, String(revision.summary || ''))),
              revision.status === 'pending'
                ? h('div', { class: 'row' },
                  h('button', {
                    class: 'btn small primary', disabled: D.busy,
                    onclick: function () {
                      api('revisions/action', { id: docId, action: 'accept', revisionId: revision.id }).then(function (doc: any) {
                        if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
                        toast(t('wrd.revisionSaved'), 'ok'); refresh(); render()
                      }).catch(reportError)
                    },
                  }, t('wrd.accept')),
                  h('button', {
                    class: 'btn small danger', disabled: D.busy,
                    onclick: function () {
                      api('revisions/action', { id: docId, action: 'reject', revisionId: revision.id }).then(function (doc: any) {
                        if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
                        toast(t('wrd.revisionSaved'), 'ok'); refresh(); render()
                      }).catch(reportError)
                    },
                  }, t('wrd.reject')))
                : null))
          })
          list.replaceChildren.apply(list, nodes)
        }).catch(reportError)
      }
      var body = h('div', { class: 'office-modal-grid' },
        h('label', { class: 'office-check-row-inline' }, trackBox, ' ', t('wrd.trackChanges')),
        h('hr'), list)
      trackBox.onchange = function () {
        api('track-changes', { id: docId, enabled: trackBox.checked }).then(function (doc: any) {
          if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
          render()
        }).catch(reportError)
      }
      modal = showModal(t('wrd.revisions'), body, [
        { label: t('common.close'), onClick: function (close: () => void) { close() } },
      ])
      if (modal && modal.close) { /* 保留 modal 引用 */ }
      refresh()
    }

    /** 文档属性对话框。 */
    function openPropertiesDialog (): void {
      if (!D.doc) return
      captureActiveEdit()
      var docId = D.doc.id
      var props = D.doc.properties || {}
      var fields: Record<string, any> = {}
      var keys = ['subject', 'author', 'keywords', 'category', 'company', 'description']
      var labels: Record<string, string> = {
        subject: t('wrd.propSubject'), author: t('wrd.propAuthor'), keywords: t('wrd.propKeywords'),
        category: t('wrd.propCategory'), company: t('wrd.propCompany'), description: t('wrd.propDescription'),
      }
      keys.forEach(function (key: string) {
        fields[key] = h('input', { type: 'text', class: 'wrd-ribbon-select', value: String(props[key] || ''), 'aria-label': labels[key] })
      })
      showModal(t('wrd.properties'), h('div', { class: 'office-modal-grid' },
        keys.map(function (key: string) {
          return h('label', { class: 'field' }, h('span', { class: 'field-label' }, labels[key]), fields[key])
        })), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('common.save'), kind: 'primary', onClick: function (close: () => void) {
          var patch: any = {}
          keys.forEach(function (key: string) { patch[key] = String(fields[key].value || '') })
          api('properties', { id: docId, properties: patch }).then(function (doc: any) {
            if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
            toast(t('wrd.propertiesSaved'), 'ok')
            close(); render()
          }).catch(reportError)
        } },
      ])
    }

    /** 邮件合并：解析表头 + 数据行，生成预览或保存为新文档。 */
    function openMailMergeDialog (): void {
      if (!D.doc) return
      captureActiveEdit()
      var docId = D.doc.id
      var area = h('textarea', {
        class: 'wrd-tone-textarea', rows: '7',
        placeholder: 'name,company\n张三,示例公司\n李四,另一公司',
        'aria-label': t('wrd.mailMergeRows'),
      })
      var commit = h('input', { type: 'checkbox' })
      var preview = h('div', { class: 'office-check-list' })
      var loadedRows: Record<string, string>[] | null = null
      var csvCell = function (value: any): string {
        var text = value === null || value === undefined ? '' : String(value)
        return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
      }
      var dataFile = h('input', {
        type: 'file', class: 'file-input-hidden', accept: '.xlsx,.csv,.tsv,.txt',
        'aria-label': t('wrd.mailMergeSource'),
        onchange: function (event: any) {
          var input = event.target
          var file = input.files && input.files[0]
          input.value = ''
          if (!file) return
          var reader = new FileReader()
          reader.onerror = function () { toast(t('common.error'), 'error') }
          reader.onload = function () {
            var dataUrl = String(reader.result || '')
            var base64 = dataUrl.indexOf(',') >= 0 ? dataUrl.slice(dataUrl.indexOf(',') + 1) : ''
            api('mail-merge-source', { filename: file.name, base64: base64 }).then(function (result: any) {
              var rows = result && Array.isArray(result.rows) ? result.rows : []
              var fields = result && Array.isArray(result.fields) ? result.fields : []
              loadedRows = rows
              area.value = [fields.map(csvCell).join(',')].concat(rows.map(function (row: any) {
                return fields.map(function (field: string) { return csvCell(row[field]) }).join(',')
              })).join('\n')
              toast(t('wrd.mailMergeLoaded', { count: rows.length }), 'ok')
            }).catch(function (error: any) { toast(errorText(error), 'error'); reportError(error) })
          }
          reader.readAsDataURL(file)
        },
      })
      area.oninput = function () { loadedRows = null }
      var parseCsvRows = function (): Record<string, string>[] {
        var source = String(area.value || '').replace(/\r\n?/g, '\n')
        var rows: string[][] = []
        var row: string[] = []
        var cell = ''
        var quoted = false
        for (var index = 0; index < source.length; index += 1) {
          var ch = source[index]
          if (quoted) {
            if (ch === '"' && source[index + 1] === '"') { cell += '"'; index += 1 }
            else if (ch === '"') quoted = false
            else cell += ch
            continue
          }
          if (ch === '"') quoted = true
          else if (ch === ',') { row.push(cell); cell = '' }
          else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
          else cell += ch
        }
        if (cell.length || row.length) { row.push(cell); rows.push(row) }
        rows = rows.filter(function (line) { return line.some(function (item) { return item.trim() !== '' }) })
        if (rows.length < 2) throw new Error(t('wrd.mailMergeRows'))
        var headers = (rows[0] || []).map(function (item) { return item.trim() })
        return rows.slice(1).map(function (line) {
          var record: Record<string, string> = {}
          headers.forEach(function (header, position) { record[header] = (line[position] || '').trim() })
          return record
        })
      }
      var parseRows = function (): Record<string, string>[] {
        return loadedRows && loadedRows.length ? loadedRows : parseCsvRows()
      }
      showModal(t('wrd.mailMerge'), h('div', { class: 'office-modal-grid' },
        h('p', { class: 'muted' }, t('wrd.mailMergeHint')),
        h('div', { class: 'row' }, h('label', { class: 'btn small' }, t('wrd.mailMergeSource'), dataFile)),
        area,
        h('label', { class: 'office-check-row-inline' }, commit, ' ', t('wrd.mailMergeCommit')),
        preview), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('wrd.mailMergeRun'), kind: 'primary', onClick: function () {
          var rows: Record<string, string>[]
          try { rows = parseRows() } catch (error) { toast(errorText(error), 'error'); return }
          api('mail-merge', { id: docId, rows: rows, commit: commit.checked }).then(function (result: any) {
            D.aiPreview = (result && Array.isArray(result.documents) ? result.documents : []).map(function (item: any) {
              return String(item.row || '') + '. ' + String(item.title || '')
            })
            preview.replaceChildren.apply(preview, D.aiPreview.slice(0, 20).map(function (line: string) { return h('div', { class: 'office-check-row' }, line) }))
            toast(t('wrd.mailMergeDone', { count: D.aiPreview.length }), 'ok')
            if (commit.checked) { D.projects = null }
          }).catch(reportError)
        } },
      ])
    }

    /** 智能排版弹窗：预设 + 标点、空行、表格、附件、落款与页面设置选项。 */
    function openFormatDialog (): void {
      if (!D.doc) return
      var preset = h('select', { class: 'wrd-ribbon-select', 'aria-label': t('wrd.formatPreset') },
        [['official', t('wrd.formatPresetOfficial')], ['report', t('wrd.formatPresetReport')], ['clean', t('wrd.formatPresetClean')]].map(function (item: string[]) {
          return h('option', { value: item[0], selected: item[0] === 'report' }, item[1])
        }))
      var blankMode = h('select', { class: 'wrd-ribbon-select', 'aria-label': t('wrd.formatBlankLines') }, [
        ['delete-single', t('wrd.formatBlankDeleteSingle')],
        ['keep-single', t('wrd.formatBlankKeepSingle')],
        ['preserve', t('wrd.formatBlankPreserve')],
      ].map(function (item: string[]) {
        return h('option', { value: item[0], selected: item[0] === 'delete-single' }, item[1])
      }))
      var punctuation = h('input', { type: 'checkbox', checked: true })
      var tableFormat = h('input', { type: 'checkbox', checked: true })
      var smartAlign = h('input', { type: 'checkbox', checked: true })
      var attachments = h('input', { type: 'checkbox', checked: true })
      var signature = h('input', { type: 'checkbox', checked: true })
      var normalizeDate = h('input', { type: 'checkbox', checked: false })
      var pageSetup = h('input', { type: 'checkbox', checked: true })
      var field = function (label: string, control: any): any {
        return h('label', { class: 'office-field' }, h('span', null, label), control)
      }
      showModal(t('wrd.formatDialogTitle'), h('div', { class: 'office-modal-grid' },
        h('p', { class: 'muted' }, t('wrd.formatHint')),
        field(t('wrd.formatPreset'), preset),
        field(t('wrd.formatBlankLines'), blankMode),
        h('div', { class: 'office-check-row-inline' },
          h('label', null, punctuation, ' ', t('wrd.formatPunctuation')),
          h('label', null, tableFormat, ' ', t('wrd.formatTables')),
          h('label', null, smartAlign, ' ', t('wrd.formatSmartAlign'))),
        h('div', { class: 'office-check-row-inline' },
          h('label', null, attachments, ' ', t('wrd.formatAttachments')),
          h('label', null, signature, ' ', t('wrd.formatSignature')),
          h('label', null, normalizeDate, ' ', t('wrd.formatNormalizeDate')),
          h('label', null, pageSetup, ' ', t('wrd.formatPageSetup')))), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('wrd.formatApply'), kind: 'primary', onClick: function (close: () => void) {
          close()
          captureActiveEdit()
          var docId = D.doc ? D.doc.id : 0
          run(flushDirty().then(function () {
            return api('format', { id: docId, options: {
              preset: String(preset.value || 'report'),
              normalizePunctuation: punctuation.checked,
              blankLineMode: String(blankMode.value || 'delete-single'),
              formatTables: tableFormat.checked,
              smartTableAlign: smartAlign.checked,
              formatAttachments: attachments.checked,
              formatSignature: signature.checked,
              normalizeDate: normalizeDate.checked,
              pageSetup: pageSetup.checked,
            } })
          }), function (result) {
            if (!result || !D.doc || D.doc.id !== docId) return
            if (result.doc) adoptDoc(result.doc)
            D.aiPreview = Array.isArray(result.changes) ? result.changes : []
            D.aiOpen = true
            D.sideTab = 'ai'
            D.saveState = t('wrd.saved')
            toast(t('wrd.formatDone', { count: Array.isArray(result.changes) ? result.changes.length : 0 }), 'ok')
            render()
          })
        } },
      ])
    }

    function openImportModal (): void {
      if (!D.doc) return
      var area = h('textarea', { class: 'wrd-import-text', rows: 10, placeholder: t('wrd.importHint') })
      var fileInput = h('input', { type: 'file', accept: '.docx', 'aria-label': t('wrd.importDocx') })
      var pdfInput = h('input', { type: 'file', accept: '.pdf', 'aria-label': t('wrd.importPdf') })
      // HTML 文件没有专用导入接口：读成文本、转成简单 Markdown 后放进文本框，再走 Markdown 导入。
      var htmlInput = h('input', {
        type: 'file', accept: '.html,.htm', 'aria-label': t('wrd.importHtml'),
        onchange: function (event: any) { readImportFile(event.target.files && event.target.files[0], area) },
      })
      showModal(t('wrd.importTitle'), h('div', { class: 'wrd-modal' }, area,
        h('div', { class: 'wrd-import-file' }, h('span', { class: 'field-label' }, t('wrd.importDocx')), fileInput),
        h('div', { class: 'wrd-import-file' }, h('span', { class: 'field-label' }, t('wrd.importPdf')), pdfInput),
        h('div', { class: 'wrd-import-file' }, h('span', { class: 'field-label' }, t('wrd.importHtml')), htmlInput),
        h('p', { class: 'muted' }, t('wrd.importHtmlHint'))), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        {
          label: t('wrd.importPdfAction'),
          onClick: function (close: () => void) {
            var file = pdfInput.files && pdfInput.files[0]
            if (!file) { toast(t('wrd.importPdfEmpty'), 'error'); return }
            close()
            var reader = new FileReader()
            reader.onload = function () {
              var dataUrl = String(reader.result || '')
              var base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
              act('import-pdf', { id: D.doc.id, base64: base64 })
            }
            reader.readAsDataURL(file)
          },
        },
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

    // 各渠道后台登录页：浏览器插件 / CDP 自动发布前先在受管 Chrome 中完成登录。
    var PUBLISH_LOGIN_URLS: Record<string, string> = {
      weixin: 'https://mp.weixin.qq.com/',
      weibo: 'https://weibo.com/login.php',
      xiaohongshu: 'https://creator.xiaohongshu.com/login',
      douyin: 'https://creator.douyin.com/',
      zhihu: 'https://www.zhihu.com/signin',
      toutiao: 'https://mp.toutiao.com/',
      kuaishou: 'https://cp.kuaishou.com/',
      weixin_channels: 'https://channels.weixin.qq.com/login.html',
      zsxq: 'https://www.zsxq.com/',
      baijiahao: 'https://baijiahao.baidu.com/',
      bilibili: 'https://member.bilibili.com/',
      jianshu: 'https://www.jianshu.com/sign_in',
      douban: 'https://accounts.douban.com/passport/login',
    }

    function platformLabel (id: string): string {
      return t('wrd.platform.' + id)
    }

    function openLoginUrl (url: string): void {
      if (!url) return
      try {
        window.open(url, '_blank', 'noopener')
      } catch (error) { void error }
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

    function channelConfigButton (id: string): any {
      return h('button', {
        class: 'btn small ghost wrd-channel-config-btn',
        type: 'button',
        title: t('wrd.channelConfigTitle', { platform: platformLabel(id) }),
        onmousedown: keepSelection,
        onclick: function (event: any) {
          if (event) { event.preventDefault(); event.stopPropagation() }
          openPlatformConfigModal(id)
        },
      }, t('wrd.channelConfig'))
    }

    function openPlatformConfigModal (id: string): void {
      if (id === 'weixin') { openWechatConfigModal(); return }
      var url = PUBLISH_LOGIN_URLS[id] || ''
      showModal(t('wrd.channelConfigTitle', { platform: platformLabel(id) }), h('div', { class: 'wrd-modal wrd-channel-config' },
        h('p', { class: 'muted' }, t('wrd.channelLoginHint', { platform: platformLabel(id) })),
        h('div', { class: 'wrd-channel-config-url' },
          h('span', { class: 'field-label' }, t('wrd.channelConfigUrlHint')),
          h('code', null, url)),
        h('button', {
          class: 'btn small primary wrd-channel-login-btn',
          type: 'button',
          onclick: function () { openLoginUrl(url) },
        }, [iconOr('upload', '↗'), t('wrd.channelLogin')])),
      [{ label: t('common.close'), onClick: function (close: any) { close() } }], true)
    }

    function openWechatConfigModal (): void {
      apiGet('wechat-config').then(function (status: any) {
        renderWechatConfigModal(status || {})
      }).catch(function () {
        renderWechatConfigModal({})
      })
    }

    function renderWechatConfigModal (status: any): void {
      var appIdInput = h('input', {
        type: 'text', value: String(status.appId || ''), placeholder: t('wrd.wechatAppIdPlaceholder'),
        'aria-label': t('wrd.wechatAppId'),
      })
      var secretInput = h('input', {
        type: 'password', value: '',
        placeholder: status.secretConfigured ? t('wrd.wechatSecretKeep') : t('wrd.wechatSecretPlaceholder'),
        'aria-label': t('wrd.wechatSecret'),
      })
      var authorInput = h('input', {
        type: 'text', value: String(status.author || ''), placeholder: t('wrd.wechatAuthorPlaceholder'),
        'aria-label': t('wrd.wechatAuthor'),
      })
      var state = h('div', { class: 'wrd-send-status ' + (status.configured ? 'ok' : 'muted') },
        status.configured ? t('wrd.wechatStatusConfigured') : t('wrd.wechatStatusUnconfigured'))
      function payload (): any {
        var data: any = { appId: String(appIdInput.value || '').trim(), author: String(authorInput.value || '').trim() }
        var secret = String(secretInput.value || '').trim()
        if (secret) data.secret = secret
        return data
      }
      function save (close?: any): void {
        api('wechat-config/save', payload()).then(function (next: any) {
          status = next || status
          if (status && status.configured) {
            state.textContent = t('wrd.wechatStatusConfigured')
            state.className = 'wrd-send-status ok'
          } else {
            state.textContent = t('wrd.wechatStatusUnconfigured')
            state.className = 'wrd-send-status muted'
          }
          toast(t('wrd.wechatConfigSaved'), 'ok')
          if (close) close()
        }).catch(function (error: any) {
          var message = errorText(error)
          state.textContent = message
          state.className = 'wrd-send-status error'
          toast(message, 'error')
        })
      }
      var testButton = h('button', {
        class: 'btn small wrd-wechat-test-btn',
        type: 'button',
        onclick: function () {
          state.textContent = t('wrd.wechatTesting')
          state.className = 'wrd-send-status muted'
          api('wechat-config/save', payload()).then(function () {
            return api('wechat-config/test', {})
          }).then(function (result: any) {
            status = result && result.status ? result.status : status
            state.textContent = t('wrd.wechatTestOk')
            state.className = 'wrd-send-status ok'
          }).catch(function (error: any) {
            var message = errorText(error)
            state.textContent = message
            state.className = 'wrd-send-status error'
            toast(message, 'error')
          })
        },
      }, t('wrd.wechatTest'))
      var steps = h('ol', { class: 'wrd-channel-config-steps' },
        [t('wrd.wechatStep1'), t('wrd.wechatStep2'), t('wrd.wechatStep3'), t('wrd.wechatStep4')]
          .map(function (line: string) { return h('li', null, line) }))
      showModal(t('wrd.wechatConfigTitle'), h('div', { class: 'wrd-modal wrd-send-modal wrd-channel-config' },
        h('p', { class: 'muted' }, t('wrd.wechatLoginHint')),
        h('div', { class: 'wrd-channel-config-login' },
          h('button', {
            class: 'btn small primary wrd-channel-login-btn',
            type: 'button',
            onclick: function () { openLoginUrl(PUBLISH_LOGIN_URLS.weixin || '') },
          }, [iconOr('upload', '↗'), t('wrd.wechatLoginButton')]),
          h('code', null, PUBLISH_LOGIN_URLS.weixin || '')),
        h('h4', null, t('wrd.wechatConfigStepsTitle')),
        steps,
        h('div', { class: 'wrd-wechat-fields' },
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('wrd.wechatAppId')), appIdInput),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('wrd.wechatSecret')), secretInput),
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('wrd.wechatAuthor')), authorInput)),
        state,
        h('div', { class: 'wrd-wechat-config-actions' }, testButton)), [
        { label: t('common.cancel'), onClick: function (close: () => void) { close() } },
        { label: t('wrd.wechatSave'), kind: 'primary', onClick: function (close: () => void) { save(close) } },
      ], true)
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
        return h('div', { class: 'wrd-send-check-row' },
          h('label', { class: 'wrd-send-check' }, box, platformLabel(id)),
          channelConfigButton(id))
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
            var methodText = item.method === 'api' ? t('wrd.sendViaWechatApi')
              : item.method === 'cdp' ? t('wrd.sendViaCdp')
                : t('wrd.sendViaExtension')
            return h('div', { class: 'wrd-send-result ' + (item.status === 'FAILED' ? 'error' : 'ok') },
              h('div', { class: 'wrd-send-result-main' },
                h('strong', null, item.name || platformLabel(item.platform)),
                h('span', null, detail),
                h('span', { class: 'muted' }, methodText)),
              item.note ? h('div', { class: 'wrd-send-note muted' }, String(item.note)) : null)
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
    function downloadDocument (format: string, patch?: boolean): void {
      if (!D.doc) return
      var doc = D.doc
      captureSourceEdit()
      captureActiveEdit()
      var url = '/api/intelligent-work/daily/download?what=word&id=' + encodeURIComponent(String(doc.id)) + '&format=' + encodeURIComponent(format) + (patch ? '&patch=1' : '')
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
        ribbonButton(t('wrd.exportPatch'), t('wrd.exportPatch'), function () { downloadDocument('docx', true) }, { icon: 'download', iconFallback: '' }),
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
      var activeTab = format === 'word' ? (D.ribbonTab || 'home') : 'home'
      var groups = format === 'markdown'
        ? markdownRibbonGroups()
        : format === 'html'
          ? htmlRibbonGroups()
          : activeTab === 'insert'
            ? insertTabGroups()
            : activeTab === 'layout'
              ? layoutTabGroups()
              : activeTab === 'review'
                ? reviewTabGroups()
                : activeTab === 'ai'
                  ? aiTabGroups()
                  : wordRibbonGroups(styleGallery, block, hasBlock)
      return h('div', { class: 'wrd-ribbon-box' },
        format === 'word' ? ribbonTabs() : null,
        h('div', { class: 'wrd-ribbon' }, groups))
    }

    /** Word 视图的功能区：原有富文本工具。 */
    function wordRibbonGroups (styleGallery: any, block: any, hasBlock: boolean): any {
      return h('div', { class: 'wrd-ribbon-groups' },
        ribbonGroup(t('wrd.history'), [
          ribbonButton('', t('wrd.undo'), function () { act('undo') }, { icon: 'undo', iconFallback: '↶' }),
          ribbonButton('', t('wrd.redo'), function () { act('redo') }, { icon: 'redo', iconFallback: '↷' }),
          ribbonButton(t('wrd.painter'), t('wrd.painter'), toggleFormatPainter, { active: Boolean(D.formatPainter), disabled: !hasBlock, icon: 'brush', iconFallback: '' }),
          ribbonButton(t('wrd.find'), t('wrd.find'), function () { D.findOpen = true; render() }, { icon: 'search', iconFallback: '' }),
          ribbonButton(t('wrd.formatDocument'), t('wrd.formatDocument'), openFormatDialog, { icon: 'spark', iconFallback: '' }),
          ribbonButton(t('wrd.aiTone'), t('wrd.aiTone'), openAiToneDialog, { icon: 'spark', iconFallback: '✦' }),
          ribbonButton(t('wrd.tocInsert'), t('wrd.tocInsert'), function () {
            run(api('toc', { id: D.doc.id, action: 'insert' }), function (doc: any) {
              if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
              toast(t('wrd.tocInsert'), 'ok')
              render()
            })
          }),
          ribbonButton(t('wrd.comments'), t('wrd.comments'), openCommentsDialog),
          ribbonButton(t('wrd.revisions'), t('wrd.revisions'), openRevisionsDialog),
          ribbonButton(t('wrd.properties'), t('wrd.properties'), openPropertiesDialog),
          ribbonButton(t('wrd.mailMerge'), t('wrd.mailMerge'), openMailMergeDialog),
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
          ribbonButton(t('wrd.insertFootnote'), t('wrd.insertFootnote'), openFootnoteDialog, { icon: 'text', iconFallback: '' }),
          ribbonButton(t('wrd.insertBookmark'), t('wrd.insertBookmark'), openBookmarkDialog, { icon: 'link', iconFallback: '' }),
          ribbonButton(t('wrd.fieldManager'), t('wrd.fieldManager'), openFieldManager, { icon: 'list', iconFallback: '' }),
        ]),
        ribbonGroup(t('wrd.importTitle'), [
          ribbonButton(t('wrd.importMd'), t('wrd.importMd'), openImportModal, { icon: 'upload', iconFallback: '' }),
        ]))
    }

    /** 插入脚注：正文写脚注引用块，脚注正文交给服务保存。 */
    function openFootnoteDialog (): void {
      if (!D.doc) return
      var textarea = h('textarea', { class: 'wrd-ai-input', rows: 4, placeholder: t('wrd.footnotePlaceholder') })
      showModal(t('wrd.insertFootnote'), h('div', { class: 'wrd-modal' }, textarea), [
        { label: t('common.cancel'), kind: 'ghost' },
        {
          label: t('wrd.insertFootnote'),
          kind: 'primary',
          onClick: function (close: () => void) {
            var value = String(textarea.value || '').trim()
            if (!value) { toast(t('wrd.footnoteRequired'), 'error'); return }
            api('footnote/add', { id: D.doc.id, text: value, index: blockIndex(D.selected) + 1 }).then(function (doc: any) {
              if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
              close()
              render()
            }).catch(reportError)
          },
        },
      ])
    }

    /** 插入书签，或对已有书签插入交叉引用。 */
    function openBookmarkDialog (): void {
      if (!D.doc) return
      var names = (D.doc.blocks || []).filter(function (block: any) { return block.type === 'bookmark' && !block.target }).map(function (block: any) { return block.name })
      var nameInput = h('input', { type: 'text', placeholder: '书签名（字母开头）', value: '' })
      var targetSelect = h('select', null, h('option', { value: '' }, t('wrd.bookmarkDefineOnly')), names.map(function (name: string) { return h('option', { value: name }, name) }))
      showModal(t('wrd.insertBookmark'), h('div', { class: 'wrd-modal' },
        h('label', { class: 'field' }, h('span', null, t('wrd.bookmarkName')), nameInput),
        h('label', { class: 'field' }, h('span', null, t('wrd.crossReference')), targetSelect)), [
        { label: t('common.cancel'), kind: 'ghost' },
        {
          label: t('wrd.insertBookmark'),
          kind: 'primary',
          onClick: function (close: () => void) {
            var name = String(nameInput.value || '').trim()
            var target = String(targetSelect.value || '')
            api('bookmark/add', { id: D.doc.id, name: name, target: target || undefined, index: blockIndex(D.selected) + 1 }).then(function (doc: any) {
              if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
              close()
              render()
            }).catch(reportError)
          },
        },
      ])
    }

    /** 域名管理器：列出脚注与书签，可定位、改脚注正文、重命名书签或删除。 */
    function openFieldManager (): void {
      if (!D.doc) return
      var docId = D.doc.id
      var root: any = h('div', { class: 'stack' })
      var reload = function (): void {
        api('fields', { id: docId }).then(function (fields: any) {
          root.replaceChildren()
          var footnotes = (fields && fields.footnotes) || []
          var bookmarks = (fields && fields.bookmarks) || []
          root.appendChild(h('h4', null, t('wrd.footnoteList', { count: footnotes.length })))
          if (!footnotes.length) root.appendChild(h('div', { class: 'muted' }, t('wrd.noFootnotes')))
          footnotes.forEach(function (item: any) {
            var input = h('input', {
              type: 'text', value: item.text,
              onchange: function (event: any) {
                api('footnote/update', { id: docId, footnoteId: item.footnoteId, text: event.target.value }).then(function (doc: any) {
                  if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
                  toast(t('msg.saved'), 'ok')
                  reload()
                }).catch(reportError)
              },
            })
            root.appendChild(h('div', { class: 'row' },
              h('button', { class: 'btn small ghost', title: t('wrd.locate'), onclick: function () { D.selected = item.blockId; render() } }, '[' + item.number + ']'),
              input,
              h('button', {
                class: 'btn small danger',
                onclick: function () {
                  api('footnote/remove', { id: docId, footnoteId: item.footnoteId }).then(function (doc: any) {
                    if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
                    reload()
                  }).catch(reportError)
                },
              }, t('common.delete'))))
          })
          root.appendChild(h('h4', null, t('wrd.bookmarkList', { count: bookmarks.length })))
          if (!bookmarks.length) root.appendChild(h('div', { class: 'muted' }, t('wrd.noBookmarks')))
          bookmarks.forEach(function (item: any) {
            root.appendChild(h('div', { class: 'row' },
              h('button', { class: 'btn small ghost', title: t('wrd.locate'), onclick: function () { D.selected = item.blockId; render() } }, item.target ? '↗' : '#'),
              h('span', null, item.name + (item.target ? ' → ' + item.target : '')),
              !item.target
                ? h('button', {
                  class: 'btn small',
                  onclick: function () {
                    var next = window.prompt(t('wrd.bookmarkName'), item.name)
                    if (!next || next === item.name) return
                    api('bookmark/rename', { id: docId, name: item.name, next: next }).then(function (doc: any) {
                      if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
                      reload()
                    }).catch(reportError)
                  },
                }, t('wrd.rename'))
                : null,
              h('button', {
                class: 'btn small danger',
                onclick: function () {
                  api('block/remove', { id: docId, blockId: item.blockId }).then(function (doc: any) {
                    if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
                    reload()
                  }).catch(reportError)
                },
              }, t('common.delete'))))
          })
        }).catch(reportError)
      }
      reload()
      showModal(t('wrd.fieldManager'), h('div', { class: 'wrd-modal' }, h('p', { class: 'muted' }, t('wrd.fieldManagerHint')), root), [
        { label: t('common.close'), kind: 'ghost' },
      ])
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
          ribbonButton(t('wrd.tocInsert'), t('wrd.tocInsert'), function () {
            run(api('toc', { id: D.doc.id, action: 'insert' }), function (doc: any) {
              if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
              toast(t('wrd.tocInsert'), 'ok')
              render()
            })
          }),
          ribbonButton(t('wrd.comments'), t('wrd.comments'), openCommentsDialog),
          ribbonButton(t('wrd.revisions'), t('wrd.revisions'), openRevisionsDialog),
          ribbonButton(t('wrd.properties'), t('wrd.properties'), openPropertiesDialog),
          ribbonButton(t('wrd.mailMerge'), t('wrd.mailMerge'), openMailMergeDialog),
        ]),
        ribbonGroup(t('wrd.history'), [
          ribbonButton('', t('wrd.undo'), function () { act('undo') }, { icon: 'undo', iconFallback: '↶' }),
          ribbonButton('', t('wrd.redo'), function () { act('redo') }, { icon: 'redo', iconFallback: '↷' }),
        ]))
    }

    /**
     * 点击功能区「AI」：把当前文档交给宿主的三栏 AI Agent 并预填提示词。
     * 独立打开面板（没有宿主）时返回 false，调用方退回页内 AI 助手侧栏。
     */
    function askHostAi (): boolean {
      if (!D.doc) { toast(t('wrd.needDoc'), 'error'); return true }
      var prompt = t('wrd.aiAgentPrompt', { title: D.doc.title || '', id: D.doc.id })
      if (kit.askAiAgent && kit.askAiAgent({ kind: 'daily-word', title: t('daily.wordTitle'), prompt: prompt, what: 'word', id: D.doc.id })) return true
      return false
    }

    /**
     * 把当前选中内容与修改要求交给宿主 AI 做编辑。
     * @param instruction - 用户的修改要求。
     * @param selection - 当前选中的文本（可为空）。
     * @returns 是否成功交给宿主（没有宿主时返回 false，调用方退回页内 AI 助手）。
     */
    function askHostAiEdit (instruction: string, selection: string): boolean {
      if (!D.doc) return false
      if (!kit.askAiAgentEdit) return false
      return kit.askAiAgentEdit({ kind: 'daily-word', title: t('daily.wordTitle'), what: 'word', id: D.doc.id, instruction: instruction, selection: selection })
    }

    /** 当前选中的文本：优先浏览器选区，没有选区时退回选中块的正文。 */
    function currentSelectionText (): string {
      try {
        var selected = window.getSelection() ? window.getSelection()!.toString() : ''
        if (selected) return selected
        return blockText(selectedBlock())
      } catch (error) {
        return ''
      }
    }

    /** 打开「AI 编辑」弹窗：收集修改要求后交给宿主 AI；没有宿主时退回页内 AI 助手。 */
    function openAiEditDialog (): void {
      if (!D.doc) { toast(t('wrd.needDoc'), 'error'); return }
      var selection = currentSelectionText()
      var children: any[] = []
      if (selection) {
        children.push(h('p', { class: 'muted' }, t('wrd.aiEditHint')))
        children.push(h('pre', { class: 'art-ocr-text' }, selection))
      }
      var closeDialog: () => void = function () {}
      var submit = function (): void {
        var node = document.getElementById('wrd-ai-edit-input') as any
        var value = String(node && node.value !== undefined ? node.value : '').trim()
        if (!value) { toast(t('wrd.aiEditNeedInstruction'), 'error'); return }
        closeDialog()
        if (!askHostAiEdit(value, selection)) { toast(t('wrd.aiEditLocalFallback')); toggleLocalAi() }
      }
      children.push(h('label', { class: 'field-label', 'for': 'wrd-ai-edit-input' }, t('wrd.aiEditInstruction')))
      children.push(h('input', {
        type: 'text',
        class: 'grow-input',
        id: 'wrd-ai-edit-input',
        value: '',
        placeholder: t('wrd.aiEditPlaceholder'),
        onkeydown: function (event: any) {
          if (!event || event.key !== 'Enter') return
          event.preventDefault()
          if (event.isComposing) return
          submit()
        },
      }))
      var modal = showModal(t('wrd.aiEdit'), h('div', { class: 'art-modal-form' }, children), [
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
        var node = document.getElementById('wrd-ai-edit-input')
        if (node && typeof node.focus === 'function') node.focus()
      }, 0)
    }

    /** 切换页内 AI 助手侧栏（写作工具箱、小说、属性也在这个侧栏里）。 */
    function toggleLocalAi (): void {
      D.aiOpen = !D.aiOpen
      D.sideTab = 'ai'
      render()
      if (D.aiOpen) loadRevisions()
    }

    /** 「AI」页签：宿主 AI Agent 入口、页内助手开关与一键审阅。 */
    function aiTabGroups (): any {
      return h('div', { class: 'wrd-ribbon-groups' },
        ribbonGroup(t('wrd.ai'), [
          ribbonButton(t('wrd.aiButton'), t('wrd.aiAgentHint'), function () {
            if (!askHostAi()) toggleLocalAi()
          }, { icon: 'spark', iconFallback: '' }),
          ribbonButton(t('wrd.aiEdit'), t('wrd.aiEditHint'), openAiEditDialog, { disabled: !D.doc, icon: 'spark', iconFallback: '✦' }),
          ribbonButton(t('wrd.ai'), t('wrd.ai'), toggleLocalAi, { active: D.aiOpen, icon: 'spark', iconFallback: '' }),
          ribbonButton(t('wrd.checkDoc'), t('wrd.checkDoc'), function () { runDocCheck() }, { icon: 'search', iconFallback: '' }),
          ribbonButton(t('wrd.formatDocument'), t('wrd.formatDocument'), openFormatDialog, { icon: 'spark', iconFallback: '' }),
          ribbonButton(t('wrd.aiTone'), t('wrd.aiTone'), openAiToneDialog, { icon: 'spark', iconFallback: '✦' }),
          ribbonButton(t('wrd.aiCheck'), t('wrd.aiCheck'), function () { quickAi('检查全文：列出前后不一致、重复和缺失的地方，并给出修改建议。') }),
          ribbonButton(t('wrd.aiPolish'), t('wrd.aiPolish'), function () { quickAi('通读全文，统一语气与术语，润色表达，保持原意。') }),
        ]))
    }

    /** 调用后端检查文档并把问题展示在侧栏，点击问题可定位到块。 */
    function runDocCheck (): void {
      if (!D.doc) return
      captureActiveEdit()
      run(flushDirty().then(function () {
        return api('check', { id: D.doc.id })
      }), function (result) {
        if (!result) return
        D.checkIssues = Array.isArray(result.issues) ? result.issues : []
        D.checkCounts = result.counts || null
        D.checkDone = true
        D.aiOpen = true
        D.sideTab = 'ai'
        var counts = D.checkCounts || { error: 0, warning: 0, info: 0 }
        toast(D.checkIssues.length ? t('office.issueCount', { errors: counts.error || 0, warnings: counts.warning || 0, infos: counts.info || 0 }) : t('office.noIssues'), D.checkIssues.length ? 'error' : 'ok')
        render()
      })
    }

    function issueBox (): any {
      var issues = Array.isArray(D.checkIssues) ? D.checkIssues : []
      if (!D.checkDone) return null
      var counts = D.checkCounts || { error: 0, warning: 0, info: 0 }
      return h('div', { class: 'office-check-box' },
        h('div', { class: 'office-check-head' },
          h('strong', null, t('office.issues')),
          h('button', { class: 'btn small ghost', disabled: D.busy, onclick: function () { runDocCheck() } }, t('office.recheck'))),
        h('div', { class: 'office-check-counts' }, t('office.issueCount', { errors: counts.error || 0, warnings: counts.warning || 0, infos: counts.info || 0 })),
        issues.length
          ? h('div', { class: 'office-check-list' }, issues.slice(0, 12).map(function (issue: any) {
            return h('button', {
              class: 'office-check-row office-level-' + String(issue.level || 'info'),
              disabled: D.busy || !issue.blockId,
              title: issue.message || '',
              onclick: function () {
                if (!issue.blockId) return
                selectBlock(String(issue.blockId))
                var node = document.getElementById('wrd-block-' + issue.blockId)
                if (node && node.scrollIntoView) node.scrollIntoView({ block: 'center', behavior: 'smooth' })
              },
            }, h('span', { class: 'office-check-code' }, String(issue.path || '')), h('span', null, String(issue.message || '')))
          }))
          : h('div', { class: 'muted' }, t('office.noIssues')))
    }

    function aiPanel (): any {
      if (!D.aiOpen) return null
      var summary = Array.isArray(D.aiPreview) ? D.aiPreview : []
      var failures = Array.isArray(D.aiFailures) ? D.aiFailures : []
      var chips = [
        { key: 'wrd.chipCheck', prompt: '检查全文：列出前后不一致、重复和缺失的地方，并给出修改建议。' },
        { key: 'wrd.chipPolish', prompt: '通读全文，统一语气与术语，润色表达，保持原意。' },
        { key: 'wrd.chipStructure', prompt: '优化全文结构：调整标题层级与段落顺序，让逻辑更清晰。' },
      ]
      return h('aside', { class: 'wrd-ai' },
        h('div', { class: 'wrd-ai-head' }, t('wrd.ai')),
        h('div', { class: 'office-quick-prompts', role: 'group', 'aria-label': t('office.quickPrompts') }, chips.map(function (chip: any) {
          return h('button', { class: 'office-chip', type: 'button', disabled: D.busy, onclick: function () { D.aiInstruction = chip.prompt; render() } }, t(chip.key))
        })),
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
          h('button', { class: 'btn small primary', disabled: D.busy, onclick: function () { applyInstruction(false) } }, t('wrd.aiApply')),
          h('button', { class: 'btn small', disabled: D.busy, onclick: addAiQueue }, t('office.queueAdd'))),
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
        issueBox(),
        aiQueueBox(),
        revisionsBox())
    }

    /* ------------------------------------------------------ 写作工具箱 */

    /** 当前输入：优先用文本框内容，空则取整篇文档正文。 */
    function writerSource (): string {
      var typed = String(D.writerText || '')
      if (typed.trim()) return typed
      var blocks = (D.doc && Array.isArray(D.doc.blocks)) ? D.doc.blocks : []
      return blocks.map(function (block: any) {
        if (block.type === 'paragraph') return (block.runs || []).map(function (r: any) { return r.text }).join('')
        if (block.type === 'table') return (block.rows || []).map(function (r: any) { return r.join(' | ') }).join('\n')
        return ''
      }).filter(Boolean).join('\n\n')
    }

    /**
     * 写作工具箱：一个动作下拉 + 输入区 + 运行按钮 + 结果区。
     * 所有动作都走本机 daily/word 接口，不引入外部服务。
     */
    function writerPanel (): any {
      var action = D.writerAction || 'summarize'
      var input = D.writerInput || {}
      var result = D.writerResult
      var setInput = function (key: string, value: any): void { D.writerInput = Object.assign({}, D.writerInput, { [key]: value }) }
      var runWriter = function (): void {
        if (D.writerBusy) return
        var source = writerSource()
        var body: any = { id: D.doc ? D.doc.id : 0 }
        var target = ''
        if (action === 'summarize') {
          body.text = source
          if (input.format) body.format = input.format
          if (input.focus) body.focus = input.focus
          target = 'summarize'
        } else if (action === 'cleanup') {
          body.text = source
          target = 'text-cleanup'
        } else if (action === 'key-points') {
          body.text = source
          if (input.limit) body.limit = Number(input.limit)
          target = 'key-points'
        } else if (action === 'gongwen') {
          if (!D.doc) { toast(t('wrd.needDoc'), 'error'); return }
          D.writerBusy = true
          render()
          kit.api('daily/office/gongwen/apply', { id: D.doc.id })
            .then(function (data: any) {
              if (data && data.doc) adoptDoc(data.doc)
              D.writerResult = { kind: 'gongwen', data: (data && data.layout) || {} }
            })
            .catch(function (error: any) { D.writerResult = { kind: 'error', data: errorText(error) } })
            .then(function () { D.writerBusy = false; render() })
          return
        } else if (action === 'sensitive') {
          body.text = source
          target = 'sensitive-preview'
        } else if (action === 'article-review') {
          body.title = input.title || (D.doc ? D.doc.title : '')
          body.body = source
          target = 'article/review'
        } else if (action === 'article-prompt') {
          body.topic = input.topic || (D.doc ? D.doc.title : '')
          body.angle = input.angle || ''
          target = 'article/prompt'
        } else if (action === 'legal') {
          body.details = input.details || {}
          body.description = source.slice(0, 4000)
          target = 'legal/draft'
        } else if (action === 'academic') {
          var values = String(input.values || '1,2,3').split(/[,，\s]+/).map(Number).filter(function (value: number) { return Number.isFinite(value) })
          var categories = String(input.categories || '').split(/[,，]/).map(function (item: string) { return item.trim() }).filter(Boolean)
          body.figure = {
            type: input.chart || 'bar',
            categories: categories.length ? categories : values.map(function (_: number, index: number) { return String(index + 1) }),
            series: [{ name: input.seriesName || '数据', values: values }],
            ...(input.journal ? { journal: input.journal } : {}),
            ...(input.cjk === true ? { cjk: true } : {}),
          }
          target = 'academic/figure'
        } else if (action === 'article-generate') {
          var topic = String(input.topic || (D.doc ? D.doc.title : '')).trim()
          if (!topic) { toast(t('wrd.needTopic'), 'error'); return }
          D.writerBusy = true
          render()
          kit.api('daily/article/generate', { topic: topic, angle: input.angle || '' })
            .then(function (data: any) {
              if (data && data.doc) adoptDoc(data.doc)
              D.writerResult = { kind: 'article-generate', data: data || {} }
            })
            .catch(function (error: any) { D.writerResult = { kind: 'error', data: errorText(error) } })
            .then(function () { D.writerBusy = false; render() })
          return
        } else if (action === 'search' || action === 'ask') {
          var query = input.query || source
          if (!query.trim()) { toast(t('wrd.needText'), 'error'); return }
          D.writerBusy = true
          render()
          kit.apiGet(action === 'search' ? 'daily/office/search' : 'daily/office/ask', action === 'search' ? { q: query, limit: 20 } : { q: query, limit: 12 })
            .then(function (data: any) { D.writerResult = { kind: action, data: data } })
            .catch(function (error: any) { D.writerResult = { kind: 'error', data: errorText(error) } })
            .then(function () { D.writerBusy = false; render() })
          return
        }
        D.writerBusy = true
        render()
        kit.api('daily/word/' + target, body)
          .then(function (data: any) { D.writerResult = { kind: action, data: data } })
          .catch(function (error: any) { D.writerResult = { kind: 'error', data: errorText(error) } })
          .then(function () { D.writerBusy = false; render() })
      }
      var actions = [
        ['summarize', t('wrd.writerSummarize')],
        ['cleanup', t('wrd.writerCleanup')],
        ['key-points', t('wrd.writerKeyPoints')],
        ['gongwen', t('wrd.writerGongwen')],
        ['sensitive', t('wrd.writerSensitive')],
        ['article-review', t('wrd.writerArticleReview')],
        ['article-prompt', t('wrd.writerArticlePrompt')],
        ['article-generate', t('wrd.writerArticleGenerate')],
        ['legal', t('wrd.writerLegal')],
        ['academic', t('wrd.writerAcademic')],
        ['search', t('wrd.writerSearch')],
        ['ask', t('wrd.writerAsk')],
      ]
      var field = function (key: string, label: string, control?: any): any {
        return h('label', { class: 'wrd-ai-scope' }, label, control === undefined ? null : control)
      }
      var options: any[] = []
      if (action === 'summarize') {
        options.push(field(t('wrd.writerFormat'), h('select', { onchange: function (event: any) { setInput('format', event.target.value) } },
          ['', 'bullets', 'tldr', 'takeaways', 'action-items', 'executive', 'meeting', 'email', 'thread', 'chapter', 'eli5', 'progressive'].map(function (value) {
            return h('option', { value: value, selected: input.format === value }, value || t('wrd.writerAuto'))
          }))))
        options.push(field(t('wrd.writerFocus'), h('input', { type: 'text', value: input.focus || '', placeholder: '风险、数字…', oninput: function (event: any) { setInput('focus', event.target.value) } })))
      } else if (action === 'key-points') {
        options.push(field(t('wrd.writerLimit'), h('input', { type: 'number', min: '1', max: '30', value: String(input.limit || 10), oninput: function (event: any) { setInput('limit', event.target.value) } })))
      } else if (action === 'article-review' || action === 'article-prompt' || action === 'article-generate') {
        options.push(field(t('wrd.writerTitle'), h('input', { type: 'text', value: input.title || '', oninput: function (event: any) { setInput('title', event.target.value) } })))
        if (action === 'article-prompt' || action === 'article-generate') {
          options.push(field(t('wrd.writerTopic'), h('input', { type: 'text', value: input.topic || '', oninput: function (event: any) { setInput('topic', event.target.value) } })))
          options.push(field(t('wrd.writerAngle'), h('input', { type: 'text', value: input.angle || '', oninput: function (event: any) { setInput('angle', event.target.value) } })))
        }
      } else if (action === 'academic') {
        options.push(field(t('wrd.writerChart'), h('select', { onchange: function (event: any) { setInput('chart', event.target.value) } },
          ['bar', 'line', 'scatter', 'box', 'heatmap', 'km', 'roc', 'forest'].map(function (value) {
            return h('option', { value: value, selected: input.chart === value }, value)
          }))))
        options.push(field(t('wrd.writerValues'), h('input', { type: 'text', value: input.values || '1,2,3', placeholder: '1,2,3', oninput: function (event: any) { setInput('values', event.target.value) } })))
        options.push(field(t('wrd.writerCategories'), h('input', { type: 'text', value: input.categories || '', placeholder: 'A,B,C', oninput: function (event: any) { setInput('categories', event.target.value) } })))
        options.push(field(t('wrd.writerJournal'), h('select', { onchange: function (event: any) { setInput('journal', event.target.value) } },
          ['generic', 'nature', 'science', 'lancet', 'cell', 'nejm', 'jama', 'ieee', 'cma'].map(function (value) {
            return h('option', { value: value, selected: input.journal === value }, value)
          }))))
      } else if (action === 'search' || action === 'ask') {
        options.push(field(t('wrd.writerQuery'), h('input', { type: 'text', value: input.query || '', placeholder: t('wrd.writerQueryHint'), oninput: function (event: any) { setInput('query', event.target.value) } })))
      }
      var resultBox = function (): any {
        if (!result) return null
        if (result.kind === 'error') return h('div', { class: 'notice error' }, String(result.data))
        var data = result.data || {}
        if (result.kind === 'summarize') {
          return h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.writerResult')),
            h('div', null, String(data.summary || '')),
            data.plan ? h('div', { class: 'muted' }, String(data.plan.format) + ' · ' + String(data.plan.targetWords) + ' ' + t('wrd.writerWords')) : null)
        }
        if (result.kind === 'cleanup') {
          return h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.writerResult')),
            h('div', null, String(data.text || '')),
            h('div', { class: 'muted' }, (data.changes || []).map(function (item: any) { return item.kind + ' × ' + item.count }).join('、')))
        }
        if (result.kind === 'key-points') {
          return h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.writerResult')),
            (Array.isArray(data) ? data : []).map(function (item: any) { return h('div', null, '· ' + String(item.text) + '（' + String(item.score) + '）') }))
        }
        if (result.kind === 'sensitive') {
          return h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.writerResult')),
            h('div', null, t('wrd.writerSensitiveCount', { count: data.total || 0 })),
            h('div', { class: 'muted' }, Object.keys(data.byRule || {}).map(function (key) { return key + ' × ' + data.byRule[key] }).join('、')),
            h('pre', { class: 'wrd-writer-pre' }, String(data.masked || '')))
        }
        if (result.kind === 'gongwen') {
          return h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.writerResult') + ' · ' + String(data.standard || '') + (data.docType ? ' · ' + data.docType : '')),
            (data.paragraphs || []).slice(0, 30).map(function (item: any) {
              return h('div', null, '[' + item.role + '] ' + item.size + ' / ' + item.font + ' · ' + String(item.text || '').slice(0, 30))
            }))
        }
        if (result.kind === 'article-review') {
          return h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.writerScore', { score: data.score || 0, words: data.words || 0 })),
            (data.issues || []).slice(0, 20).map(function (issue: any) {
              return h('div', null, '[' + issue.severity + '] ' + issue.kind + '：' + issue.detail)
            }))
        }
        if (result.kind === 'article-prompt') {
          return h('div', { class: 'wrd-ai-summary' }, h('strong', null, t('wrd.writerResult')), h('pre', { class: 'wrd-writer-pre' }, String(data.prompt || '')))
        }
        if (result.kind === 'article-generate') {
          return h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.writerArticleGenerated', { words: data.words || 0 })),
            h('div', { class: 'muted' }, data.doc ? String(data.doc.title || '') : ''))
        }
        if (result.kind === 'legal') {
          return h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.writerResult') + ' · ' + String(data.cause || '')),
            h('div', { class: 'muted' }, (data.issues || []).map(function (issue: any) { return '[' + issue.severity + '] ' + issue.kind + '：' + issue.detail }).join('；')),
            h('pre', { class: 'wrd-writer-pre' }, String(data.text || '')))
        }
        if (result.kind === 'academic') {
          return h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.writerResult') + ' · ' + String((data.spec || {}).journal || '') + ' ' + String((data.spec || {}).widthMm || '') + 'mm'),
            h('div', { class: 'wrd-figure-preview', dangerouslySetInnerHTML: { __html: String(data.svg || '') } }),
            (data.warnings || []).map(function (warning: string) { return h('div', { class: 'muted' }, warning) }))
        }
        if (result.kind === 'search') {
          return h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.writerResult') + ' · ' + String(data.total || 0)),
            (data.items || []).map(function (item: any) {
              return h('div', null, '[' + item.kind + ' #' + item.id + '] ' + String(item.title || '') + ' · ' + String(item.location || '') + '：' + String(item.snippet || ''))
            }))
        }
        if (result.kind === 'ask') {
          return h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.writerResult')),
            h('div', null, String(data.answer || '')),
            (data.citations || []).map(function (item: any) {
              return h('div', { class: 'muted' }, '[' + item.ref + '] ' + item.kind + ' #' + item.id + ' ' + String(item.title || '') + ' · ' + String(item.location || ''))
            }))
        }
        return h('pre', { class: 'wrd-writer-pre' }, JSON.stringify(data, null, 2).slice(0, 4000))
      }
      /** 可回写的纯文本结果：摘要、清洗、公文、文章提示词、法律文书。 */
      var writableText = function (): string {
        if (!result || result.kind === 'error') return ''
        var data = result.data || {}
        if (result.kind === 'summarize') return String(data.summary || '')
        if (result.kind === 'cleanup') return String(data.text || '')
        if (result.kind === 'gongwen') return (data.paragraphs || []).map(function (item: any) { return String(item.text || '') }).join('\n')
        if (result.kind === 'article-prompt') return String(data.prompt || '')
        if (result.kind === 'legal') return String(data.text || '')
        return ''
      }
      /** 把结果写到文档：追加到末尾，或替换全文。 */
      var writeBack = function (mode: 'append' | 'replace'): void {
        if (!D.doc) { toast(t('wrd.needDoc'), 'error'); return }
        var content = writableText()
        if (!content.trim()) return
        var paragraphs = content.split(/\n+/).map(function (line: string) {
          return { type: 'paragraph', style: 'normal', runs: [{ text: line }] }
        })
        var blocks = mode === 'replace' ? paragraphs : (D.doc.blocks || []).concat(paragraphs)
        api('blocks/replace', { id: D.doc.id, blocks: blocks }).then(function (doc: any) {
          if (doc && Array.isArray(doc.blocks)) adoptDoc(doc)
          toast(t('msg.saved'), 'ok')
          render()
        }).catch(reportError)
      }
      return h('aside', { class: 'wrd-ai' },
        h('div', { class: 'wrd-ai-head' }, t('wrd.writer')),
        h('p', { class: 'muted' }, t('wrd.writerHint')),
        h('label', { class: 'wrd-ai-scope' }, t('wrd.writerAction'),
          h('select', { onchange: function (event: any) { D.writerAction = event.target.value; D.writerResult = null; render() } },
            actions.map(function (pair: any) { return h('option', { value: pair[0], selected: action === pair[0] }, pair[1]) }))),
        h('textarea', {
          class: 'wrd-ai-input', rows: 6, placeholder: t('wrd.writerPlaceholder'), value: D.writerText,
          oninput: function (event: any) { D.writerText = event.target.value },
        }),
        options,
        h('div', { class: 'wrd-ai-actions' },
          h('button', { class: 'btn small primary', disabled: D.writerBusy, onclick: runWriter }, D.writerBusy ? t('common.loading') : t('wrd.writerRun')),
          h('button', { class: 'btn small ghost', disabled: D.writerBusy, onclick: function () { D.writerText = writerSource(); render() } }, t('wrd.writerUseDoc')),
          writableText()
            ? h('button', { class: 'btn small', disabled: D.writerBusy, onclick: function () { writeBack('append') } }, t('wrd.writerAppend'))
            : null,
          writableText()
            ? h('button', { class: 'btn small ghost', disabled: D.writerBusy, onclick: async function () {
              if (!(await confirmDialog(t('wrd.writerReplaceConfirm'), { confirmLabel: t('common.actionReplace') }))) return
              writeBack('replace')
            } }, t('wrd.writerReplace'))
            : null,
          result ? h('button', { class: 'btn small ghost', onclick: function () { D.writerResult = null; render() } }, t('common.clear')) : null),
        resultBox())
    }

    /* ------------------------------------------------------ 小说创作 */

    /** 小说面板：定位 → 规划 → 写章提示词 → 体检 → 导入文档，全部走本机规则与宿主模型。 */
    function novelPanel (): any {
      var gene = D.novelGene || {}
      var plan = D.novelPlan
      var check = D.novelCheck
      var setGene = function (key: string, value: any): void { D.novelGene = Object.assign({}, D.novelGene, { [key]: value }); render() }
      var runNovel = function (body: any, done?: (result: any) => void): void {
        var docId = D.doc ? D.doc.id : 0
        run(kit.api('daily/word/novel', Object.assign({ wordId: docId }, body)), function (result) {
          if (done) done(result)
          render()
        })
      }
      var emotionOptions = ['打脸爽文', '极致虐恋', '爆笑反套路', '悬疑惊悚', '治愈甜宠', '脑洞大开']
      var genreOptions = ['悬疑推理', '现代言情', '古代言情', '奇幻玄幻', '科幻未来', '武侠仙侠', '历史架空', '都市现实']
      var leadOptions = ['女主独角戏', '男主独角戏', '双主角', '群像']
      var field = function (label: string, control: any): any {
        return h('label', { class: 'wrd-ai-scope' }, label, control)
      }
      return h('aside', { class: 'wrd-ai' },
        h('div', { class: 'wrd-ai-head' }, t('wrd.novel')),
        h('p', { class: 'muted' }, t('wrd.novelHint')),
        field(t('wrd.novelEmotion'), h('select', { onchange: function (event: any) { setGene('emotion', event.target.value) } },
          h('option', { value: '' }, t('common.none')),
          emotionOptions.map(function (value) { return h('option', { value: value, selected: gene.emotion === value }, value) }))),
        field(t('wrd.novelGenre'), h('select', { onchange: function (event: any) { setGene('genre', event.target.value) } },
          h('option', { value: '' }, t('common.none')),
          genreOptions.map(function (value) { return h('option', { value: value, selected: gene.genre === value }, value) }))),
        field(t('wrd.novelLead'), h('select', { onchange: function (event: any) { setGene('lead', event.target.value) } },
          leadOptions.map(function (value) { return h('option', { value: value, selected: gene.lead === value }, value) }))),
        field(t('wrd.novelTwist'), h('input', { type: 'text', value: gene.twist || '', placeholder: '扮猪吃虎 / 马甲掉落', oninput: function (event: any) { D.novelGene.twist = event.target.value } })),
        field(t('wrd.novelConflict'), h('input', { type: 'text', value: gene.conflict || '', placeholder: '查明真相 / 复仇雪恨', oninput: function (event: any) { D.novelGene.conflict = event.target.value } })),
        field(t('wrd.novelWords'), h('input', {
          type: 'number', min: '20000', step: '10000', value: String(gene.targetWords || 150000),
          oninput: function (event: any) { D.novelGene.targetWords = Number(event.target.value) || 150000 },
        })),
        h('div', { class: 'wrd-ai-actions' },
          h('button', { class: 'btn small primary', disabled: D.busy, onclick: function () { runNovel({ action: 'plan', gene: D.novelGene }, function (result) { D.novelPlan = result }) } }, t('wrd.novelPlan'))),
        plan
          ? h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.novelPlanned', { chapters: plan.chapters })),
            h('div', null, plan.chapterWords.min + '-' + plan.chapterWords.max + ' ' + t('wrd.novelPerChapter')),
            plan.openingIdeas.map(function (line: string) { return h('div', null, line) }))
          : null,
        h('hr', { class: 'wrd-divider' }),
        field(t('wrd.novelChapterNo'), h('input', { type: 'number', min: '1', value: String(D.novelChapter), oninput: function (event: any) { D.novelChapter = Number(event.target.value) || 1 } })),
        h('textarea', {
          class: 'wrd-ai-input', rows: 3, placeholder: t('wrd.novelOutline'), value: D.novelOutline,
          oninput: function (event: any) { D.novelOutline = event.target.value },
        }),
        h('textarea', {
          class: 'wrd-ai-input', rows: 2, placeholder: t('wrd.novelPrevious'), value: D.novelPrevious,
          oninput: function (event: any) { D.novelPrevious = event.target.value },
        }),
        h('div', { class: 'wrd-ai-actions' },
          h('button', { class: 'btn small', disabled: D.busy || !plan, onclick: function () {
            runNovel({
              action: 'prompt', gene: D.novelGene, chapter: D.novelChapter,
              outline: D.novelOutline, previousTail: D.novelPrevious,
            }, function (result) { D.novelPrompt = result && result.prompt ? result.prompt : '' })
          } }, t('wrd.novelPrompt')),
          h('button', { class: 'btn small', disabled: D.busy || !D.novelPrompt, onclick: function () {
            D.aiInstruction = D.novelPrompt
            D.aiOpen = true
            D.sideTab = 'ai'
            render()
          } }, t('wrd.novelUsePrompt'))),
        D.novelPrompt
          ? h('textarea', { class: 'wrd-ai-input', rows: 8, readonly: 'readonly', value: D.novelPrompt })
          : null,
        h('hr', { class: 'wrd-divider' }),
        h('textarea', {
          class: 'wrd-ai-input', rows: 4, placeholder: t('wrd.novelPaste'), value: D.novelMarkdown,
          oninput: function (event: any) { D.novelMarkdown = event.target.value },
        }),
        h('div', { class: 'wrd-ai-actions' },
          h('button', { class: 'btn small', disabled: D.busy || !String(D.novelMarkdown || '').trim(), onclick: function () {
            runNovel({ action: 'check', markdown: D.novelMarkdown }, function (result) { D.novelCheck = result })
          } }, t('wrd.novelCheck')),
          h('button', { class: 'btn small primary', disabled: D.busy || !D.doc || !String(D.novelMarkdown || '').trim(), onclick: async function () {
            if (!(await confirmDialog(t('wrd.novelImportConfirm'), { confirmLabel: t('common.actionImport') }))) return
            runNovel({ action: 'import', markdown: D.novelMarkdown, title: D.doc ? D.doc.title : '' }, function (result) {
              if (result && result.doc) adoptDoc(result.doc)
              if (result && result.check) D.novelCheck = result.check
              toast(t('wrd.saved'), 'ok')
            })
          } }, t('wrd.novelImport'))),
        check
          ? h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.novelScore', { score: check.score, words: check.words })),
            check.gates.map(function (gate: any) {
              return h('div', { class: gate.ok ? 'novel-gate ok' : 'novel-gate' }, (gate.ok ? '✓ ' : '× ') + gate.label + ' · ' + gate.detail)
            }),
            check.aiMarkers.length
              ? h('div', null, h('strong', null, t('wrd.novelAiMarkers')), check.aiMarkers.slice(0, 12).map(function (marker: any) {
                return h('div', null, marker.kind + '：' + marker.detail)
              }))
              : h('div', null, t('wrd.novelNoAiMarkers')))
          : null,
        h('hr', { class: 'wrd-divider' }),
        h('div', { class: 'wrd-ai-actions' },
          h('button', { class: 'btn small', disabled: D.busy, title: t('wrd.novelBibleHint'), onclick: function () {
            runNovel({ action: 'bible', title: D.doc ? D.doc.title : '' }, function (result) { D.novelBible = result && result.markdown ? result.markdown : '' })
          } }, t('wrd.novelBible')),
          h('button', { class: 'btn small', disabled: D.busy, onclick: function () {
            runNovel({ action: 'volume', volume: 1, from: D.novelVolumeFrom, to: D.novelVolumeTo }, function (result) { D.novelVolume = result && result.markdown ? result.markdown : '' })
          } }, t('wrd.novelVolumePlan')),
          h('button', { class: 'btn small', disabled: D.busy || !String(D.novelMarkdown || '').trim(), title: t('wrd.novelReviewHint'), onclick: function () {
            runNovel({ action: 'review', markdown: D.novelMarkdown, outline: D.novelOutline }, function (result) { D.novelReview = result })
          } }, t('wrd.novelReview'))),
        D.novelBible
          ? h('textarea', { class: 'wrd-ai-input', rows: 6, readonly: 'readonly', value: D.novelBible })
          : null,
        D.novelVolume
          ? h('textarea', { class: 'wrd-ai-input', rows: 6, readonly: 'readonly', value: D.novelVolume })
          : null,
        D.novelReview
          ? h('div', { class: 'wrd-ai-summary' },
            h('strong', null, t('wrd.novelReviewRating', { rating: D.novelReview.rating, warnings: D.novelReview.warnings })),
            (D.novelReview.dimensions || []).map(function (item: any) {
              return h('div', { class: item.ok ? 'novel-gate ok' : 'novel-gate' }, (item.ok ? '✓ ' : '× ') + item.id + '. ' + item.label + ' · ' + item.detail)
            }))
          : null)
    }

    /** 把当前指令加入队列，稍后按需逐条执行。 */
    function addAiQueue (): void {
      var instruction = String(D.aiInstruction || '').trim()
      if (!instruction) { toast(t('wrd.aiNoInstruction'), 'error'); return }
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
      api('revisions', { id: D.doc.id }).then(function (rows) {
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
      run(flushDirty().then(function () {
        return api('generate', { id: D.doc.id, topic: D.doc.title, instruction: themedInstruction(String(D.aiInstruction || '')) })
      }), function (result) {
        if (!result) return
        if (result.doc) adoptDoc(result.doc)
        D.aiFailures = Array.isArray(result.failures) ? result.failures : []
        D.aiPreview = null
        if (Array.isArray(result.issues)) { D.checkIssues = result.issues; D.checkDone = true }
        D.saveState = t('wrd.saved')
        toast(t('wrd.saved'), 'ok')
      })
    }

    /**
     * 当前选区（只认块内文字）：块 id 与起止偏移，供 AI 只改选中的一段。
     * 没有选中文字时返回 null，调用方退回整块范围。
     */
    function currentSelection (): { blockId: string; start: number; end: number } | null {
      var picked = activeSelection()
      if (!picked) return null
      var block = findBlock(picked.startBlockId)
      if (!block || block.type !== 'paragraph') return null
      var start = Math.max(0, Math.min(blockText(block).length, picked.startOffset))
      var end = picked.startBlockId === picked.endBlockId
        ? Math.max(0, Math.min(blockText(block).length, picked.endOffset))
        : blockText(block).length
      if (end <= start) return null
      return { blockId: block.id, start: start, end: end }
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
      run(flushDirty().then(function () {
        return api('apply', {
          id: D.doc.id,
          instruction: instruction,
          blockId: blockId || undefined,
          ...(picked ? { selection: { blockId: picked.blockId, start: picked.start, end: picked.end } } : {}),
          dryRun: dryRun,
        })
      }), function (result) {
        if (!result) return
        D.aiPreview = Array.isArray(result.summary) ? result.summary : (result.summary ? [String(result.summary)] : [])
        D.aiFailures = []
        if (Array.isArray(result.issues)) {
          D.checkIssues = result.issues
          D.checkCounts = result.issues.reduce ? {
            error: result.issues.filter(function (item: any) { return item.level === 'error' }).length,
            warning: result.issues.filter(function (item: any) { return item.level === 'warning' }).length,
            info: result.issues.filter(function (item: any) { return item.level === 'info' }).length,
          } : null
          D.checkDone = true
        }
        if (!dryRun && result.doc) {
          var issuesAfter = D.checkIssues
          var countsAfter = D.checkCounts
          var doneAfter = D.checkDone
          adoptDoc(result.doc)
          D.checkIssues = issuesAfter
          D.checkCounts = countsAfter
          D.checkDone = doneAfter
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
        h('input', {
          type: 'text', placeholder: t('wrd.replacePlaceholder'), value: D.replaceText, 'aria-label': t('wrd.replacePlaceholder'),
          oninput: function (event: any) { D.replaceText = event.target.value },
        }),
        h('button', {
          class: 'btn small', disabled: !matches || D.busy, title: t('wrd.replaceAll'),
          onclick: function () {
            var find = String(D.findQuery || '').trim()
            if (!find) return
            act('find-replace', { find: find, replace: String(D.replaceText || '') }, function () {
              toast(t('wrd.replaceDone'), 'ok')
            })
          },
        }, t('wrd.replaceAll')),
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
      block.style = source.style
      block.runs = runs
      markDocDirty(true)
      render()
    }

    /** 剪贴板：优先 execCommand（保留编辑态），粘贴走异步剪贴板 API。 */
    function clipboardAction(action: 'cut' | 'copy' | 'paste'): void {
      if (action === 'paste') {
        if (!navigator.clipboard || !navigator.clipboard.readText) { toast(t('wrd.pasteBlocked'), 'error'); return }
        navigator.clipboard.readText().then(function (text) {
          if (!text) return
          var picked = activeSelection()
          if (picked && !currentRangeInEditor()) restoreSelectionModel(picked)
          insertPlainTextAtCaret(text)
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
      var target: any = event.target
      var inEditor = Boolean(target && target.closest && target.closest('.wrd-editor'))
      if (inEditor && (key === 'b' || key === 'i' || key === 'u')) {
        event.preventDefault()
        toggleRunFlag(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline')
        return
      }
      if ((!isFormTarget(target) || inEditor) && (key === 'z' || key === 'y')) {
        event.preventDefault()
        act(key === 'z' && !event.shiftKey ? 'undo' : 'redo')
      }
    }

    function statusBar (): any {
      var blocks = D.doc && Array.isArray(D.doc.blocks) ? D.doc.blocks : []
      return h('div', { class: 'wrd-status' },
        h('span', { class: 'wrd-status-item', id: 'wrd-status-blocks' }, t('wrd.blocks') + ': ' + blocks.length),
        h('span', { class: 'wrd-status-item', id: 'wrd-status-words' }, t('wrd.words') + ': ' + countWords()),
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
      return h('div', {
        class: 'page wrd-page wrd-doc',
        onkeydown: onKey,
        onmousedown: function () { rememberSelection() },
      },
      findBar(),
      h('div', { class: 'wrd-titlebar' },
        h('button', { class: 'btn small', onclick: function () { back() } }, [iconOr('arrowLeft', '← '), t('wrd.back')]),
        h('span', { class: 'office-badge office-badge-word', 'aria-hidden': 'true' }, 'W'),
        h('input', {
          class: 'wrd-title-input', type: 'text', value: D.doc.title, placeholder: t('wrd.titlePlaceholder'),
          onblur: renameDoc,
        }),
        h('span', { class: 'wrd-save-state', id: 'wrd-save-state' }, D.saveState || t('wrd.saved')),
        sendGroup()),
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
        { id: 'writer', label: t('wrd.writer') },
        { id: 'novel', label: t('wrd.novel') },
        { id: 'props', label: t('wrd.properties') },
      ]
      var current = D.sideTab === 'props' ? 'props' : D.sideTab === 'novel' ? 'novel' : D.sideTab === 'writer' ? 'writer' : 'ai'
      return h('aside', { class: 'wrd-side' },
        h('div', { class: 'wrd-side-tabs', role: 'tablist' }, tabs.map(function (tab: any) {
          return h('button', {
            class: 'wrd-side-tab' + (tab.id === current ? ' active' : ''),
            role: 'tab', 'aria-selected': tab.id === current ? 'true' : 'false',
            onclick: function () { D.sideTab = tab.id; render(); if (tab.id === 'ai') loadRevisions() },
          }, tab.label)
        })),
        current === 'props' ? propertiesPanel()
          : current === 'novel' ? novelPanel()
            : current === 'writer' ? writerPanel()
              : aiPanel())
    }

    /** 属性页：页面设置与当前块信息，改完立即生效。 */
    function propertiesPanel (): any {
      var page = (D.doc && D.doc.page) || {}
      var block = selectedBlock()
      var savePage = function (patch: any): void {
        if (!D.doc) return
        captureActiveEdit()
        var next = Object.assign({}, page, patch)
        var docId = D.doc.id
        flushDirty().then(function () {
          return api('project/update', { id: docId, page: next })
        }).then(function (doc: any) {
          if (!D.doc || D.doc.id !== docId) return
          adoptDoc(doc)
          render()
        }).catch(reportError)
      }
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
                  var patch: any = {}
                  patch[key] = value
                  savePage(patch)
                },
              }))
          }))),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('wrd.header')),
          h('input', {
            type: 'text', value: String(page.header || ''), maxlength: '2000', placeholder: t('wrd.headerPlaceholder'),
            onchange: function (event: any) { savePage({ header: String(event.target.value || '') }) },
          })),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, t('wrd.footer')),
          h('input', {
            type: 'text', value: String(page.footer || ''), maxlength: '2000', placeholder: t('wrd.footerPlaceholder'),
            onchange: function (event: any) { savePage({ footer: String(event.target.value || '') }) },
          })),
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
                onchange: function (event: any) {
                  var value = Math.max(0, Math.min(360, Number(event.target.value) || 0))
                  captureActiveEdit()
                  var target = findBlock(block.id)
                  if (target && target.type === 'paragraph') target.indent = value
                  markDocDirty(true)
                  render()
                },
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
        adoptDoc(doc)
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

    return { page: page, back: back, openFile: openFile, openById: openProject }
  }

  ;(window as any).AwbotdshInsightWordEditor = { install: install }
})()
