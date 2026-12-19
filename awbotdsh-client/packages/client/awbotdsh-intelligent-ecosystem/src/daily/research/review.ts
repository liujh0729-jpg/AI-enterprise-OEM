/**
 * 项目自检：让模型按五项标准审阅大纲、正文与实验结果，返回结构化报告。
 * 五项固定为证据、可复现、新颖性、正确性、表述。
 */
import type { LlmRunner } from '../../llm.ts'
import type { ResearchProject, ReviewItem, ReviewReport } from './types.ts'

/** 审阅项的中文名与判定要点；顺序即界面显示顺序。 */
export const REVIEW_CHECKS: ReadonlyArray<{ key: string; label: string; hint: string }> = [
  { key: 'evidence', label: '证据', hint: '结论是否有文献、数据或实验支撑，引用是否落到位' },
  { key: 'reproducible', label: '可复现', hint: '数据、脚本、命令与参数是否足以复现' },
  { key: 'novelty', label: '新颖性', hint: '相对已知工作是否有明确增量' },
  { key: 'correctness', label: '正确性', hint: '推导、数字与实验结论是否自洽' },
  { key: 'writing', label: '表述', hint: '结构、术语与图表说明是否规范' },
]

export const REVIEW_PROMPT = [
  '你是严格的论文审稿人。请审阅下面的科研项目材料，逐项给出结论。',
  '输出 JSON 对象：{ "score": 0-100 的整数, "summary": "总体评价（不超过 300 字）", "items": [ { "key": "evidence|reproducible|novelty|correctness|writing", "ok": true|false, "note": "问题或改进建议" } ] }。',
  '五项必须齐全；ok 表示这一项是否达到可提交标准。只输出 JSON，不要解释。',
].join('\n')

/** 把项目材料压成审阅用的文本：大纲、已生成正文、文献与实验摘要。 */
export function reviewMaterial(project: ResearchProject): string {
  const outline = project.sections
    .map(section => `${'  '.repeat(section.level - 1)}- ${section.title}（${section.status}）`)
    .join('\n')
  const body = project.sections
    .filter(section => section.content)
    .map(section => `## ${section.title}\n${section.content.slice(0, 6000)}`)
    .join('\n\n')
  const literature = project.literature
    .slice(0, 30)
    .map(row => `- ${row.picked ? '[重点] ' : ''}${row.title}${row.url ? ` (${row.url})` : ''}`)
    .join('\n')
  const experiments = project.experiments
    .map(run => `- ${run.title}：${run.status}${run.exitCode === null ? '' : `（退出码 ${run.exitCode}）`}${run.artifacts.length ? `，产物 ${run.artifacts.join(', ')}` : ''}`)
    .join('\n')
  return [
    `项目：${project.title}（${project.field}，${project.kind}）`,
    `目标：${project.goal}`,
    project.seedText ? `种子材料：\n${project.seedText.slice(0, 4000)}` : '',
    outline ? `大纲：\n${outline}` : '大纲：（空）',
    body ? `正文：\n${body}` : '正文：（尚未生成）',
    literature ? `文献：\n${literature}` : '文献：（未检索）',
    experiments ? `实验：\n${experiments}` : '实验：（未运行）',
  ].filter(Boolean).join('\n\n')
}

/** 归一化模型返回的审阅报告：分数落在 0-100，五项固定齐全，缺项按未通过记。 */
export function normalizeReview(raw: unknown): ReviewReport {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const score = Math.min(100, Math.max(0, Math.round(Number(input.score) || 0)))
  const summary = typeof input.summary === 'string' ? input.summary.trim().slice(0, 1000) : ''
  const rows = Array.isArray(input.items) ? input.items : []
  const given = new Map<string, ReviewItem>()
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const key = typeof row.key === 'string' ? row.key.trim().toLowerCase() : ''
    if (!REVIEW_CHECKS.some(check => check.key === key) || given.has(key)) continue
    given.set(key, {
      key,
      ok: row.ok === true,
      note: typeof row.note === 'string' ? row.note.trim().slice(0, 800) : '',
    })
  }
  return {
    score,
    summary,
    items: REVIEW_CHECKS.map(check => given.get(check.key) ?? { key: check.key, ok: false, note: '模型未返回该项结论' }),
  }
}

/**
 * 对项目做一次模型自检。
 * @returns 归一化后的报告。
 */
export async function reviewProject(llm: LlmRunner, project: ResearchProject, signal?: AbortSignal): Promise<ReviewReport> {
  const reply = await llm.complete({
    system: REVIEW_PROMPT,
    user: reviewMaterial(project),
    maxTokens: 2500,
    signal,
  })
  return normalizeReview(parseReviewJson(reply))
}

/** 从回复里取 JSON 对象：容忍代码块与前后解释。 */
export function parseReviewJson(reply: string): unknown {
  const raw = reply.trim()
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = [fenced?.[1]?.trim(), raw].filter((item): item is string => Boolean(item))
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(raw.slice(start, end + 1))
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown
    } catch {
      continue
    }
  }
  throw new Error('模型没有返回合法的审阅 JSON，请重试')
}
