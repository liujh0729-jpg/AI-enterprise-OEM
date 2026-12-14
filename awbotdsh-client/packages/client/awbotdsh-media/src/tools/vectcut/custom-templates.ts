import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { rootDir } from './paths.js'
import { inside, numberOr, object, type JsonObject } from './types.js'

/**
 * 「我的模板」：用户自建的口播/图文/混剪制作配方。
 * 只保存制作参数（名称、类型、画幅、时长、简介、素材建议），
 * 不注册进自动化模板 id 表，也不产生素材文件。
 */

export type CustomTemplateType = 'voiceover' | 'storyboard' | 'montage'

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

function toTemplate(raw: JsonObject, id: string): CustomTemplate {
  if (raw.schemaVersion !== 1) throw new Error('模板文件格式无效')
  const type = typeOf(raw.type)
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : ''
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
    source: 'custom',
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
  }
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
    createdAt: stamp,
    updatedAt: stamp,
  }
  const dir = templateDirOf(id)
  await mkdir(dir, { recursive: true })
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
