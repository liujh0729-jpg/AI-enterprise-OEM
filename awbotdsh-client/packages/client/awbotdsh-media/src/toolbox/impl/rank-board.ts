import type { ToolExecutor } from '../fields.js'
import type { ToolRun } from '../run.js'
import { rankBoardHtml, type RankItem } from '../../pipeline/rank-board.js'
import { count, oneOf, text } from './shared.js'

/** 画布：按画幅给出竖屏、横屏与方图尺寸。 */
const CANVAS: Readonly<Record<'portrait' | 'landscape' | 'square', { width: number; height: number }>> = {
  portrait: { width: 1080, height: 1920 },
  landscape: { width: 1920, height: 1080 },
  square: { width: 1080, height: 1080 },
}

/**
 * 解析条目文本：每行「标签 | 等级 | 备注」，备注可省。
 * 空行与纯分隔线被忽略；标签为空的整行丢弃。
 * @param raw - 用户输入的条目文本。
 * @returns 榜单条目，最多 12 条。
 */
export function parseRankItems(raw: string): RankItem[] {
  return raw
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line !== '' && !/^[-=*]+$/u.test(line))
    .flatMap((line) => {
      const [label = '', tier = '', note = ''] = line.split('|').map(part => part.trim())
      if (!label) return []
      return [{ label, tier: tier || 'C', ...(note ? { note } : {}) }]
    })
    .slice(0, 12)
}

async function runRankBoard(input: Record<string, unknown>, run: ToolRun): Promise<Record<string, unknown>> {
  const title = text(input.title)
  if (!title) throw new Error('请填写榜单标题')
  const items = parseRankItems(text(input.items))
  if (items.length === 0) throw new Error('请至少填写一个条目：每行「标签 | 等级 | 备注」')
  const format = oneOf(input.format, ['portrait', 'landscape', 'square'] as const, 'portrait')
  const canvas = CANVAS[format]
  const staggerMs = count(input.staggerMs, 220, 60, 2000)
  const accent = text(input.accent)
  run.progress(0, 1, '渲染排名板')
  const html = rankBoardHtml({ title, items, ...canvas, staggerMs, ...(accent ? { accent } : {}) })
  const image = await run.render(html, { ...canvas, name: `rank-board-${Date.now().toString(36)}.png` })
  run.progress(1, 1, '完成')
  return { title, items: items.length, format, image }
}

/** 排名板：条目 → 竖屏榜单图，逐项入场。 */
export const rankBoardExecutor: ToolExecutor = {
  fields: [
    { key: 'title', type: 'text', required: true, label: { zh: '榜单标题', en: 'Board title' } },
    {
      key: 'items',
      type: 'textarea',
      required: true,
      label: { zh: '条目（每行：标签 | 等级 | 备注）', en: 'Items (one per line: label | tier | note)' },
      hint: { zh: '等级可用 S/A/B/C/D 等，未知等级显示中性色；最多 12 条，越靠前排名越高。', en: 'Tiers like S/A/B/C/D; unknown tiers get a neutral colour. Up to 12, earlier is higher.' },
    },
    {
      key: 'format',
      type: 'select',
      defaultValue: 'portrait',
      label: { zh: '画幅', en: 'Format' },
      options: [
        { value: 'portrait', label: { zh: '竖屏 9:16', en: 'Portrait 9:16' } },
        { value: 'landscape', label: { zh: '横屏 16:9', en: 'Landscape 16:9' } },
        { value: 'square', label: { zh: '方图 1:1', en: 'Square 1:1' } },
      ],
    },
    { key: 'accent', type: 'text', label: { zh: '强调色（可选，如 #FF7A45）', en: 'Accent colour (optional)' } },
    { key: 'staggerMs', type: 'number', defaultValue: 220, min: 60, max: 2000, step: 20, label: { zh: '逐项入场间隔（毫秒）', en: 'Stagger (ms)' } },
  ],
  run: runRankBoard,
}
