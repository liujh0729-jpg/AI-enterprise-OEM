import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { planCommentStickers, renderStickerHtml } from '../../pipeline/sticker.js'
import { count, oneOf } from './shared.js'
import { text } from './shared.js'

/**
 * 解析评论输入：每行一条，`文本 | 点赞数 | 作者`，后两项可省。
 * 空行与纯分隔线被忽略。
 * @param raw - 用户输入的评论文本。
 * @returns 评论条目，最多 8 条。
 */
export function parseComments(raw: string): { text: string; likes: number; author?: string }[] {
  return raw
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line !== '' && !/^[-=*]+$/u.test(line))
    .flatMap((line) => {
      const [body = '', likes = '', author = ''] = line.split('|').map(part => part.trim())
      if (!body) return []
      const parsedLikes = Number(likes)
      return [{
        text: body,
        likes: Number.isFinite(parsedLikes) && parsedLikes > 0 ? Math.round(parsedLikes) : 0,
        ...(author ? { author } : {}),
      }]
    })
    .slice(0, 8)
}

async function runCommentSticker(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const comments = parseComments(text(input.comments))
  if (comments.length === 0) throw new Error('请至少填写一条评论：每行「评论 | 点赞数 | 作者」')
  const theme = oneOf(input.theme, ['dark', 'light'] as const, 'dark')
  const format = oneOf(input.format, ['portrait', 'landscape'] as const, 'portrait')
  const canvas = format === 'portrait' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 }
  const staggerSec = count(input.staggerSec, 1, 0.1, 10)
  const plan = planCommentStickers(comments, { staggerSec, maxVisible: 4 })
  run.progress(0, 1, '生成评论贴纸')
  const html = renderStickerHtml(plan, { ...canvas, theme })
  const image = await run.render(html, { ...canvas, name: `comment-stickers-${Date.now().toString(36)}.png` })
  run.progress(1, 1, '完成')
  return { count: plan.length, format, theme, image }
}

/** 评论贴纸：评论列表 → 错峰气泡画面。 */
export const commentStickerExecutor: ToolExecutor = {
  fields: [
    {
      key: 'comments',
      type: 'textarea',
      required: true,
      label: { zh: '评论（每行：评论 | 点赞数 | 作者）', en: 'Comments (one per line: text | likes | author)' },
      hint: { zh: '最多 8 条；点赞越多气泡越大，左右交替避免重叠。', en: 'Up to 8; more likes means a bigger bubble, alternating sides.' },
    },
    {
      key: 'theme',
      type: 'select',
      defaultValue: 'dark',
      label: { zh: '主题', en: 'Theme' },
      options: [
        { value: 'dark', label: { zh: '深色', en: 'Dark' } },
        { value: 'light', label: { zh: '浅色', en: 'Light' } },
      ],
    },
    {
      key: 'format',
      type: 'select',
      defaultValue: 'portrait',
      label: { zh: '画幅', en: 'Format' },
      options: [
        { value: 'portrait', label: { zh: '竖屏 9:16', en: 'Portrait 9:16' } },
        { value: 'landscape', label: { zh: '横屏 16:9', en: 'Landscape 16:9' } },
      ],
    },
    { key: 'staggerSec', type: 'number', defaultValue: 1, min: 0.1, max: 10, step: 0.1, label: { zh: '逐条间隔（秒）', en: 'Stagger (s)' } },
  ],
  run: runCommentSticker,
}
