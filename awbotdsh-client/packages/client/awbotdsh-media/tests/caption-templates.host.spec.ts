import { describe, expect, it } from 'vitest'
import {
  captionTemplate,
  DEFAULT_TEMPLATE_ID,
  listCaptionTemplates,
  planTemplateMotion,
  resolveTemplateLayout,
} from '../src/pipeline/caption-templates.ts'

describe('模板库', () => {
  it('列表非空、id 唯一、默认模板排第一', () => {
    const templates = listCaptionTemplates()
    expect(templates.length).toBeGreaterThanOrEqual(6)
    expect(new Set(templates.map(template => template.id)).size).toBe(templates.length)
    expect(templates[0]?.id).toBe(DEFAULT_TEMPLATE_ID)
  })

  it('空 id 返回默认模板，未知 id 明确报错', () => {
    expect(captionTemplate('').id).toBe(DEFAULT_TEMPLATE_ID)
    expect(() => captionTemplate('nope')).toThrow(/未知字幕模板.*classic/u)
  })

  it('每个模板都有中英文名与描述', () => {
    for (const template of listCaptionTemplates()) {
      expect(template.name.zh).not.toBe('')
      expect(template.name.en).not.toBe('')
      expect(template.description.zh).not.toBe('')
    }
  })
})

describe('排版换算', () => {
  it('按画布高宽换算字号与内距', () => {
    const template = captionTemplate('classic')
    const layout = resolveTemplateLayout(template, { width: 1080, height: 1920 })
    expect(layout.fontPx).toBe(Math.round(1920 * 0.026))
    expect(layout.insetPx).toBe(Math.round(1080 * 0.06))
    expect(layout.maxWidth).toBeGreaterThan(8)
    expect(layout.maxRows).toBe(2)
  })

  it('非法画布尺寸回退到竖屏默认值', () => {
    const layout = resolveTemplateLayout(captionTemplate('classic'), { width: 0, height: Number.NaN })
    expect(layout.fontPx).toBeGreaterThan(16)
  })

  it('双语按行对齐的模板允许三行', () => {
    expect(resolveTemplateLayout(captionTemplate('word-pop'), { width: 1080, height: 1920 }).maxRows).toBe(3)
  })
})

describe('动效规划', () => {
  it('帧数随 fps 变化且不超过 cue 时长的一半', () => {
    const template = captionTemplate('keyword-slam')
    const at30 = planTemplateMotion(template, { fps: 30, cueSec: 2 })
    const at60 = planTemplateMotion(template, { fps: 60, cueSec: 2 })
    expect(at60.enter.frames).toBeGreaterThan(at30.enter.frames)
    const short = planTemplateMotion(template, { fps: 30, cueSec: 0.2 })
    expect(short.enter.frames).toBeLessThanOrEqual(3)
  })

  it('强调词按词数选择，缩放来自模板', () => {
    expect(planTemplateMotion(captionTemplate('keyword-slam'), { words: 1 }).emphasis).toMatchObject({ wordIndex: 0, scale: 1.3 })
    expect(planTemplateMotion(captionTemplate('keyword-slam'), { words: 5 }).emphasis.wordIndex).toBe(1)
  })

  it('无出场动效的模板出场帧数为 0', () => {
    expect(planTemplateMotion(captionTemplate('word-pop')).exit.frames).toBe(0)
  })
})
