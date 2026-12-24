/**
 * 标书质量审查：投标文件（或其中章节）→ 合规 / 查重 / 核对三合一审查 → 评分与问题清单。
 * 对照招标文件要求，只用宿主模型，不依赖外部数据 API。
 * 结果回写标书项目的 review 字段（存 bid-projects.json），报告可单独导出。
 */
import type { LlmRunner } from '../llm.ts'
import { buildDocx, paragraphsFromMarkdown } from './docx.ts'
import type { BidIssue, BidProject, BidReviewResult } from './types.ts'

export const BID_REVIEW_PROMPT = [
  '你是资深评标专家与标书质量审查员。请对照招标文件要求，审查下面的投标文件，输出 JSON 对象（不要任何解释）：',
  '{',
  '  "score": 0-100 的综合得分,',
  '  "dimensions": [ { "name": "合规性|完整性|响应度|查重原创|一致性|排版规范", "score": 0-100, "note": "该维度说明" } ],',
  '  "issues": [ { "kind": "合规|查重|核对|一致性", "severity": "致命|严重|提示", "location": "章节或页码", "detail": "问题说明", "suggestion": "修改建议" } ],',
  '  "conclusion": "总体结论与优先修改顺序"',
  '}',
  '审查要点：',
  '- 合规：是否响应资格条件、格式要求、签章盖章、有效期、保证金、实质性条款，是否存在废标风险。',
  '- 查重：章节间或模板套话的重复、前后不一致的表述、明显的模板痕迹。',
  '- 核对：目录与正文标题、页码、响应点与评分点是否一一对应，附件与证明材料是否齐全，金额大小写是否一致。',
  '- 一致性：项目名称 / 编号 / 投标人名称 / 型号 / 金额在全文是否统一。',
  '只对有依据的问题报项，severity 按是否可能直接导致废标区分；没有问题就输出空数组。',
].join('\n')

export interface BidReviewDeps {
  llm: LlmRunner
}

/** 从模型回复里取 JSON 并归一成 BidReviewResult；失败返回 null。 */
export function parseBidReview(reply: string): Omit<BidReviewResult, 'createdAt'> | null {
  const raw = reply.trim()
  const candidates: string[] = []
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) candidates.push(fenced[1].trim())
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(raw.slice(start, end + 1))
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object') continue
      const score = Math.min(100, Math.max(0, Math.round(Number(parsed.score) || 0)))
      const dimensions = Array.isArray(parsed.dimensions)
        ? parsed.dimensions.map((item) => {
          const row = item && typeof item === 'object' ? item as Record<string, unknown> : {}
          return {
            name: typeof row.name === 'string' ? row.name.slice(0, 60) : '',
            score: Math.min(100, Math.max(0, Math.round(Number(row.score) || 0))),
            note: typeof row.note === 'string' ? row.note.slice(0, 1000) : '',
          }
        }).filter(item => item.name)
        : []
      const issues: BidIssue[] = Array.isArray(parsed.issues)
        ? parsed.issues.map((item): BidIssue => {
          const row = item && typeof item === 'object' ? item as Record<string, unknown> : {}
          const severity: BidIssue['severity'] = row.severity === '致命' || row.severity === '提示' ? row.severity : '严重'
          return {
            kind: typeof row.kind === 'string' && row.kind ? row.kind.slice(0, 40) : '合规',
            severity,
            location: typeof row.location === 'string' ? row.location.slice(0, 200) : '',
            detail: typeof row.detail === 'string' ? row.detail.slice(0, 2000) : '',
            suggestion: typeof row.suggestion === 'string' ? row.suggestion.slice(0, 1000) : '',
          }
        }).filter(item => item.detail)
        : []
      const rank = { 致命: 0, 严重: 1, 提示: 2 } as const
      issues.sort((a, b) => rank[a.severity] - rank[b.severity])
      return {
        score,
        dimensions,
        issues,
        conclusion: typeof parsed.conclusion === 'string' ? parsed.conclusion.slice(0, 4000) : '',
      }
    } catch {
      continue
    }
  }
  return null
}

