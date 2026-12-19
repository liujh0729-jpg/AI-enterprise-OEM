import { describe, expect, it, vi } from 'vitest'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { MarketingService } from '../../src/awb-marketing/service.ts'
import { marketingTools } from '../../src/awb-marketing/tools.ts'

const exec = {} as never

function stubService (): MarketingService {
  return Object.create(MarketingService.prototype) as MarketingService
}

const ADMIN_TOOLS = [
  'marketing_seo_admin',
  'marketing_acq_admin',
  'marketing_scrm_admin',
  'marketing_objection_admin',
]

function toolOf (tools: ToolDefinition[], name: string): ToolDefinition {
  const found = tools.find(tool => tool.name === name)
  if (!found) throw new Error(`tool missing: ${name}`)
  return found
}

/** 与 tool-surface 断言一致：必须同时含中文与英文段。 */
function hasBilingualDescription (description: string): boolean {
  if (!/[\u4e00-\u9fff]/.test(description)) return false
  return /英文[:：]\s*[A-Za-z]/.test(description) || /^[A-Za-z][\s\S]*中文[:：]/.test(description)
}

describe('marketing admin tools', () => {
  it('registers uniquely named admin tools', () => {
    const names = marketingTools(stubService()).map(tool => tool.name)
    expect(new Set(names).size).toBe(names.length)
    for (const name of ADMIN_TOOLS) expect(names).toContain(name)
  })

  it('describes every admin tool in both Chinese and English', () => {
    for (const tool of marketingTools(stubService()).filter(item => ADMIN_TOOLS.includes(item.name))) {
      expect({ name: tool.name, bilingual: hasBilingualDescription(tool.description) }).toEqual({ name: tool.name, bilingual: true })
    }
  })

  it('requires a project id for project-level SEO actions', async () => {
    const seo = toolOf(marketingTools(stubService()), 'marketing_seo_admin')
    await expect(seo.execute({ action: 'audit_run' }, exec)).rejects.toThrow('audit_run 需要 projectId')
  })

  it('requires a task id for acquisition task actions', async () => {
    const acq = toolOf(marketingTools(stubService()), 'marketing_acq_admin')
    await expect(acq.execute({ action: 'task_cancel' }, exec)).rejects.toThrow('task_cancel 需要 taskId')
  })

  it('requires an id for SCRM removal and an objection preset key', async () => {
    const tools = marketingTools(stubService())
    await expect(toolOf(tools, 'marketing_scrm_admin').execute({ action: 'contact_remove' }, exec)).rejects.toThrow('contact_remove 需要 id')
    await expect(toolOf(tools, 'marketing_objection_admin').execute({ action: 'preset_remove' }, exec)).rejects.toThrow('preset_remove 需要 key')
  })

  it('rejects malformed payloadJson', async () => {
    const seo = toolOf(marketingTools(stubService()), 'marketing_seo_admin')
    await expect(seo.execute({ action: 'project_save', payloadJson: '[1,2]' }, exec)).rejects.toThrow('payloadJson 必须是 JSON 对象')
    await expect(seo.execute({ action: 'project_save', payloadJson: '{bad' }, exec)).rejects.toThrow('payloadJson 不是合法 JSON')
  })

  it('rejects actions outside the declared enum for every admin tool', async () => {
    const tools = marketingTools(stubService())
    for (const name of ADMIN_TOOLS) {
      await expect(toolOf(tools, name).execute({ action: 'no_such_action' }, exec)).rejects.toThrow(/invalid arguments|未知/)
    }
  })


  it('dispatches SEO actions to the service with the project id merged in', async () => {
    const service = stubService()
    const save = vi.fn(async () => [{ id: 1, keyword: 'crm' }])
    const research = vi.fn(async () => [])
    const cluster = vi.fn(async () => [])
    const audit = vi.fn(async () => ({ id: 2 }))
    service.saveSeoKeywords = save as unknown as typeof service.saveSeoKeywords
    service.researchSeoKeywords = research
    service.clusterSeoKeywords = cluster
    service.runSeoAudit = audit as unknown as typeof service.runSeoAudit
    const seo = toolOf(marketingTools(service), 'marketing_seo_admin')
    const saved = await seo.execute({ action: 'keywords_save', projectId: 3, payloadJson: '{"keywords":[{"keyword":"crm"}]}' }, exec) as string
    expect(JSON.parse(saved)).toEqual([{ id: 1, keyword: 'crm' }])
    expect(save).toHaveBeenCalledWith({ keywords: [{ keyword: 'crm' }], projectId: 3 })
    await seo.execute({ action: 'keywords_research', projectId: 3, model: 'm1', payloadJson: '{"seed":"crm"}' }, exec)
    expect(research).toHaveBeenCalledWith({ seed: 'crm', projectId: 3, model: 'm1' })
    await seo.execute({ action: 'keywords_cluster', projectId: 3 }, exec)
    expect(cluster).toHaveBeenCalledWith(3)
    await seo.execute({ action: 'audit_run', payloadJson: '{"projectId":4,"maxPages":5}' }, exec)
    expect(audit).toHaveBeenCalledWith({ projectId: 4, maxPages: 5 })
  })

  it('dispatches acquisition actions with kind and model', async () => {
    const service = stubService()
    const start = vi.fn(async () => ({ id: 9 }))
    const score = vi.fn(async () => ({ id: 1, intentScore: 80 }))
    const importPrompt = vi.fn(async () => ({ created: 1, duplicate: 0, parsed: 1 }))
    service.startAcqTask = start as unknown as typeof service.startAcqTask
    service.scoreAcqLead = score as unknown as typeof service.scoreAcqLead
    service.importAcqLeadsByPrompt = importPrompt
    const acq = toolOf(marketingTools(service), 'marketing_acq_admin')
    const started = await acq.execute({ action: 'task_start', kind: 'LEAD_IMPORT', payloadJson: '{"prompt":"客户","channelKeys":["google"]}' }, exec) as string
    expect(JSON.parse(started)).toEqual({ id: 9 })
    expect(start).toHaveBeenCalledWith('LEAD_IMPORT', { prompt: '客户', channelKeys: ['google'], model: undefined })
    await acq.execute({ action: 'lead_score', id: 1, model: 'm2' }, exec)
    expect(score).toHaveBeenCalledWith(1, 'm2')
    await acq.execute({ action: 'leads_import_prompt', payloadJson: '{"prompt":"上海 SaaS"}' }, exec)
    expect(importPrompt).toHaveBeenCalledWith('上海 SaaS', undefined)
  })

  it('dispatches SCRM actions and keeps the explicit id', async () => {
    const service = stubService()
    const review = vi.fn(async (body: Record<string, unknown>) => body)
    const check = vi.fn(() => ({ blocked: false, replaced: 'hi', hits: [] }))
    service.reviewScrmMass = review as unknown as typeof service.reviewScrmMass
    service.checkScrmText = check
    const scrm = toolOf(marketingTools(service), 'marketing_scrm_admin')
    await scrm.execute({ action: 'mass_review', id: 5, payloadJson: '{"decision":"approve"}' }, exec)
    expect(review).toHaveBeenCalledWith({ decision: 'approve', id: 5 })
    const checked = await scrm.execute({ action: 'text_check', payloadJson: '{"text":"hi"}' }, exec) as string
    expect(JSON.parse(checked)).toEqual({ blocked: false, replaced: 'hi', hits: [] })
    expect(check).toHaveBeenCalledWith({ text: 'hi' })
  })

  it('dispatches objection search and record push', async () => {
    const service = stubService()
    const search = vi.fn(() => ({ records: [] }))
    const push = vi.fn(async () => ({ ok: true }))
    service.searchObjectionRecords = search
    service.pushObjectionRecord = push
    const objection = toolOf(marketingTools(service), 'marketing_objection_admin')
    const found = await objection.execute({ action: 'records_search', payloadJson: '{"q":"预算","stage":"价格"}' }, exec) as string
    expect(JSON.parse(found)).toEqual({ records: [] })
    expect(search).toHaveBeenCalledWith({ q: '预算', stage: '价格' })
    await objection.execute({ action: 'record_push', id: 7, payloadJson: '{"channel":"wecom"}' }, exec)
    expect(push).toHaveBeenCalledWith(7, { channel: 'wecom' })
  })

  it('does not echo credentials from push configuration', async () => {
    const service = stubService()
    service.saveObjectionPushConfig = vi.fn(async () => ({ wecom: { configured: true, masked: 'https://qyapi…***' } }))
    const objection = toolOf(marketingTools(service), 'marketing_objection_admin')
    const result = await objection.execute({ action: 'push_config_save', payloadJson: '{"webhook":"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=secret"}' }, exec) as string
    expect(result).not.toContain('secret')
    expect(JSON.parse(result)).toEqual({ wecom: { configured: true, masked: 'https://qyapi…***' } })
  })
})
