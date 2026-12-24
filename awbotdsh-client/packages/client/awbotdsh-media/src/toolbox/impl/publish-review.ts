import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { reviewPublish, type LayoutLine } from '../../pipeline/publish-review.js'
import { oneOf, text } from './shared.js'

/** 解析版面行：每行「字号|文案」或纯文案（默认字号 48）。 */
export function parseLayoutLines(raw: string): LayoutLine[] {
  return raw.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).map((line) => {
    const match = /^(\d{1,3})\s*[|｜]\s*(.+)$/u.exec(line)
    if (match) return { fontSize: Number(match[1]), text: match[2] ?? '' }
    return { fontSize: 48, text: line }
  })
}

/**
 * 发布前检查：字数预算、口播规范、版面安全区/行宽/孤字/字号集合、分镜口播上限、利益诱导。
 *
 * 熔炼自 script-rules / voice-rules / layout-rules / shot-prompt / style-library，
 * 全部本地计算，不需要任何模型。
 */
async function runPublishReview(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const script = text(input.script)
  if (!script) throw new Error('请粘贴口播/文案正文')
  const targetSeconds = Math.max(5, Math.min(600, Number(input.targetSeconds) || 60))
  const orientation = oneOf(input.orientation, ['vertical', 'landscape'] as const, 'vertical')
  const lines = parseLayoutLines(text(input.lines))
  const shotDurations = text(input.shotDurations).split(/[,，\s]+/u).map(Number).filter(value => Number.isFinite(value) && value > 0)
  const topic = text(input.topic)
  run.progress(0, 1, '汇总检查')
  const result = reviewPublish({ script, targetSeconds, orientation, lines, shotDurations, ...(topic ? { topic } : {}) })
  run.progress(1, 1, '完成')
  return {
    passed: result.passed,
    budget: result.budget,
    issues: result.issues,
    errors: result.issues.filter(issue => issue.severity === 'error').length,
    warnings: result.issues.filter(issue => issue.severity === 'warn').length,
    style: result.style,
  }
}

/** 发布前检查：一次汇总文案、版式、分镜与合规问题。 */
export const publishReviewExecutor: ToolExecutor = {
  fields: [
    { key: 'script', type: 'textarea', label: { zh: '口播/文案', en: 'Script' } },
    { key: 'targetSeconds', type: 'number', defaultValue: 60, min: 5, max: 600, step: 5, label: { zh: '目标时长（秒）', en: 'Target duration (s)' } },
    {
      key: 'orientation', type: 'select', defaultValue: 'vertical', label: { zh: '画幅', en: 'Orientation' },
      options: [{ value: 'vertical', label: { zh: '竖屏 9:16', en: 'Vertical 9:16' } }, { value: 'landscape', label: { zh: '横屏 16:9', en: 'Landscape 16:9' } }],
    },
    { key: 'lines', type: 'textarea', label: { zh: '版面行（可选）', en: 'Layout lines (optional)' }, placeholder: { zh: '每行：字号|文案，或纯文案\n72|标题在这\n32|副标题', en: 'Per line: size|text, or plain text\n72|Title\n32|Subtitle' }, hint: { zh: '用于检查行宽、孤字与字号集合。', en: 'Checks line width, orphan tails and the font-size set.' } },
    { key: 'shotDurations', type: 'text', label: { zh: '分镜时长（秒，逗号分隔）', en: 'Shot durations (s, comma separated)' }, placeholder: { zh: '5, 8, 4.5', en: '5, 8, 4.5' } },
    {
      key: 'topic', type: 'select', defaultValue: '', label: { zh: '题材（可选，给配乐/配色建议）', en: 'Topic (optional, style advice)' },
      options: [
        { value: '', label: { zh: '不给', en: 'None' } },
        { value: 'tutorial', label: { zh: '教程', en: 'Tutorial' } },
        { value: 'news', label: { zh: '资讯', en: 'News' } },
        { value: 'opinion', label: { zh: '观点', en: 'Opinion' } },
        { value: 'ranking', label: { zh: '榜单', en: 'Ranking' } },
        { value: 'story', label: { zh: '故事', en: 'Story' } },
        { value: 'business', label: { zh: '商业', en: 'Business' } },
      ],
    },
  ],
  run: runPublishReview,
}
