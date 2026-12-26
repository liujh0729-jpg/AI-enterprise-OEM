/**
 * 智慧生态 Office / PDF / 转换 / Superpowers 的 MCP 工具执行与宿主桥接。
 *
 * 工具定义同时供内置 MCP stdio server（awbotdsh-ecosystem，显示在 MCP Hub）与
 * 主进程桥接路由使用：worker 通过带每进程随机令牌的本地 HTTP 路由调用主进程的
 * DailyService，避免多个进程同时读写同一份本地 JSON 数据库。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { readJsonBody } from '@aipdd/dsh-awbotdsh-host-kit'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { DailyService } from './daily/service.ts'
import { parseMergeSource } from './daily/office/merge-source.ts'
import { getCraftRule, getDesignSkill, getDesignSystem, getDesignTemplate, getPromptTemplate, listCraftRules, listDesignSkills, listDesignSystems, listDesignTemplates, listPromptTemplates } from './daily/prototype/library.ts'
import { walkNodes } from './daily/prototype/validate.ts'
import { getArtifact, listArtifacts } from './daily/artifacts.ts'
import { OFFICE_MCP_BRIDGE_PATH, OFFICE_MCP_TOOLS } from './office-mcp-tools.ts'

export { OFFICE_MCP_BRIDGE_PATH, OFFICE_MCP_TOOLS, callOfficeMcpBridge } from './office-mcp-tools.ts'
export type { OfficeMcpTool } from './office-mcp-tools.ts'

function num (value: unknown): number {
  const parsed = Math.floor(Number(value) || 0)
  return parsed > 0 ? parsed : 0
}

function text (value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function record (value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** 执行一个 Office/PDF/Superpowers MCP 工具，全部复用主进程 DailyService。 */
export async function callOfficeMcpTool (daily: DailyService, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name.startsWith('prototype_design_')) return await callPrototypeMcpTool(daily, name, args)
  switch (name) {
    /* Word */
    case 'office_word_list': return daily.word.list()
    case 'office_word_format': {
      const id = num(args.id)
      return await daily.word.format(id, {
        ...(typeof args.preset === 'string' ? { preset: args.preset } : {}),
        ...(typeof args.normalizePunctuation === 'boolean' ? { normalizePunctuation: args.normalizePunctuation } : {}),
        ...(typeof args.blankLineMode === 'string' ? { blankLineMode: args.blankLineMode } : {}),
        ...(typeof args.formatTables === 'boolean' ? { formatTables: args.formatTables } : {}),
        ...(typeof args.smartTableAlign === 'boolean' ? { smartTableAlign: args.smartTableAlign } : {}),
        ...(typeof args.formatAttachments === 'boolean' ? { formatAttachments: args.formatAttachments } : {}),
        ...(typeof args.formatSignature === 'boolean' ? { formatSignature: args.formatSignature } : {}),
        ...(typeof args.normalizeDate === 'boolean' ? { normalizeDate: args.normalizeDate } : {}),
      })
    }
    case 'office_word_less_ai_tone': {
      const id = num(args.id)
      if (args.action === 'rewrite') {
        return await daily.word.rewriteAiTone(id, {
          levels: args.levels,
          dryRun: args.dryRun === true,
          ...(args.maxBlocks === undefined ? {} : { maxBlocks: args.maxBlocks }),
        })
      }
      return daily.word.aiToneDetect(id)
    }
    case 'office_word_toc': {
      const id = num(args.id)
      if (args.action === 'update') return await daily.word.updateToc(id, args.blockId)
      return await daily.word.insertToc(id, {
        ...(args.index === undefined ? {} : { index: args.index }),
        ...(args.title === undefined ? {} : { title: args.title }),
        ...(args.minLevel === undefined ? {} : { minLevel: args.minLevel }),
        ...(args.maxLevel === undefined ? {} : { maxLevel: args.maxLevel }),
      })
    }
    case 'office_word_comment': {
      const id = num(args.id)
      if (args.action === 'update') return await daily.word.updateComment(id, text(args.commentId), { text: args.text, resolved: args.resolved })
      if (args.action === 'remove') return await daily.word.removeComment(id, text(args.commentId))
      return await daily.word.addComment(id, { blockId: args.blockId, text: args.text, author: args.author, quote: args.quote })
    }
    case 'office_word_revisions': {
      const id = num(args.id)
      if (args.action === 'track') return await daily.word.setTrackChanges(id, args.enabled === true)
      if (args.action === 'accept') return await daily.word.acceptRevision(id, text(args.revisionId))
      if (args.action === 'reject') return await daily.word.rejectRevision(id, text(args.revisionId))
      return daily.word.trackedRevisions(id)
    }
    case 'office_word_properties': {
      const { id, ...patch } = args
      return await daily.word.updateProperties(num(id), patch)
    }
    case 'office_word_mail_merge': {
      const id = num(args.id)
      let rows = Array.isArray(args.rows) ? args.rows : []
      if (!rows.length && typeof args.base64 === 'string' && args.base64.trim()) {
        const bytes = new Uint8Array(Buffer.from(args.base64, 'base64'))
        rows = parseMergeSource(text(args.filename) || 'source.xlsx', bytes).rows
      }
      return await daily.word.mailMerge(id, { rows, commit: args.commit === true })
    }
    /* Excel */
    case 'office_excel_list': return daily.excel.list()
    case 'office_excel_apply': {
      return await daily.excel.applyInstruction(num(args.id), {
        instruction: args.instruction,
        sheet: args.sheet,
        dryRun: args.dryRun === true,
        ...(args.baseRevision === undefined ? {} : { baseRevision: args.baseRevision }),
      })
    }
    case 'office_excel_check': return daily.excel.check(num(args.id))
    case 'office_excel_validation': {
      const id = num(args.id)
      if (args.action === 'clear') return await daily.excel.clearDataValidations(id, { sheet: args.sheet, range: args.range })
      return await daily.excel.setDataValidation(id, args)
    }
    case 'office_excel_filter': {
      const id = num(args.id)
      if (args.action === 'clear') return await daily.excel.clearFilter(id, { sheet: args.sheet })
      return await daily.excel.setFilter(id, { sheet: args.sheet, range: args.range, rules: args.rules, hasHeader: args.hasHeader })
    }
    case 'office_excel_chart': {
      const id = num(args.id)
      if (args.action === 'remove') return await daily.excel.removeChart(id, { sheet: args.sheet, chartId: args.chartId })
      return await daily.excel.addChart(id, args)
    }
    case 'office_excel_pivot': {
      const id = num(args.id)
      if (args.action === 'refresh') return await daily.excel.refreshPivotTables(id, { sheet: args.sheet, pivotId: args.pivotId })
      if (args.action === 'remove') return await daily.excel.removePivotTable(id, { sheet: args.sheet, pivotId: args.pivotId })
      return await daily.excel.addPivotTable(id, args)
    }
    case 'office_excel_comment': {
      const id = num(args.id)
      if (args.action === 'remove') return await daily.excel.removeComment(id, { sheet: args.sheet, cell: args.cell })
      return await daily.excel.setComment(id, { sheet: args.sheet, cell: args.cell, text: args.text, author: args.author })
    }
    /* PPT */
    case 'office_ppt_check': return daily.ppt.check(num(args.id))
    case 'office_ppt_fix': return await daily.ppt.fix(num(args.id))
    case 'office_ppt_master': {
      const { id, ...patch } = args
      return await daily.ppt.updateMaster(num(id), patch)
    }
    case 'office_ppt_chart': {
      const id = num(args.id)
      if (args.action === 'update') {
        return await daily.ppt.updateChart(id, text(args.slideId), text(args.elementId), args)
      }
      return await daily.ppt.addChart(id, text(args.slideId), args)
    }
    case 'office_ppt_animation': {
      const id = num(args.id)
      if (args.action === 'reorder') {
        return await daily.ppt.reorderAnimations(id, text(args.slideId), text(args.animationId), text(args.direction))
      }
      return await daily.ppt.setAnimations(id, text(args.slideId), args.animations)
    }
    /* PDF */
    case 'office_pdf_list': return daily.pdf.list()
    case 'office_pdf_convert': {
      const target = args.target === 'word' ? 'word' : args.target === 'excel' ? 'excel' : 'ppt'
      return await daily.convertPdfToOffice(num(args.id), target)
    }
    case 'office_pdf_manage': return await callPdfTool(daily, args)
    /* 转换 */
    case 'office_convert_file': {
      const kind = args.kind === 'media' ? 'media' : 'file'
      return await daily.convert.convert({
        kind,
        name: text(args.name),
        from: text(args.from),
        to: text(args.to),
        base64: typeof args.base64 === 'string' ? args.base64 : '',
      } as never)
    }
    case 'office_diagram_create': {
      const kind = text(args.kind)
      const title = text(args.title) || '架构图'
      const groups = (
        value: unknown,
      ): Array<{ name: string; items: Array<{ label: string; detail?: string; id?: string }>; color?: string }> => {
        if (!Array.isArray(value)) return []
        return value.flatMap((group) => {
          if (!group || typeof group !== 'object') return []
          const raw = group as Record<string, unknown>
          const items = (Array.isArray(raw.items) ? raw.items : []).flatMap((item) => {
            if (typeof item === 'string') return [{ label: item }]
            if (!item || typeof item !== 'object') return []
            const cell = item as Record<string, unknown>
            const label = text(cell.label) || text(cell.name)
            return label
              ? [{ label, ...(text(cell.detail) ? { detail: text(cell.detail) } : {}), ...(text(cell.id) ? { id: text(cell.id) } : {}) }]
              : []
          })
          return [{ name: text(raw.name) || '分组', items, ...(text(raw.color) ? { color: text(raw.color) } : {}) }]
        })
      }
      const links = Array.isArray(args.links)
        ? args.links.flatMap((link) => {
          if (!link || typeof link !== 'object') return []
          const raw = link as Record<string, unknown>
          const from = text(raw.from)
          const to = text(raw.to)
          return from && to ? [{ from, to, ...(text(raw.label) ? { label: text(raw.label) } : {}) }] : []
        })
        : []
      const input = kind === 'matrix'
        ? {
          kind: 'matrix' as const, title,
          columns: Array.isArray(args.columns) ? args.columns.flatMap(item => typeof item === 'string' ? [item] : []) : [],
          rows: Array.isArray(args.rows) ? args.rows.flatMap(row => row && typeof row === 'object'
            ? [{ name: text((row as Record<string, unknown>).name), cells: Array.isArray((row as Record<string, unknown>).cells) ? ((row as Record<string, unknown>).cells as unknown[]).flatMap(cell => typeof cell === 'string' ? [cell] : []) : [] }]
            : []) : [],
        }
        : kind === 'layered'
          ? { kind: 'layered' as const, title, layers: groups(args.layers), links }
          : { kind: 'swimlane' as const, title, lanes: groups(args.lanes), links }
      return await daily.flowchart.createStructured(input)
    }
    case 'office_search':
      return await daily.searchOffice({
        query: text(args.query),
        kinds: args.kinds,
        ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
      })
    case 'office_ask':
      return await daily.askOffice({
        question: text(args.question),
        kinds: args.kinds,
        ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
      })
    case 'office_excel_audit': return daily.auditExcel(num(args.id))
    case 'office_word_insights': return daily.wordInsights(num(args.id))
    case 'office_word_diff': return daily.diffWord(num(args.beforeId), num(args.afterId))
    case 'office_ppt_outline':
      return args.action === 'import' ? daily.pptOutlineImport(text(args.markdown)) : daily.pptOutline(num(args.id))
    case 'office_ppt_style': {
      if (args.action === 'list') return daily.ppt.styles()
      if (args.action === 'remove') return await daily.ppt.removeStyle(text(args.id))
      const base64 = text(args.base64)
      if (!base64) throw new Error('导入风格需要 base64 编码的 .pptx 内容')
      return await daily.ppt.importStyleFromPptx({
        bytes: new Uint8Array(Buffer.from(base64, 'base64')),
        name: args.name,
        ...(typeof args.filename === 'string' ? { filename: args.filename } : {}),
      })
    }
    case 'office_pdf_text_diff':
      return await daily.diffPdf(num(args.id), num(args.otherId), {
        maxEntries: num(args.maxEntries) || 500,
        ignoreWhitespace: args.ignoreWhitespace !== false,
      })
    case 'office_text_cleanup':
      return daily.cleanOfficeText(text(args.text), record(args.options))
    case 'office_key_points':
      return daily.officeKeyPoints(text(args.text), num(args.limit) || 10)
    case 'office_table_tools': {
      const format = text(args.format)
      const action = text(args.action)
      const output = text(args.output)
      return daily.officeTableAction({
        text: text(args.text),
        format: format === 'csv' || format === 'tsv' || format === 'markdown' ? format : 'auto',
        action: action === 'dedupe' || action === 'transpose' || action === 'filter' ? action : 'stats',
        ...(output === 'csv' || output === 'tsv' || output === 'markdown' ? { output } : {}),
        query: text(args.query),
        column: num(args.column),
      })
    }
    case 'office_subtitle_convert': {
      const to = text(args.to)
      const from = text(args.from)
      return daily.convertSubtitleText(
        text(args.text),
        to === 'vtt' ? 'vtt' : to === 'ass' ? 'ass' : 'srt',
        from === 'vtt' ? 'vtt' : from === 'ass' ? 'ass' : from === 'srt' ? 'srt' : undefined,
      )
    }
    case 'office_novel':
      return await daily.novel({
        action: args.action === 'plan' ? 'plan' : args.action === 'prompt' ? 'prompt' : args.action === 'import' ? 'import' : 'check',
        gene: record({
          emotion: args.emotion, genre: args.genre, lead: args.lead,
          twist: args.twist, conflict: args.conflict, targetWords: args.targetWords,
        }),
        chapter: num(args.chapter),
        outline: text(args.outline),
        previousTail: text(args.previousTail),
        markdown: text(args.markdown),
        title: text(args.title),
        wordId: num(args.wordId),
        preset: text(args.preset),
      })
    case 'office_gongwen_layout': return daily.gongwenLayout(num(args.id))
    case 'office_gongwen_apply': return daily.applyGongwen(num(args.id))
    case 'office_sensitive_preview': return daily.sensitivePreview(text(args.text))
    case 'office_summarize': {
      const request = {
        text: text(args.text),
        ...(text(args.format) ? { format: text(args.format) as never } : {}),
        ...(num(args.length) ? { length: num(args.length) } : {}),
        ...(text(args.language) ? { language: text(args.language) } : {}),
        ...(text(args.focus) ? { focus: text(args.focus) } : {}),
      }
      return args.plan === true ? daily.summaryPlan(request) : await daily.summarize(request)
    }
    case 'office_merge': {
      const id = num(args.id)
      const otherId = num(args.otherId)
      if (args.kind === 'word') return await daily.word.appendDocument(id, otherId)
      if (args.kind === 'excel') return await daily.excel.appendWorkbook(id, otherId)
      return await daily.ppt.appendDeck(id, otherId)
    }
    case 'office_writer': {
      const action = text(args.action)
      if (action === 'novel-bible') return daily.novel({ action: 'bible', title: text(args.title) })
      if (action === 'novel-volume') {
        return daily.novel({ action: 'volume', volume: num(args.volume) || 1, from: num(args.from) || 1, to: num(args.to) || 10 })
      }
      if (action === 'novel-review') {
        return daily.novel({
          action: 'review', outline: text(args.outline), markdown: text(args.markdown),
          ...(text(args.preset) === 'male' ? { preset: 'male' } : {}),
        })
      }
      if (action === 'article-review') return daily.reviewArticleDraft(text(args.title), text(args.body))
      if (action === 'article-prompt') return daily.articleWritingPrompt(text(args.topic), text(args.angle))
      if (action === 'legal-templates') return daily.lawsuit({ action: 'templates' })
      if (action === 'legal-draft') {
        return daily.lawsuit({
          action: 'draft', details: record(args.details), cause: text(args.cause), description: text(args.description),
        })
      }
      return daily.academicFigure(record(args.figure) as never)
    }
    case 'office_word_footnote':
      return await daily.word.addFootnote(num(args.id), { text: args.text, index: args.index, author: args.author })
    case 'office_word_bookmark':
      return await daily.word.addBookmark(num(args.id), { name: args.name, target: args.target, text: args.text, index: args.index })
    /* 编程 Superpowers */
    case 'office_code_superpowers': return await callCodeSuperpowers(daily, args)
    /* 产物 */
    case 'office_artifact_list': return await listArtifacts(daily, {
      ...(typeof args.kind === 'string' && args.kind ? { kind: args.kind } : {}),
      ...(typeof args.q === 'string' && args.q ? { q: args.q } : {}),
      ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
      ...(typeof args.offset === 'number' ? { offset: args.offset } : {}),
    })
    case 'office_artifact_get': return await getArtifact(daily, args.kind, args.id)
    default:
      throw new Error(`未知 MCP 工具：${name}`)
  }
}

