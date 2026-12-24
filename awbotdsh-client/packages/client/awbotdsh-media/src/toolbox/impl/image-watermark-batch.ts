/**
 * 图片批量处理执行器（纯本地，不调用任何 AI 模型）：
 * ① info：读每张图的字节，从文件头解析宽高并给出格式；
 * ② strip：把每张图按原名另存，得到不含附加元数据的新文件；
 * ③ rename：按「前缀 + 递增序号 + 原扩展名」重命名并保存。
 */
import { extname } from 'node:path'
import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { imageSizeOfBytes } from '../../media/pixel-size.js'
import { count, oneOf, text, uploads } from './shared.js'

const ACTIONS = ['strip', 'rename', 'info'] as const

type Action = (typeof ACTIONS)[number]

/** info 模式下单张图片的读取结果；尺寸读不出时 width/height 为 null 并附原因。 */
interface InfoRow {
  readonly name: string
  readonly bytes: number
  readonly format: string
  readonly width: number | null
  readonly height: number | null
  readonly note?: string
}

/** 由文件名扩展名推导格式标签（小写、不带点）。 */
function formatOf(name: string): string {
  const ext = extname(name).replace(/^\./, '').toLowerCase()
  return ext || 'unknown'
}

/** 原扩展名（含点）；没有扩展名时为空串。 */
function extensionOf(name: string): string {
  return extname(name)
}

async function runImageWatermarkBatch(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const images = uploads(input.images)
  if (images.length === 0) throw new Error('请至少上传一张图片')
  const action = oneOf<Action>(input.action, ACTIONS, 'info')
  const prefix = text(input.prefix)
  const start = count(input.start, 1, 1, Number.MAX_SAFE_INTEGER)

  if (action === 'info') {
    const rows: InfoRow[] = []
    for (const [index, image] of images.entries()) {
      run.progress(index, images.length, `读取第 ${index + 1}/${images.length} 张`)
      const bytes = await run.read(image.relative)
      const size = imageSizeOfBytes(bytes)
      rows.push({
        name: image.name,
        bytes: bytes.byteLength,
        format: formatOf(image.name),
        ...(size === null
          ? { width: null, height: null, note: '无法从文件头读取尺寸：仅支持 PNG/JPEG/WebP，文件可能已损坏或被截断' }
          : { width: size.width, height: size.height }),
      })
    }
    run.progress(images.length, images.length, '完成')
    return { action, count: rows.length, images: rows }
  }

  if (action === 'strip') {
    const outputs: Array<{ source: string; saved: string }> = []
    for (const [index, image] of images.entries()) {
      run.progress(index, images.length, `另存第 ${index + 1}/${images.length} 张`)
      const bytes = await run.read(image.relative)
      const saved = await run.save(image.name, bytes)
      outputs.push({ source: image.name, saved: saved.relative })
    }
    run.progress(images.length, images.length, '完成')
    return {
      action,
      note: '已按原文件另存，不含附加元数据',
      count: outputs.length,
      outputs,
    }
  }

  const renamed: Array<{ from: string; to: string; saved: string }> = []
  for (const [index, image] of images.entries()) {
    run.progress(index, images.length, `改名第 ${index + 1}/${images.length} 张`)
    const bytes = await run.read(image.relative)
    const to = `${prefix}${start + index}${extensionOf(image.name)}`
    const saved = await run.save(to, bytes)
    renamed.push({ from: image.name, to, saved: saved.relative })
  }
  run.progress(images.length, images.length, '完成')
  return { action, count: renamed.length, renamed }
}

/** 图片批量处理：读信息、去元数据另存或按序号批量改名，全部在本机完成。 */
export const imageWatermarkBatchExecutor: ToolExecutor = {
  fields: [
    {
      key: 'images',
      type: 'upload',
      accept: 'image',
      multiple: true,
      maxFiles: 200,
      label: { zh: '图片', en: 'Images' },
      hint: { zh: '支持批量；只在本机读取与另存，不上传图片内容。', en: 'Batch supported; images are read and saved locally only.' },
    },
    {
      key: 'action',
      type: 'select',
      defaultValue: 'info',
      label: { zh: '处理方式', en: 'Action' },
      options: [
        { value: 'info', label: { zh: '读取信息', en: 'Read info' } },
        { value: 'strip', label: { zh: '去除元数据', en: 'Strip metadata' } },
        { value: 'rename', label: { zh: '批量改名', en: 'Batch rename' } },
      ],
    },
    {
      key: 'prefix',
      type: 'text',
      label: { zh: '文件名前缀', en: 'Filename prefix' },
      placeholder: { zh: '例如 shot-', en: 'e.g. shot-' },
      when: { key: 'action', equals: 'rename' },
    },
    {
      key: 'start',
      type: 'number',
      min: 1,
      defaultValue: 1,
      label: { zh: '起始序号', en: 'Start number' },
      when: { key: 'action', equals: 'rename' },
    },
  ],
  run: runImageWatermarkBatch,
}
