/**
 * OpenDesign 设计资产库：设计系统（DESIGN.md + tokens.css + manifest）、
 * 页面模板（SKILL.md + example.html）与 craft 设计规则。
 * 资产随插件分发在 design-open/assets 下，只读使用，不修改上游文件。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface DesignSystemSummary {
  id: string
  name: string
  category: string
  description: string
  hasTokens: boolean
  hasComponents: boolean
}

export interface DesignTemplateSummary {
  id: string
  name: string
  description: string
  mode: string
  triggers: string[]
  hasExample: boolean
}

export interface DesignSystemDetail extends DesignSystemSummary {
  design: string
  tokens: string
  usage: string
}

export interface DesignTemplateDetail extends DesignTemplateSummary {
  skill: string
  example: string
}

export interface CraftRule {
  id: string
  title: string
  content: string
}

export interface DesignSkillSummary {
  id: string
  name: string
  description: string
  triggers: string[]
}

export interface PromptTemplateSummary {
  id: string
  surface: string
  title: string
  summary: string
  category: string
  tags: string[]
  aspect: string
}

export interface PromptTemplateDetail extends PromptTemplateSummary {
  prompt: string
  model: string
  source: { repo?: string; license?: string; author?: string; url?: string }
}

/** 资产根目录：源码运行与打包运行都从当前模块向上找 design-open/assets。 */
export function designAssetsRoot (): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, 'design-open', 'assets')
    if (existsSync(join(candidate, 'design-systems')) && existsSync(join(candidate, 'design-templates'))) return candidate
    dir = dirname(dir)
  }
  return join(process.cwd(), 'design-open', 'assets')
}

function readText (path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

function listDirs (root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('_') && !entry.name.startsWith('.'))
      .map(entry => entry.name)
      .sort()
  } catch {
    return []
  }
}

