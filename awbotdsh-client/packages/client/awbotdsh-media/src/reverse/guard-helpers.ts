/**
 * 视频提示词的硬性原则：从 video-code-studio 的提示词公式里提炼出的可执行检查。
 *
 * 这些规则不生成提示词，只检查与整理一段已写好的提示词，防止常见错误：
 * 抽象情绪词、包装层混入、多镜重复描述、换主体后动作不成立。
 */

/** 抽象表演词：只说情绪、不描述可见的微表情与动作。 */
const ABSTRACT_ACTING = [
  '开心', '高兴', '快乐', '难过', '悲伤', '愤怒', '生气', '震惊', '震撼', '惊讶', '紧张',
  '自信', '兴奋', '感动', '优雅', '酷炫', '高级感', '氛围感',
  'happy', 'sad', 'angry', 'excited', 'surprised', 'shocked', 'confident', 'emotional', 'cool', 'amazing',
] as const

/** 包装层关键词：字幕、花字、贴纸、角标属于后期叠加，不属于生成画面。 */
const PACKAGING = [
  '字幕', '花字', '贴纸', '角标', '水印', '标题字', '文字叠加',
  'subtitle', 'subtitles', 'caption', 'captions', 'sticker', 'watermark', 'lower third', 'text overlay',
] as const

/** 一条检查发现。 */
export interface PromptFinding {
  /** 规则名。 */
  readonly rule: 'abstract-acting' | 'packaging-in-prompt' | 'repeated-static-detail' | 'adaptation-conflict' | 'empty'
  /** 命中的原文片段或说明。 */
  readonly detail: string
  /** 建议的改法。 */
  readonly fix: string
  /** 命中的关键词（供界面高亮）；不是关键词命中时为空数组。 */
  readonly words: readonly string[]
}

/** 每种规则的一句话标题（中英双语，界面直接显示）。 */
export const PROMPT_RULE_TITLES: Readonly<Record<PromptFinding['rule'], { readonly zh: string; readonly en: string }>> = {
  'abstract-acting': { zh: '抽象表演词', en: 'Abstract acting words' },
  'packaging-in-prompt': { zh: '包装层混入提示词', en: 'Packaging inside the prompt' },
  'repeated-static-detail': { zh: '首帧已给仍重复静态描述', en: 'Repeats static detail of the first frame' },
  'adaptation-conflict': { zh: '换主体后动作不成立', en: 'Action does not fit the swapped subject' },
  empty: { zh: '提示词为空', en: 'Empty prompt' },
}

/** 检查参数。 */
export interface PromptCheckOptions {
  /** `image`：首帧图提示词；`video`：动态提示词。首帧已给时，动态提示词不应重复静态背景与服装。 */
  readonly kind: 'image' | 'video'
  /** 首帧图已提供（仅 video 有意义）：此时静态描述属于重复。 */
  readonly hasFirstFrame?: boolean
  /** 主体替换意图：原动作在新主体上是否物理成立。 */
  readonly adaptations?: ReadonlyArray<{ readonly at?: number; readonly source: string; readonly now: string; readonly why?: string }>
}

/** 命中的关键词（大小写不敏感，中文按子串）。 */
function hits (text: string, words: readonly string[]): string[] {
  const lower = text.toLowerCase()
  return words.filter(word => lower.includes(word.toLowerCase()))
}

/**
 * 检查一段提示词。
 * @param prompt - 已写好的提示词文本。
 * @param options - 检查类型与上下文。
 * @returns 发现的问题列表；空数组表示没有命中已知问题（不代表提示词一定好）。
 */
export function checkPrompt (prompt: string, options: PromptCheckOptions): PromptFinding[] {
  const findings: PromptFinding[] = []
  const text = prompt.trim()
  if (text === '') {
    findings.push({ rule: 'empty', detail: '提示词为空', fix: '先写清楚主体、动作、环境与镜头，再运行检查', words: [] })
    return findings
  }
  const abstract = hits(text, ABSTRACT_ACTING)
  if (abstract.length > 0) {
    findings.push({
      rule: 'abstract-acting',
      detail: `抽象表演词：${abstract.join('、')}`,
      words: abstract,
      fix: '改写成肉眼可见的微表情与肢体动作，例如「嘴角轻微上扬、眼尾挤出笑纹、右手缓慢抬起拂过衣领」，不随意放大动作幅度',
    })
  }
  const packaging = hits(text, PACKAGING)
  if (packaging.length > 0) {
    findings.push({
      rule: 'packaging-in-prompt',
      detail: `包装层内容：${packaging.join('、')}`,
      words: packaging,
      fix: '字幕、花字、贴纸、角标不要写进生成提示词：模型只生成干净底层画面，包装层在后期按时间轴叠加',
    })
  }
  if (options.kind === 'video' && options.hasFirstFrame === true) {
    const staticDetail = hits(text, ['背景是', '穿着', '服装是', '发型是', 'background is', 'wearing', 'outfit'])
    if (staticDetail.length > 0) {
      findings.push({
        rule: 'repeated-static-detail',
        detail: `首帧已提供，仍在重复静态描述：${staticDetail.join('、')}`,
        words: staticDetail,
        fix: '删掉重复的静态背景与服装描述，聚焦主体运动轨迹、镜头运镜、可见微表情变化、物理反馈与同期声音',
      })
    }
  }
  for (const adaptation of options.adaptations ?? []) {
    if (adaptation.now.trim() === '') {
      findings.push({
        rule: 'adaptation-conflict',
        detail: `第 ${adaptation.at ?? '?'} 秒的替换「${adaptation.source}」没有写改后的动作`,
        words: [],
        fix: '逐镜校验新主体有没有这个部件、当前状态允不允许、材质重量对不对，不成立就改写动作',
      })
    }
  }
  return findings
}

/** 换主体前的物理合理性检查项：逐条回答，未回答的算不成立。 */
export interface AdaptationCheck {
  /** 新主体有没有动作所需的部件（无口袋不能插兜）。 */
  readonly hasPart: boolean
  /** 新主体当前状态允不允许（闭合拉链扒不开）。 */
  readonly stateAllows: boolean
  /** 材质与重量是否匹配（厚羽绒不会像丝绸一样轻飘）。 */
  readonly materialFits: boolean
}

/**
 * 判断一个原动作能否直接套到新主体上。
 * @param check - 三项检查的回答。
 * @returns 成立与否，以及不成立时是哪几项。
 */
export function adaptationAllowed (check: AdaptationCheck): { readonly allowed: boolean; readonly failed: readonly string[] } {
  const failed: string[] = []
  if (!check.hasPart) failed.push('新主体没有这个部件')
  if (!check.stateAllows) failed.push('新主体当前状态不允许')
  if (!check.materialFits) failed.push('材质/重量不匹配')
  return { allowed: failed.length === 0, failed }
}
