/**
 * 社媒贴纸组件：评论气泡轮播与表情揭示的规划与 HTML 输出。
 *
 * 组件理念参考 Hypit（Apache 2.0 修改版）@hypit/comment-sticker 与
 * @hypit/interview-emoji-reveal，独立实现。
 */

/** 一条输入评论。 */
export interface CommentInput {
  readonly text: string
  readonly likes?: number
  readonly author?: string
}

/** 规划出的一条贴纸。 */
export interface StickerPlan {
  readonly index: number
  readonly text: string
  readonly likes: number
  readonly author: string
  readonly enterSec: number
  readonly exitSec: number
  /** 0 左侧 / 1 右侧，交替避免重叠。 */
  readonly lane: 0 | 1
  /** 缩放：点赞越多越大，夹在 0.85-1.3。 */
  readonly scale: number
}

/**
 * 规划评论贴纸序列：按错峰依次出现，同屏最多 maxVisible 条，超出时最早的被顶掉。
 * @param comments - 输入评论。
 * @param options - 起始时间、错峰间隔、同屏上限与每条停留时长。
 * @returns 按出现顺序排列的贴纸。
 */
export function planCommentStickers(
  comments: readonly CommentInput[],
  options: { startSec?: number; staggerSec?: number; maxVisible?: number; holdSec?: number } = {},
): StickerPlan[] {
  const start = Math.max(0, options.startSec ?? 0)
  const stagger = Math.max(0.1, options.staggerSec ?? 0.8)
  const maxVisible = Math.max(1, Math.floor(options.maxVisible ?? 4))
  const hold = Math.max(stagger, options.holdSec ?? 3)
  const peakLikes = Math.max(1, ...comments.map(comment => comment.likes ?? 0))
  return comments.map((comment, index) => {
    const likes = Math.max(0, Math.round(comment.likes ?? 0))
    // 对数缩放：几千赞和几百赞的视觉差不应是线性的。
    const scale = 0.85 + 0.45 * Math.min(1, Math.log1p(likes) / Math.log1p(peakLikes))
    const enterSec = start + index * stagger
    // 同屏上限：后面第 maxVisible 条出现时，本条必须让位；没有后续贴纸时按停留时长离开。
    const displacedAt = index + maxVisible < comments.length ? start + (index + maxVisible) * stagger : enterSec + hold
    return {
      index,
      text: comment.text,
      likes,
      author: comment.author ?? '观众',
      enterSec: round(enterSec),
      exitSec: round(Math.min(enterSec + hold, displacedAt)),
      lane: (index % 2) as 0 | 1,
      scale: round(scale, 3),
    }
  })
}

/** 一个表情揭示事件。 */
export interface EmojiReveal {
  readonly at: number
  readonly emoji: string
  readonly popFrames: number
}

/**
 * 给 cue 时间点分配表情揭示：按顺序循环取表情，同一时刻不重复。
 * @param options - cue 时间点（秒）、表情池、帧率与弹入帧数。
 * @returns 揭示事件，按时间升序。
 */
export function revealEmojiPlan(
  options: { cues: readonly number[]; emojis: readonly string[]; fps?: number; popFrames?: number },
): EmojiReveal[] {
  const pool = options.emojis.filter(emoji => emoji.trim() !== '')
  if (pool.length === 0) return []
  const fps = Math.max(1, Math.round(options.fps ?? 30))
  const popFrames = Math.max(2, Math.round(options.popFrames ?? 8))
  const seen = new Set<number>()
  const out: EmojiReveal[] = []
  for (const cue of [...options.cues].sort((a, b) => a - b)) {
    const at = Math.round(cue * 1000) / 1000
    if (!Number.isFinite(at) || at < 0 || seen.has(at)) continue
    seen.add(at)
    const emoji = pool[out.length % pool.length] ?? ''
    out.push({ at, emoji, popFrames: Math.min(popFrames, Math.max(2, Math.round(fps * 0.4))) })
  }
  return out
}

/** HTML 转义：用户文本不能注入标签。 */
function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/**
 * 渲染贴纸 HTML（自包含，逐条入场）。
 * @param stickers - 规划好的贴纸。
 * @param options - 画布尺寸与主题。
 * @returns 可直接交给渲染器的 HTML。
 */
export function renderStickerHtml(stickers: readonly StickerPlan[], options: { width: number; height: number; theme?: 'dark' | 'light' } = { width: 1080, height: 1920 }): string {
  const { width, height } = options
  const dark = (options.theme ?? 'dark') === 'dark'
  const bubble = dark ? 'rgba(28,27,34,.92)' : 'rgba(255,255,255,.95)'
  const ink = dark ? '#f4f3f0' : '#1d1c1a'
  const sub = dark ? '#a9a6ae' : '#6e6b66'
  const cards = stickers.map((sticker) => {
    const delay = Math.round(sticker.enterSec * 1000)
    const side = sticker.lane === 0 ? `left:${Math.round(width * 0.05)}px` : `right:${Math.round(width * 0.05)}px`
    return `<div class="sticker" style="${side};animation-delay:${delay}ms;transform:scale(${sticker.scale})">
      <div class="avatar">${escapeHtml(sticker.author.slice(0, 1))}</div>
      <div class="body"><div class="author">${escapeHtml(sticker.author)}</div><div class="text">${escapeHtml(sticker.text)}</div>
      <div class="likes">♥ ${sticker.likes}</div></div></div>`
  }).join('\n')
  return `<!doctype html><html><head><meta charset="utf-8"/>
<style>
  html,body{margin:0;width:${width}px;height:${height}px;background:transparent;font-family:"Microsoft YaHei",system-ui,sans-serif;overflow:hidden}
  .sticker{position:absolute;bottom:${Math.round(height * 0.2)}px;display:flex;gap:12px;align-items:flex-start;max-width:${Math.round(width * 0.62)}px;padding:14px 18px;border-radius:22px;background:${bubble};color:${ink};opacity:0;animation:pop .45s cubic-bezier(.2,.9,.3,1.3) forwards;transform-origin:center bottom}
  .sticker:nth-child(2){bottom:${Math.round(height * 0.2) + 120}px}
  .sticker:nth-child(3){bottom:${Math.round(height * 0.2) + 240}px}
  .sticker:nth-child(4){bottom:${Math.round(height * 0.2) + 360}px}
  .avatar{width:44px;height:44px;border-radius:50%;background:#5E6AD2;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700}
  .author{font-size:22px;color:${sub}}
  .text{font-size:30px;font-weight:600;line-height:1.3;word-break:break-word}
  .likes{font-size:20px;color:#e2557d;margin-top:4px}
  @keyframes pop{from{opacity:0;transform:translateY(30px) scale(.8)}to{opacity:1}}
</style></head><body>${cards}</body></html>`
}

function round(value: number, digits = 2): number {
  return Math.round(value * 10 ** digits) / 10 ** digits
}