/** Frontmatter 只取需要的几个字段：单行标量与 `|` 多行块。 */
function frontmatter (text: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)
  if (!match) return {}
  const fields: Record<string, string> = {}
  const lines = (match[1] ?? '').split(/\r?\n/u)
  let key = ''
  let block: string[] | null = null
  const flush = (): void => {
    if (key && block) fields[key] = block.join('\n').trim()
    block = null
  }
  for (const line of lines) {
    const pair = /^([A-Za-z_][\w-]*):\s*(.*)$/u.exec(line)
    if (pair) {
      flush()
      key = pair[1] ?? ''
      const value = (pair[2] ?? '').trim()
      if (value === '|' || value === '>') block = []
      else if (value) fields[key] = value.replace(/^["']|["']$/gu, '')
      else block = null
      continue
    }
    if (block) block.push(line.replace(/^\s{2}/u, ''))
  }
  flush()
  return fields
}

function manifestOf (dir: string): Record<string, unknown> {
  const raw = readText(join(dir, 'manifest.json'))
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function str (value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function listDesignSystems (): DesignSystemSummary[] {
  const root = join(designAssetsRoot(), 'design-systems')
  return listDirs(root).flatMap((id) => {
    const dir = join(root, id)
    const design = join(dir, 'DESIGN.md')
    if (!existsSync(design)) return []
    const manifest = manifestOf(dir)
    const designText = readText(design)
    const heading = /^#\s+(.+)$/mu.exec(designText)?.[1] ?? id
    return [{
      id,
      name: str(manifest.name) || heading,
      category: str(manifest.category) || (/^>\s*Category:\s*(.+)$/mu.exec(designText)?.[1] ?? ''),
      description: str(manifest.description),
      hasTokens: existsSync(join(dir, 'tokens.css')),
      hasComponents: existsSync(join(dir, 'components.html')),
    }]
  })
}

export function getDesignSystem (id: string): DesignSystemDetail | null {
  if (!/^[a-zA-Z0-9_-]{1,80}$/u.test(id)) return null
  const summary = listDesignSystems().find(item => item.id === id)
  if (!summary) return null
  const dir = join(designAssetsRoot(), 'design-systems', id)
  return {
    ...summary,
    design: readText(join(dir, 'DESIGN.md')),
    tokens: readText(join(dir, 'tokens.css')),
    usage: readText(join(dir, 'USAGE.md')),
  }
}

export function listDesignTemplates (mode?: string): DesignTemplateSummary[] {
  const root = join(designAssetsRoot(), 'design-templates')
  return listDirs(root).flatMap((id) => {
    const dir = join(root, id)
    const skill = join(dir, 'SKILL.md')
    if (!existsSync(skill)) return []
    const meta = frontmatter(readText(skill))
    const odMode = /^\s*mode:\s*"?([a-z-]+)"?/mu.exec(readText(skill))?.[1] ?? ''
    if (mode && odMode !== mode) return []
    const triggers = (readText(skill).match(/^triggers:\s*\n((?:\s+-\s+.+\n?)+)/mu)?.[1] ?? '')
      .split(/\r?\n/u).map(line => line.replace(/^\s*-\s*/u, '').replace(/^["']|["']$/gu, '')).filter(Boolean)
    return [{
      id,
      name: meta.name || id,
      description: meta.description || '',
      mode: odMode || 'template',
      triggers,
      hasExample: existsSync(join(dir, 'example.html')),
    }]
  })
}

export function getDesignTemplate (id: string): DesignTemplateDetail | null {
  if (!/^[a-zA-Z0-9_-]{1,80}$/u.test(id)) return null
  const summary = listDesignTemplates().find(item => item.id === id)
  if (!summary) return null
  const dir = join(designAssetsRoot(), 'design-templates', id)
  return {
    ...summary,
    skill: readText(join(dir, 'SKILL.md')),
    example: readText(join(dir, 'example.html')),
  }
}

const CRAFT_TITLES: Record<string, string> = {  'color': '色彩',
  'typography': '排版',
  'typography-hierarchy': '排版层级',
  'typography-hierarchy-editorial': '编辑式排版层级',
  'form-validation': '表单校验',
  'state-coverage': '状态覆盖',
  'accessibility-baseline': '可访问性基线',
  'animation-discipline': '动效纪律',
  'laws-of-ux': 'UX 定律',
  'anti-ai-slop': '去 AI 味',
  'rtl-and-bidi': 'RTL 与双向文本',
}

export function listCraftRules (): Array<{ id: string; title: string }> {
  const root = join(designAssetsRoot(), 'craft')
  try {
    return readdirSync(root)
      .filter(name => name.endsWith('.md') && !/^(README|AGENTS|FUTURE_SECTIONS)\.md$/u.test(name))
      .map(name => name.replace(/\.md$/u, ''))
      .sort()
      .map(id => ({ id, title: CRAFT_TITLES[id] ?? id }))
  } catch {
    return []
  }
}

export function getCraftRule (id: string): CraftRule | null {
  if (!/^[a-zA-Z0-9_-]{1,80}$/u.test(id)) return null
  const path = join(designAssetsRoot(), 'craft', id + '.md')
  if (!existsSync(path)) return null
  return { id, title: CRAFT_TITLES[id] ?? id, content: readText(path) }
}

/** 文档绑定的设计系统 token（:root 块）；未绑定或资产缺失时返回空串。 */
export function designTokensOf (doc: { design?: { systemId?: string } }): string {
  const id = doc.design ? doc.design.systemId : ''
  if (!id) return ''
  const system = getDesignSystem(id)
  if (!system) return ''
  const match = /(:root\s*\{[\s\S]*?\})/u.exec(system.tokens)
  return match ? match[1] ?? '' : system.tokens.slice(0, 200_000)
}

/** 设计提示需要的 craft 正文：按模板声明的 requires 取，缺省取核心几条。 */
export function craftRulesFor (ids: string[]): CraftRule[] {
  const wanted = ids.length ? ids : ['state-coverage', 'accessibility-baseline', 'laws-of-ux']
  return wanted.map(getCraftRule).filter((rule): rule is CraftRule => Boolean(rule))
}

function triggersOf(text: string): string[] {
  return (/^triggers:\s*\n((?:\s+-\s+.+\n?)+)/mu.exec(text)?.[1] ?? '')
    .split(/\r?\n/u)
    .map(line => line.replace(/^\s*-\s*/u, '').replace(/^["']|["']$/gu, ''))
    .filter(Boolean)
}

/** 功能技能（skills/）：在设计任务中可按需调用的能力清单。 */
export function listDesignSkills (): DesignSkillSummary[] {
  const root = join(designAssetsRoot(), 'skills')
  return listDirs(root).flatMap((id) => {
    const path = join(root, id, 'SKILL.md')
    if (!existsSync(path)) return []
    const text = readText(path)
    const meta = frontmatter(text)
    return [{
      id,
      name: meta.name || id,
      description: (meta.description || '').replace(/\s+/gu, ' ').trim(),
      triggers: triggersOf(text),
    }]
  })
}

export function getDesignSkill (id: string, limit = 20_000): { id: string; name: string; content: string } | null {
  if (!/^[a-zA-Z0-9_-]{1,80}$/u.test(id)) return null
  const path = join(designAssetsRoot(), 'skills', id, 'SKILL.md')
  if (!existsSync(path)) return null
  const text = readText(path)
  return { id, name: frontmatter(text).name || id, content: text.slice(0, limit) }
}

function promptTemplateOf (path: string, id: string): PromptTemplateDetail | null {
  const raw = readText(path)
  if (!raw) return null
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return null
  }
  const source = parsed.source && typeof parsed.source === 'object' ? parsed.source as Record<string, unknown> : {}
  return {
    id: str(parsed.id) || id,
    surface: str(parsed.surface),
    title: str(parsed.title) || id,
    summary: str(parsed.summary),
    category: str(parsed.category),
    tags: Array.isArray(parsed.tags) ? parsed.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    aspect: str(parsed.aspect),
    prompt: str(parsed.prompt),
    model: str(parsed.model),
    source: {
      ...(str(source.repo) ? { repo: str(source.repo) } : {}),
      ...(str(source.license) ? { license: str(source.license) } : {}),
      ...(str(source.author) ? { author: str(source.author) } : {}),
      ...(str(source.url) ? { url: str(source.url) } : {}),
    },
  }
}

const PROMPT_SURFACES = ['image', 'video'] as const

/** 图片 / 视频提示词模板清单。 */
export function listPromptTemplates (surface?: string): PromptTemplateSummary[] {
  const root = join(designAssetsRoot(), 'prompt-templates')
  const surfaces = surface && PROMPT_SURFACES.includes(surface as never) ? [surface] : [...PROMPT_SURFACES]
  const out: PromptTemplateSummary[] = []
  for (const item of surfaces) {
    for (const name of listFiles(join(root, item))) {
      if (!name.endsWith('.json')) continue
      const detail = promptTemplateOf(join(root, item, name), name.replace(/\.json$/u, ''))
      if (!detail) continue
      out.push({
        id: detail.id,
        surface: detail.surface || item,
        title: detail.title,
        summary: detail.summary,
        category: detail.category,
        tags: detail.tags,
        aspect: detail.aspect,
      })
    }
  }
  return out.sort((a, b) => a.surface.localeCompare(b.surface) || a.title.localeCompare(b.title))
}

export function getPromptTemplate (id: string): PromptTemplateDetail | null {
  if (!/^[a-zA-Z0-9_.-]{1,120}$/u.test(id)) return null
  for (const surface of PROMPT_SURFACES) {
    const path = join(designAssetsRoot(), 'prompt-templates', surface, id + '.json')
    if (!existsSync(path)) continue
    return promptTemplateOf(path, id)
  }
  return null
}

function listFiles (root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name).sort()
  } catch {
    return []
  }
}
