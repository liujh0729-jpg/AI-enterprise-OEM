import type { ToolExecutor } from '../fields.js'
import { modelFieldHint } from '../fields.js'
import type { ToolFile, ToolRun } from '../run.js'
import { flag, oneOf, text, uploads } from './shared.js'

/** 支持的目标语言代码。 */
const TARGETS = ['zh', 'en', 'ja', 'ko', 'fr', 'es', 'ru', 'ar'] as const

type Target = (typeof TARGETS)[number]

/** 目标语言在提示词里显示的名字。 */
const TARGET_LABELS: Readonly<Record<Target, string>> = {
  zh: '简体中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  fr: 'Français',
  es: 'Español',
  ru: 'Русский',
  ar: 'العربية',
}

/** 归一化文字区域：0–1 的相对比例，左上角为原点。 */
interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 视觉模型识别出的一段文字及其排版信息。 */
interface OcrItem {
  readonly original: string
  readonly box: Box
  readonly fontSize?: number
  readonly color?: string
}

/** 带译文的文字段，用于组装重绘提示词。 */
interface TranslatedItem extends OcrItem {
  readonly translated: string
}

const OCR_SYSTEM = '你是 OCR 与排版分析助手。'

const OCR_PROMPT = [
  '请逐条列出这张图片里真实出现的文字，按原文照抄：不翻译、不改写、不补全、不添加图中没有的文字。',
  '每条同时给出它的位置与外观：',
  '- box：文字区域的 x、y、width、height，取 0–1 的归一化比例（左上角为原点）',
  '- fontSize：字号占图片高度的比例（0–1）',
  '- color：文字颜色，写成 #RRGGBB；背景复杂时给最接近的主色',
  '只输出 JSON 数组，不要解释、不要 Markdown 代码块。格式示例：',
  '[{"original":"原文","box":{"x":0.1,"y":0.2,"width":0.3,"height":0.05},"fontSize":0.04,"color":"#FFFFFF"}]',
  '图中没有文字时输出 []。',
].join('\n')

const TRANSLATE_SYSTEM = '你是专业的多语种翻译。只翻译给出的文字，不增删条目，不解释。'

/**
 * 组装翻译提示词：按序号一一对应，保留数字、品牌名与标点风格。
 * @param originals - 图内原文，顺序即序号。
 * @param target - 目标语言代码。
 * @returns 交给文本模型的提示词。
 */
