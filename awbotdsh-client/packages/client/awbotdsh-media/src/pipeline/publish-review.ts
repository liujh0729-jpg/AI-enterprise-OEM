/**
 * 发布前的文案与版式检查（熔合多个已熔炼模块，全部纯函数）。
 *
 * - 字数预算与 CTA 检查：`script-rules`；
 * - 配音稿整理与多人对话上限：`voice-rules`；
 * - 竖屏/横屏安全区、行宽与孤字、字号集合：`layout-rules`；
 * - 分镜提示词六项参数与口播字数上限：`shot-prompt`；
 * - 题材配乐/配色建议：`style-library`。
 *
 * 给「发布前检查」工具用：一次输入，汇总所有维度的可行动问题。
 */
import { findInducement, scriptBudget } from './script-rules.ts'
import { checkLabel, checkNoLeak, checkRedline } from './compliance-gates.ts'
import { validateDialogue, validateSpeechScript } from './voice-rules.ts'
import { checkLineWidth, fontSetCheck, orphanTail, safeAreaOf } from './layout-rules.ts'
import { spokenLimit } from './shot-prompt.ts'
import { suggestStyle } from './style-library.ts'

/** 一行的版面测量：文案、字号与最大宽度。 */
export interface LayoutLine {
  readonly text: string
  readonly fontSize: number
}

/** 检查输入。 */
export interface ReviewInput {
  readonly script: string
  readonly targetSeconds: number
  readonly orientation: 'vertical' | 'landscape'
  readonly lines: readonly LayoutLine[]
  /** 多段字幕/对白的时长（秒）。 */
  readonly shotDurations: readonly number[]
  /** 题材（匹配风格库时用）。 */
  readonly topic?: string
  /** AI 标识配置；缺省视为未配置（合规闸会拦）。 */
  readonly aiLabel?: { enabled: boolean; mode: 'overlay' | 'embed' | ''; durationSec: number; text: string }
  /** 画面叠加文字，用于导流检查。 */
  readonly overlayText?: string
}

/** 一个问题：维度、严重度与可行动说明。 */
export interface ReviewIssue {
  readonly area: '字数' | '口播' | '版式' | '分镜' | '合规'
  readonly severity: 'error' | 'warn'
  readonly message: string
}

/** 汇总结果。 */
export interface ReviewResult {
  readonly issues: ReviewIssue[]
  readonly passed: boolean
  /** 风格建议（给了题材时）。 */
  readonly style: ReturnType<typeof suggestStyle> | null
  /** 字数预算摘要。 */
  readonly budget: ReturnType<typeof scriptBudget>
}

/**
 * 执行发布前检查。
 * @param input - 文案、目标时长、画幅、版面行与分镜时长。
 */
export function reviewPublish(input: ReviewInput): ReviewResult {
  const issues: ReviewIssue[] = []
  const budget = scriptBudget(input.script, input.targetSeconds)
  if (budget.status === 'over') issues.push({ area: '字数', severity: 'error', message: budget.advice })
  const inducement = findInducement(input.script)
  if (inducement) issues.push({ area: '合规', severity: 'error', message: `含利益诱导表述：${inducement}` })
  // 六闸里的三闸：AI 标识、红线词、私域导流；另三闸（人设/质量/矩阵）需要额外上下文，留给合规检查器。
  const label = checkLabel(input.aiLabel ?? { enabled: false, mode: '', durationSec: 0, text: '' })
  if (!label.passed) issues.push({ area: '合规', severity: 'error', message: `AI 标识不完整：${label.detail}` })
  const redline = checkRedline(input.script)
  if (!redline.passed) issues.push({ area: '合规', severity: 'error', message: `红线词：${redline.hits.join('；')}` })
  const leak = checkNoLeak(input.script, input.overlayText ?? '')
  if (!leak.passed) issues.push({ area: '合规', severity: 'error', message: `私域导流：${leak.hits.join('；')}` })
  for (const message of validateSpeechScript(input.script)) issues.push({ area: '口播', severity: 'warn', message })
  const turns = input.script.split('\n').filter(Boolean).map((line, index) => ({ speaker: `旁白${index + 1}`, text: line }))
  const dialogue = validateDialogue(turns)
  for (const message of dialogue) issues.push({ area: '口播', severity: 'warn', message })
  const area = safeAreaOf(input.orientation)
  for (const line of input.lines) {
    const check = checkLineWidth(line.text, line.fontSize, input.orientation)
    if (!check.ok) issues.push({ area: '版式', severity: 'warn', message: `行宽 ${check.width}px 超过 ${check.limit}px（安全区宽 ${area.width}px）：${line.text.slice(0, 12)}` })
  }
  const fontSet = fontSetCheck(input.lines.map(line => line.fontSize))
  if (!fontSet.ok) issues.push({ area: '版式', severity: 'warn', message: fontSet.advice })
  const tail = orphanTail(input.lines.map(line => line.text))
  if (tail) issues.push({ area: '版式', severity: 'warn', message: `末行只有孤字「${tail}」：请调整断行` })
  input.shotDurations.forEach((seconds, index) => {
    const limit = spokenLimit(seconds)
    issues.push({ area: '分镜', severity: 'warn', message: `镜头 ${index + 1}（${seconds}s）口播上限 ${limit} 字` })
  })
  const style = input.topic === undefined ? null : suggestStyle(input.topic as Parameters<typeof suggestStyle>[0])
  return { issues, passed: !issues.some(issue => issue.severity === 'error'), style, budget }
}
