/**
 * 提示词助手：用 prompt-master 技能的规则（正向/反向构建、平台语法、字段池）
 * 把用户草稿改写成更完整的生成提示词。规则手册随包在 skill-assets/prompt-master，
 * 入口按需读取单个文件，不把全部规则塞进上下文。
 * @module awbotdsh-media/prompt-assist
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { packageRoot } from '../package-root.js'
import type { LlmRunner } from '../llm.js'

/** 支持的助手动作。 */
export type PromptAssistAction = 'optimize' | 'negative' | 'adapt'

/** 助手请求。 */
export interface PromptAssistInput {
  action: PromptAssistAction
  text: string
  /** adapt 时的目标平台（MJ/SD/Flux/DALL-E/千问/豆包/即梦/可灵/通用）。 */
  platform?: string
  /** 风格偏好，如「写实摄影」「二次元插画」。 */
  style?: string
}

/** 助手结果：改写后的正向词与配套反向词。 */
export interface PromptAssistResult {
  prompt: string
  negative: string
}

/**
 * 规则手册目录：源码态在 `src/toolbox/`、打包后在 `lib/index.js`，层数不同，
 * 统一从包根解析 `<pkg>/skill-assets/prompt-master/references/`。
 */
function referenceRoot(): string {
  return join(packageRoot(), 'skill-assets', 'prompt-master', 'references')
}

/** 读取一份规则手册；缺失时返回空串，不让助手整体失败。 */
function reference(path: string): string {
  try {
    return readFileSync(join(referenceRoot(), path), 'utf8').trim()
  } catch {
    return ''
  }
}

/** 平台名归一：界面上的中文/英文简称收敛成手册里的分组。 */
function platformGroup(platform: string): 'midjourney' | 'sd' | 'flux' | 'dalle' | 'zh' | 'video' {
  const value = platform.trim().toLowerCase()
  if (!value || value === '通用' || value === 'general' || value === 'auto') return 'zh'
  if (value.includes('mj') || value.includes('midjourney')) return 'midjourney'
  if (value.includes('sd') || value.includes('stable')) return 'sd'
  if (value.includes('flux')) return 'flux'
  if (value.includes('dall')) return 'dalle'
  if (value.includes('视频') || value.includes('video') || value.includes('sora') || value.includes('runway') || value.includes('可灵') || value.includes('kling') || value.includes('即梦')) return 'video'
  return 'zh'
}

/**
 * 执行一次助手动作：单次文本模型调用，输入是草稿 + 相关规则手册。
 * @param llm - 创作插件的模型运行器。
 * @param input - 动作、草稿与可选平台/风格。
 * @returns 改写后的正向词与反向词。
 */
export async function assistPrompt(llm: LlmRunner, input: PromptAssistInput): Promise<PromptAssistResult> {
  const text = input.text.trim()
  if (!text) throw new Error('请先填写提示词草稿')
  const group = platformGroup(input.platform ?? '')
  const positive = reference('rules/positive-build.md')
  const negative = reference('rules/negative-build.md')
  const syntax = reference('spec/platform-syntax.md')
  const fields = reference(group === 'video' ? 'spec/video-fields.md' : 'spec/image-fields.md')
  const style = input.style?.trim() ? `风格偏好：${input.style.trim()}。` : ''
  const platform = input.platform?.trim() ? `目标平台：${input.platform.trim()}（语法分组 ${group}）。` : '未指定平台，按国内通用平台语法。'
  const action = input.action === 'negative'
    ? '只生成反向提示词（10-25 组，去重），正向词原样返回。'
    : input.action === 'adapt'
      ? '按目标平台语法适配草稿：保留意图，只改表达与权重写法。'
      : '补全并优化草稿：保留用户原意，补齐缺失字段，避免膨胀。'
  const system = [
    '你是图片/视频生成提示词专家。',
    action, platform, style,
    '输出严格 JSON：{"prompt":"正向提示词","negative":"反向提示词"}，不要 Markdown 代码块，不要解释。',
    '规则参考（节选）：',
    positive ? `【正向构建】\n${positive.slice(0, 3500)}` : '',
    negative ? `【反向构建】\n${negative.slice(0, 2500)}` : '',
    syntax && input.action === 'adapt' ? `【平台语法】\n${syntax.slice(0, 3000)}` : '',
    fields ? `【字段池】\n${fields.slice(0, 2500)}` : '',
  ].filter(Boolean).join('\n\n')
  const result = await llm.json<Partial<PromptAssistResult>>({
    system,
    user: `草稿：\n${text}`,
    maxTokens: 1200,
  })
  const prompt = typeof result.prompt === 'string' && result.prompt.trim() ? result.prompt.trim() : text
  const neg = typeof result.negative === 'string' ? result.negative.trim() : ''
  return { prompt, negative: neg }
}
