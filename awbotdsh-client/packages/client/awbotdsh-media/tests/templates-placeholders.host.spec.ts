import { describe, expect, it } from 'vitest'
import {
  applyTemplate, fillInline, inlineKeys, normalizePlaceholders, validateTemplate,
  type TemplateFields,
} from '../src/studio/templates/placeholders.ts'
import {
  categoriesOf, defaultCategory, filterByCategory, normalizeCategories,
} from '../src/studio/templates/categories.ts'

const base: TemplateFields = { name: '我的口播', aspect: '9:16', targetDurationSec: 30, brief: '原简介', mediaHint: '原素材建议', captionText: '原字幕' }

describe('template placeholders', () => {
  it('normalizes placeholders dropping unknown targets and duplicates', () => {
    const list = normalizePlaceholders([
      { key: 'a', target: 'brief', label: '简介', defaultValue: '默认' },
      { key: 'b', target: 'nope' },
      { key: 'a', target: 'name', required: true },
      { target: 'aspect' },
    ])
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ key: 'a', target: 'name', required: true })
  })

  it('validates names, aspect, duration and duplicates', () => {
    const problems = validateTemplate({
      name: ' ',
      aspect: 'wide',
      targetDurationSec: 2,
      placeholders: [
        { key: 'a', target: 'brief', label: '简介', defaultValue: 'x' },
        { key: 'b', target: 'brief', label: '简介2', defaultValue: 'y' },
        { key: 'c', target: 'name', label: '名称', defaultValue: '', required: true },
      ],
    })
    expect(problems).toHaveLength(5)
  })

  it('applies only declared targets and preserves the rest', () => {
    const result = applyTemplate(base, { ...base, brief: '模板简介', name: '模板名' }, [
      { key: 'topic', target: 'brief', label: '主题', defaultValue: '默认主题' },
      { key: 'title', target: 'name', label: '名称', defaultValue: '模板名' },
    ], { topic: '夏天' })
    expect(result.fields.brief).toBe('夏天')
    expect(result.fields.name).toBe('模板名')
    // 未声明的字段保持用户原值。
    expect(result.fields.aspect).toBe('9:16')
    expect(result.fields.mediaHint).toBe('原素材建议')
    expect(result.replaced).toEqual(['brief', 'name'])
    expect(result.defaultsUsed).toEqual(['title'])
  })

  it('parses numeric duration placeholders and rejects missing required values', () => {
    const result = applyTemplate(base, base, [
      { key: 'd', target: 'targetDurationSec', label: '时长', defaultValue: '45' },
      { key: 'c', target: 'captionText', label: '字幕', defaultValue: '新字幕' },
    ])
    expect(result.fields.targetDurationSec).toBe(45)
    expect(result.fields.captionText).toBe('新字幕')
    expect(() => applyTemplate(base, base, [{ key: 'x', target: 'brief', label: '必填', defaultValue: '', required: true }]))
      .toThrow(/必填/)
  })

  it('fills inline placeholders and lists their keys', () => {
    expect(fillInline('主题：{{ topic }}，风格：{{style}}', { topic: '夏天' })).toBe('主题：夏天，风格：{{style}}')
    expect(inlineKeys('{{a}} 和 {{ b }}')).toEqual(['a', 'b'])
  })
})

describe('template categories', () => {
  it('normalizes to the whitelist', () => {
    expect(normalizeCategories(['cinema', 'nope', 'cinema', 'retro'])).toEqual(['cinema', 'retro'])
    expect(normalizeCategories('cinema')).toEqual([])
  })

  it('falls back to a type default', () => {
    expect(defaultCategory('montage')).toBe('cinema')
    expect(categoriesOf('voiceover', undefined)).toEqual(['social'])
    expect(categoriesOf('voiceover', ['branding'])).toEqual(['branding'])
  })

  it('filters items by category', () => {
    const items = [{ id: 1, categories: ['cinema'] as const }, { id: 2, categories: ['social'] as const }]
    expect(filterByCategory(items, 'cinema').map(item => item.id)).toEqual([1])
    expect(filterByCategory(items, '')).toHaveLength(2)
  })
})
