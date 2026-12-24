import type { ToolExecutor } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun } from '../run.js'
import { parseJsonReply } from '../../llm.js'
import { combineScores, DIMENSION_RUBRIC, gradeOf, NOVEL_DIMENSIONS, proseMetrics, proseScore, type NovelDimensionId } from '../../pipeline/novel-rubric.js'
import { text, uploads } from './shared.js'

const DIMENSION_IDS = NOVEL_DIMENSIONS.map(dimension => dimension.id)

/** 从模型回复里取各维 10 分制得分；缺失的维度退回 5 分并注明。 */
function parseDimensionScores(raw: string): { scores: Record<NovelDimensionId, number>; missing: string[] } {
  const parsed = parseJsonReply(raw)
  const record = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  const scores = {} as Record<NovelDimensionId, number>
  const missing: string[] = []
  for (const id of DIMENSION_IDS) {
    const value = Number(record[id])
    if (Number.isFinite(value) && value >= 0 && value <= 10) scores[id] = value
    else { scores[id] = 5; missing.push(id) }
  }
  return { scores, missing }
}

/**
 * 小说评分：六维 100 分，附等级、评语与去 AI 味检查。
 *
 * 熔炼自 novel-evaluator：文笔维度用本地确定性指标（AI 味短语、长句占比、副词密度），
 * 其余五维由 DSH 文本模型按维度标准打分；没有模型时只给本地指标与文笔分。
 */
async function runNovelEvaluate(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const files = uploads(input.source_file)
  const first = files[0]
  const source = first !== undefined ? (await run.read(first.relative)).toString('utf8') : text(input.text)
  if (!source.trim()) throw new Error('请粘贴小说正文，或上传 .txt/.md 文件')
  const model = text(input.model)
  // 长文只评前 30000 字，避免一次塞爆上下文；在结果里如实说明。
  const LIMIT = 30000
  const excerpt = [...source].slice(0, LIMIT).join('')
  const truncated = [...source].length > LIMIT
  run.progress(0, 3, '统计文笔指标')
  const metrics = proseMetrics(excerpt)
  const proseLocal = proseScore(metrics)
  let scores: Record<NovelDimensionId, number> | null = null
  let missing: string[] = []
  if (model) {
    run.progress(1, 3, '模型按六维打分')
    try {
      const raw = await run.text({
        system: '你是严谨的小说评审。只输出 JSON。',
        user: [
          '按 10 分制给下面小说打分，六个维度各一个数字：',
          ...NOVEL_DIMENSIONS.map(dimension => `${dimension.id}（${dimension.label}）：${DIMENSION_RUBRIC[dimension.id].map(row => `${row.range} ${row.text}`).join('；')}`),
          `参考：本地文笔指标估算 ${proseLocal}/10（AI 味短语每万字 ${metrics.aiTellPer10k} 次，长句占比 ${metrics.longSentenceRatio}）。`,
          '输出严格 JSON：{"plot":7.5,"character":8,"prose":6.5,"world":7,"emotion":8,"innovation":6,"comments":"一句话总体评价","strengths":["..."],"suggestions":["..."]}',
          '',
          truncated ? `（以下为前 ${LIMIT} 字）` : '',
          excerpt,
        ].filter(Boolean).join('\n'),
        ...(model ? { model } : {}),
      })
      const parsed = parseDimensionScores(raw)
      scores = parsed.scores
      missing = parsed.missing
      // 文笔以本地可复现指标为准，模型分只作参考。
      scores.prose = proseLocal
      const reply = parseJsonReply(raw) as Record<string, unknown> | null
      run.log(`模型评价：${typeof reply?.comments === 'string' ? reply.comments : '（无评语）'}`)
    } catch (error) {
      run.log(`模型评分失败，只给本地指标：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  run.progress(2, 3, '汇总')
  const combined = scores ? combineScores(scores) : null
  const grade = combined ? gradeOf(combined.total) : null
  const report = await run.save(`novel-eval-${Date.now().toString(36)}.json`, Buffer.from(JSON.stringify({ metrics, proseLocal, scores, combined, grade, truncated }, null, 2), 'utf8'))
  run.progress(3, 3, '完成')
  return {
    chars: metrics.chars,
    truncated,
    prose_metrics: metrics,
    prose_score: proseLocal,
    dimension_scores: scores,
    missing_dimensions: missing,
    total: combined?.total ?? null,
    breakdown: combined?.breakdown ?? [],
    grade: grade?.grade ?? null,
    grade_text: grade?.text ?? null,
    report,
  }
}

/** 小说六维评分：文笔本地统计，其余维度走文本模型。 */
export const novelEvaluateExecutor: ToolExecutor = {
  fields: [
    { key: 'source_file', type: 'upload', multiple: false, label: { zh: '小说文件（.txt/.md，可选）', en: 'Novel file (.txt/.md, optional)' } },
    { key: 'text', type: 'textarea', label: { zh: '或粘贴正文', en: 'Or paste the text' }, hint: { zh: '超过 3 万字只评前 3 万字，并在结果里注明。', en: 'Texts over 30k characters are evaluated on the first 30k, noted in the result.' } },
    { key: 'model', type: 'model', modelKind: 'text', required: false, label: { zh: '评审模型（可选）', en: 'Review model (optional)' }, hint: modelFieldHint() },
  ],
  run: runNovelEvaluate,
}