/** 标书全文的 Markdown（含招标要点），供审查与导出。 */
export function bidMarkdown(project: BidProject): string {
  return [
    `# ${project.title}`,
    project.requirements ? `> 招标要点：${project.requirements.replace(/\n/g, ' ').slice(0, 500)}` : '',
    '',
    ...project.sections.map(section => [
      `${'#'.repeat(Math.min(6, section.level + 1))} ${section.title}`,
      '',
      section.content || '（本章尚未生成）',
      '',
    ].join('\n')),
  ].filter(part => part !== '').join('\n')
}

export class BidReviewer {
  constructor(private readonly deps: BidReviewDeps) {}

  /**
   * 审查一个标书项目：对照招标要求逐项检查并回写 review。
   * 纯审查逻辑放在这里，回写由 BidService.review 负责。
   */
  async review(project: BidProject, signal?: AbortSignal): Promise<BidReviewResult> {
    const markdown = bidMarkdown(project)
    if (!project.sections.some(section => section.content.trim())) {
      throw new Error('标书还没有已生成的章节内容，无法审查')
    }
    const reply = await this.deps.llm.complete({
      system: BID_REVIEW_PROMPT,
      user: [
        '招标文件要求（节选）：',
        (project.tenderText || '（未提供招标原文）').slice(0, 40_000),
        project.requirements ? `已抽取的招标要点：\n${project.requirements.slice(0, 4000)}` : '',
        '投标文件全文：',
        markdown.slice(0, 120_000),
      ].filter(Boolean).join('\n\n'),
      maxTokens: 6000,
      signal,
    })
    const parsed = parseBidReview(reply)
    if (!parsed) throw new Error('模型没有返回可解析的审查结果，请重试')
    return { ...parsed, createdAt: new Date().toISOString() }
  }
}

const SEVERITY_MARK: Record<string, string> = { 致命: '🔴', 严重: '🟠', 提示: '🔵' }

/** 标书审查报告的 Markdown 全文。 */
export function bidReviewMarkdown(project: BidProject): string {
  const review = project.review
  if (!review) return `# ${project.title}\n\n（尚无审查结果）`
  const dimensions = review.dimensions.map(item => `- **${item.name}**：${item.score} 分${item.note ? ` — ${item.note}` : ''}`)
  const issues = review.issues.map(item => [
    `### ${SEVERITY_MARK[item.severity] ?? ''} ${item.severity}｜${item.kind}${item.location ? `｜${item.location}` : ''}`,
    item.detail,
    item.suggestion ? `> 建议：${item.suggestion}` : '',
    '',
  ].filter(Boolean).join('\n'))
  return [
    `# ${project.title} · 标书质量审查报告`,
    '',
    `- 综合得分：${review.score} / 100`,
    `- 生成时间：${review.createdAt}`,
    project.model ? `- 使用模型：${project.model}` : '',
    '',
    '## 一、分维度得分',
    dimensions.length ? dimensions.join('\n') : '（未给出）',
    '',
    '## 二、问题清单',
    issues.length ? issues.join('\n') : '（未发现问题）',
    '## 三、总体结论',
    review.conclusion || '（未给出）',
    '',
  ].filter(part => part !== '').join('\n')
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/**
 * 把标题收敛成可跨平台的导出文件名主干：替换非法与控制字符，去掉结尾点/空格，避开 Windows 保留设备名。
 * @param title - 标题。
 * @param fallback - 标题清理后为空时的回退名。
 * @returns 安全的文件名主干。
 */
export function safeExportName (title: string, fallback = '标书'): string {
  const cleaned = title
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!cleaned) return fallback
  const device = cleaned.split('.')[0] ?? ''
  return WINDOWS_RESERVED.test(device) ? `_${cleaned}` : cleaned
}

/** 导出标书审查报告：Markdown 或 Word。 */
export function exportBidReview(project: BidProject, format: string): { filename: string; type: string; body: string | Uint8Array } {
  if (!project.review) throw new Error('该项目还没有审查结果，请先审查')
  const markdown = bidReviewMarkdown(project)
  const safe = safeExportName(project.title)
  if (format === 'word' || format === 'docx') {
    return {
      filename: `${safe}-质量审查报告.docx`,
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      body: buildDocx(paragraphsFromMarkdown(markdown), `${project.title} 标书质量审查报告`),
    }
  }
  return { filename: `${safe}-质量审查报告.md`, type: 'text/markdown; charset=utf-8', body: markdown }
}
