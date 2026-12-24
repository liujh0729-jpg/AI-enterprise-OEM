import { describe, expect, it } from 'vitest'
import {
  AUTOMATION_TEMPLATES,
  AIPDDCUT_TEMPLATES,
  automationTemplateIds,
  featuredTemplatePreviewRelative,
  fromFeaturedTemplate,
  listAutomationTemplates,
  listTemplates,
  templateById,
  templateGuidance,
} from '../src/tools/aipddcut/templates.js'

describe('模板目录：单一索引', () => {
  it('内置与精选存在于同一张表，按内置在前列举', () => {
    expect(automationTemplateIds()).toEqual([
      ...AUTOMATION_TEMPLATES.map(template => template.id),
      ...AIPDDCUT_TEMPLATES.map(template => template.id),
    ])
    // 同一张表意味着 id 唯一，不会因两组数据各查一次而重复。
    expect(new Set(automationTemplateIds()).size).toBe(automationTemplateIds().length)
  })

  it('两组模板都由 templateById 解析，且指向表内同一条记录', () => {
    expect(templateById('ad-30s')).toBe(AUTOMATION_TEMPLATES[0])
    expect(templateById('store-tuangou')?.id).toBe('store-tuangou')
    expect(templateById(' store-tuangou ')?.name).toBe('门店团购引流')
    expect(templateById('')).toBeUndefined()
    expect(templateById('   ')).toBeUndefined()
    expect(templateById('no-such-template')).toBeUndefined()
  })

  it('精选模板映射成自动化结构时字段逐一对应', () => {
    const featured = AIPDDCUT_TEMPLATES[0]!
    expect(fromFeaturedTemplate(featured)).toMatchObject({
      id: featured.id,
      name: featured.name,
      tagline: featured.tagline,
      description: featured.description,
      shotCount: featured.structure.length,
      targetDurationSec: featured.targetDurationSec,
      style: featured.style,
      aspect: featured.aspect,
      accent: featured.accent,
      captionStyle: featured.captionStyle,
      titleStyle: featured.titleStyle,
      structure: featured.structure,
      tips: featured.tips,
    })
  })

  it('列举接口各自只返回自己那一组', () => {
    expect(listAutomationTemplates().map(template => template.id)).toEqual(AUTOMATION_TEMPLATES.map(template => template.id))
    const summaries = listTemplates()
    expect(summaries.map(summary => summary.id)).toEqual(AIPDDCUT_TEMPLATES.map(template => template.id))
    expect(templateGuidance(AIPDDCUT_TEMPLATES[0]!).join('\n')).toContain('结构要求')
  })

  it('精选模板扩充到 12 个，且 id 唯一、kebab-case', () => {
    expect(AIPDDCUT_TEMPLATES).toHaveLength(12)
    const ids = AIPDDCUT_TEMPLATES.map(template => template.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    // 原有 6 个保持原样。
    expect(ids.slice(0, 6)).toEqual([
      'koubo-three-act',
      'product-five-shot',
      'store-tuangou',
      'photo-story',
      'knowledge-card',
      'montage-beat',
    ])
  })

  it('每个精选模板字段完整，列举项带 source: featured', () => {
    const summaries = listTemplates()
    for (const [index, template] of AIPDDCUT_TEMPLATES.entries()) {
      const fields = [template.name, template.tagline, template.description, template.category,
        template.aspect, template.accent, template.exampleBrief]
      for (const value of fields) {
        expect(value.trim()).not.toBe('')
      }
      expect(template.targetDurationSec).toBeGreaterThan(0)
      expect(template.structure.length).toBeGreaterThan(0)
      expect(template.tips.length).toBeGreaterThan(0)
      expect(template.placeholders.length).toBeGreaterThan(0)
      expect(['voiceover', 'montage', 'storyboard']).toContain(template.style)
      expect(['yellow', 'white', 'boxed']).toContain(template.captionStyle)
      expect(['band', 'big', 'minimal']).toContain(template.titleStyle)
      expect(summaries[index]?.source).toBe('featured')
      expect(templateById(template.id)?.id).toBe(template.id)
    }
  })

  it('精选模板有案例短片路径，未知 id 返回 null', () => {
    expect(featuredTemplatePreviewRelative('koubo-three-act')).toBe('assets/template-previews/koubo-three-act.mp4')
    expect(featuredTemplatePreviewRelative(' koubo-three-act ')).toBe('assets/template-previews/koubo-three-act.mp4')
    expect(featuredTemplatePreviewRelative('ad-30s')).toBeNull()
    expect(featuredTemplatePreviewRelative('tmpl-custom')).toBeNull()
    expect(featuredTemplatePreviewRelative('')).toBeNull()
  })
})
