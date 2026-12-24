import type { ToolExecutor } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

type AskMode = 'describe' | 'qa' | 'ocr' | 'audit'

const ASK_MODES = ['describe', 'qa', 'ocr', 'audit'] as const

/** 合规审核没写审核项时使用的默认清单。 */
const DEFAULT_AUDIT_ITEMS = ['是否有暴力内容', '是否有色情内容', '是否有敏感政治内容', '是否有违法内容']

/** 每种模式固定的系统提示：角色不同，约束不同。 */
const SYSTEM_PROMPTS: Readonly<Record<AskMode, string>> = {
  describe: '你是专业的图像视觉描述员。只描述画面里真实出现的内容，不编造、不补充画面里没有的元素。',
  qa: '你是严谨的图像问答助手。只依据图片里可见的证据回答；看不清就直说看不清，绝不猜测或编造。',
  ocr: '你是精确的文字识别（OCR）引擎。逐字转写图中文字，不翻译、不改写、不总结，不添加图中没有的文字。',
  audit: '你是内容合规审核员。按审核项逐项给出结论，只依据画面中可见的证据，不臆测、不放过。',
}

/** 按行拆出问题/审核项，去掉空行。 */
function questionLines(question: string): string[] {
  return question
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
}

/**
 * 组装单张图片的提问提示词。
 * @param mode - 问答模式。
 * @param question - 用户写的问题或审核项，可多行。
 * @param index - 当前图片序号（从 1 开始）。
 * @param total - 图片总数。
 * @returns 交给视觉模型的提示词。
 */
function buildPrompt(mode: AskMode, question: string, index: number, total: number): string {
  const head = total > 1 ? `这是第 ${index}/${total} 张图片。` : '这是要分析的图片。'
  if (mode === 'describe') {
    return [
      head,
      '请详细描述这张图片，按下面几项逐行输出：',
      '- 画面：整体内容与构图',
      '- 主体：主要人物、动物或物体，以及动作、表情、服装',
      '- 场景：环境、地点与时间线索',
      '- 风格：写实 / 插画 / 摄影等视觉风格与质感',
      '- 氛围：情绪、光线、色彩与气氛',
      ...(question ? ['', `补充要求：${question}`] : []),
      '只描述画面里真实存在的内容，不要套用示例。',
    ].join('\n')
  }
  if (mode === 'qa') {
    const questions = questionLines(question)
    return [
      head,
      '请逐条回答下面的问题：',
      ...questions.map((item, position) => `${position + 1}. ${item}`),
      '',
      '要求：每条答案引用图中可见的证据（位置、颜色、文字、物体等）；看不清或图中没有的信息直接回答「看不清」或「图中没有」，不要猜测。',
    ].join('\n')
  }
  if (mode === 'ocr') {
    return [
      head,
      '请逐字提取这张图片中的全部文字，保留原始段落顺序与换行。',
      '不要翻译、不要改写、不要总结，也不要补充图中没有的文字。',
      '图中没有文字时，明确回答「图中没有文字」。',
      ...(question ? ['', `额外要求：${question}`] : []),
    ].join('\n')
  }
  const items = questionLines(question)
  const checklist = items.length > 0 ? items : DEFAULT_AUDIT_ITEMS
  return [
    head,
    '请按下面的审核项逐项审核这张图片：',
    ...checklist.map((item, position) => `${position + 1}. ${item}`),
    '',
    '每项一行输出，格式为：- 审核项：通过 / 需复核 / 违规（依据：画面中看到的具体内容）',
    '只依据画面中可见的证据；拿不准时给「需复核」，不要臆测。',
  ].join('\n')
}

async function runImageAsk(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const mode = oneOf<AskMode>(input.mode, ASK_MODES, 'qa')
  const question = text(input.question)
  // 合规审核没写审核项时用默认清单；其余模式必须有问题可答。
  if (!question && mode !== 'audit') throw new Error('请填写问题：可以一次写多个问题，用换行分隔')
  const model = text(input.model)
  const answers: string[] = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `分析第 ${index + 1}/${images.length} 张图片`)
    const answer = await run.vision({
      prompt: buildPrompt(mode, question, index + 1, images.length),
      images: [{ name: image.name, bytes: await run.read(image.relative) }],
      system: SYSTEM_PROMPTS[mode],
      ...(model ? { model } : {}),
    })
    answers.push(answer.trim())
  }
  run.progress(images.length, images.length, '保存结果')
  const joined = answers.map((answer, index) => `【图片 ${index + 1}】\n${answer}`).join('\n\n')
  const saved = await run.save(`image-ask-${Date.now()}.txt`, Buffer.from(joined, 'utf8'))
  return { mode, answers, txt_relative: saved.relative, count: answers.length }
}

/** Native image Q&A: one vision call per image, answers joined and saved as one text file. */
export const imageAskExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 5,
      label: { zh: '图片', en: 'Images' },
      hint: { zh: '支持批量，最多 5 张；每张图片单独提问。', en: 'Batch supported, up to 5 images; each image is asked on its own.' },
    },
    {
      key: 'question',
      type: 'textarea',
      required: true,
      label: { zh: '问题', en: 'Question' },
      placeholder: { zh: '可一次写多个问题，用换行分隔，例如：\n画面里有几个人？\n他们在做什么？', en: 'Multiple questions, one per line, e.g.:\nHow many people are there?\nWhat are they doing?' },
      hint: { zh: '问答模式逐条回答；描述、提取文字、合规审核模式也会参考这里的要求。', en: 'Answered one by one in Q&A mode; other modes also follow it as extra instructions.' },
    },
    {
      key: 'mode',
      type: 'select',
      defaultValue: 'qa',
      label: { zh: '模式', en: 'Mode' },
      options: [
        { value: 'describe', label: { zh: '描述画面', en: 'Describe' } },
        { value: 'qa', label: { zh: '问答', en: 'Q&A' } },
        { value: 'ocr', label: { zh: '提取文字', en: 'Extract text' } },
        { value: 'audit', label: { zh: '合规审核', en: 'Compliance audit' } },
      ],
    },
    {
      key: 'model',
      type: 'model',
      modelKind: 'vision',
      required: false,
      label: { zh: '视觉模型', en: 'Vision model' },
      hint: modelFieldHint({ zh: '留空使用网关默认视觉模型', en: 'Leave empty to use the gateway default vision model' }),
    },
  ],
  run: runImageAsk,
}
