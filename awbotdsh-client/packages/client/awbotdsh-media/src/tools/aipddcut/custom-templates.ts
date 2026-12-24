import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, isAbsolute, join, resolve } from 'node:path'
import { rootDir } from './paths.js'
import { inside, numberOr, object, type JsonObject } from './types.js'
import { normalizePlaceholders, type TemplatePlaceholder } from '../../studio/templates/placeholders.ts'
import { normalizeCategories, categoriesOf, type TemplateCategory } from '../../studio/templates/categories.ts'

/**
 * 「我的模板」：用户自建的口播/图文/混剪制作配方。
 * 只保存制作参数（名称、类型、画幅、时长、简介、素材建议），
 * 不注册进自动化模板 id 表，也不产生素材文件。
 */

export type CustomTemplateType = 'voiceover' | 'storyboard' | 'montage'

/** 封面：视频或图片二选一，只记录项目内相对路径与类型。 */
export interface TemplateCover {
  readonly kind: 'video' | 'image'
  /** 相对模板目录的路径，例如 `cover.mp4`。 */
  readonly file: string
}

/** 模板里的参考材料段落：例如从参考项目熔炼的工作流要点。 */
export interface TemplateSection {
  readonly title: string
  readonly body: string
}

export interface CustomTemplate {
  readonly schemaVersion: 1
  readonly id: string
  readonly name: string
  readonly type: CustomTemplateType
  readonly aspect: string
  readonly style: CustomTemplateType
  readonly targetDurationSec: number
  readonly brief: string
  readonly mediaHint: string
  /** 封面（可选）：视频或图片二选一。 */
  readonly cover?: TemplateCover
  /** 参考材料（可选）：方法与工作流要点，使用时注入规划。 */
  readonly sections?: readonly TemplateSection[]
  /** 占位符（可选）：应用模板时只替换被声明的字段。 */
  readonly placeholders?: readonly TemplatePlaceholder[]
  /** 题材类别（可选）：模板库筛选维度。 */
  readonly categories?: readonly TemplateCategory[]
  readonly createdAt: string
  readonly updatedAt: string
}

export interface CustomTemplateSummary {
  readonly id: string
  readonly name: string
  readonly type: CustomTemplateType
  readonly style: CustomTemplateType
  readonly aspect: string
  readonly targetDurationSec: number
  readonly description: string
  readonly brief: string
  readonly mediaHint: string
  readonly cover?: TemplateCover
  /** 封面的面板预览地址（相对模板目录解析）。 */
  readonly coverUrl?: string
  /** 参考材料（方法与工作流要点）。 */
  readonly sections?: readonly TemplateSection[]
  readonly placeholders?: readonly TemplatePlaceholder[]
  readonly categories?: readonly TemplateCategory[]
  readonly source: 'custom'
  readonly createdAt: string
  readonly updatedAt: string
}

export interface CreateCustomTemplateInput {
  readonly name?: string | undefined
  readonly type?: string | undefined
  readonly brief?: string | undefined
  readonly aspect?: string | undefined
  readonly targetDurationSec?: number | undefined
  readonly mediaHint?: string | undefined
  /** 封面文件的本机绝对路径；与 coverKind 一起提供。 */
  readonly coverPath?: string | undefined
  readonly coverKind?: string | undefined
  /** 参考材料：`{title, body}` 数组或 `标题\n正文` 的纯文本。 */
  readonly sections?: unknown
  /** 占位符与类别：形状不合法的项会被丢弃。 */
  readonly placeholders?: unknown
  readonly categories?: unknown
}

/** 画幅白名单：与创作设置里的可选比例保持一致。 */
const ASPECTS: readonly string[] = ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9']

const TYPES: readonly CustomTemplateType[] = ['voiceover', 'storyboard', 'montage']

const TYPE_LABELS: Readonly<Record<CustomTemplateType, string>> = {
  voiceover: '口播',
  storyboard: '图文',
  montage: '混剪',
}

const TYPE_DEFAULT_NAMES: Readonly<Record<CustomTemplateType, string>> = {
  voiceover: '我的口播模板',
  storyboard: '我的图文模板',
  montage: '我的混剪模板',
}

const TEMPLATE_ID = /^tmpl-[0-9a-f]{12}$/

export function customTemplatesRoot(): string {
  return join(rootDir(), 'templates')
}

function templateDirOf(id: string): string {
  const key = (id || '').trim()
  if (!TEMPLATE_ID.test(key)) throw new Error('模板标识无效')
  const dir = join(customTemplatesRoot(), key)
  if (!inside(customTemplatesRoot(), dir)) throw new Error('模板路径越界')
  return dir
}

function isType(value: unknown): value is CustomTemplateType {
  return typeof value === 'string' && TYPES.some(item => item === value)
}

/** 类型未知时回退口播；style 与 type 同源，读取旧文件时也按白名单收敛。 */
function typeOf(value: unknown): CustomTemplateType {
  return isType(value) ? value : 'voiceover'
}

