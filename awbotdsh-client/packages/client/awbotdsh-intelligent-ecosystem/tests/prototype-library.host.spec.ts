import { describe, expect, it } from 'vitest'
import { craftRulesFor, getCraftRule, getDesignSkill, getDesignSystem, getDesignTemplate, getPromptTemplate, listCraftRules, listDesignSkills, listDesignSystems, listDesignTemplates, listPromptTemplates } from '../src/daily/prototype/library.ts'
import { extractTemplateHtml, sanitizeHtml } from '../src/daily/prototype/html.ts'

describe('OpenDesign asset library', () => {
  it('indexes the ported design systems, templates and craft rules', () => {
    const systems = listDesignSystems()
    expect(systems.length).toBeGreaterThan(100)
    expect(systems.every(item => item.id && item.name)).toBe(true)
    const templates = listDesignTemplates()
    expect(templates.length).toBeGreaterThan(100)
    expect(listDesignTemplates('prototype').length).toBeGreaterThan(40)
    expect(listDesignTemplates('deck').length).toBeGreaterThan(40)
    expect(listCraftRules().length).toBeGreaterThanOrEqual(10)
  })

  it('reads a design system with prose and tokens', () => {
    const stripe = getDesignSystem('stripe')
    expect(stripe).not.toBeNull()
    expect(stripe?.design).toContain('Stripe')
    expect(stripe?.tokens).toContain(':root')
    expect(getDesignSystem('../evil')).toBeNull()
  })

  it('indexes functional skills and prompt templates', () => {
    const skills = listDesignSkills()
    expect(skills.length).toBeGreaterThan(100)
    expect(skills.every(item => item.id && item.name)).toBe(true)
    const skill = getDesignSkill(skills[0]!.id)
    expect(skill?.content.length).toBeGreaterThan(0)
    expect(getDesignSkill('../evil')).toBeNull()

    const prompts = listPromptTemplates()
    expect(prompts.length).toBeGreaterThan(50)
    expect(listPromptTemplates('image').every(item => item.surface === 'image')).toBe(true)
    const detail = getPromptTemplate(prompts[0]!.id)
    expect(detail?.prompt.length).toBeGreaterThan(0)
    expect(getPromptTemplate('missing-template')).toBeNull()
  })

  it('reads a template and resolves its craft rules', () => {
    const dashboard = getDesignTemplate('dashboard')
    expect(dashboard?.mode).toBe('prototype')
    expect(dashboard?.example).toContain('<!doctype html>')
    expect(getCraftRule('color')?.content.length).toBeGreaterThan(100)
    expect(craftRulesFor(['color', 'missing-rule']).map(rule => rule.id)).toEqual(['color'])
  })
})

describe('native HTML page sanitizing', () => {
  it('drops scripts, event handlers, external resources and javascript URLs', () => {
    const dirty = '<script>alert(1)</script><div onclick="x()" style="color:red;background:url(https://evil/x.png)">hi</div><a href="javascript:alert(1)">bad</a><a href="https://ok.example">ok</a><iframe src="https://evil"></iframe><img src="https://evil/x.png">'
    const clean = sanitizeHtml(dirty)
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('https://evil')
    expect(clean).not.toContain('url(https')
    expect(clean).toContain('href="https://ok.example"')
    expect(clean).toContain('color:red')
  })

  it('splits a template example into styles and body', () => {
    const { styles, body } = extractTemplateHtml('<html><head><style>h1{color:red}</style></head><body><h1>Hi</h1></body></html>')
    expect(styles).toContain('h1{color:red}')
    expect(body).toBe('<h1>Hi</h1>')
  })
})