async function callPdfTool (daily: DailyService, args: Record<string, unknown>): Promise<unknown> {
  const action = text(args.action)
  const id = num(args.id)
  switch (action) {
    case 'create_blank': {
      const name = text(args.name)
      return daily.pdf.createBlank(name ? { name } : {})
    }
    case 'import': {
      const base64 = typeof args.base64 === 'string' ? args.base64 : ''
      if (!base64) throw new Error('导入 PDF 需要 base64')
      return await daily.pdf.import({ name: text(args.name), bytes: new Uint8Array(Buffer.from(base64, 'base64')) })
    }
    case 'text': return await daily.pdf.text(id)
    case 'info': return await daily.pdf.info(id)
    case 'organize': {
      const pages = Array.isArray(args.pages) ? args.pages.map(num).filter(page => page > 0) : []
      const rotateRaw = record(args.rotate)
      const rotate: Record<number, number> = {}
      for (const [key, value] of Object.entries(rotateRaw)) {
        const angle = Number(value)
        if (Number.isFinite(angle) && angle) rotate[Number(key)] = angle
      }
      return await daily.pdf.organize(id, { pages, rotate })
    }
    case 'extract': {
      const pages = Array.isArray(args.pages) ? args.pages.map(num).filter(page => page > 0) : []
      return await daily.pdf.extract(id, pages)
    }
    case 'split': return await daily.pdf.split(id)
    case 'merge': {
      const ids = Array.isArray(args.ids) ? args.ids.map(num).filter(item => item > 0) : []
      return await daily.pdf.merge(ids, text(args.name) || 'merged.pdf')
    }
    case 'rotate': return await daily.pdf.rotate(id, Number(args.angle) || 0)
    case 'reorder':
      return await daily.pdf.reorder(id, text(args.mode) as never, { duplicateCount: num(args.duplicateCount) || 2 })
    case 'nup': {
      const gap = Number(args.gap)
      return await daily.pdf.nup(id, {
        cols: num(args.cols) || 2, rows: num(args.rows) || 2, pageSize: text(args.pageSize) || 'A4',
        ...(Number.isFinite(gap) ? { gap } : {}),
      })
    }
    case 'scale': {
      const factor = Number(args.factor)
      return await daily.pdf.scale(id, {
        pageSize: text(args.pageSize) || 'A4',
        ...(Number.isFinite(factor) && factor > 0 ? { factor } : {}),
      })
    }
    case 'poster':
      return await daily.pdf.poster(id, { cols: num(args.cols) || 2, rows: num(args.rows) || 2, pageSize: text(args.pageSize) || 'A4' })
    case 'delete_pages': {
      const pages = Array.isArray(args.pages) ? args.pages.map(num).filter(page => page > 0) : []
      return await daily.pdf.deletePages(id, pages)
    }
    case 'insert_blank':
      return await daily.pdf.insertBlank(id, {
        after: num(args.after),
        count: num(args.count) || 1,
        ...(text(args.pageSize) ? { pageSize: text(args.pageSize) } : {}),
      })
    case 'crop': {
      const box = record(args.box)
      return await daily.pdf.crop(id, {
        x: Number(box.x) || 0, y: Number(box.y) || 0,
        width: Number(box.width) || 0, height: Number(box.height) || 0,
      })
    }
    case 'watermark': {
      const opacity = Number(args.opacity)
      return await daily.pdf.watermark(id, { text: text(args.text), ...(Number.isFinite(opacity) ? { opacity } : {}) })
    }
    case 'page_numbers':
      return await daily.pdf.pageNumbers(id, { position: args.position === 'top' ? 'top' : 'bottom', start: num(args.start) || 1 })
    case 'header': return await daily.pdf.header(id, { text: text(args.text) })
    case 'metadata': {
      const raw = record(args.metadata)
      const metadata: Record<string, string> = {}
      for (const key of ['Title', 'Author', 'Subject', 'Keywords', 'Creator']) {
        if (typeof raw[key] === 'string') metadata[key] = raw[key]
      }
      return await daily.pdf.setMetadata(id, metadata)
    }
    case 'compress': return await daily.pdf.compress(id)
    case 'split_by_size': return await daily.pdf.splitBySize(id, Number(args.sizeMb) || 5)
    case 'arrange': {
      const order = Array.isArray(args.order) ? args.order.map(num).filter(page => page > 0) : []
      return await daily.pdf.arrange(id, order)
    }
    case 'repair': return await daily.pdf.repair(id)
    case 'clean': return await daily.pdf.clean(id)
    case 'flatten': return await daily.pdf.flatten(id)
    case 'remove_annotations': return await daily.pdf.removeAnnotations(id)
    case 'remove_blank_pages': return await daily.pdf.removeBlankPages(id)
    case 'insert_blank_pages': return await daily.pdf.insertBlankPages(id, { at: num(args.at), count: num(args.count) || 1 })
    case 'booklet': return await daily.pdf.booklet(id, { ...(text(args.sheet) ? { sheet: text(args.sheet) } : {}) })
    case 'single_page': return await daily.pdf.toSinglePage(id)
    case 'split_by_bookmarks': return await daily.pdf.splitByBookmarks(id)
    case 'export_images': return await daily.pdf.exportImages(id, Math.max(0, num(args.page) - 1))
    case 'bookmarks': return await daily.pdf.bookmarks(id)
    case 'attachments': return await daily.pdf.attachments(id)
    case 'fields': return await daily.pdf.fields(id)
    case 'fill_form': {
      const values = record(args.values)
      const fields: Record<string, string> = {}
      for (const [key, value] of Object.entries(values)) {
        fields[key] = typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : JSON.stringify(value)
      }
      return await daily.pdf.fillForm(id, fields, { flatten: args.flatten === true })
    }
    case 'ocr':
      return await daily.pdf.ocr(id, {
        pages: Array.isArray(args.pages) ? args.pages.map(num).filter(page => page > 0) : [],
        ...(text(args.language) ? { language: text(args.language) } : {}),
      })
    case 'edit_text':
      return await daily.pdf.editText(id, text(args.find), text(args.replace), {
        pages: Array.isArray(args.pages) ? args.pages.map(num).filter(page => page > 0) : [],
      })
    case 'annotate': return await daily.pdf.annotate(id, (Array.isArray(args.annotations) ? args.annotations : []) as never)
    case 'restyle_form': return await daily.pdf.restyleForm(id, num(args.fontSize) ? { fontSize: num(args.fontSize) } : {})
    case 'sign':
      return await daily.pdf.sign(id, {
        image: text(args.image), page: num(args.page), x: num(args.x), y: num(args.y),
        width: num(args.width), height: num(args.height), signer: text(args.signer), reason: text(args.reason),
      })
    case 'page_labels': return await daily.pdf.pageLabels(id)
    case 'extract_attachments': return await daily.pdf.extractAttachments(id)
    case 'find': return await daily.pdf.find(id, text(args.query), { matchCase: args.matchCase === true })
    case 'compare': return await daily.pdf.compare(id, num(args.otherId))
    case 'split_ranges': return await daily.pdf.splitRanges(id, text(args.ranges))
    case 'to_markdown': return await daily.pdf.toMarkdown(id)
    case 'insert_pages': return await daily.pdf.insertPages(id, num(args.otherId), { at: num(args.at), pages: Array.isArray(args.pages) ? args.pages.map(num) : [] })
    case 'split_by_text': return await daily.pdf.splitByText(id, text(args.marker))
    case 'to_table': return await daily.pdf.toTable(id)
    case 'to_tsv': return await daily.pdf.toTsv(id)
    case 'to_jsonl': return await daily.pdf.toJsonl(id)
    case 'remove': {
      await daily.pdf.remove(id)
      return { ok: true }
    }
    default: throw new Error(`不支持的 PDF 操作：${action}`)
  }
}

