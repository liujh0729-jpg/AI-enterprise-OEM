/**
 * 拆解预设：四套常用模板（口播精校、爆款结构、分镜脚本、跨平台改写）。
 *
 * 提示词全部为本项目自写，只描述通用创作方法，不引用任何第三方产品的文案或品牌。
 * 模板里 `{text}` 是待拆解的文案，`{extra}` 是用户附加的补充指令。
 */
import type { PresetDefinition } from './types.ts'

const COMMON = [
  '只依据给出的文案与补充指令，不编造文中没有的事实、数字、人物或经历。',
  '信息不足时明确写出「原文未提供」，或在补充指令要求的位置留出可替换的占位。',
  '输出中文，结构清晰，直接可用，不写客套开场与总结性空话。',
]

const PRESETS: readonly PresetDefinition[] = [
  {
    key: 'oral-polish',
    label: '口播精校',
    hint: '去掉口头语、重复与识别错误，保留原意，得到可直接念的纯文案。',
    system: '你是资深口播稿编辑，擅长把口语转写稿整理成通顺、可念、不失原意的口播文案。',
    template: [
      ...COMMON,
      '任务：把下面的转写文案整理成口播精校稿。',
      '要求：',
      '1. 修正明显的语音识别错误、同音错字与断句；数字、专有名词保持原文含义。',
      '2. 删除语气词与重复（嗯、那个、就是说、重复的整句），但不删观点与例子。',
      '3. 分自然段，一段一个意思；保留第一人称。',
      '4. 不改写语气与立场，不加原文没有的内容。',
      '',
      '原文：',
      '{text}',
      '{extra}',
    ].join('\n'),
  },
  {
    key: 'viral-structure',
    label: '爆款结构拆解',
    hint: '拆开头钩子、痛点、论证、转折与收尾，并给出可复用的结构骨架。',
    system: '你是内容结构分析师，负责把一条已经传播开的内容拆成可复用的结构骨架。',
    template: [
      ...COMMON,
      '任务：拆解下面这条内容的结构。',
      '按以下小节输出：',
      '1. 一句话主题',
      '2. 前 3 秒钩子：原文用了什么句子，为什么能让人停下',
      '3. 观众痛点与防御：说中了什么处境，提前化解了什么疑虑',
      '4. 主体脉络：逐段列出「这一段做了什么（抛判断 / 举证 / 演示 / 转折 / 反例）」',
      '5. 情绪曲线：从哪句话开始升级，最高点在哪',
      '6. 收尾方式：怎么收住的，是否与开头态度一致',
      '7. 可复用骨架：用「先……再……然后……」的空模板写一遍，不含原文内容',
      '8. 可优化点：最多 3 条，每条说明改成什么、为什么。',
      '',
      '原文：',
      '{text}',
      '{extra}',
    ].join('\n'),
  },
  {
    key: 'storyboard',
    label: '分镜脚本',
    hint: '按镜头拆分：时间、画面、台词、字幕与拍摄提示，输出成表。',
    system: '你是短视频编导，擅长把一段文案拆成可执行的分镜表。',
    template: [
      ...COMMON,
      '任务：把下面的文案拆成分镜脚本。',
      '输出一张 Markdown 表格，列为：镜号 | 时间（秒） | 画面 | 台词 / 旁白 | 屏幕字幕 | 拍摄或素材提示。',
      '要求：',
      '1. 每个镜头 2–6 秒，按口播语速估算时长（中文约每秒 4–5 字）。',
      '2. 画面要具体可拍：人物动作、实物、屏幕录制、图表或文字卡片，写清景别。',
      '3. 字幕不超过 16 字一行，与台词对应。',
      '4. 开头第一镜必须是最能留住人的画面或一句钩子。',
      '',
      '原文：',
      '{text}',
      '{extra}',
    ].join('\n'),
  },
  {
    key: 'cross-platform',
    label: '跨平台改写',
    hint: '同一内容改成公众号长文、小红书笔记、抖音口播与微博短文四种形态。',
    system: '你是跨平台内容编辑，能把同一份素材改写成各平台的原生表达。',
    template: [
      ...COMMON,
      '任务：把下面的内容改写成四个平台的版本，每个版本单独成节。',
      '1. 公众号长文：标题 + 摘要 + 分小标题的正文，可稍长，保留完整论证。',
      '2. 小红书笔记：一句抓人的标题、分点正文、结尾一个具体的互动问题，正文控制在 600 字内。',
      '3. 抖音口播：开头一句钩子，正文短句，结尾一句收束，整段 100–200 字。',
      '4. 微博短文：140 字左右，保留一个观点与一个例子。',
      '每个版本都要符合平台的原生节奏，但事实与观点必须与原文一致。',
      '',
      '原文：',
      '{text}',
      '{extra}',
    ].join('\n'),
  },
]

/** 全部预设（只读）。 */
export function presetCatalog (): PresetDefinition[] {
  return PRESETS.map(item => ({ ...item }))
}

/** 按 key 取预设；未知 key 返回 null。 */
export function presetOf (key: string): PresetDefinition | null {
  const found = PRESETS.find(item => item.key === key)
  return found ? { ...found } : null
}

/** 渲染提示词：替换 `{text}` 与 `{extra}`，补充指令为空时整行去掉。 */
export function renderPreset (preset: PresetDefinition, text: string, extra = ''): { system: string; user: string } {
  const supplement = extra.trim()
  const user = preset.template
    .split('{text}').join(text)
    .split('{extra}').join(supplement ? `补充指令：${supplement}` : '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { system: preset.system, user }
}
