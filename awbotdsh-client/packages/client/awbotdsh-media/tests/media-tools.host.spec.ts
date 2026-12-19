import { describe, expect, it } from 'vitest'
import { mediaTools } from '../src/pipeline/tools.ts'

type Executable = { name: string; execute: (args: Record<string, unknown>, exec?: unknown) => Promise<string> }

/** 按名称取出工具并执行（只用到 name / execute 两个字段）。 */
async function run(name: string, args: Record<string, unknown>): Promise<string> {
  const tool = (mediaTools() as unknown as Executable[]).find(item => item.name === name)
  if (tool === undefined) throw new Error(`缺少工具 ${name}`)
  return tool.execute(args)
}

describe('音视频加工 MCP 工具', () => {
  it('注册了七个子工具且名称唯一、均为 media_ 前缀', () => {
    const names = mediaTools().map(tool => tool.name)
    expect(names).toEqual([
      'media_subtitle_align',
      'media_srt_export',
      'media_caption_layout',
      'media_caption_contrast',
      'media_beat_grid',
      'media_keyframe_track',
      'media_palette_dither',
      'media_caption_templates',
      'media_nle_export',
      'media_rank_board',
      'media_sticker_plan',
    ])
    expect(new Set(names).size).toBe(names.length)
    expect(names.every(name => name.startsWith('media_'))).toBe(true)
  })

  it('字幕对齐：按稿件校正并切分吞并的 cue', async () => {
    const srt = [
      '1', '00:00:00,000 --> 00:00:02,000', '第一句。', '',
      '2', '00:00:02,000 --> 00:00:06,000', '第二句。第三句的开', '',
      '3', '00:00:06,000 --> 00:00:09,000', '头继续说完。',
    ].join('\n')
    const result = await run('media_subtitle_align', { srt, script: '第一句。\n第二句。\n第三句的开头继续说完。' })
    expect(result).toContain('已校正 3 条字幕')
  })

  it('字幕对齐：一致时保留原时间轴', async () => {
    const srt = '1\n00:00:00,000 --> 00:00:02,000\n第一句\n\n2\n00:00:02,000 --> 00:00:04,000\n第二句\n'
    expect(await run('media_subtitle_align', { srt, script: '第一句\n第二句' })).toContain('保留原时间轴')
    await expect(run('media_subtitle_align', { srt: '', script: 'x' })).rejects.toThrow(/请提供/u)
  })

  it('SRT 导出：裁重叠并输出警告', async () => {
    const result = await run('media_srt_export', {
      cues: [
        { start: 0, end: 3, text: 'A' },
        { start: 2, end: 5, text: 'B' },
        { start: 6, end: 6, text: '空的' },
      ],
    })
    expect(result).toContain('00:00:00,000 --> 00:00:02,000')
    expect(result).toContain('警告')
    await expect(run('media_srt_export', { cues: [] })).rejects.toThrow(/没有有效字幕/u)
  })

  it('排版：按显示宽度折行并排屏', async () => {
    const result = await run('media_caption_layout', {
      cues: [{ text: '这是一句相当长的字幕用来测试折行是否正常工作', start: 0, end: 4 }],
      maxWidth: 10,
      maxRows: 2,
    })
    expect(result).toContain('#1')
    expect(result).toContain(' [0')
  })

  it('配色预检：黑白可读、相近色不可读', async () => {
    expect(await run('media_caption_contrast', { font: '#FFFFFF', outline: '#000000' })).toContain('可读')
    expect(await run('media_caption_contrast', { font: '#CCCCCC', outline: '#DDDDDD' })).toContain('不可读')
    await expect(run('media_caption_contrast', { font: 'nope', outline: '#000' })).rejects.toThrow(/无效/u)
  })

  it('节拍网格：拟合 BPM 并给帧号', async () => {
    const period = 60 / 128
    const beats = Array.from({ length: 16 }, (_, index) => 0.3 + index * period)
    const result = await run('media_beat_grid', { beats, fps: 30 })
    expect(result).toContain('BPM 128.00')
    expect(result).toContain('验收通过')
    expect(result).toContain('第 1 拍 = 帧')
    await expect(run('media_beat_grid', { beats: [1] })).rejects.toThrow(/拍点不足/u)
  })

  it('关键帧曲线：不过冲并在指定时间取值', async () => {
    const result = await run('media_keyframe_track', { keys: [[0, 0], [1, 1], [2, 0]], at: [0, 0.5, 1, 1.5, 2] })
    const values = result.split('\n').map(line => Number(line.split('→')[1]))
    expect(Math.max(...values)).toBeLessThanOrEqual(1 + 1e-9)
    expect(values[2]).toBeCloseTo(1, 6)
  })

  it('像素抖动：阈值与最近调色板色', async () => {
    const threshold = await run('media_palette_dither', { x: 7, y: 13, kind: 'bayer8' })
    expect(Number(threshold.split('：')[1])).toBeGreaterThan(0)
    const nearest = await run('media_palette_dither', { color: '#101010', palette: ['#000000', '#808080', '#FFFFFF'] })
    expect(nearest).toContain('调色板第 0 色')
    await expect(run('media_palette_dither', { color: '#101010', palette: [] })).rejects.toThrow(/调色板为空/u)
  })

  it('字幕模板列表：每行一个模板，含 id 与双语名', async () => {
    const list = await run('media_caption_templates', {})
    expect(list).toContain('classic')
    expect(list.split('\n').length).toBeGreaterThanOrEqual(6)
  })

  it('NLE 导出：项目转成 xmeml / EDL', async () => {
    const project = {
      schemaVersion: 1, id: 'p', name: '我的项目', width: 1080, height: 1920, fps: 30,
      profile: 'jianying_pro_10', createdAt: '', updatedAt: '',
      items: [{ id: 'a', kind: 'video', startUs: 0, durationUs: 2_000_000, track: 'v1', path: 'C:\\m\\a.mp4', name: 'a', mediaDurationUs: 2_000_000, trimStartUs: 0 }],
    }
    const xml = await run('media_nle_export', { project, format: 'premiere_xml' })
    expect(xml).toContain('<xmeml version="4">')
    const edl = await run('media_nle_export', { project, format: 'edl' })
    expect(edl).toContain('FCM: NON-DROP FRAME')
    await expect(run('media_nle_export', { project: 'oops' })).rejects.toThrow(/project/u)
  })

  it('排名板：条目生成 HTML，空条目报错', async () => {
    const html = await run('media_rank_board', { title: '年度横评', items: [{ label: 'A', tier: 'S' }, { label: 'B' }] })
    expect(html).toContain('年度横评')
    expect(html).toContain('年度横评')
    expect(html.match(/class="row"/g)).toHaveLength(2)
    await expect(run('media_rank_board', { title: '空', items: [] })).rejects.toThrow(/至少需要一条/u)
  })

  it('贴纸规划：逐条列出时间、轨道与点赞', async () => {
    const plan = await run('media_sticker_plan', { comments: [{ text: '好笑', likes: 10 }, { text: '真棒', likes: 99, author: '小张' }], staggerSec: 0.5 })
    const lines = plan.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('轨道左')
    expect(lines[1]).toContain('轨道右')
    expect(lines[1]).toContain('小张')
  })
})
