import type { ToolExecutor } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolRun } from '../run.js'
import { oneOf, text, uploads } from './shared.js'

type PromptLanguage = 'en' | 'zh'
type PromptDetail = 'brief' | 'full'

const SYSTEM_PROMPT = '你是专业图像提示词工程师。只描述画面中真实存在的内容，不编造、不补充画面里没有的元素。'

/**
 * 反推提示词的固定结构：主体、场景、构图、光线、风格、色彩，
 * 详细模式再加细节与负面提示词，语言由用户选择。
 * @param lang - 输出语言。
 * @param detail - 简要或详细。
 * @param index - 当前图片序号（从 1 开始）。
 * @param total - 图片总数。
 * @returns 交给视觉模型的提示词。
 */
function buildPrompt(lang: PromptLanguage, detail: PromptDetail, index: number, total: number): string {
  const language = lang === 'en' ? '英文（English）' : '中文'
  const lines = [
    `请观察这张图片（第 ${index}/${total} 张），把它反推成可直接复用的图像生成提示词。`,
    '这是反推任务，不是原创：只描述画面里真实出现的主体、动作、场景、构图、光线、风格和色彩，严禁套用示例内容。',
    `输出语言：${language}。`,
    '',
    '按下面的结构逐项输出，每项一行：',
    '- 主体与动作：…',
    '- 场景环境：…',
    '- 构图与镜头：…',
    '- 光线与色温：…',
    '- 风格与质感：…',
    '- 色彩：…',
  ]
  if (detail === 'full') {
    lines.push(
      '- 细节：…（材质、纹理、次要元素、边缘处理）',
      '- 负面提示词建议：…（复现时应排除的元素，例如画面里没有的物体或风格）',
      '',
      '最后再给一段把所有要点合成一句话的完整提示词，便于直接粘贴使用。',
    )
  } else {
    lines.push('', '最后给一段精简的一句话提示词，便于直接粘贴使用。')
  }
  return lines.join('\n')
}

async function runImageDescribe(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const lang = oneOf<PromptLanguage>(input.lang, ['en', 'zh'] as const, 'en')
  const detail = oneOf<PromptDetail>(input.detail, ['brief', 'full'] as const, 'full')
  const model = text(input.model)
  const prompts: string[] = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `反推第 ${index + 1}/${images.length} 张图片`)
    const result = await run.vision({
      prompt: buildPrompt(lang, detail, index + 1, images.length),
      images: [{ name: image.name, bytes: await run.read(image.relative) }],
      system: SYSTEM_PROMPT,
      ...(model ? { model } : {}),
    })
    prompts.push(result.trim())
  }
  run.progress(images.length, images.length, '保存提示词')
  const joined = prompts.map((prompt, index) => `【图片 ${index + 1}】\n${prompt}`).join('\n\n')
  const saved = await run.save(`describe-${Date.now()}.txt`, Buffer.from(joined, 'utf8'))
  return { prompts, txt_relative: saved.relative, count: prompts.length }
}

/** Native image-to-prompt: one vision call per uploaded image, results saved as one text file. */
export const imageDescribeExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 5,
      label: { zh: '图片', en: 'Images' },
      hint: { zh: '支持批量，最多 5 张；每张图片单独反推。', en: 'Batch supported, up to 5 images; each image is described on its own.' },
    },
    {
      key: 'lang',
      type: 'select',
      defaultValue: 'en',
      label: { zh: '提示词语言', en: 'Prompt language' },
      options: [
        { value: 'en', label: { zh: '英文提示词', en: 'English prompt' } },
        { value: 'zh', label: { zh: '中文提示词', en: 'Chinese prompt' } },
      ],
    },
    {
      key: 'detail',
      type: 'select',
      defaultValue: 'full',
      label: { zh: '详细程度', en: 'Detail' },
      options: [
        { value: 'brief', label: { zh: '简要', en: 'Brief' } },
        { value: 'full', label: { zh: '详细', en: 'Full' } },
      ],
    },
    {
      key: 'model',
      type: 'model',
      modelKind: 'vision',
      required: false,
      label: { zh: '视觉模型', en: 'Vision model' },
      hint: modelFieldHint(),
    },
  ],
  run: runImageDescribe,
}
