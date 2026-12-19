/**
 * 视频逆向与创作方法论的 agent 工具：提示词检查、画面制作方式判定与工具箱体检。
 *
 * 这里不搬运上游的技能目录：手册里的分类法、提示词公式与判别规则被提炼成
 * 可执行的检查（{@link checkPrompt}、{@link classifyShot}），以工具形式交给 Agent。
 * 输出都是有界文本，且不含任何密钥值。
 *
 * 注册由 `src/index.ts` 完成（这里只导出定义数组），与相邻的
 * `dramaTools` / `toolboxTools` / `vectcutTools` 同一形状。
 *
 * @module reverse/tools
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { checkPrompt, type PromptCheckOptions } from './guard-helpers.js'
import { classifyShot, type ShotSignals } from './visual-class.js'
import { formatToolbox, toolboxReport } from './toolbox-report.js'

const tool: typeof defineTool = defineTool

const output = {
  schema: { type: 'string' } as const,
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
} as const

function text (args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value.trim() : ''
}

function number (args: Record<string, unknown>, key: string): number | undefined {
  const value = Number(args[key])
  return args[key] === undefined || args[key] === '' || !Number.isFinite(value) ? undefined : value
}

/** 从参数里收集真正给出的数值信号：exactOptionalPropertyTypes 下不能把 undefined 赋给可选字段。 */
function signals (args: Record<string, unknown>): ShotSignals {
  const out: Record<string, number | string[]> = {}
  for (const key of ['unchangedRatio', 'flatShare', 'colorCount', 'repeatFrameRatio', 'repeatPeriod', 'fps', 'noiseSigma', 'temporalNoise', 'inlierRatio', 'residualPx'] as const) {
    const value = number(args, key)
    if (value !== undefined) out[key] = value
  }
  if (Array.isArray(args.seen)) {
    const seen = args.seen.filter((item): item is string => typeof item === 'string')
    if (seen.length > 0) out.seen = seen
  }
  return out as ShotSignals
}

/**
 * 构造视频逆向的三个工具定义。
 * @param _service - 创作服务（保留参数以对齐相邻工具工厂；这些工具只用包内资源与本机环境）。
 * @returns 可直接 `ctx.tools.register` 的工具定义。
 */
