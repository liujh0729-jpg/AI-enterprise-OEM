import { describe, expect, it } from 'vitest'
import { rankBoardHtml } from '../src/pipeline/rank-board.ts'

describe('排名板模板', () => {
  const spec = {
    title: 'AI 视频工具 <横评>',
    items: [
      { label: '音视频工具', tier: 'S', note: '全能' },
      { label: '工具 B', tier: 'A' },
      { label: '工具 C', tier: '未知' },
    ],
    width: 1080,
    height: 1920,
  }

  it('按顺序编号并从第一名开始', () => {
    const html = rankBoardHtml(spec)
    expect(html).toContain('<span class="pos">1</span>')
    expect(html).toContain('<span class="pos">3</span>')
    expect(html.indexOf('音视频工具')).toBeLessThan(html.indexOf('工具 B'))
  })

  it('标题与条目文本被转义，不能注入标签', () => {
    const html = rankBoardHtml(spec)
    expect(html).toContain('AI 视频工具 &lt;横评&gt;')
    expect(html).not.toContain('<横评>')
  })

  it('已知等级用专属颜色，未知等级用中性色', () => {
    const html = rankBoardHtml(spec)
    expect(html).toContain('background:#FF7A45')
    expect(html).toContain('background:#5E6AD2')
  })

  it('逐项入场延迟递增', () => {
    const html = rankBoardHtml({ ...spec, staggerMs: 300 })
    expect(html).toContain('animation-delay:0ms')
    expect(html).toContain('animation-delay:300ms')
    expect(html).toContain('animation-delay:600ms')
  })

  it('画布尺寸写进样式', () => {
    expect(rankBoardHtml(spec)).toContain('width:1080px;height:1920px')
  })
})
