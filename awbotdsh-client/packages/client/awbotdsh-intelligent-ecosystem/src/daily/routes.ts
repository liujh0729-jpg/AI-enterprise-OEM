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
import type { DailyService } from './service.ts'
import type { CodeService } from './code/service.ts'
import type { CodeRunKind } from './code/types.ts'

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
    if (action === 'word/projects') return service.word.list()
    if (action === 'word/project') return service.word.get(num(query.get('id')))
    if (action === 'ppt/styles') return service.ppt.styles()
    if (action === 'ppt/projects') return service.ppt.list()
    if (action === 'ppt/project') return service.ppt.get(num(query.get('id')))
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
    if (action === 'code/state') return service.code.state()
    if (action === 'code/projects') return service.code.listProjects()
    if (action === 'code/templates') return service.code.templates()
    if (action === 'code/git') return service.code.gitState(num(query.get('projectId')))
    if (action === 'code/git/diff') return service.code.gitDiff(num(query.get('projectId')))
    if (action === 'code/scripts') return service.code.scripts(num(query.get('projectId')))
    if (action === 'code/project') return service.code.getProject(num(query.get('id')))
    if (action === 'code/runs') return service.code.listRuns(num(query.get('projectId')) || undefined)
    if (action === 'code/run/log') return service.code.runLog(num(query.get('id')), num(query.get('tail')) || 80)
    if (action === 'code/env') return service.code.envItems(true)
    if (action === 'code/artifacts') return service.code.artifacts(num(query.get('projectId')))
    throw new Error('接口不存在')
  }
  if (action === 'tender/search') return service.tenderSearch(body)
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
  if (action === 'word/project/create') return service.word.create({ title: body.title })
  if (action === 'word/project/update') return service.word.update(num(body.id), { title: body.title, page: body.page })
  if (action === 'word/project/remove') return service.word.remove(num(body.id))
  if (action === 'word/block/insert') return service.word.insertBlock(num(body.id), { index: body.index, block: body.block })
  if (action === 'word/block/update') return service.word.updateBlock(num(body.id), strOf(body.blockId), body)
  if (action === 'word/block/remove') return service.word.removeBlock(num(body.id), strOf(body.blockId))
  if (action === 'word/block/move') return service.word.moveBlock(num(body.id), strOf(body.blockId), body.direction === 'up' ? 'up' : 'down')
  if (action === 'word/block/merge') return service.word.mergeBlock(num(body.id), strOf(body.blockId))
  if (action === 'word/block/split') return service.word.splitBlock(num(body.id), strOf(body.blockId), body.offset)
  if (action === 'word/import') return service.word.importText(num(body.id), { text: body.text, format: body.format, mode: body.mode })
  if (action === 'word/import-docx') {
    const base64 = strOf(body.base64)
    if (!base64) throw new Error('导入需要 base64 编码的 .docx 内容')
    return service.word.importDocx(num(body.id), { bytes: new Uint8Array(Buffer.from(base64, 'base64')), mode: body.mode })
  }
  if (action === 'word/apply') return service.word.applyInstruction(num(body.id), {
    instruction: body.instruction,
    ...(body.blockId === undefined ? {} : { blockId: body.blockId }),
    ...(body.selection === undefined ? {} : { selection: body.selection }),
    dryRun: body.dryRun === true,
  })
  if (action === 'word/generate') return service.word.generateDoc(num(body.id), body)
  if (action === 'word/undo') return service.word.undo(num(body.id))
  if (action === 'word/redo') return service.word.redo(num(body.id))
  if (action === 'word/revisions') return service.word.revisions(num(body.id))
  if (action === 'word/send') {
    const platforms = Array.isArray(body.platforms)
      ? body.platforms.flatMap(item => typeof item === 'string' ? [item] : [])
      : []
    return service.sendWord(num(body.id), strOf(body.title), platforms)
  }
  if (action === 'ppt/project/create') return service.ppt.create(body)
  if (action === 'ppt/project/update') return service.ppt.update(num(body.id), body)
  if (action === 'ppt/project/remove') return service.ppt.remove(num(body.id))
  if (action === 'ppt/apply') return service.ppt.applyInstruction(num(body.id), {
    instruction: body.instruction,
    ...(body.slideId === undefined ? {} : { slideId: body.slideId }),
    dryRun: body.dryRun === true,
  })
  if (action === 'ppt/generate') return service.ppt.generateDeck(num(body.id), body)
  if (action === 'ppt/undo') return service.ppt.undo(num(body.id))
  if (action === 'ppt/redo') return service.ppt.redo(num(body.id))
  if (action === 'ppt/revisions') return service.ppt.revisions(num(body.id))
  if (action === 'ppt/import') return service.ppt.importJson(body.doc)
  if (action === 'ppt/slide/update') return service.ppt.updateSlide(num(body.id), strOf(body.slideId), body)
  if (action === 'ppt/slide/add') return service.ppt.addSlide(num(body.id), strOf(body.afterId))
  if (action === 'ppt/slide/remove') return service.ppt.removeSlide(num(body.id), strOf(body.slideId))
  if (action === 'ppt/slide/move') return service.ppt.moveSlide(num(body.id), strOf(body.slideId), body.direction === 'up' ? 'up' : 'down')
  if (action === 'ppt/slide/duplicate') return service.ppt.duplicateSlide(num(body.id), strOf(body.slideId))
  if (action === 'excel/project/create') return service.excel.create({ title: body.title })
  if (action === 'excel/project/rename') return service.excel.rename(num(body.id), body.title)
  if (action === 'excel/project/remove') return service.excel.remove(num(body.id))
  if (action === 'excel/project/cell') return service.excel.setCell(num(body.id), { sheet: body.sheet, cell: body.cell, value: body.value })
  if (action === 'excel/project/range') return service.excel.setRange(num(body.id), { sheet: body.sheet, range: body.range, value: body.value })
  if (action === 'excel/project/style') return service.excel.setStyle(num(body.id), { sheet: body.sheet, range: body.range, style: body.style })
  if (action === 'excel/project/widths') return service.excel.setColumnWidths(num(body.id), { sheet: body.sheet, widths: body.widths })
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
    })
  }
  if (action === 'flowchart/create') {
    const template = strOf(body.template)
    return service.flowchart.create(strOf(body.title), isFlowTemplate(template) ? template : 'basic')
  }
  if (action === 'flowchart/templates') return FLOW_TEMPLATES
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
  if (action === 'prototype/create') return service.prototype.create({
    title: strOf(body.title),
    ...(optNum(body.width) === undefined ? {} : { width: optNum(body.width) as number }),
    ...(optNum(body.height) === undefined ? {} : { height: optNum(body.height) as number }),
  })
  if (action === 'prototype/update') return service.prototype.update(strOf(body.id), {
    ...(body.title === undefined ? {} : { title: strOf(body.title) }),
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
  if (action === 'code/git/init') return service.code.gitInit(num(body.projectId))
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
  if (action === 'code/wechat/open') return service.code.wechatOpen(num(body.projectId))
  if (action === 'code/wechat/look') return service.code.wechatLook(num(body.projectId), strOf(body.page) || undefined)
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
  throw new Error('接口不存在')
}