export function reverseTools (_service?: unknown): ToolDefinition[] {
  return [
    tool({
      name: 'creation_prompt_check',
      description: '检查一段视频/图片生成提示词是否符合通行写法：抽象表演词（只说“开心/震撼”）、混入字幕贴纸等包装层、首帧已给却重复静态描述、换主体后动作不成立。只报告问题与改法，不代替检查人的判断。'
        + ' Review a video or image generation prompt for common mistakes: abstract acting words, packaging (subtitles, stickers) mixed into the prompt, repeated static detail when a first frame is supplied, and actions that no longer fit a swapped subject. Reports problems and fixes only.',
      parameters: {
        prompt: { type: 'string', required: true, description: '要检查的提示词文本' },
        kind: { type: 'string', enum: ['image', 'video'], description: 'image 首帧图提示词 / video 动态提示词（默认 video）' },
        hasFirstFrame: { type: 'boolean', description: 'kind=video 时首帧图是否已提供：是则静态背景/服装描述属于重复' },
        adaptations: {
          type: 'array',
          description: '换主体改编：每条 {at?, source, now, why?}，source 是原动作、now 是改后动作',
          items: { type: 'object', additionalProperties: true },
        },
      },
      output,
      async execute (rawArgs: Record<string, unknown>) {
        const args = rawArgs ?? {}
        const prompt = text(args, 'prompt')
        const kind = text(args, 'kind') === 'image' ? 'image' : 'video'
        const adaptations = Array.isArray(args.adaptations)
          ? args.adaptations.flatMap((item) => {
            if (typeof item !== 'object' || item === null) return []
            const row = item as Record<string, unknown>
            return [{
              ...(typeof row.at === 'number' ? { at: row.at } : {}),
              source: typeof row.source === 'string' ? row.source : '',
              now: typeof row.now === 'string' ? row.now : '',
              ...(typeof row.why === 'string' ? { why: row.why } : {}),
            }]
          })
          : undefined
        const options: PromptCheckOptions = {
          kind,
          ...(args.hasFirstFrame === true ? { hasFirstFrame: true } : {}),
          ...(adaptations === undefined ? {} : { adaptations }),
        }
        const findings = checkPrompt(prompt, options)
        if (findings.length === 0) return '未发现已知问题。注意：这只说明没有命中规则，不代表提示词一定好。'
        return [
          `发现 ${findings.length} 个问题：`,
          ...findings.map((finding, index) => `${index + 1}. [${finding.rule}] ${finding.detail}\n   改法：${finding.fix}`),
        ].join('\n')
      },
    }),
    tool({
      name: 'creation_visual_class',
      description: '按可测画面信号（逐像素不变比例、平坦色块占比、用色数、重复帧、噪声、刚体变换残差）与看图所见，判定一个镜头的画面制作方式（实拍 / AI 视频 / 数字人 / 3D / 代码渲染 / 录屏 / 静态图推拉 / 静帧 / 2D 动画 / 定格 / 影视片段），给出置信度、带数值的依据、复刻路线与未知项。'
        + ' Classify how one shot was made from measurable signals and what you saw when looking: one of 11 production classes with confidence, numeric evidence, a remake route and the unknowns. Animation classes still need looking at pictures.',
      parameters: {
        unchangedRatio: { type: 'number', description: '逐像素不变比例 0–1' },
        flatShare: { type: 'number', description: '平坦色块占比 0–1' },
        colorCount: { type: 'integer', description: '不同颜色数' },
        repeatFrameRatio: { type: 'number', description: '重复帧比例 0–1' },
        repeatPeriod: { type: 'integer', description: '重复帧周期' },
        fps: { type: 'number', description: '源帧率' },
        noiseSigma: { type: 'number', description: '噪声 σ（0–255 灰阶）' },
        temporalNoise: { type: 'number', description: '时域噪声' },
        inlierRatio: { type: 'number', description: '整帧刚体变换内点率 0–1' },
        residualPx: { type: 'number', description: '刚体变换残差（px）' },
        seen: {
          type: 'array', items: { type: 'string' },
          description: '看图所见标签：hud, gameplay, screenshot, ui, actor, series, film, bones, character-acting, real-material, clay, face-fixed, lip-driven, ai-artifacts, fingers-morph, text-garbled, geometry-stable, smooth-gradient, glow-field, particles；AI 二次加工：face-flicker, lip-mismatch, style-drift, outfit-flicker, edge-halo, object-flicker, over-smooth-skin',
        },
      },
      output,
      async execute (rawArgs: Record<string, unknown>) {
        const verdict = classifyShot(signals(rawArgs ?? {}))
        return [
          `画面制作方式：${verdict.visualClass}（置信度 ${verdict.confidence}）`,
          ...(verdict.aiEdits === undefined ? [] : [`疑似 AI 二次加工：${verdict.aiEdits.join('、')}`]),
          `依据：${verdict.evidence.length === 0 ? '（无）' : ''}`,
          ...verdict.evidence.map(item => `- ${item}`),
          `复刻路线：${verdict.route}`,
          `未知：${verdict.unknown.length === 0 ? '（无）' : ''}`,
          ...verdict.unknown.map(item => `- ${item}`),
        ].join('\n')
      },
    }),
    tool({
      name: 'reverse_toolbox',
      description: '体检本机的视频工具箱：ffmpeg / ffprobe 是否可用及版本、可选的感知工具（OCR、语音识别、图像/音频处理）、本地模型运行器，以及已设置的 provider 密钥名称（只报名字，绝不读取值）。不联网。'
        + ' Inspect this computer’s video toolbox: whether ffmpeg and ffprobe exist (and their versions), optional perception tools, local model runners and which provider key NAMES are set (names only, never values). No network.',
      parameters: {},
      output,
      async execute () {
        return formatToolbox(await toolboxReport())
      },
    }),
  ]
}
