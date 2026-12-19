/**
 * 排名板/对比板模板：把一组条目排成竖屏榜单，逐项入场，最后整体定格。
 *
 * 设计借鉴 Hypit（Apache 2.0 修改版）@hypit/ranking 的编排思路：先介绍条目、
 * 给出判定、保留位置再进下一项。此处为独立重写，只生成 HTML 后交渲染器出片。
 */

/** 一个榜单条目。 */
export interface RankItem {
  readonly label: string
  readonly tier: string
  readonly note?: string
}

/** 榜单规格。 */
export interface RankBoardSpec {
  readonly title: string
  readonly items: readonly RankItem[]
  /** 画布尺寸。 */
  readonly width: number
  readonly height: number
  /** 强调色（CSS 颜色）。 */
  readonly accent?: string
  /** 每个条目的入场间隔（毫秒）。 */
  readonly staggerMs?: number
}

/** 等级名到底色；未知等级用中性色。 */
const TIER_COLORS: Readonly<Record<string, string>> = {
  S: '#FF7A45',
  A: '#FFB020',
  B: '#52C41A',
  C: '#1890FF',
  D: '#8C8C8C',
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function tierColor(tier: string): string {
  return TIER_COLORS[tier.trim().toUpperCase()] ?? '#5E6AD2'
}

/**
 * 生成排名板 HTML。
 * 条目按顺序从下往上排列（第一名在顶部），每项依次淡入并上移。
 * @param spec - 榜单规格。
 * @returns 自包含的 HTML 字符串，交给 ToolRun.render 出图。
 */
export function rankBoardHtml(spec: RankBoardSpec): string {
  const { title, items, width, height } = spec
  const accent = spec.accent ?? '#5E6AD2'
  const stagger = Math.max(60, spec.staggerMs ?? 220)
  const fontSize = Math.round(Math.min(width, height) / 18)
  const rows = items.map((item, index) => {
    const delay = index * stagger
    return `
    <div class="row" style="animation-delay:${delay}ms">
      <span class="pos">${index + 1}</span>
      <span class="tier" style="background:${tierColor(item.tier)}">${escapeHtml(item.tier)}</span>
      <span class="label">${escapeHtml(item.label)}</span>
      ${item.note ? `<span class="note">${escapeHtml(item.note)}</span>` : ''}
    </div>`
  }).join('')
  return `<!doctype html>
<html><head><meta charset="utf-8"/>
<style>
  html,body{margin:0;width:${width}px;height:${height}px;background:radial-gradient(circle at 50% 0%, #1d1b2e 0%, #0d0c14 70%);color:#f4f3f0;font-family:"Microsoft YaHei",system-ui,sans-serif;overflow:hidden}
  .stage{box-sizing:border-box;width:100%;height:100%;padding:${Math.round(height / 18)}px ${Math.round(width / 14)}px;display:flex;flex-direction:column;gap:${Math.round(height / 60)}px}
  h1{margin:0 0 ${Math.round(height / 40)}px;font-size:${Math.round(fontSize * 1.3)}px;letter-spacing:.02em;text-align:center}
  h1::after{content:"";display:block;width:${Math.round(width / 5)}px;height:6px;margin:${Math.round(height / 90)}px auto 0;border-radius:3px;background:${accent}}
  .row{display:flex;align-items:center;gap:${Math.round(width / 40)}px;padding:${Math.round(height / 90)}px ${Math.round(width / 30)}px;border-radius:${Math.round(width / 40)}px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.08);opacity:0;transform:translateY(24px);animation:enter .45s cubic-bezier(.2,.9,.3,1.2) forwards}
  .pos{min-width:1.4em;font-size:${fontSize}px;font-weight:800;color:${accent}}
  .tier{display:inline-flex;align-items:center;justify-content:center;min-width:2.2em;padding:.15em .4em;border-radius:${Math.round(width / 60)}px;font-size:${Math.round(fontSize * .7)}px;font-weight:800;color:#111}
  .label{flex:1;font-size:${fontSize}px;font-weight:700}
  .note{font-size:${Math.round(fontSize * .6)}px;color:#b9b6ae;max-width:38%}
  @keyframes enter{to{opacity:1;transform:translateY(0)}}
</style></head>
<body><div class="stage"><h1>${escapeHtml(title)}</h1>${rows}</div></body></html>`
}
