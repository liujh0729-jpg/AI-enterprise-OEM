import { AnalysisStore, type AnalysisRecord } from './analysis-store.ts'
import { parseJsonReply, type LlmRunner } from './llm.ts'
import type { TextSelection } from './types.ts'
import {
  buildFdeMessages,
  fdeIndustryLabel,
  fdeIndustryOf,
  normalizeFdeProfile,
  normalizeFdeResult,
} from './fde/public.ts'
import {
  buildFrameworkMessages,
  buildSynthesisMessages,
  consultingIndustryOf,
  normalizeConsultingInput,
  normalizeFrameworkResult,
  normalizeSynthesis,
  type FrameworkResult,
} from './consulting/public.ts'
import { CONSULTING_FRAMEWORKS } from './contracts.generated.ts'

/** AI-FDE 与咨询都是长文结构化产出：给足 token；超时由调用方 signal 控制。 */
const FDE_MAX_TOKENS = 14000
const CB_MAX_TOKENS = 6000
const CB_CONCURRENCY = 4
const SYN_MAX_TOKENS = 6000

const CONSULTING_KEYS = CONSULTING_FRAMEWORKS.map(item => item.key)

function objectOf(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as Record<string, unknown>
}

function parseObject(reply: string): Record<string, unknown> | null {
  try {
    return objectOf(parseJsonReply(reply))
  } catch {
    return null
  }
}

function selectionOf(body: Record<string, unknown>): TextSelection | null {
  const row = body.parserSelection
  if (!row || typeof row !== 'object') return null
  const entry = row as Record<string, unknown>
  const provider = typeof entry.provider === 'string' ? entry.provider.trim() : ''
  const model = typeof entry.model === 'string' ? entry.model.trim() : ''
  return provider && model ? { provider, model } : null
}

function summaryOf(row: AnalysisRecord): Record<string, unknown> {
  const result = row.result
  const overview = result && typeof result.overview === 'object' && result.overview !== null
    ? result.overview as Record<string, unknown>
    : {}
  return {
    id: row.id,
    companyName: row.companyName,
    industry: row.industry,
    industryLabel: fdeIndustryLabel(row.industry),
    status: row.status,
    readinessScore: Number(overview.readinessScore) || 0,
    oneLineDiagnosis: typeof overview.oneLineDiagnosis === 'string' ? overview.oneLineDiagnosis : '',
    overallScore: Number(overview.overallScore) || 0,
    oneLineSummary: typeof overview.oneLineSummary === 'string' ? overview.oneLineSummary : '',
    frameworkKeys: row.frameworkKeys,
    model: row.model,
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function detailOf(row: AnalysisRecord): Record<string, unknown> {
  return { ...summaryOf(row), profile: row.profile, result: row.result }
}

/**
 * FDE / 企业咨询的编排：提交 → 先落 running 记录 → 逐模型调宿主模型 → 归一化 → 落成功/失败。
 * 数据全部留在本机（analyses.json），不经过企业平台。
 */
export class InsightAnalysisService {
  constructor(
    private readonly store: AnalysisStore,
    private readonly llm: LlmRunner,
  ) {}

  async fdeAnalyze(body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const profile = normalizeFdeProfile(body)
    const industry = fdeIndustryOf(profile)
    const preferred = selectionOf(body)
    const created = await this.store.create({
      kind: 'fde',
      companyName: (profile.companyName ?? '').slice(0, 200),
      industry,
      profile,
      frameworkKeys: [],
    })
    try {
      const messages = buildFdeMessages(profile)
      const reply = await this.llm.complete({ ...messages, maxTokens: FDE_MAX_TOKENS, signal }, preferred)
      const parsed = parseObject(reply)
      const result = parsed ? normalizeFdeResult(parsed) : null
      if (!result) throw new Error('模型返回的分析结果不完整，请重试，或到「设置 → 模型」更换更强的文本模型')
      const updated = await this.store.update(created.id, {
        status: 'success',
        result: result,
        model: this.llm.selection(preferred).model,
        error: '',
      })
      return detailOf(updated)
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : 'AI-FDE 分析生成失败'
      await this.store.update(created.id, { status: 'failed', error: message.slice(0, 500) }).catch(() => undefined)
      throw error
    }
  }

  list(kind: AnalysisRecord['kind']): Record<string, unknown>[] {
    return this.store.list(kind).map(summaryOf)
  }

  detail(id: number): Record<string, unknown> {
    return detailOf(this.store.get(id))
  }

  async remove(id: number): Promise<{ id: number; deleted: true }> {
    return this.store.remove(id)
  }

  async consultingAnalyze(body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const input = normalizeConsultingInput(body, CONSULTING_KEYS)
    const industry = consultingIndustryOf(input.profile)
    const preferred = selectionOf(body)
    const created = await this.store.create({
      kind: 'consulting',
      companyName: (input.profile.companyName ?? '').slice(0, 200),
      industry,
      profile: input.profile,
      frameworkKeys: input.frameworks,
    })
    try {
      const frameworkResults = await this.runFrameworks(input.profile, input.frameworks, signal, preferred)
      const messages = buildSynthesisMessages(input.profile, input.frameworks, frameworkResults)
      const reply = await this.llm.complete({ ...messages, maxTokens: SYN_MAX_TOKENS, signal }, preferred)
      const parsed = parseObject(reply)
      const result = parsed ? normalizeSynthesis(parsed, frameworkResults) : null
      if (!result) throw new Error('模型返回的综合建议不完整，请重试')
      const updated = await this.store.update(created.id, {
        status: 'success',
        result: result,
        model: this.llm.selection(preferred).model,
        error: '',
      })
      return detailOf(updated)
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : '企业咨询分析生成失败'
      await this.store.update(created.id, { status: 'failed', error: message.slice(0, 500) }).catch(() => undefined)
      throw error
    }
  }

  /** 并发跑各模型分析，结果按用户勾选顺序返回，保证汇总输入稳定。 */
  private async runFrameworks(profile: Record<string, string>, frameworks: string[], signal?: AbortSignal, preferred?: TextSelection | null): Promise<FrameworkResult[]> {
    const queue = [...frameworks]
    const results: FrameworkResult[] = []
    const worker = async (): Promise<void> => {
      for (let key = queue.shift(); key; key = queue.shift()) {
        const messages = buildFrameworkMessages(profile, key)
        const reply = await this.llm.complete({ ...messages, maxTokens: CB_MAX_TOKENS, signal }, preferred)
        const parsed = parseObject(reply)
        const item = parsed ? normalizeFrameworkResult(parsed, key) : null
        if (!item) throw new Error(`「${key}」分析结果不完整，请重试，或更换更强的文本模型`)
        results.push(item)
      }
    }
    await Promise.all(Array.from({ length: Math.min(CB_CONCURRENCY, queue.length) }, () => worker()))
    return frameworks.map(key => results.find(item => item.key === key)).filter((item): item is FrameworkResult => Boolean(item))
  }
}