function aspectOf(value: unknown): string {
  return typeof value === 'string' && ASPECTS.includes(value.trim()) ? value.trim() : '9:16'
}

function durationOf(value: unknown): number {
  const seconds = Math.round(numberOr(value, 30))
  return Math.min(1800, Math.max(5, seconds))
}

function briefOf(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 8000) : ''
}

function mediaHintOf(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 200) : ''
}

function nameOf(value: unknown, type: CustomTemplateType): string {
  const text = typeof value === 'string'
    ? value.trim().replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-').replace(/\s+/g, ' ').slice(0, 80)
    : ''
  return text || TYPE_DEFAULT_NAMES[type]
}

function descriptionOf(name: string, type: CustomTemplateType, brief: string): string {
  if (brief !== '') return brief.slice(0, 80)
  return `${name}：${TYPE_LABELS[type]}型模板，可直接用于一键创作`
}

function nowIso(): string {
  return new Date().toISOString()
}

/** 封面：视频或图片二选一；类型未知时按扩展名推断。 */
const COVER_VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.mkv'])
const COVER_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp'])

function coverOf(value: unknown): TemplateCover | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as { kind?: unknown; file?: unknown }
  if (typeof input.file !== 'string' || !input.file) return undefined
  const file = input.file.replace(/\\/g, '/').replace(/^\/+/, '')
  if (file.includes('..')) return undefined
  const kind: 'video' | 'image' = input.kind === 'video' || input.kind === 'image'
    ? input.kind
    : COVER_VIDEO_EXT.has(extname(file).toLowerCase()) ? 'video' : 'image'
  return { kind, file }
}

/**
 * 封面文件校验并复制进模板目录。
 *
 * 只接受本机绝对路径与已知扩展名；视频或图片二选一，扩展名与声明的类型必须一致。
 * @returns 复制后的封面描述；路径为空时返回 undefined。
 */
async function installCover(dir: string, path: unknown, kind: unknown): Promise<TemplateCover | undefined> {
  const raw = typeof path === 'string' ? path.trim() : ''
  if (!raw) return undefined
  if (!isAbsolute(raw)) throw new Error(`封面需要本机绝对路径：${raw}`)
  const source = resolve(raw)
  const info = await stat(source).catch(() => null)
  if (!info?.isFile()) throw new Error(`封面文件不存在：${source}`)
  const extension = extname(source).toLowerCase()
  const isVideo = COVER_VIDEO_EXT.has(extension)
  const isImage = COVER_IMAGE_EXT.has(extension)
  if (!isVideo && !isImage) throw new Error(`封面只支持视频（${[...COVER_VIDEO_EXT].join(' / ')}）或图片（${[...COVER_IMAGE_EXT].join(' / ')}）`)
  const declared = kind === 'video' || kind === 'image' ? kind : isVideo ? 'video' : 'image'
  if (declared === 'video' && !isVideo) throw new Error('封面选择的是视频，但文件不是视频格式')
  if (declared === 'image' && !isImage) throw new Error('封面选择的是图片，但文件不是图片格式')
  if (info.size > 2 * 1024 * 1024 * 1024) throw new Error('封面文件超过 2GB')
  const stored = `cover${extension}`
  await copyFile(source, join(dir, stored))
  return { kind: declared, file: stored }
}

/** 段落上限：条数与每条字数都设上限，保证模板文件始终有界。 */
const MAX_SECTIONS = 20
const MAX_SECTION_BODY = 8000

/**
 * 参考材料规范化：接受 `{title, body}` 数组，或按 `## 标题` 分段的纯文本。
 * 空标题给默认名，超长截断，空正文丢弃。
 */
export function sectionsOf(value: unknown): TemplateSection[] {
  const rows: Array<{ title: unknown; body: unknown }> = []
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        rows.push({ title: (item as { title?: unknown }).title, body: (item as { body?: unknown }).body })
      }
    }
  } else if (typeof value === 'string' && value.trim()) {
    const parts = value.split(/^#{1,3}\s+/m).filter(Boolean)
    for (const part of parts) {
      const [first, ...rest] = part.split('\n')
      const hasTitle = rest.length > 0 && (first ?? '').trim()
      rows.push(hasTitle ? { title: first, body: rest.join('\n') } : { title: '', body: part })
    }
  }
  return rows.flatMap((row, index) => {
    const body = typeof row.body === 'string' ? row.body.trim().slice(0, MAX_SECTION_BODY) : ''
    if (!body) return []
    const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim().slice(0, 80) : `参考 ${index + 1}`
    return [{ title, body }]
  }).slice(0, MAX_SECTIONS)
}

/** 模板内参考材料拼成一段提示词文本；没有材料时为空串。 */
export function templateReferenceText(sections: readonly TemplateSection[] | undefined): string {
  if (!sections?.length) return ''
  return sections.map(section => `## ${section.title}\n${section.body}`).join('\n\n')
}