async function callCodeSuperpowers (daily: DailyService, args: Record<string, unknown>): Promise<unknown> {
  const action = text(args.action)
  const projectId = num(args.projectId)
  const planId = num(args.planId) || num(args.id)
  const taskId = text(args.taskId)
  if (action === 'skills') return daily.code.superpowersSkills()
  if (action === 'skill') return daily.code.superpowersSkill(text(args.skillId) || text(args.id))
  if (action === 'plans') return daily.code.workflowState(projectId)
  if (action === 'plan') return daily.code.getPlan(projectId, planId)
  if (action === 'create-plan') return await daily.code.createPlan(projectId, args)
  if (action === 'update-plan') return await daily.code.updatePlan(projectId, planId, args)
  if (action === 'remove-plan') return await daily.code.removePlan(projectId, planId)
  if (action === 'start-task') return await daily.code.startPlanTask(projectId, planId, taskId, args)
  if (action === 'update-task') return await daily.code.updatePlanTask(projectId, planId, taskId, args)
  if (action === 'verify-task') return await daily.code.verifyPlanTask(projectId, planId, taskId, args)
  if (action === 'complete-plan') return await daily.code.completePlan(projectId, planId)
  if (action === 'prompt') return daily.code.planPrompt(projectId, args)
  throw new Error(`不支持的 Superpowers 操作：${action}`)
}

