/**
 * 日常工作的 REST 动作分发（挂在 /api/intelligent-work/daily/* 前缀下，宿主所有者鉴权由主路由负责）。
 * 界面用到的每个动作都在这里集中分支；文件下载（标书导出）由主路由直接写响应。
 */
import { strOf } from '../shared/narrow.ts'
import { extname, isAbsolute, sep } from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import { pluginRoot } from '../settings.ts'
import type { MindMapOp } from './mindmap/types.ts'
import type { FlowOp } from './flowchart/types.ts'
import { FLOW_TEMPLATES, isFlowTemplate } from './flowchart/templates.ts'
import type { PrototypeOp, TextChange } from './prototype/types.ts'
import { getCraftRule, getDesignSkill, getDesignSystem, getDesignTemplate, getPromptTemplate, listCraftRules, listDesignSkills, listDesignSystems, listDesignTemplates, listPromptTemplates } from './prototype/library.ts'
import type { DailyService } from './service.ts'
import type { SortMode } from './pdf/service.ts'
import type { CodeService } from './code/service.ts'
import type { CodeRunKind } from './code/types.ts'
import { uiUxCatalog, uiUxDesignSystem, uiUxGuidance, uiUxReference, uiUxSearch } from './ui-ux.ts'
import { parseMergeSource } from './office/merge-source.ts'
import { codingPrinciples } from './code/coding-principles.ts'
import {
  getArtifact, historyOf, imageMime, imageRecordSummary, imageStore, listArtifacts, removeArtifact, renameArtifact, revertArtifact,
} from './artifacts.ts'
import { createTesseractEngine, DEFAULT_OCR_LANGUAGE } from './pdf/ocr.ts'
import { creationAction } from '../creations/public.ts'

/** 导入文件的扩展名白名单：只认卡片自己支持的格式。 */
const IMPORT_EXTENSION = { mindmap: '.xmind' } as const

/** 用户显式选择的目录：插件自己的数据目录 + 编程卡片里打开过的工程目录。 */
function userChosenRoots (service: DailyService): string[] {
  const roots = [pluginRoot()]
  try {
    const code = service.code as CodeService | undefined
    for (const project of code?.listProjects() ?? []) {
      if (project.path) roots.push(project.path)
    }
  } catch {
    // 工程列表不可读时只用插件数据目录；不影响导入 base64 的正常路径。
  }
  return roots
}

function withinRoot (target: string, root: string): boolean {
  const normalize = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value)
  const base = normalize(root).replace(/[\\/]+$/, '')
  const path = normalize(target)
  return path === base || path.startsWith(`${base}${sep}`) || path.startsWith(`${base}/`)
}

/**
 * 解析导入用的本地文件路径：必须真实存在、扩展名匹配，且 realpath 之后仍落在
 * 用户显式选择的目录里（插件数据目录 / 已打开的工程目录）；防止任意绝对路径被直接读文件。
 */
export async function resolveImportPath (service: DailyService, kind: keyof typeof IMPORT_EXTENSION, input: string): Promise<string> {
  const raw = input.trim()
  if (!raw) throw new Error('导入需要文件路径')
  if (!isAbsolute(raw)) throw new Error('导入路径必须是绝对路径：请重新选择文件')
  let target: string
  try {
    target = await realpath(raw)
  } catch {
    throw new Error(`导入文件不存在或不可读：${raw}`)
  }
  const info = await stat(target).catch(() => null)
  if (!info?.isFile()) throw new Error('导入目标是文件夹，请选择具体文件')
  const expected = IMPORT_EXTENSION[kind]
  if (extname(target).toLowerCase() !== expected) {
    throw new Error(`只能导入 ${expected} 文件`)
  }
  const roots = await Promise.all(userChosenRoots(service).map(async root => realpath(root).catch(() => '')))
  if (!roots.some(root => root && withinRoot(target, root))) {
    throw new Error('只能导入已选择目录里的文件：请先在「编程」里打开该文件所在工程，或改用界面里的文件上传')
  }
  return target
}

function num(value: unknown): number {
  const parsed = Math.floor(Number(value) || 0)
  return parsed > 0 ? parsed : 0
}

function optNum(value: unknown): number | undefined {
  return value === undefined || value === null || value === '' ? undefined : num(value)
}

/** 页码数组参数：只保留正整数。 */
function pageListOf(value: unknown): number[] {
  return Array.isArray(value) ? value.map(item => num(item)).filter(page => page > 0) : []
}

/**
 * 运行时长（分钟）：缺省或空串不传，让 service 用默认时长；数字与数字字符串在这里转成 Number。
 * service 对非整数会向下取整，所以非整数（含布尔、数组等非数字）在路由先报错，避免静默截断。
 */
function optRunTimeoutMinutes(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const raw = typeof value === 'string' ? value.trim() : value
  if (raw === '' || (typeof raw !== 'number' && typeof raw !== 'string')) {
    throw new Error('timeoutMinutes 必须是整数分钟数')
  }
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    throw new Error('timeoutMinutes 必须是整数分钟数')
  }
  return parsed
}

function bodyOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * 分发一个日常工作动作。
 * @param service - 日常工作域服务。
 * @param method - GET 只读 / POST 写入。
 * @param action - daily/ 之后的部分，如 tender/search。
 * @param body - POST 的 JSON 体；GET 时为空对象。
 * @param query - URL 查询参数。
 * @returns 可直接 JSON 序列化的结果。
 */