function translatePrompt(originals: readonly string[], target: Target): string {
  return [
    `把下面的文字逐条翻译成${TARGET_LABELS[target]}（${target}）。`,
    '按序号一一对应，返回相同数量的条目；保留数字、单位、品牌名、人名与原有标点风格；不合并、不拆分、不扩写。',
    '只输出 JSON 字符串数组，不要任何解释，例如 ["译文一","译文二"]。',
    '',
    ...originals.map((line, index) => `${index + 1}. ${line}`),
  ].join('\n')
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** 从模型输出里取出第一个 JSON 数组；解析失败返回空数组。 */
function jsonArray(raw: string): unknown[] {
  const start = raw.indexOf('[')
  const end = raw.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  try {
    const parsed: unknown = JSON.parse(raw.slice(start, end + 1))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/** 把数值夹到 0–1；非数字时用兜底值。 */
function unit(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(1, Math.max(0, parsed))
}

function boxOf(value: unknown): Box {
  const row = record(value)
  return {
    x: unit(row?.x, 0),
    y: unit(row?.y, 0),
    width: unit(row?.width, 0),
    height: unit(row?.height, 0),
  }
}

/** 解析视觉模型的文字清单；只保留有原文的条目。 */
function parseOcr(raw: string): OcrItem[] {
  const items: OcrItem[] = []
  for (const row of jsonArray(raw)) {
    const item = record(row)
    if (item === null) continue
    const original = text(item.original)
    if (!original) continue
    const color = text(item.color)
    items.push({
      original,
      box: boxOf(item.box),
      ...(typeof item.fontSize === 'number' ? { fontSize: unit(item.fontSize, 0) } : {}),
      ...(color ? { color } : {}),
    })
  }
  return items
}

/** 纯文本兜底：去掉序号、引号与逗号后逐行取值。 */
function linesOf(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '' && !/^[[\]{}]+,?$/.test(line))
    .map(line => line.replace(/^\s*(?:[-*]|\d+[.、)])\s*/, '').replace(/^["']|["'],?$/g, '').trim())
    .filter(line => line !== '')
}

/** 按序号对齐译文；缺失的条目返回空串，由调用方回退成原文。 */
function parseTranslations(raw: string, count: number): string[] {
  const parsed = jsonArray(raw)
    .map(value => typeof value === 'string' ? value.trim() : text(record(value)?.translated))
    .filter(line => line !== '')
  const lines = parsed.length > 0 ? parsed : linesOf(raw)
  return Array.from({ length: count }, (_, index) => lines[index] ?? '')
}

function boxText(box: Box): string {
  return [box.x, box.y, box.width, box.height].map(value => value.toFixed(3)).join(',')
}

function appearance(item: TranslatedItem): string {
  const parts = [`位置 ${boxText(item.box)}`]
  if (item.fontSize !== undefined) parts.push(`字号占比 ${item.fontSize.toFixed(3)}`)
  if (item.color !== undefined) parts.push(`颜色 ${item.color}`)
  return parts.join('，')
}

/**
 * 重绘提示词：逐条给出「原文 → 译文（位置）」，并要求背景与其它元素不变。
 * @param items - 带译文的文字段。
 * @param keepLayout - 是否严格保持原排版。
 * @param extra - 用户补充指令，可为空。
 * @returns 交给图像模型的提示词。
 */
function redrawPrompt(items: readonly TranslatedItem[], keepLayout: boolean, extra: string): string {
  const layout = keepLayout
    ? '位置、字号、颜色与对齐方式与原图一致，译文必须落在原来的文字区域内。'
    : '可适度调整位置、字号与换行，让译文清晰易读，但仍要贴合原图的视觉层次与对齐关系。'
  return [
    '把图片里的文字替换成下面的译文，重新绘制成一张图。',
    `排版要求：${layout}`,
    '背景、人物、物体、光影与其它元素保持不变，不新增或删除画面元素，只处理文字区域。',
    '译文较长时在原文字框内换行或缩小字号，不要溢出到画面其它区域。',
    '',
    '逐条替换清单（原文 → 译文，位置 x,y,width,height 为 0–1 的归一化比例）：',
    ...items.map((item, index) => `${index + 1}. 「${item.original}」 → 「${item.translated}」（${appearance(item)}）`),
    ...(extra ? ['', `补充指令：${extra}`] : []),
  ].join('\n')
}

async function runImageTextTranslate(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images).slice(0, 20)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const target = oneOf<Target>(input.target, TARGETS, 'zh')
  const keepLayout = flag(input.keepLayout, true)
  const extra = text(input.prompt)
  const model = text(input.model)
  const items: Array<{ original: string; translated: string; box: Box }> = []
  const outputs: ToolFile[] = []
  const total = images.length * 3
  let done = 0
  for (const [index, image] of images.entries()) {
    const position = index + 1
    run.progress(done, total, `识别第 ${position}/${images.length} 张图片的文字`)
    const bytes = await run.read(image.relative)
    const ocr = parseOcr(await run.vision({
      prompt: OCR_PROMPT,
      images: [{ name: image.name, bytes }],
      system: OCR_SYSTEM,
      ...(model ? { model } : {}),
    }))
    done += 1
    if (ocr.length === 0) {
      run.log(`第 ${position} 张图片没有识别到文字，已跳过`)
      done += 2
      continue
    }
    run.progress(done, total, `翻译第 ${position}/${images.length} 张图片的文字`)
    const translated = parseTranslations(await run.text({
      system: TRANSLATE_SYSTEM,
      user: translatePrompt(ocr.map(item => item.original), target),
    }), ocr.length)
    done += 1
    const pairs: TranslatedItem[] = ocr.map((item, order) => ({
      ...item,
      translated: translated[order] || item.original,
    }))
    items.push(...pairs.map(item => ({ original: item.original, translated: item.translated, box: item.box })))
    run.progress(done, total, `重绘第 ${position}/${images.length} 张图片`)
    outputs.push(...await run.image({
      prompt: redrawPrompt(pairs, keepLayout, extra),
      images: [{ name: image.name, bytes }],
    }))
    done += 1
  }
  run.progress(total, total, '完成')
  return { target, items, images: outputs, count: outputs.length }
}

/** Native image text translation: OCR with layout, translate, then redraw the same layout. */
export const imageTextTranslateExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 20,
      label: { zh: '图片', en: 'Images' },
      hint: { zh: '支持批量，最多 20 张；每张图片单独识别、翻译并重绘。', en: 'Batch supported, up to 20 images; each is recognized, translated and redrawn on its own.' },
    },
    {
      key: 'target',
      type: 'select',
      defaultValue: 'zh',
      label: { zh: '目标语言', en: 'Target language' },
      hint: { zh: '图内文字会被翻译成该语言。', en: 'Text in the image is translated into this language.' },
      options: [
        { value: 'zh', label: { zh: '简体中文', en: 'Chinese (Simplified)' } },
        { value: 'en', label: { zh: 'English', en: 'English' } },
        { value: 'ja', label: { zh: '日本語', en: 'Japanese' } },
        { value: 'ko', label: { zh: '한국어', en: 'Korean' } },
        { value: 'fr', label: { zh: 'Français', en: 'French' } },
        { value: 'es', label: { zh: 'Español', en: 'Spanish' } },
        { value: 'ru', label: { zh: 'Русский', en: 'Russian' } },
        { value: 'ar', label: { zh: 'العربية', en: 'Arabic' } },
      ],
    },
    {
      key: 'keepLayout',
      type: 'switch',
      defaultValue: true,
      label: { zh: '保持原排版', en: 'Keep layout' },
      hint: { zh: '关闭后允许调整位置与字号，让译文更清晰易读。', en: 'Turn off to allow repositioning and resizing for readability.' },
    },
    {
      key: 'prompt',
      type: 'textarea',
      label: { zh: '补充指令', en: 'Extra instructions' },
      placeholder: { zh: '可选：如「译文用粗体」「保留品牌名不翻译」', en: 'Optional: e.g. bold the translations, keep brand names untranslated' },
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
  run: runImageTextTranslate,
}