/**
 * 原型设计的 MCP 工具：库检索与文档摘要都在主进程执行，
 * worker 只经桥接转发，不读取第二套本地状态。
 */
async function callPrototypeMcpTool (daily: DailyService, name: string, args: Record<string, unknown>): Promise<unknown> {
  const limit = Math.max(500, Math.min(60_000, Math.floor(Number(args.limit) || 8_000)))
  if (name === 'prototype_design_reference') {
    const kind = text(args.kind) || 'list'
    const id = text(args.id)
    if (kind === 'system') {
      const system = getDesignSystem(id)
      if (!system) throw new Error(`设计系统不存在：${id}`)
      return { ...system, design: system.design.slice(0, limit), tokens: system.tokens.slice(0, limit) }
    }
    if (kind === 'template') {
      const template = getDesignTemplate(id)
      if (!template) throw new Error(`模板不存在：${id}`)
      return { ...template, skill: template.skill.slice(0, limit), example: template.example.slice(0, limit) }
    }
    if (kind === 'craft') {
      const rule = getCraftRule(id)
      if (!rule) throw new Error(`设计规则不存在：${id}`)
      return { ...rule, content: rule.content.slice(0, limit) }
    }
    if (kind === 'skill') {
      const skill = getDesignSkill(id)
      if (!skill) throw new Error(`技能不存在：${id}`)
      return { ...skill, content: skill.content.slice(0, limit) }
    }
    if (kind === 'prompt') {
      const template = getPromptTemplate(id)
      if (!template) throw new Error(`提示词模板不存在：${id}`)
      return { ...template, prompt: template.prompt.slice(0, limit) }
    }
    return {
      systems: listDesignSystems(),
      templates: listDesignTemplates(text(args.mode) || undefined),
      craft: listCraftRules(),
      skills: listDesignSkills(),
      prompts: listPromptTemplates(text(args.surface) || undefined),
    }
  }
  if (name === 'prototype_design_list') return daily.prototype.list()
  if (name === 'prototype_design_summary') {
    const doc = await daily.prototype.get(text(args.id))
    let nodes = 0
    const pages = doc.pages.map((page) => {
      let count = 0
      walkNodes(page.nodes, () => { count += 1 })
      nodes += count
      return { id: page.id, name: page.name, width: page.width, height: page.height, nodes: count, nativeHtml: Boolean(page.html) }
    })
    return {
      id: doc.id, title: doc.title, revision: doc.revision, canvas: doc.canvas,
      design: doc.design ?? null, pages, nodes, variables: (doc.variables ?? []).map(variable => variable.name),
    }
  }
  throw new Error(`未知 MCP 工具：${name}`)
}