export async function dailyAction(service: DailyService, method: 'GET' | 'POST', action: string, body: Record<string, unknown>, query: URLSearchParams): Promise<unknown> {
  if (method === 'GET') {
    if (action === 'state') return service.state()
    if (action === 'account') return service.account()
    if (action === 'ui-ux/catalog') return uiUxCatalog()
    if (action === 'ui-ux/guidance') {
      const rawQuery = strOf(query.get('query')) || strOf(query.get('projectName')) || 'modern web application'
      const projectName = strOf(query.get('projectName'))
      const stack = strOf(query.get('stack'))
      const density = num(query.get('density'))
      return {
        query: rawQuery,
        guidance: uiUxGuidance(rawQuery, {
          ...(projectName ? { projectName } : {}),
          ...(stack ? { stack } : {}),
          ...(density ? { density } : {}),
        }),
      }
    }
    if (action === 'ui-ux/design-system') {
      const rawQuery = strOf(query.get('query')) || strOf(query.get('projectName')) || 'modern web application'
      const projectName = strOf(query.get('projectName'))
      const density = num(query.get('density'))
      return uiUxDesignSystem(rawQuery, {
        ...(projectName ? { projectName } : {}),
        ...(density ? { density } : {}),
      })
    }
    if (action === 'ui-ux/search') {
      const rawQuery = strOf(query.get('query'))
      if (!rawQuery) throw new Error('检索需要 query（设计需求或关键词）')
      const domain = strOf(query.get('domain'))
      const stack = strOf(query.get('stack'))
      const maxResults = num(query.get('maxResults'))
      return uiUxSearch(rawQuery, {
        ...(domain ? { domain } : {}),
        ...(stack ? { stack } : {}),
        ...(maxResults ? { maxResults } : {}),
      })
    }
    if (action === 'ui-ux/reference') {
      const rawQuery = strOf(query.get('query'))
      if (!rawQuery) throw new Error('检索参考规则需要 query')
      return { query: rawQuery, results: uiUxReference(rawQuery, num(query.get('maxResults')) || 3) }
    }
    if (action === 'skills') return service.listSkills()
    if (action === 'knowledge-projects') return service.listKnowledgeProjects()
    if (action === 'sources') return service.state()
    if (action === 'table/local') return num(query.get('id')) ? service.localTable(num(query.get('id'))) : service.localTables()
    if (action === 'table/local/rows') return service.local.rows(num(query.get('id')), { page: num(query.get('page')) || 1, pageSize: num(query.get('pageSize')) || 50 })
    if (action === 'table/local/export') return service.local.exportCsv(num(query.get('id')))
    if (action === 'table/cloud') return num(query.get('id')) ? service.cloudTable(num(query.get('id'))) : service.cloudTables()
    if (action === 'table/cloud/rows') return service.cloud.rows(num(query.get('id')), num(query.get('page')) || 1, num(query.get('pageSize')) || 50)
    if (action === 'bid/projects') return service.bid.list()
    if (action === 'bid/project') return service.bid.get(num(query.get('id')))
    if (action === 'bid/review/export') return service.bid.exportReview(num(query.get('id')), strOf(query.get('format')) || 'markdown')
    if (action === 'bid/export') return service.bid.export(num(query.get('id')), strOf(query.get('format')) || 'markdown')
    if (action === 'tender/reviews') return service.tenderReview.list()
    if (action === 'tender/review') return service.tenderReview.get(num(query.get('id')))
    if (action === 'tender/review/diff') return service.tenderReview.diff(num(query.get('id')))
    if (action === 'tender/review/export') return service.tenderReview.export(num(query.get('id')), strOf(query.get('format')) || 'markdown')
    if (action === 'tender/subscriptions') return service.tenderSubscriptions.list()
    if (action === 'research/projects') return service.research.list()
    if (action === 'research/project') return service.research.get(num(query.get('id')))
    if (action === 'word/projects') return service.word.list()
    if (action === 'word/project') return service.word.get(num(query.get('id')))
    if (action === 'word/revisions') return service.word.trackedRevisions(num(query.get('id')))
    if (action === 'word/wechat-config') return service.wechatConfigStatus()
    if (action === 'ppt/styles') return service.ppt.styles()
    if (action === 'ppt/projects') return service.ppt.list()
    if (action === 'ppt/project') return service.ppt.get(num(query.get('id')))
    if (action === 'presentation/list') return service.presentation.list()
    if (action === 'presentation/get') return service.presentation.get(num(query.get('id')))
    if (action === 'presentation/check') return service.presentation.check(num(query.get('id')))
    if (action === 'excel/projects') return service.excel.list()
    if (action === 'excel/project') return service.excel.get(num(query.get('id')))
    if (action === 'mindmap/list') return service.mindmap.list()
    if (action === 'mindmap/get') return service.mindmap.get(strOf(query.get('id')))
    if (action === 'mindmap/outline') return service.mindmap.export(strOf(query.get('id')), 'outline', {
      ...(strOf(query.get('sheet')) ? { sheetId: strOf(query.get('sheet')) } : {}),
    })
    if (action === 'flowchart/list') return service.flowchart.list()
    if (action === 'flowchart/get') return service.flowchart.get(strOf(query.get('id')))
    if (action === 'flowchart/svg') {
      const exported = await service.flowchart.export(strOf(query.get('id')), 'svg', { background: 'white', interactive: true })
      return { svg: exported.body }
    }
    if (action === 'flowchart/check-text') return service.flowchart.checkText(strOf(query.get('id')))
    if (action === 'mindmap/svg') {
      const exported = await service.mindmap.export(strOf(query.get('id')), 'svg', {
        ...(strOf(query.get('sheet')) ? { sheetId: strOf(query.get('sheet')) } : {}),
        background: 'theme',
        interactive: true,
      })
      return { svg: exported.body }
    }
    if (action === 'prototype/list') return service.prototype.list()
    if (action === 'prototype/get') return service.prototype.get(strOf(query.get('id')))
    if (action === 'prototype/text') return { text: await service.prototype.textSheet(strOf(query.get('id'))) }
    if (action === 'prototype/report') return service.prototype.report(strOf(query.get('id')))
    if (action === 'prototype/libraries') {
      return {
        systems: listDesignSystems(),
        templates: listDesignTemplates(strOf(query.get('mode')) || undefined),
        craft: listCraftRules(),
        skills: listDesignSkills(),
        prompts: listPromptTemplates(strOf(query.get('surface')) || undefined),
      }
    }
    if (action === 'prototype/design-system') return getDesignSystem(strOf(query.get('id')))
    if (action === 'prototype/template') return getDesignTemplate(strOf(query.get('id')))
    if (action === 'prototype/craft-rule') return getCraftRule(strOf(query.get('id')))
    if (action === 'prototype/skill') return getDesignSkill(strOf(query.get('id')))
    if (action === 'prototype/prompt-template') return getPromptTemplate(strOf(query.get('id')))
    if (action === 'code/state') return service.code.state()
    // 编程原则：ub-mode 工程纪律 + UX/IxD 设计规范，供面板预览与复制任务时附带。
    if (action === 'code/principles') return codingPrinciples()
    if (action === 'code/projects') return service.code.listProjects()
    if (action === 'code/templates') return service.code.templates()
    if (action === 'code/superpowers/skills') return service.code.superpowersSkills()
    if (action === 'code/superpowers/skill') return service.code.superpowersSkill(strOf(query.get('id')))
    if (action === 'code/superpowers/plans') return service.code.workflowState(num(query.get('projectId')))
    if (action === 'code/superpowers/plan') return service.code.getPlan(num(query.get('projectId')), num(query.get('id')))
    if (action === 'code/git') return service.code.gitState(num(query.get('projectId')))
    if (action === 'code/git/diff') return service.code.gitDiff(num(query.get('projectId')))
    if (action === 'code/worktrees') return service.code.worktreeList(num(query.get('projectId')))
    if (action === 'code/scripts') return service.code.scripts(num(query.get('projectId')))
    if (action === 'code/project') return service.code.getProject(num(query.get('id')))
    if (action === 'code/runs') return service.code.listRuns(num(query.get('projectId')) || undefined)
    if (action === 'code/run/log') return service.code.runLog(num(query.get('id')), num(query.get('tail')) || 80)
    if (action === 'code/env') return service.code.envItems(true)
    if (action === 'code/artifacts') return service.code.artifacts(num(query.get('projectId')))
    if (action === 'code/reverse/state') return service.code.reverseState()
    // API/UI 测试框架：列出用例文件、读取用例、查看运行记录与详情、默认模板。
    if (action === 'code/apitest/list') return service.code.apiTest.list(num(query.get('projectId')))
    if (action === 'code/apitest/read') return service.code.apiTest.read(num(query.get('projectId')), strOf(query.get('path')))
    if (action === 'code/apitest/runs') return service.code.apiTest.runs(num(query.get('projectId')) || undefined)
    if (action === 'code/apitest/run-detail') return service.code.apiTest.runDetail(num(query.get('id')))
    if (action === 'code/apitest/template') return service.code.apiTest.template(strOf(query.get('format')) === 'yaml' ? 'yaml' : 'json')
    if (action === 'convert/catalog') return service.convert.catalog()
    if (action === 'pdf/list') return service.pdf.list()
    if (action.startsWith('creation/')) {
      const result = await creationAction(service.creation, 'GET', action.slice('creation/'.length), {}, query)
      if (result !== undefined) return result
    }
    if (action === 'artifacts/list') {
      return listArtifacts(service, {
        ...(strOf(query.get('kind')) ? { kind: strOf(query.get('kind')) } : {}),
        ...(strOf(query.get('q')) ? { q: strOf(query.get('q')) } : {}),
        ...(num(query.get('limit')) ? { limit: num(query.get('limit')) } : {}),
        ...(num(query.get('offset')) ? { offset: num(query.get('offset')) } : {}),
        ...(strOf(query.get('sort')) ? { sort: strOf(query.get('sort')) as never } : {}),
      })
    }
    if (action === 'artifacts/get') return getArtifact(service, query.get('kind'), query.get('id'))
    if (action === 'artifacts/history') return historyOf(service, query.get('kind'), query.get('id'))
    if (action === 'image/list') return (await imageStore()).list()
    if (action === 'image/ocr') {
      const { bytes } = await (await imageStore()).bytes(strOf(query.get('id')))
      const language = strOf(query.get('language')) || DEFAULT_OCR_LANGUAGE
      const recognized = await createTesseractEngine().recognize(bytes, { language })
      return { text: recognized.lines.join('\n'), lines: recognized.lines, confidence: recognized.confidence, language, engine: 'tesseract' }
    }
    if (action === 'pdf/text') return service.pdf.text(num(query.get('id')))
    if (action === 'office/search') {
      return service.searchOffice({
        query: strOf(query.get('q')) || strOf(query.get('query')),
        kinds: query.get('kinds') || query.get('kind') || undefined,
        limit: num(query.get('limit')) || 20,
      })
    }
    if (action === 'office/ask') {
      return service.askOffice({
        question: strOf(query.get('q')) || strOf(query.get('question')),
        kinds: query.get('kinds') || query.get('kind') || undefined,
        limit: num(query.get('limit')) || 12,
      })
    }
    if (action === 'office/excel-audit') return service.auditExcel(num(query.get('id')))
    if (action === 'office/word-insights') return service.wordInsights(num(query.get('id')))
    if (action === 'office/word-diff') return service.diffWord(num(query.get('beforeId')), num(query.get('afterId')))
    if (action === 'office/ppt-outline') return service.pptOutline(num(query.get('id')))
    if (action === 'office/pdf-diff') {
      return service.diffPdf(num(query.get('id')), num(query.get('otherId')), {
        maxEntries: num(query.get('maxEntries')) || 500,
        ignoreWhitespace: query.get('ignoreWhitespace') !== 'false',
      })
    }
    if (action === 'memos/state') return service.memos.list()
    if (action === 'novel/plan') {
      return service.novel({
        action: 'plan',
        gene: {
          emotion: strOf(query.get('emotion')), genre: strOf(query.get('genre')), lead: strOf(query.get('lead')),
          twist: strOf(query.get('twist')), conflict: strOf(query.get('conflict')), targetWords: num(query.get('targetWords')),
        },
      })
    }
    if (action === 'novel/bible') return service.novel({ action: 'bible', title: strOf(query.get('title')) })
    if (action === 'novel/volume') {
      return service.novel({
        action: 'volume', volume: num(query.get('volume')) || 1,
        from: num(query.get('from')) || 1, to: num(query.get('to')) || 10,
      })
    }
    if (action === 'novel/check') {
      const markdown = strOf(query.get('markdown'))
      return service.novel({ action: 'check', markdown, preset: strOf(query.get('preset')) })
    }
    if (action === 'office/gongwen') return service.gongwenLayout(num(query.get('id')))
    if (action === 'office/sensitive-preview') return service.sensitivePreview(strOf(query.get('text')))
    if (action === 'office/summary-plan') {
      return service.summaryPlan({
        text: strOf(query.get('text')),
        ...(strOf(query.get('format')) ? { format: strOf(query.get('format')) as never } : {}),
        ...(num(query.get('length')) ? { length: num(query.get('length')) } : {}),
        ...(strOf(query.get('language')) ? { language: strOf(query.get('language')) } : {}),
        ...(strOf(query.get('focus')) ? { focus: strOf(query.get('focus')) } : {}),
      })
    }
    throw new Error('接口不存在')
  }
  // 写作工具箱以 word/ 前缀提交：转发到同一个服务方法，避免面板与路由命名不一致。
  if (action.startsWith('word/')) {
    const rest = action.slice('word/'.length)
    if (rest === 'summarize') {
      return service.summarize({
        text: strOf(body.text),
        ...(strOf(body.format) ? { format: strOf(body.format) as never } : {}),
        ...(num(body.length) ? { length: num(body.length) } : {}),
        ...(strOf(body.language) ? { language: strOf(body.language) } : {}),
        ...(strOf(body.focus) ? { focus: strOf(body.focus) } : {}),
      }, body.parserSelection as never)
    }
    if (rest === 'text-cleanup') return service.cleanOfficeText(strOf(body.text), bodyOf(body.options))
    if (rest === 'key-points') return service.officeKeyPoints(strOf(body.text), num(body.limit) || 10)
    if (rest === 'sensitive-preview') return service.sensitivePreview(strOf(body.text))
    if (rest === 'article/review') return service.reviewArticleDraft(strOf(body.title), strOf(body.body))
    if (rest === 'article/prompt') return service.articleWritingPrompt(strOf(body.topic), strOf(body.angle))
    if (rest === 'legal/draft') {
      return service.lawsuit({
        action: 'draft', details: bodyOf(body.details), cause: strOf(body.cause),
        templateId: strOf(body.templateId), description: strOf(body.description),
      })
    }
    if (rest === 'academic/figure') return service.academicFigure(bodyOf(body.figure ?? body) as never)
    if (rest === 'novel') {
      const novelAction = body.action === 'import' || body.action === 'prompt' || body.action === 'review' || body.action === 'bible' || body.action === 'volume'
        ? body.action
        : 'check'
      return service.novel({
        action: novelAction,
        gene: bodyOf(body.gene), chapter: num(body.chapter), outline: strOf(body.outline), previousTail: strOf(body.previousTail),
        markdown: strOf(body.markdown), title: strOf(body.title), wordId: num(body.wordId), preset: strOf(body.preset),
        volume: num(body.volume), from: num(body.from), to: num(body.to),
      })
    }
  }
  if (action === 'tender/search') return service.tenderSearch(body)
  if (action === 'tender/match') return service.matchRows(body)
  if (action === 'tender/profile/infer') return service.inferCompanyProfile(body)
  if (action === 'tender/company/overview') return service.awardOverview(body)
  if (action === 'tender/subscription/save') return service.tenderSubscriptions.save(body)
  if (action === 'tender/subscription/remove') return service.tenderSubscriptions.remove(num(body.id))
  if (action === 'tender/subscription/run') return service.tenderSubscriptions.run(num(body.id))
  if (action === 'tender/subscription/schedule') return service.tenderSubscriptions.schedule(num(body.id))
  if (action === 'tender/review/create') return service.tenderReview.create(body)
  if (action === 'tender/review/import') return service.tenderReview.importFromUrl(body)
  if (action === 'tender/review/update') return service.tenderReview.update(num(body.id), body)
  if (action === 'tender/review/remove') return service.tenderReview.remove(num(body.id))
  if (action === 'tender/review/analyze') return service.tenderReview.analyze(num(body.id))
  if (action === 'tender/source/save') return service.addTenderSource(body)
  if (action === 'tender/source/remove') return service.removeTenderSource(strOf(body.key))
  if (action === 'tender/source/enabled') return service.setTenderSources(body)
  if (action === 'tender/save') {
    return service.saveRows({
      rows: Array.isArray(body.rows) ? body.rows as never : [],
      target: body.target === 'cloud' ? 'cloud' : 'local',
      tableId: num(body.tableId),
      tableName: strOf(body.tableName),
    })
  }
  if (action === 'table/local/create') return service.local.create(strOf(body.name), strOf(body.description))
  if (action === 'table/local/update') {
    const patch: { name?: string; description?: string } = {}
    if (body.name !== undefined) patch.name = strOf(body.name)
    if (body.description !== undefined) patch.description = strOf(body.description)
    return service.local.update(num(body.id), patch)
  }
  if (action === 'table/local/remove') return service.local.remove(num(body.id))
  if (action === 'table/local/field/add') return service.local.addField(num(body.id), { ...body, name: body.name })
  if (action === 'table/local/field/update') return service.local.updateField(num(body.id), num(body.fieldId), body)
  if (action === 'table/local/field/remove') return service.local.removeField(num(body.id), num(body.fieldId))
  if (action === 'table/local/row/add') return service.local.addRow(num(body.id), body.data)
  if (action === 'table/local/row/update') return service.local.updateRow(num(body.id), num(body.rowId), body.data)
  if (action === 'table/local/row/remove') return service.local.removeRow(num(body.id), num(body.rowId))
  if (action === 'table/local/land') return service.local.landRows(body)
  if (action === 'table/cloud/create') return service.cloud.create(body)
  if (action === 'table/cloud/update') return service.cloud.update(num(body.id), bodyOf(body.patch))
  if (action === 'table/cloud/remove') return service.cloud.remove(num(body.id))
  if (action === 'table/cloud/field/add') return service.cloud.addField(num(body.id), bodyOf(body.field))
  if (action === 'table/cloud/field/update') return service.cloud.updateField(num(body.id), num(body.fieldId), bodyOf(body.field))
  if (action === 'table/cloud/field/remove') return service.cloud.removeField(num(body.id), num(body.fieldId))
  if (action === 'table/cloud/row/add') return service.cloud.addRow(num(body.id), bodyOf(body.data))
  if (action === 'table/cloud/row/update') return service.cloud.updateRow(num(body.id), num(body.rowId), bodyOf(body.data))
  if (action === 'table/cloud/row/remove') return service.cloud.removeRow(num(body.id), num(body.rowId))
  if (action === 'bid/project/create') return service.bid.create(body)
  if (action === 'bid/project/update') return service.bid.update(num(body.id), body)
  if (action === 'bid/project/remove') return service.bid.remove(num(body.id))
  if (action === 'bid/outline') return service.bid.outline(num(body.id), body)
  if (action === 'bid/outline/save') return service.bid.saveOutline(num(body.id), body)
  if (action === 'bid/section/generate') return service.bid.generateSection(num(body.id), strOf(body.sectionId), { prompt: body.prompt })
  if (action === 'bid/generate-all') return service.bid.generateAll(num(body.id))
  if (action === 'bid/review') return service.bid.review(num(body.id))
  if (action === 'research/project/create') return service.research.create(body)
  if (action === 'research/project/update') return service.research.update(num(body.id), body)
  if (action === 'research/project/remove') return service.research.remove(num(body.id))
  if (action === 'research/literature') return service.research.literature(num(body.id), { query: body.query, limit: body.limit })
  if (action === 'research/literature/pick') {
    const ids = Array.isArray(body.ids) ? body.ids.filter((item): item is string => typeof item === 'string') : []
    return service.research.literaturePick(num(body.id), ids, body.picked !== false)
  }
  if (action === 'research/outline') return service.research.outline(num(body.id), { forceGenerate: body.forceGenerate === true })
  if (action === 'research/outline/save') return service.research.saveOutline(num(body.id), body)
  if (action === 'research/section/generate') return service.research.generateSection(num(body.id), strOf(body.sectionId), { prompt: body.prompt })
  if (action === 'research/generate-all') return service.research.generateAll(num(body.id))
  if (action === 'research/experiment/plan') return service.research.planExperiment(num(body.id), { title: body.title, plan: body.plan })
  if (action === 'research/experiment/run') return service.research.runExperiment(num(body.id), strOf(body.experimentId))
  if (action === 'research/review') return service.research.review(num(body.id))
  if (action === 'research/archive') return service.research.archive(num(body.id))
  if (action === 'word/project/create') return service.word.create({ title: body.title })
  if (action === 'word/project/update') return service.word.update(num(body.id), { title: body.title, page: body.page })
  if (action === 'word/project/remove') return service.word.remove(num(body.id))
  if (action === 'word/block/insert') return service.word.insertBlock(num(body.id), { index: body.index, block: body.block })
  if (action === 'word/block/update') return service.word.updateBlock(num(body.id), strOf(body.blockId), body)
  if (action === 'word/blocks/replace') return service.word.replaceBlocks(num(body.id), { blocks: body.blocks })
  if (action === 'word/block/remove') return service.word.removeBlock(num(body.id), strOf(body.blockId))
  if (action === 'word/footnote/add') {
    return service.word.addFootnote(num(body.id), { text: body.text, index: body.index, author: body.author })
  }
  if (action === 'word/bookmark/add') {
    return service.word.addBookmark(num(body.id), { name: body.name, target: body.target, text: body.text, index: body.index })
  }
  if (action === 'word/fields') return service.word.fieldsOf(num(body.id))
  if (action === 'word/footnote/update') return service.word.updateFootnote(num(body.id), strOf(body.footnoteId), body.text)
  if (action === 'word/footnote/remove') return service.word.removeFootnote(num(body.id), strOf(body.footnoteId))
  if (action === 'word/bookmark/rename') return service.word.renameBookmark(num(body.id), strOf(body.name), strOf(body.next))
  if (action === 'word/block/move') return service.word.moveBlock(num(body.id), strOf(body.blockId), body.direction === 'up' ? 'up' : 'down')
  if (action === 'word/block/merge') return service.word.mergeBlock(num(body.id), strOf(body.blockId))
  if (action === 'word/block/split') return service.word.splitBlock(num(body.id), strOf(body.blockId), body.offset)
  if (action === 'word/import') return service.word.importText(num(body.id), { text: body.text, format: body.format, mode: body.mode })
  if (action === 'word/import-docx') {
    const base64 = strOf(body.base64)
    if (!base64) throw new Error('导入需要 base64 编码的 .docx 内容')
    return service.word.importDocx(num(body.id), {
      bytes: new Uint8Array(Buffer.from(base64, 'base64')),
      mode: body.mode,
      ...(typeof body.filename === 'string' ? { filename: body.filename } : {}),
    })
  }
  if (action === 'word/import-pdf') {
    const base64 = strOf(body.base64)
    if (!base64) throw new Error('导入需要 base64 编码的 .pdf 内容')
    return service.word.importPdf(num(body.id), { bytes: new Uint8Array(Buffer.from(base64, 'base64')), mode: body.mode })
  }
  if (action === 'word/apply') return service.word.applyInstruction(num(body.id), {
    instruction: body.instruction,
    ...(body.blockId === undefined ? {} : { blockId: body.blockId }),
    ...(body.selection === undefined ? {} : { selection: body.selection }),
    dryRun: body.dryRun === true,
  })
  if (action === 'word/generate') return service.word.generateDoc(num(body.id), body)
  if (action === 'word/check') return service.word.check(num(body.id))
  if (action === 'word/format') {
    const options = body.options && typeof body.options === 'object' && !Array.isArray(body.options)
      ? body.options as Record<string, unknown>
      : body
    return service.word.format(num(body.id), options)
  }
  if (action === 'word/ai-tone') {
    const op = strOf(body.action) === 'rewrite' ? 'rewrite' : 'detect'
    if (op === 'detect') return service.word.aiToneDetect(num(body.id))
    return service.word.rewriteAiTone(num(body.id), {
      levels: body.levels,
      dryRun: body.dryRun === true,
      ...(body.maxBlocks === undefined ? {} : { maxBlocks: body.maxBlocks }),
    })
  }
  if (action === 'word/toc') {
    if (strOf(body.action) === 'update') {
      return service.word.updateToc(num(body.id), body.blockId)
    }
    return service.word.insertToc(num(body.id), {
      ...(body.index === undefined ? {} : { index: body.index }),
      ...(body.title === undefined ? {} : { title: body.title }),
      ...(body.minLevel === undefined ? {} : { minLevel: body.minLevel }),
      ...(body.maxLevel === undefined ? {} : { maxLevel: body.maxLevel }),
    })
  }
  if (action === 'word/comment') {
    const op = strOf(body.action) || 'add'
    if (op === 'update') return service.word.updateComment(num(body.id), strOf(body.commentId), { text: body.text, resolved: body.resolved })
    if (op === 'remove') return service.word.removeComment(num(body.id), strOf(body.commentId))
    return service.word.addComment(num(body.id), { blockId: body.blockId, text: body.text, author: body.author, quote: body.quote })
  }
  if (action === 'word/track-changes') return service.word.setTrackChanges(num(body.id), body.enabled === true)
  if (action === 'word/revisions/action') {
    if (strOf(body.action) === 'accept') return service.word.acceptRevision(num(body.id), strOf(body.revisionId))
    return service.word.rejectRevision(num(body.id), strOf(body.revisionId))
  }
  if (action === 'word/properties') {
    const patch = body.properties && typeof body.properties === 'object' && !Array.isArray(body.properties)
      ? body.properties as Record<string, unknown>
      : body
    return service.word.updateProperties(num(body.id), patch)
  }
  if (action === 'word/mail-merge') return service.word.mailMerge(num(body.id), { rows: body.rows, commit: body.commit === true })
  if (action === 'word/mail-merge-source') {
    const base64 = strOf(body.base64)
    if (!base64) throw new Error('请选择邮件合并数据源文件')
    const bytes = new Uint8Array(Buffer.from(base64, 'base64'))
    if (bytes.length > 20 * 1024 * 1024) throw new Error('数据源文件超过 20 MB 上限')
    return parseMergeSource(strOf(body.filename), bytes)
  }
  if (action === 'word/find-replace') return service.word.findReplace(num(body.id), {
    find: body.find, replace: body.replace,
    ...(body.blockId === undefined ? {} : { blockId: body.blockId }),
    ...(body.matchCase === true ? { matchCase: true } : {}),
  })
  if (action === 'word/undo') return service.word.undo(num(body.id))
  if (action === 'word/redo') return service.word.redo(num(body.id))
  if (action === 'word/revisions') return service.word.revisions(num(body.id))
  if (action === 'word/send') {
    const platforms = Array.isArray(body.platforms)
      ? body.platforms.flatMap(item => typeof item === 'string' ? [item] : [])
      : []
    return service.sendWord(num(body.id), strOf(body.title), platforms)
  }
  if (action === 'word/wechat-config/save') return service.saveWechatConfig(body)
  if (action === 'word/wechat-config/test') return service.testWechatConfig()
  if (action === 'ppt/project/create') return service.ppt.create(body)
  if (action === 'ppt/style/import') {
    const base64 = strOf(body.base64)
    if (!base64) throw new Error('导入风格需要 base64 编码的 .pptx 内容')
    return service.ppt.importStyleFromPptx({
      bytes: new Uint8Array(Buffer.from(base64, 'base64')),
      name: body.name,
      ...(typeof body.filename === 'string' ? { filename: body.filename } : {}),
    })
  }
  if (action === 'ppt/style/remove') return service.ppt.removeStyle(strOf(body.id))
  if (action === 'ppt/project/update') return service.ppt.update(num(body.id), body)
  if (action === 'ppt/project/remove') return service.ppt.remove(num(body.id))
  if (action === 'ppt/apply') return service.ppt.applyInstruction(num(body.id), {
    instruction: body.instruction,
    ...(body.slideId === undefined ? {} : { slideId: body.slideId }),
    dryRun: body.dryRun === true,
  })
  if (action === 'ppt/generate') return service.ppt.generateDeck(num(body.id), body)
  if (action === 'ppt/check') return service.ppt.check(num(body.id))
  if (action === 'ppt/fix') return service.ppt.fix(num(body.id))
  if (action === 'ppt/undo') return service.ppt.undo(num(body.id))
  if (action === 'ppt/redo') return service.ppt.redo(num(body.id))
  if (action === 'ppt/revisions') return service.ppt.revisions(num(body.id))
  if (action === 'ppt/import') return service.ppt.importJson(body.doc)
  if (action === 'presentation/create') return service.presentation.create(body)
  if (action === 'presentation/update') return service.presentation.update(num(body.id), body)
  if (action === 'presentation/remove') return service.presentation.remove(num(body.id))
  if (action === 'presentation/frame/add') return service.presentation.addFrame(num(body.id), bodyOf(body.frame))
  if (action === 'presentation/from-outline') {
    return service.presentation.fromOutline(num(body.id), { outline: body.outline, replace: body.replace })
  }
  if (action === 'presentation/frame/update') return service.presentation.updateFrame(num(body.id), strOf(body.frameId), bodyOf(body.patch))
  if (action === 'presentation/frame/remove') return service.presentation.removeFrame(num(body.id), strOf(body.frameId))
  if (action === 'presentation/frame/move') {
    return service.presentation.moveFrame(num(body.id), strOf(body.frameId), { direction: body.direction, order: body.order })
  }  if (action === 'ppt/import-pptx') {
    const base64 = strOf(body.base64)
    if (!base64) throw new Error('导入需要 base64 编码的 .pptx 内容')
    return service.ppt.importPptx({
      bytes: new Uint8Array(Buffer.from(base64, 'base64')),
      title: body.title,
      ...(typeof body.filename === 'string' ? { filename: body.filename } : {}),
    })
  }
  if (action === 'ppt/slide/update') return service.ppt.updateSlide(num(body.id), strOf(body.slideId), body)
  if (action === 'ppt/slide/add') return service.ppt.addSlide(num(body.id), strOf(body.afterId))
  if (action === 'ppt/slide/remove') return service.ppt.removeSlide(num(body.id), strOf(body.slideId))
  if (action === 'ppt/slide/move') return service.ppt.moveSlide(num(body.id), strOf(body.slideId), body.direction === 'up' ? 'up' : 'down')
  if (action === 'ppt/slide/duplicate') return service.ppt.duplicateSlide(num(body.id), strOf(body.slideId))
  if (action === 'ppt/slide/reorder') return service.ppt.reorderSlide(num(body.id), strOf(body.slideId), { targetId: body.targetId, position: body.position })
  if (action === 'ppt/master') return service.ppt.updateMaster(num(body.id), body)
  if (action === 'ppt/animations') return service.ppt.setAnimations(num(body.id), strOf(body.slideId), body.animations)
  if (action === 'ppt/animation/reorder') return service.ppt.reorderAnimations(num(body.id), strOf(body.slideId), strOf(body.animationId), strOf(body.direction))
  if (action === 'ppt/chart/add') return service.ppt.addChart(num(body.id), strOf(body.slideId), body)
  if (action === 'ppt/chart/update') return service.ppt.updateChart(num(body.id), strOf(body.slideId), strOf(body.elementId), body)
  if (action === 'excel/project/create') return service.excel.create({ title: body.title })
  if (action === 'excel/project/rename') return service.excel.rename(num(body.id), body.title)
  if (action === 'excel/project/remove') return service.excel.remove(num(body.id))
  if (action === 'excel/project/cell') return service.excel.setCell(num(body.id), { sheet: body.sheet, cell: body.cell, value: body.value })
  if (action === 'excel/project/range') return service.excel.setRange(num(body.id), { sheet: body.sheet, range: body.range, value: body.value })
  if (action === 'excel/project/copy') return service.excel.copyRange(num(body.id), { sheet: body.sheet, source: body.source, target: body.target })
  if (action === 'excel/project/style') return service.excel.setStyle(num(body.id), { sheet: body.sheet, range: body.range, style: body.style })
  if (action === 'excel/project/widths') return service.excel.setColumnWidths(num(body.id), { sheet: body.sheet, widths: body.widths })
  if (action === 'excel/project/freeze') return service.excel.setFreeze(num(body.id), { sheet: body.sheet, rows: body.rows, columns: body.columns })
  if (action === 'excel/project/find-replace') return service.excel.findReplace(num(body.id), { sheet: body.sheet, find: body.find, replace: body.replace, matchCase: body.matchCase })
  if (action === 'excel/project/conditional-format') return service.excel.addConditionalFormat(num(body.id), body)
  if (action === 'excel/project/conditional-format/clear') return service.excel.clearConditionalFormats(num(body.id), { sheet: body.sheet, range: body.range })
  if (action === 'excel/project/check') return service.excel.check(num(body.id))
  if (action === 'excel/audit') return service.auditExcel(num(body.id))
  if (action === 'excel/defined-name') {
    return service.excel.setDefinedName(num(body.id), strOf(body.name), strOf(body.ref))
  }
  if (action === 'excel/project/validation') return service.excel.setDataValidation(num(body.id), body)
  if (action === 'excel/project/validation/clear') return service.excel.clearDataValidations(num(body.id), { sheet: body.sheet, range: body.range })
  if (action === 'excel/project/filter') return service.excel.setFilter(num(body.id), { sheet: body.sheet, range: body.range, rules: body.rules, hasHeader: body.hasHeader })
  if (action === 'excel/project/filter/clear') return service.excel.clearFilter(num(body.id), { sheet: body.sheet })
  if (action === 'excel/project/chart/add') return service.excel.addChart(num(body.id), body)
  if (action === 'excel/project/chart/remove') return service.excel.removeChart(num(body.id), { sheet: body.sheet, chartId: body.chartId })
  if (action === 'excel/project/pivot/add') return service.excel.addPivotTable(num(body.id), body)
  if (action === 'excel/project/pivot/remove') return service.excel.removePivotTable(num(body.id), { sheet: body.sheet, pivotId: body.pivotId })
  if (action === 'excel/project/pivot/refresh') return service.excel.refreshPivotTables(num(body.id), { sheet: body.sheet, pivotId: body.pivotId })
  if (action === 'excel/project/comment') return service.excel.setComment(num(body.id), { sheet: body.sheet, cell: body.cell, text: body.text, author: body.author })
  if (action === 'excel/project/comment/remove') return service.excel.removeComment(num(body.id), { sheet: body.sheet, cell: body.cell })
  if (action === 'excel/project/row/insert') return service.excel.insertRows(num(body.id), { sheet: body.sheet, at: body.at, count: body.count })
  if (action === 'excel/project/row/remove') return service.excel.removeRows(num(body.id), { sheet: body.sheet, at: body.at, count: body.count })
  if (action === 'excel/project/column/insert') return service.excel.insertColumns(num(body.id), { sheet: body.sheet, at: body.at, count: body.count })
  if (action === 'excel/project/column/remove') return service.excel.removeColumns(num(body.id), { sheet: body.sheet, at: body.at, count: body.count })
  if (action === 'excel/project/sheet/add') return service.excel.addSheet(num(body.id), body.name)
  if (action === 'excel/project/sheet/rename') return service.excel.renameSheet(num(body.id), body.sheet, body.name)
  if (action === 'excel/project/sheet/remove') return service.excel.removeSheet(num(body.id), body.sheet)
  if (action === 'excel/project/sheet/duplicate') return service.excel.duplicateSheet(num(body.id), body.sheet)
  if (action === 'excel/project/merge') return service.excel.merge(num(body.id), { sheet: body.sheet, range: body.range })
  if (action === 'excel/project/unmerge') return service.excel.unmerge(num(body.id), { sheet: body.sheet, range: body.range })
  if (action === 'excel/project/undo') return service.excel.undo(num(body.id))
  if (action === 'excel/project/redo') return service.excel.redo(num(body.id))
  if (action === 'excel/project/revisions') return service.excel.revisions(num(body.id))
  if (action === 'excel/project/explain') return service.excel.explainCell(num(body.id), { sheet: body.sheet, cell: body.cell, range: body.range })
  if (action === 'excel/project/recalculate') return service.excel.recalculate(num(body.id))
  if (action === 'excel/project/apply') {
    return service.excel.applyInstruction(num(body.id), {
      instruction: body.instruction,
      sheet: body.sheet,
      dryRun: body.dryRun === true,
      ...(body.baseRevision === undefined ? {} : { baseRevision: body.baseRevision }),
    })
  }
  if (action === 'flowchart/create') {
    const template = strOf(body.template)
    return service.flowchart.create(strOf(body.title), isFlowTemplate(template) ? template : 'basic')
  }
  if (action === 'flowchart/create-structured') {
    const kind = strOf(body.kind)
    const title = strOf(body.title) || '架构图'
    const groupsOf = (value: unknown): Array<{ name: string; items: Array<{ label: string; detail?: string; id?: string }>; color?: string }> =>
      Array.isArray(value) ? value.flatMap(group => {
        if (!group || typeof group !== 'object') return []
        const raw = group as Record<string, unknown>
        const items = (Array.isArray(raw.items) ? raw.items : []).flatMap(item => {
          if (typeof item === 'string') return [{ label: item }]
          if (!item || typeof item !== 'object') return []
          const cell = item as Record<string, unknown>
          const label = strOf(cell.label) || strOf(cell.name)
          return label ? [{ label, ...(strOf(cell.detail) ? { detail: strOf(cell.detail) } : {}), ...(strOf(cell.id) ? { id: strOf(cell.id) } : {}) }] : []
        })
        return [{ name: strOf(raw.name) || '分组', items, ...(strOf(raw.color) ? { color: strOf(raw.color) } : {}) }]
      }) : []
    const links = (Array.isArray(body.links) ? body.links : []).flatMap(link => {
      if (!link || typeof link !== 'object') return []
      const raw = link as Record<string, unknown>
      return strOf(raw.from) && strOf(raw.to) ? [{ from: strOf(raw.from), to: strOf(raw.to), ...(strOf(raw.label) ? { label: strOf(raw.label) } : {}) }] : []
    })
    if (kind === 'matrix') {
      return service.flowchart.createStructured({
        kind: 'matrix', title,
        columns: Array.isArray(body.columns) ? body.columns.flatMap(item => typeof item === 'string' ? [item] : []) : [],
        rows: Array.isArray(body.rows) ? body.rows.flatMap(row => row && typeof row === 'object'
          ? [{ name: strOf((row as Record<string, unknown>).name), cells: Array.isArray((row as Record<string, unknown>).cells) ? ((row as Record<string, unknown>).cells as unknown[]).flatMap(cell => typeof cell === 'string' ? [cell] : []) : [] }]
          : []) : [],
      })
    }
    if (kind === 'layered') return service.flowchart.createStructured({ kind: 'layered', title, layers: groupsOf(body.layers), links })
    if (kind === 'swimlane') return service.flowchart.createStructured({ kind: 'swimlane', title, lanes: groupsOf(body.lanes), links })
    throw new Error('kind 必须是 swimlane、layered 或 matrix')
  }
  if (action === 'flowchart/templates') return FLOW_TEMPLATES
  if (action === 'flowchart/native-render') return service.flowchart.renderNative(strOf(body.type), body.document)
  if (action === 'flowchart/update') return service.flowchart.update(strOf(body.id), {
    ...(body.title === undefined ? {} : { title: strOf(body.title) }),
    ...(optNum(body.expectedRevision) === undefined ? {} : { expectedRevision: optNum(body.expectedRevision) as number }),
  })
  if (action === 'flowchart/replace') return service.flowchart.replace(strOf(body.id), body.doc, optNum(body.expectedRevision))
  if (action === 'flowchart/apply') return service.flowchart.apply(
    strOf(body.id),
    Array.isArray(body.ops) ? body.ops as FlowOp[] : [],
    optNum(body.expectedRevision),
  )
  if (action === 'flowchart/remove') return service.flowchart.remove(strOf(body.id)).then(() => ({ ok: true }))
  if (action === 'mindmap/create') return service.mindmap.create({
    title: strOf(body.title),
    ...(strOf(body.structure) ? { structure: strOf(body.structure) as never } : {}),
    ...(strOf(body.theme) ? { theme: strOf(body.theme) as never } : {}),
    ...(strOf(body.outline) ? { outline: strOf(body.outline) } : {}),
  })
  if (action === 'mindmap/update') return service.mindmap.update(strOf(body.id), {
    ...(body.title === undefined ? {} : { title: strOf(body.title) }),
    ...(optNum(body.expectedRevision) === undefined ? {} : { expectedRevision: optNum(body.expectedRevision) as number }),
  })
  if (action === 'mindmap/replace') return service.mindmap.replace(strOf(body.id), body.doc, optNum(body.expectedRevision))
  if (action === 'mindmap/apply') return service.mindmap.apply(
    strOf(body.id),
    Array.isArray(body.ops) ? body.ops as MindMapOp[] : [],
    optNum(body.expectedRevision),
    strOf(body.sheet) || undefined,
  )
  if (action === 'mindmap/outline/save') return service.mindmap.saveOutline(strOf(body.id), strOf(body.outline), optNum(body.expectedRevision), strOf(body.sheet) || undefined)
  if (action === 'mindmap/image') return service.mindmap.saveImage(strOf(body.id), strOf(body.base64), strOf(body.filename))
  if (action === 'mindmap/remove') return service.mindmap.remove(strOf(body.id)).then(() => ({ ok: true }))
  if (action === 'mindmap/import') {
    if (strOf(body.path)) {
      const path = await resolveImportPath(service, 'mindmap', strOf(body.path))
      return service.mindmap.importXmindFile(path, strOf(body.title) || undefined)
    }
    if (strOf(body.base64)) return service.mindmap.importXmindBytes(Buffer.from(strOf(body.base64), 'base64'), strOf(body.title) || undefined)
    throw new Error('导入需要 path 或 base64')
  }
  if (action === 'prototype/create-from-template') return service.prototype.createFromTemplate({
    templateId: strOf(body.templateId),
    ...(strOf(body.systemId) ? { systemId: strOf(body.systemId) } : {}),
    ...(strOf(body.title) ? { title: strOf(body.title) } : {}),
  })
  if (action === 'prototype/create') return service.prototype.create({
    title: strOf(body.title),
    ...(optNum(body.width) === undefined ? {} : { width: optNum(body.width) as number }),
    ...(optNum(body.height) === undefined ? {} : { height: optNum(body.height) as number }),
  })
  if (action === 'prototype/update') return service.prototype.update(strOf(body.id), {
    ...(body.title === undefined ? {} : { title: strOf(body.title) }),
    ...(body.systemId === undefined ? {} : { systemId: strOf(body.systemId) || null }),
    ...(body.templateId === undefined ? {} : { templateId: strOf(body.templateId) || null }),
    ...(optNum(body.expectedRevision) === undefined ? {} : { expectedRevision: optNum(body.expectedRevision) as number }),
  })
  if (action === 'prototype/replace') return service.prototype.replace(strOf(body.id), body.doc, optNum(body.expectedRevision))
  if (action === 'prototype/apply') return service.prototype.apply(
    strOf(body.id),
    Array.isArray(body.ops) ? body.ops as PrototypeOp[] : [],
    optNum(body.expectedRevision),
  )
  if (action === 'prototype/text-patch') return service.prototype.textPatch(
    strOf(body.id),
    Array.isArray(body.changes) ? body.changes as TextChange[] : [],
    optNum(body.expectedRevision),
  )
  if (action === 'prototype/remove') return service.prototype.remove(strOf(body.id)).then(() => ({ ok: true }))
  if (action === 'prototype/generate-image') return service.prototype.generateImage(strOf(body.id), {
    prompt: strOf(body.prompt),
    ...(strOf(body.pageId) ? { pageId: strOf(body.pageId) } : {}),
    ...(optNum(body.x) === undefined ? {} : { x: optNum(body.x) as number }),
    ...(optNum(body.y) === undefined ? {} : { y: optNum(body.y) as number }),
    ...(optNum(body.w) === undefined ? {} : { w: optNum(body.w) as number }),
    ...(optNum(body.h) === undefined ? {} : { h: optNum(body.h) as number }),
    ...(strOf(body.model) ? { model: strOf(body.model) } : {}),
    ...(strOf(body.size) ? { size: strOf(body.size) } : {}),
  })
  if (action === 'prototype/design') {
    return service.prototype.design(strOf(body.id), service.prototypeDesigner, {
      prompt: strOf(body.prompt),
      ...(strOf(body.pageId) ? { pageId: strOf(body.pageId) } : {}),
      ...(strOf(body.selectedNodeId) ? { selectedNodeId: strOf(body.selectedNodeId) } : {}),
    }, optNum(body.expectedRevision))
  }
  if (action === 'prototype/import-package') {
    if (!strOf(body.base64)) throw new Error('导入 HTML 文件包需要 base64')
    return service.prototype.importPackage(new Uint8Array(Buffer.from(strOf(body.base64), 'base64')), {
      ...(strOf(body.title) ? { title: strOf(body.title) } : {}),
    })
  }
  if (action === 'code/project/open') return service.code.openProject({ path: strOf(body.path), name: strOf(body.name) })
  if (action === 'code/project/create') {
    return service.code.createProject({
      template: strOf(body.template),
      path: strOf(body.path),
      ...(strOf(body.name) ? { name: strOf(body.name) } : {}),
    })
  }
  if (action === 'code/project/remove') return service.code.removeProject(num(body.id))
  if (action === 'code/project/rename') return service.code.renameProject(num(body.id), strOf(body.name))
  if (action === 'code/project/clone') {
    return service.code.cloneProject({
      url: strOf(body.url),
      path: strOf(body.path),
      ...(strOf(body.name) ? { name: strOf(body.name) } : {}),
    })
  }
  if (action === 'code/superpowers/plan/create') return service.code.createPlan(num(body.projectId), body)
  if (action === 'code/superpowers/plan/update') return service.code.updatePlan(num(body.projectId), num(body.id), body)
  if (action === 'code/superpowers/plan/remove') return service.code.removePlan(num(body.projectId), num(body.id))
  if (action === 'code/superpowers/plan/complete') return service.code.completePlan(num(body.projectId), num(body.planId))
  if (action === 'code/superpowers/task/start') return service.code.startPlanTask(num(body.projectId), num(body.planId), strOf(body.taskId), body)
  if (action === 'code/superpowers/task/update') return service.code.updatePlanTask(num(body.projectId), num(body.planId), strOf(body.taskId), body)
  if (action === 'code/superpowers/task/verify') return service.code.verifyPlanTask(num(body.projectId), num(body.planId), strOf(body.taskId), body)
  if (action === 'code/superpowers/prompt') return service.code.planPrompt(num(body.projectId), body)
  if (action === 'code/git/init') return service.code.gitInit(num(body.projectId))
  if (action === 'code/worktree/create') {
    return service.code.worktreeCreate(num(body.projectId), strOf(body.name), {
      ...(strOf(body.location) === 'sibling' ? { location: 'sibling' as const } : {}),
      ...(strOf(body.location) === 'custom' ? { location: 'custom' as const, customDir: strOf(body.customDir) } : {}),
    })
  }
  if (action === 'code/worktree/remove') {
    return service.code.worktreeRemove(num(body.projectId), strOf(body.path), body.force === true)
  }
  if (action === 'code/run/start') {
    const kind = ['install', 'dev', 'build', 'test', 'custom'].includes(strOf(body.kind))
      ? strOf(body.kind) as CodeRunKind
      : 'custom'
    const timeoutMinutes = optRunTimeoutMinutes(body.timeoutMinutes)
    return service.code.startRun({
      projectId: num(body.projectId),
      kind,
      command: strOf(body.command),
      // 只透传面板明确的确认；不在这里替自定义命令补 confirm，缺省时由 service 报可行动错误。
      ...(body.confirm === true ? { confirm: true } : {}),
      ...(timeoutMinutes === undefined ? {} : { timeoutMinutes }),
    })
  }
  if (action === 'code/run/stop') return service.code.stopRun(num(body.runId))
  if (action === 'code/toolchain/install') {
    if (body.confirm !== true) throw new Error('安装会改动本机环境，请先在界面确认')
    return service.code.installTool(strOf(body.id))
  }
  if (action === 'code/toolchain/scan') return service.code.envItems(true)
  if (action === 'code/package') return service.code.packageArtifacts(num(body.projectId))
  if (action === 'code/reverse/probe') return service.code.reverseProbe()
  if (action === 'code/reverse/restart') return service.code.reverseRestart()
  if (action === 'code/reverse/prompt') {
    const projectId = optNum(body.projectId)
    return service.code.reversePrompt({
      ...(projectId === undefined ? {} : { projectId }),
      ...(strOf(body.targetPath) ? { targetPath: strOf(body.targetPath) } : {}),
      ...(strOf(body.question) ? { question: strOf(body.question) } : {}),
      ...(strOf(body.mode) ? { mode: strOf(body.mode) } : {}),
    })
  }
  if (action.startsWith('creation/')) {
    const result = await creationAction(service.creation, 'POST', action.slice('creation/'.length), body, query)
    if (result !== undefined) return result
  }
  if (action === 'artifacts/remove') return removeArtifact(service, body.kind, body.id)
  if (action === 'artifacts/rename') return renameArtifact(service, body.kind, body.id, body.title)
  if (action === 'artifacts/revert') return revertArtifact(service, body.kind, body.id, body.versionId)
  if (action === 'image/save') {
    const record = await (await imageStore()).save({ name: body.name, base64: body.base64, source: body.source })
    return imageRecordSummary(record)
  }
  if (action === 'image/update') {
    const record = await (await imageStore()).rename(strOf(body.id), body.name)
    return imageRecordSummary(record)
  }
  if (action === 'image/remove') return (await imageStore()).remove(strOf(body.id)).then(() => ({ removed: true }))
  if (action === 'image/mime') return imageMime(strOf(body.ext))
  if (action === 'pdf/import') {
    const base64 = strOf(body.base64)
    if (!base64) throw new Error('导入需要 base64 编码的 PDF 内容')
    return service.pdf.import({ name: strOf(body.name), bytes: new Uint8Array(Buffer.from(base64, 'base64')) })
  }
  if (action === 'pdf/create') return service.pdf.createBlank({ name: strOf(body.name) })
  if (action === 'pdf/to-word' || action === 'pdf/to-excel' || action === 'pdf/to-ppt') {
    const target = action === 'pdf/to-word' ? 'word' : action === 'pdf/to-excel' ? 'excel' : 'ppt'
    return service.convertPdfToOffice(num(body.id), target)
  }
  if (action === 'pdf/remove') return service.pdf.remove(num(body.id)).then(() => ({ ok: true }))
  if (action === 'pdf/organize') {
    const pages = Array.isArray(body.pages) ? body.pages.map(item => num(item)).filter(page => page > 0) : []
    const rotate = bodyOf(body.rotate)
    const angles: Record<number, number> = {}
    for (const [key, value] of Object.entries(rotate)) {
      const angle = num(value)
      if (angle) angles[num(key)] = angle
    }
    return service.pdf.organize(num(body.id), { pages, rotate: angles })
  }
  if (action === 'pdf/merge') {
    const ids = Array.isArray(body.ids) ? body.ids.map(item => num(item)).filter(id => id > 0) : []
    return service.pdf.merge(ids, strOf(body.name) || 'merged.pdf')
  }
  if (action === 'pdf/split') return service.pdf.split(num(body.id))
  if (action === 'pdf/extract') {
    const pages = Array.isArray(body.pages) ? body.pages.map(item => num(item)).filter(page => page > 0) : []
    return service.pdf.extract(num(body.id), pages)
  }
  if (action === 'pdf/rotate') return service.pdf.rotate(num(body.id), Number(body.angle))
  if (action === 'pdf/reorder') {
    const mode = strOf(body.mode) as SortMode
    return service.pdf.reorder(num(body.id), mode, { duplicateCount: num(body.duplicateCount) || 2 })
  }
  if (action === 'pdf/nup') {
    const gap = optNum(body.gap)
    return service.pdf.nup(num(body.id), { cols: num(body.cols) || 2, rows: num(body.rows) || 2, pageSize: strOf(body.pageSize), ...(gap === undefined ? {} : { gap }) })
  }
  if (action === 'pdf/scale') {
    const factor = optNum(body.factor)
    return service.pdf.scale(num(body.id), { pageSize: strOf(body.pageSize), ...(factor === undefined ? {} : { factor }) })
  }
  if (action === 'pdf/poster') return service.pdf.poster(num(body.id), { cols: num(body.cols) || 2, rows: num(body.rows) || 2, pageSize: strOf(body.pageSize) })
  if (action === 'pdf/delete-pages') {
    const pages = Array.isArray(body.pages) ? body.pages.map(item => num(item)).filter(page => page > 0) : []
    return service.pdf.deletePages(num(body.id), pages)
  }
  if (action === 'pdf/insert-blank') {
    return service.pdf.insertBlank(num(body.id), {
      after: num(body.after),
      count: num(body.count) || 1,
      ...(typeof body.pageSize === 'string' && body.pageSize ? { pageSize: body.pageSize } : {}),
    })
  }
  if (action === 'pdf/arrange') {
    const order = Array.isArray(body.order) ? body.order.map(item => num(item)).filter(page => page > 0) : []
    return service.pdf.arrange(num(body.id), order)
  }
  if (action === 'pdf/crop') {
    const box = bodyOf(body.box)
    return service.pdf.crop(num(body.id), { x: num(box.x), y: num(box.y), width: num(box.width), height: num(box.height) })
  }
  if (action === 'pdf/watermark') {
    const opacity = optNum(body.opacity)
    return service.pdf.watermark(num(body.id), { text: strOf(body.text), ...(opacity === undefined ? {} : { opacity }) })
  }
  if (action === 'pdf/page-numbers') return service.pdf.pageNumbers(num(body.id), { position: strOf(body.position) === 'top' ? 'top' : 'bottom', start: num(body.start) || 1 })
  if (action === 'pdf/header') return service.pdf.header(num(body.id), { text: strOf(body.text) })
  if (action === 'pdf/info') return service.pdf.info(num(body.id))
  if (action === 'pdf/metadata') return service.pdf.setMetadata(num(body.id), bodyOf(body.metadata) as never)
  if (action === 'pdf/compress') return service.pdf.compress(num(body.id))
  if (action === 'pdf/split-by-size') return service.pdf.splitBySize(num(body.id), Number(body.sizeMb) || 5)
  if (action === 'pdf/images-to-pdf') {
    const images = Array.isArray(body.images)
      ? body.images.flatMap(item => {
        const raw = bodyOf(item)
        return strOf(raw.base64) ? [{ name: strOf(raw.name), base64: strOf(raw.base64) }] : []
      })
      : []
    return service.pdf.imagesToPdf(num(body.id), images)
  }
  if (action === 'pdf/flatten') return service.pdf.flatten(num(body.id))
  if (action === 'pdf/remove-annotations') return service.pdf.removeAnnotations(num(body.id))
  if (action === 'pdf/annotate') {
    const list = Array.isArray(body.annotations) ? body.annotations : []
    return service.pdf.annotate(num(body.id), list.map(item => bodyOf(item)) as never)
  }
  if (action === 'pdf/sign') {
    return service.pdf.sign(num(body.id), {
      image: strOf(body.image), page: num(body.page), x: num(body.x), y: num(body.y),
      width: num(body.width), height: num(body.height), signer: strOf(body.signer), reason: strOf(body.reason),
    })
  }
  if (action === 'office/gongwen/apply') return service.applyGongwen(num(body.id))
  if (action === 'pdf/restyle-form') {
    const fontSize = num(body.fontSize)
    return service.pdf.restyleForm(num(body.id), fontSize ? { fontSize } : {})
  }
  if (action === 'pdf/clean') return service.pdf.clean(num(body.id))
  if (action === 'pdf/repair') return service.pdf.repair(num(body.id))
  if (action === 'pdf/remove-blank-pages') return service.pdf.removeBlankPages(num(body.id))
  if (action === 'pdf/insert-blank-pages') return service.pdf.insertBlankPages(num(body.id), { at: num(body.at), count: num(body.count) || 1 })
  if (action === 'pdf/bookmarks') return service.pdf.bookmarks(num(body.id))
  if (action === 'pdf/page-labels') return service.pdf.pageLabels(num(body.id))
  if (action === 'pdf/attachments/extract') return service.pdf.extractAttachments(num(body.id))
  if (action === 'pdf/find') return service.pdf.find(num(body.id), strOf(body.query), { matchCase: body.matchCase === true })
  if (action === 'pdf/compare') return service.pdf.compare(num(body.id), num(body.otherId))
  if (action === 'pdf/text-diff') {
    return service.diffPdf(num(body.id), num(body.otherId), {
      maxEntries: num(body.maxEntries) || 500,
      ignoreWhitespace: body.ignoreWhitespace !== false,
    })
  }
  if (action === 'pdf/split-ranges') return service.pdf.splitRanges(num(body.id), strOf(body.ranges))
  if (action === 'pdf/to-markdown') return service.pdf.toMarkdown(num(body.id), pageListOf(body.pages))
  if (action === 'pdf/insert-pages') {
    const pages = Array.isArray(body.pages) ? body.pages.map(item => num(item)).filter(page => page > 0) : []
    return service.pdf.insertPages(num(body.id), num(body.otherId), { at: num(body.at), pages })
  }
  if (action === 'pdf/split-by-text') return service.pdf.splitByText(num(body.id), strOf(body.marker))
  if (action === 'pdf/to-table') return service.pdf.toTable(num(body.id))
  if (action === 'pdf/to-tsv') return service.pdf.toTsv(num(body.id), pageListOf(body.pages))
  if (action === 'pdf/to-jsonl') return service.pdf.toJsonl(num(body.id), pageListOf(body.pages))
  if (action === 'pdf/split-by-bookmarks') return service.pdf.splitByBookmarks(num(body.id))
  if (action === 'pdf/attachments') return service.pdf.attachments(num(body.id))
  if (action === 'pdf/fields') return service.pdf.fields(num(body.id))
  if (action === 'pdf/ocr') {
    return service.pdf.ocr(num(body.id), {
      pages: Array.isArray(body.pages) ? body.pages.map(num).filter(page => page > 0) : [],
      ...(strOf(body.language) ? { language: strOf(body.language) } : {}),
    })
  }
  if (action === 'pdf/edit-text') {
    return service.pdf.editText(num(body.id), strOf(body.find), strOf(body.replace), {
      pages: Array.isArray(body.pages) ? body.pages.map(num).filter(page => page > 0) : [],
    })
  }
  if (action === 'pdf/fill-form') {
    const values = bodyOf(body.values)
    const fields: Record<string, string> = {}
    for (const [key, value] of Object.entries(values)) fields[key] = typeof value === 'string' ? value : String(value ?? '')
    return service.pdf.fillForm(num(body.id), fields, { flatten: body.flatten === true })
  }
  if (action === 'pdf/export-images') return service.pdf.exportImages(num(body.id), Math.max(0, num(body.page) - 1))
  if (action === 'pdf/booklet') return service.pdf.booklet(num(body.id), { sheet: strOf(body.sheet) })
  if (action === 'pdf/single-page') return service.pdf.toSinglePage(num(body.id))
  if (action === 'word/merge') return service.word.appendDocument(num(body.id), num(body.otherId))
  if (action === 'excel/merge') return service.excel.appendWorkbook(num(body.id), num(body.otherId))
  if (action === 'ppt/merge') return service.ppt.appendDeck(num(body.id), num(body.otherId))
  if (action === 'novel/run') {
    return service.novel({
      action: body.action === 'import' ? 'import' : body.action === 'prompt' ? 'prompt' : body.action === 'review' ? 'review' : 'check',
      gene: bodyOf(body.gene), chapter: num(body.chapter), outline: strOf(body.outline), previousTail: strOf(body.previousTail),
      markdown: strOf(body.markdown), title: strOf(body.title), wordId: num(body.wordId), preset: strOf(body.preset),
    })
  }
  if (action === 'article/review') return service.reviewArticleDraft(strOf(body.title), strOf(body.body))
  if (action === 'article/prompt') return service.articleWritingPrompt(strOf(body.topic), strOf(body.angle))
  if (action === 'article/generate') return service.generateArticle(strOf(body.topic), strOf(body.angle), body.parserSelection as never)
  if (action === 'legal/templates') return service.lawsuit({ action: 'templates' })
  if (action === 'legal/draft') {
    return service.lawsuit({
      action: 'draft', details: bodyOf(body.details), cause: strOf(body.cause),
      templateId: strOf(body.templateId), description: strOf(body.description),
    })
  }
  if (action === 'academic/figure') return service.academicFigure(bodyOf(body) as never)
  if (action === 'office/cross-summary') {
    const maxDocs = num(body.maxDocs)
    return service.crossDocumentSummary({
      query: strOf(body.query) || strOf(body.q),
      kinds: body.kinds,
      ...(maxDocs ? { maxDocs } : {}),
    }, body.parserSelection as never)
  }
  if (action === 'office/summarize') {
    return service.summarize({
      text: strOf(body.text),
      ...(strOf(body.format) ? { format: strOf(body.format) as never } : {}),
      ...(num(body.length) ? { length: num(body.length) } : {}),
      ...(strOf(body.language) ? { language: strOf(body.language) } : {}),
      ...(strOf(body.focus) ? { focus: strOf(body.focus) } : {}),
    }, body.parserSelection as never)
  }
  if (action === 'memos/create') return service.memos.create(body)
  if (action === 'convert/file') {
    return service.convert.convert({
      kind: 'file',
      name: strOf(body.name),
      from: strOf(body.from),
      to: strOf(body.to),
      base64: strOf(body.base64),
    })
  }
  if (action === 'memos/update') return service.memos.update(num(body.id), body)
  if (action === 'memos/remove') return service.memos.remove(num(body.id))
  if (action === 'memos/attachment/add') {
    return service.memos.addAttachment({
      name: body.name,
      mime: body.mime,
      base64: body.base64,
    })
  }
  if (action === 'memos/reaction') return service.memos.toggleReaction(num(body.id), body.emoji)
  if (action === 'code/wechat/open') return service.code.wechatOpen(num(body.projectId))
  if (action === 'code/wechat/look') return service.code.wechatLook(num(body.projectId), strOf(body.page) || undefined)
  if (action === 'code/wechat/probe') {
    if (!Array.isArray(body.plan)) throw new Error('探测计划无效：plan 必须是数组')
    return service.code.wechatProbe(num(body.projectId), body.plan as never)
  }
  if (action === 'code/android/look') return service.code.androidLook(num(body.projectId), strOf(body.serial) || undefined)
  if (action === 'code/android/open') return service.code.androidOpen(num(body.projectId), strOf(body.apkPath) || undefined)
  if (action === 'code/android/tap') return service.code.androidTap(num(body.projectId), Number(body.x), Number(body.y))
  if (action === 'code/android/type') return service.code.androidType(num(body.projectId), strOf(body.text))
  if (action === 'code/android/key') {
    const key = ['back', 'home', 'enter', 'delete'].includes(strOf(body.key))
      ? strOf(body.key) as 'back' | 'home' | 'enter' | 'delete'
      : 'back'
    return service.code.androidKey(num(body.projectId), key)
  }
  if (action === 'code/web/screenshot') return service.code.webScreenshot(num(body.runId))
  if (action === 'code/open-folder') return service.code.openFolder(num(body.projectId))
  if (action === 'code/reveal') return service.code.revealArtifact(num(body.projectId), strOf(body.path))
  if (action === 'code/android/logs') return service.code.androidLogs(num(body.projectId), num(body.lines) || 200)
  if (action === 'code/android/tap-text') return service.code.androidTapText(num(body.projectId), strOf(body.text))
  if (action === 'code/android/scroll') {
    return service.code.androidScroll(num(body.projectId), strOf(body.direction) === 'down' ? 'down' : 'up')
  }
  if (action === 'code/ios/look') return service.code.iosLook()
  if (action === 'code/ios/boot') return service.code.iosBoot()
  if (action === 'code/ios/open') return service.code.iosOpen(strOf(body.appPath))
  if (action === 'code/ios/tap') return service.code.iosTap(Number(body.x), Number(body.y))
  if (action === 'code/ios/type') return service.code.iosType(strOf(body.text))
  if (action === 'code/ios/key') {
    const key = strOf(body.key) === 'back' ? 'back' : 'home'
    return service.code.iosKey(key)
  }
  if (action === 'code/ios/scroll') {
    return service.code.iosScroll(strOf(body.direction) === 'down' ? 'down' : 'up')
  }
  if (action === 'code/self-heal') {
    const actionName = strOf(body.action)
    const input = {
      module: strOf(body.module),
      error: strOf(body.error),
      detail: strOf(body.detail),
      projectId: num(body.projectId),
    }
    if (actionName === 'diagnose') return service.code.selfHeal.diagnose(input)
    return service.code.selfHeal.report(input)
  }
  // API/UI 测试框架：保存 / 运行 / 删除用例，清空运行记录。
  if (action === 'code/apitest/save') {
    return service.code.apiTest.save(num(body.projectId), strOf(body.path), strOf(body.text))
  }
  if (action === 'code/apitest/remove') {
    return service.code.apiTest.remove(num(body.projectId), strOf(body.path))
  }
  if (action === 'code/apitest/run') {
    const input: {
      path?: string
      text?: string
      format?: string
      variables?: Record<string, unknown>
    } = {}
    if (strOf(body.path) !== '') input.path = strOf(body.path)
    if (strOf(body.text) !== '') input.text = strOf(body.text)
    if (strOf(body.format) !== '') input.format = strOf(body.format)
    if (body.variables !== null && typeof body.variables === 'object' && !Array.isArray(body.variables)) {
      input.variables = body.variables as Record<string, unknown>
    }
    return service.code.apiTest.run(num(body.projectId), input)
  }
  if (action === 'code/apitest/clear-runs') {
    return service.code.apiTest.clearRuns(num(body.projectId))
  }
  throw new Error('接口不存在')
}