function toTemplate(raw: JsonObject, id: string): CustomTemplate {
  if (raw.schemaVersion !== 1) throw new Error('模板文件格式无效')
  const type = typeOf(raw.type)
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : ''
  const cover = coverOf(raw.cover)
  const sections = sectionsOf(raw.sections)
  const placeholders = normalizePlaceholders(raw.placeholders)
  const categories = normalizeCategories(raw.categories)
  return {
    schemaVersion: 1,
    id,
    name: nameOf(raw.name, type),
    type,
    aspect: aspectOf(raw.aspect),
    style: typeOf(raw.style),
    targetDurationSec: durationOf(raw.targetDurationSec),
    brief: briefOf(raw.brief),
    mediaHint: mediaHintOf(raw.mediaHint),
    ...(cover ? { cover } : {}),
    ...(sections.length ? { sections } : {}),
    ...(placeholders.length ? { placeholders } : {}),
    ...(categories.length ? { categories } : {}),
    createdAt,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : createdAt,
  }
}

function summaryOf(template: CustomTemplate): CustomTemplateSummary {
  return {
    id: template.id,
    name: template.name,
    type: template.type,
    style: template.style,
    aspect: template.aspect,
    targetDurationSec: template.targetDurationSec,
    description: descriptionOf(template.name, template.type, template.brief),
    brief: template.brief,
    mediaHint: template.mediaHint,
    ...(template.cover ? { cover: template.cover, coverUrl: `/api/drama/aipddcut/template/cover?id=${template.id}` } : {}),
    ...(template.sections?.length ? { sections: template.sections } : {}),
    ...(template.placeholders?.length ? { placeholders: template.placeholders } : {}),
    categories: categoriesOf(template.type, template.categories),
    source: 'custom',
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
  }
}

/** 模板封面文件的本机路径；没有封面时返回 null。 */
export async function customTemplateCoverFile(id: string): Promise<{ file: string; kind: 'video' | 'image' } | null> {
  const template = await readCustomTemplate(id)
  if (!template.cover) return null
  const cover = template.cover
  return { file: join(templateDirOf(template.id), cover.file), kind: cover.kind }
}

async function readCustomTemplate(id: string): Promise<CustomTemplate> {
  const file = join(templateDirOf(id), 'template.json')
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error as { code?: unknown }).code === 'ENOENT') {
      throw new Error(`模板 ${id} 不存在：可能已被删除，请刷新模板列表`)
    }
    throw error
  }
  return toTemplate(object(JSON.parse(raw)), id)
}

export async function listCustomTemplates(): Promise<CustomTemplateSummary[]> {
  const root = customTemplatesRoot()
  await mkdir(root, { recursive: true })
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const templates: CustomTemplateSummary[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !TEMPLATE_ID.test(entry.name)) continue
    try {
      templates.push(summaryOf(await readCustomTemplate(entry.name)))
    } catch {
      // 损坏的模板文件不阻塞列表；用户可删除对应目录。
    }
  }
  return templates.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

export async function createCustomTemplate(input: CreateCustomTemplateInput = {}): Promise<CustomTemplate> {
  const type = typeOf(input.type)
  const id = `tmpl-${randomUUID().replace(/-/g, '').slice(0, 12)}`
  const stamp = nowIso()
  const dir = templateDirOf(id)
  await mkdir(dir, { recursive: true })
  const cover = await installCover(dir, input.coverPath, input.coverKind)
  const sections = sectionsOf(input.sections)
  const placeholders = normalizePlaceholders(input.placeholders)
  const categories = normalizeCategories(input.categories)
  const template: CustomTemplate = {
    schemaVersion: 1,
    id,
    name: nameOf(input.name, type),
    type,
    aspect: aspectOf(input.aspect),
    style: type,
    targetDurationSec: durationOf(input.targetDurationSec),
    brief: briefOf(input.brief),
    mediaHint: mediaHintOf(input.mediaHint),
    ...(cover ? { cover } : {}),
    ...(sections.length ? { sections } : {}),
    ...(placeholders.length ? { placeholders } : {}),
    ...(categories.length ? { categories } : {}),
    createdAt: stamp,
    updatedAt: stamp,
  }
  const file = join(dir, 'template.json')
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(template, null, 2) + '\n', 'utf8')
  await rename(temporary, file)
  return template
}

export async function deleteCustomTemplate(id: string): Promise<{ ok: true; id: string }> {
  const key = (id || '').trim()
  const dir = templateDirOf(key)
  if (!existsSync(dir)) throw new Error(`模板 ${key} 不存在：可能已被删除，请刷新模板列表`)
  await rm(dir, { recursive: true, force: true })
  return { ok: true, id: key }
}

export async function renameCustomTemplate(id: string, name: string): Promise<CustomTemplate> {
  const key = (id || '').trim()
  const preset = await readCustomTemplate(key)
  const next: CustomTemplate = {
    ...preset,
    name: nameOf(name, preset.type),
    updatedAt: nowIso(),
  }
  await writeFile(join(templateDirOf(key), 'template.json'), JSON.stringify(next, null, 2) + '\n', 'utf8')
  return next
}
