/**
 * 日常工作的 REST 动作分发（挂在 /api/intelligent-work/daily/* 前缀下，宿主所有者鉴权由主路由负责）。
 * 界面用到的每个动作都在这里集中分支；文件下载（标书导出）由主路由直接写响应。
 */
import { strOf } from '../knowledge/narrow.ts'
import type { DailyService } from './service.ts'

function num(value: unknown): number {
  const parsed = Math.floor(Number(value) || 0)
  return parsed > 0 ? parsed : 0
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
    if (action === 'ppt/styles') return service.ppt.styles()
    if (action === 'ppt/projects') return service.ppt.list()
    if (action === 'ppt/project') return service.ppt.get(num(query.get('id')))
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
  if (action === 'ppt/project/create') return service.ppt.create(body)
  if (action === 'ppt/project/update') return service.ppt.update(num(body.id), body)
  if (action === 'ppt/project/remove') return service.ppt.remove(num(body.id))
  if (action === 'ppt/outline') return service.ppt.outline(num(body.id), body)
  if (action === 'ppt/outline/save') return service.ppt.saveOutline(num(body.id), body)
  if (action === 'ppt/slide/generate') return service.ppt.generateSlide(num(body.id), strOf(body.slideId), { prompt: body.prompt })
  if (action === 'ppt/generate-all') return service.ppt.generateAll(num(body.id))
  throw new Error('接口不存在')
}