function isLoopback (req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress ?? ''
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function tokenMatches (header: string | string[] | undefined, expected: string): boolean {
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw || typeof raw !== 'string') return false
  const left = Buffer.from(raw)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

function sendJson (res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

/**
 * 注册每进程随机令牌保护的本地 MCP 桥接路由；返回要传给内置 MCP worker 的环境变量。
 * 只接受回环地址、POST 与正确令牌，其他请求一律 401/403。
 */
export function registerOfficeMcpBridge (ctx: Context, daily: DailyService): Record<string, string> {
  const token = randomBytes(32).toString('hex')
  const dispose = ctx.webServer.register({
    kind: 'exact',
    path: OFFICE_MCP_BRIDGE_PATH,
    auth: 'anonymous',
    handler: async (reqRaw, res) => {
      if ((reqRaw.method ?? '') !== 'POST') { sendJson(res, 405, { error: 'POST only' }); return }
      if (!isLoopback(reqRaw)) { sendJson(res, 403, { error: 'loopback only' }); return }
      if (!tokenMatches(reqRaw.headers['x-awbotdsh-mcp-token'], token)) { sendJson(res, 401, { error: 'unauthorized' }); return }
      try {
        const body = await readJsonBody(reqRaw, 32 * 1024 * 1024, reason => Object.assign(
          new Error(reason === 'overflow' ? '请求体超过 32MB' : '请求 JSON 无效'), { code: 'BAD_REQUEST' },
        ))
        const tool = text(body.tool)
        const args = record(body.args)
        if (!OFFICE_MCP_TOOLS.some(item => item.name === tool)) {
          sendJson(res, 404, { ok: false, error: `未知 Office MCP 工具：${tool}` })
          return
        }
        const result = await callOfficeMcpTool(daily, tool, args)
        sendJson(res, 200, { ok: true, result })
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  })
  ctx.effect(() => dispose)
  const host = ctx.webServer.host === '0.0.0.0' || ctx.webServer.host === '::' ? '127.0.0.1' : ctx.webServer.host
  return {
    AWBOT_ECOSYSTEM_BRIDGE_URL: `${ctx.webServer.protocol}//${host}:${ctx.webServer.port ?? ''}${OFFICE_MCP_BRIDGE_PATH}`,
    AWBOT_ECOSYSTEM_BRIDGE_TOKEN: token,
  }
}
