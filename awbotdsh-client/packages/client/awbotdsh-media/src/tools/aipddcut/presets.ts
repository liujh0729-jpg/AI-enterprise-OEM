import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { extname, isAbsolute, join, resolve } from 'node:path'
import { builtinPresetById, listBuiltinPresets } from './builtin-presets.js'
import { rootDir } from './paths.js'
import { addClip, addText, createProject, loadProject } from './project.js'
import { inside, isOverlayItem, isTextItem, numberOr, object, type ClipItem, type Project, type ProjectItem, type TextItem, type AIPDDCutProfile } from './types.js'

export type PlaceholderKind = 'text' | 'image' | 'video' | 'audio'

export interface PresetPlaceholder {
  readonly key: string
  readonly kind: PlaceholderKind
  readonly label: string
  readonly defaultValue: string
}

export interface PresetTextItem {
  readonly kind: 'text'
  readonly placeholder: string
  readonly text: string
  readonly startUs: number
  readonly durationUs: number
  readonly track: string
  readonly fontSize: number
  readonly color: string
  readonly bold: boolean
  readonly backgroundColor: string
  readonly backgroundAlpha: number
  readonly transformX: number
  readonly transformY: number
  readonly scale: number
}

export interface PresetClipItem {
  readonly kind: 'image' | 'video' | 'audio'
  readonly placeholder: string
  readonly path: string
  readonly name: string
  readonly startUs: number
  readonly durationUs: number
  readonly track: string
  readonly mediaDurationUs: number
  readonly trimStartUs: number
  readonly volume: number
  readonly speed: number
  readonly fadeInUs: number
  readonly fadeOutUs: number
  readonly width: number
  readonly height: number
  readonly scaleX: number
  readonly scaleY: number
  readonly transformX: number
  readonly transformY: number
  readonly rotation: number
}

export type PresetItem = PresetTextItem | PresetClipItem

export interface AipddCutPreset {
  readonly schemaVersion: 1
  readonly id: string
  readonly name: string
  readonly description: string
  readonly category: string
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly profile: AIPDDCutProfile
  readonly durationUs: number
  readonly placeholders: readonly PresetPlaceholder[]
  readonly items: readonly PresetItem[]
  readonly createdAt: string
  readonly updatedAt: string
}

export interface PresetSummary {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly category: string
  readonly durationUs: number
  readonly itemCount: number
  readonly placeholderCount: number
  readonly placeholders: readonly string[]
  readonly updatedAt: string
  /** true 表示内置预设（不可删除/重命名），false 表示磁盘上用户自建的预设。 */
  readonly builtin: boolean
}

export interface CreatePresetInput {
  readonly projectId: string
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly category?: string | undefined
  readonly startMs?: number | undefined
  readonly endMs?: number | undefined
}

export interface ApplyPresetInput {
  readonly presetId: string
  readonly projectId?: string | undefined
  readonly targetStartMs?: number | undefined
  readonly replacements?: Record<string, string> | undefined
  readonly projectName?: string | undefined
}

export interface ApplyPresetResult {
  readonly projectId: string
  readonly presetId: string
  readonly presetName: string
  readonly added: number
  readonly warnings: string[]
}

export function presetsRoot(): string {
  return join(rootDir(), 'presets')
}

function safeId(id: string): string {
  const value = (id || '').trim()
  if (!/^[a-z0-9][a-z0-9-]{3,80}$/.test(value)) throw new Error('预设标识无效')
  return value
}

function presetDirOf(id: string): string {
  const dir = join(presetsRoot(), safeId(id))
  if (!inside(presetsRoot(), dir)) throw new Error('预设路径越界')
  return dir
}

function cleanLabel(value: string, fallback: string): string {
  const text = (value || '').trim().replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-').replace(/\s+/g, ' ').slice(0, 80)
  return text || fallback
}

function nowIso(): string {
  return new Date().toISOString()
}

function presetFileOf(id: string): string {
  return join(presetDirOf(id), 'preset.json')
}

async function readPresetFromDisk(id: string): Promise<AipddCutPreset> {
  const raw = JSON.parse(await readFile(presetFileOf(id), 'utf8')) as unknown
  const record = object(raw)
  if (record.schemaVersion !== 1 || !Array.isArray(record.items)) throw new Error('预设文件格式无效')
  return record as unknown as AipddCutPreset
}

/**
 * 读取一个预设：磁盘优先，磁盘上没有时回退到同名内置预设。
 * @param id - 预设标识（用户预设或内置预设）。
 * @throws 磁盘没有该预设、也不是内置预设时。
 */
async function readPreset(id: string): Promise<AipddCutPreset> {
  if (existsSync(presetFileOf(id))) return readPresetFromDisk(id)
  const builtin = builtinPresetById(id)
  if (builtin !== undefined) return builtin
  throw new Error(`预设 ${safeId(id)} 不存在：可能已被删除，请刷新预设库`)
}

export async function listPresets(): Promise<PresetSummary[]> {
  const root = presetsRoot()
  await mkdir(root, { recursive: true })
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const presets: PresetSummary[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[a-z0-9][a-z0-9-]{3,80}$/.test(entry.name)) continue
    try {
      // 磁盘区块只读磁盘文件：目录名恰好与内置 id 相同时也不重复计入。
      const preset = await readPresetFromDisk(entry.name)
      presets.push({
        id: preset.id,
        name: preset.name,
        description: preset.description,
        category: preset.category,
        durationUs: preset.durationUs,
        itemCount: preset.items.length,
        placeholderCount: preset.placeholders.length,
        placeholders: preset.placeholders.map(item => item.key),
        updatedAt: preset.updatedAt,
        builtin: false,
      })
    } catch {
      // 损坏的预设不阻塞列表；用户可在预设库里删除它。
    }
  }
  presets.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  // 内置预设在前并保持定义顺序，用户预设按更新时间跟在后面。
  return [...listBuiltinPresets(), ...presets]
}

export async function inspectPreset(id: string): Promise<AipddCutPreset> {
  return readPreset(id)
}

function placeholderFor(kind: PlaceholderKind, counters: Record<PlaceholderKind, number>): string {
  counters[kind] += 1
  return `${kind}${counters[kind]}`
}

function clipToPreset(item: ClipItem, placeholder: string, path: string): PresetClipItem {
  return {
    kind: item.kind,
    placeholder,
    path,
    name: item.name,
    startUs: item.startUs,
    durationUs: item.durationUs,
    track: item.track,
    mediaDurationUs: item.mediaDurationUs,
    trimStartUs: item.trimStartUs,
    volume: item.volume,
    speed: item.speed,
    fadeInUs: item.fadeInUs,
    fadeOutUs: item.fadeOutUs,
    width: item.width,
    height: item.height,
    scaleX: item.scaleX,
    scaleY: item.scaleY,
    transformX: item.transformX,
    transformY: item.transformY,
    rotation: item.rotation,
  }
}

function textToPreset(item: TextItem, placeholder: string): PresetTextItem {
  return {
    kind: 'text',
    placeholder,
    text: item.text,
    startUs: item.startUs,
    durationUs: item.durationUs,
    track: item.track,
    fontSize: item.fontSize,
    color: item.color,
    bold: item.bold,
    backgroundColor: item.backgroundColor,
    backgroundAlpha: item.backgroundAlpha,
    transformX: item.transformX,
    transformY: item.transformY,
    scale: item.scale,
  }
}

function inRange(item: ProjectItem, startUs: number, endUs: number): boolean {
  return item.startUs + item.durationUs > startUs && item.startUs < endUs
}

/** 项目文件读不到时，把底层 ENOENT 换成可操作的中文提示。 */
async function loadPresetSourceProject(projectId: string): Promise<Project> {
  const id = (projectId || '').trim()
  if (id === '') throw new Error('缺少 AIPDDCut 项目 id：请从 AI 剪映生成记录里选择一次已完成的项目')
  try {
    return await loadProject(id)
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error as { code?: unknown }).code === 'ENOENT') {
      throw new Error(`找不到 AIPDDCut 项目 ${id}：预设只能从 AI 剪映生成的草稿/项目提取，影视项目不能直接创建预设`)
    }
    throw error
  }
}

export async function createPresetFromProject(input: CreatePresetInput): Promise<AipddCutPreset> {
  const project = await loadPresetSourceProject(input.projectId)
  const totalUs = project.items.reduce((max, item) => Math.max(max, item.startUs + item.durationUs), 0)
  const startUs = Math.max(0, Math.round(numberOr(input.startMs, 0) * 1000))
  const endUs = Math.max(startUs + 1, Math.round(numberOr(input.endMs, totalUs / 1000) * 1000))
  const picked = project.items.filter(item => inRange(item, startUs, endUs))
  if (picked.length === 0) {
    throw new Error('所选时间段内没有片段：请检查开始/结束毫秒，或清空时间段按整段提取')
  }
  const baseUs = Math.min(...picked.map(item => item.startUs))
  const id = `preset-${randomUUID().replace(/-/g, '').slice(0, 12)}`
  const dir = join(presetsRoot(), id)
  const assetsDir = join(dir, 'assets')
  await mkdir(assetsDir, { recursive: true })
  const counters: Record<PlaceholderKind, number> = { text: 0, image: 0, video: 0, audio: 0 }
  const placeholders: PresetPlaceholder[] = []
  const items: PresetItem[] = []
  for (const item of picked) {
    const shiftedStart = item.startUs - baseUs
    if (isTextItem(item)) {
      const key = placeholderFor('text', counters)
      placeholders.push({ key, kind: 'text', label: `文字 ${counters.text}`, defaultValue: item.text })
      items.push({ ...textToPreset(item, key), startUs: shiftedStart })
      continue
    }
    // 特效/贴纸叠加层没有可复制媒体，不进入预设占位符。
    // 收窄后剩下的只可能是视频/图片/音频片段。
    if (isOverlayItem(item)) continue
    const clip = item
    const key = placeholderFor(clip.kind, counters)
    const extension = extname(clip.path) || '.bin'
    const fileName = `${key}${extension}`
    let relative = fileName
    try {
      await copyFile(clip.path, join(assetsDir, fileName))
    } catch {
      relative = clip.path
    }
    placeholders.push({ key, kind: clip.kind, label: `${clip.kind === 'image' ? '图片' : clip.kind === 'video' ? '视频' : '音频'} ${counters[clip.kind]}`, defaultValue: clip.path })
    items.push({ ...clipToPreset(clip, key, relative), startUs: shiftedStart })
  }
  const name = cleanLabel(input.name ?? '', `${project.name} 预设`)
  const now = nowIso()
  const preset: AipddCutPreset = {
    schemaVersion: 1,
    id,
    name,
    description: cleanLabel(input.description ?? '', `从项目「${project.name}」提取的 ${items.length} 段预设`),
    category: cleanLabel(input.category ?? '', '自定义'),
    width: project.width,
    height: project.height,
    fps: project.fps,
    profile: project.profile,
    durationUs: Math.max(1, endUs - baseUs),
    placeholders,
    items,
    createdAt: now,
    updatedAt: now,
  }
  await writeFile(join(dir, 'preset.json'), JSON.stringify(preset, null, 2) + '\n', 'utf8')
  return preset
}

function resolvePresetAsset(presetId: string, item: PresetClipItem): string {
  if (isAbsolute(item.path)) return item.path
  const dir = presetDirOf(presetId)
  const file = resolve(join(dir, item.path))
  if (!inside(dir, file)) throw new Error(`预设素材路径越界：${item.path}`)
  if (!existsSync(file)) throw new Error(`预设素材缺失：${item.path}`)
  return file
}

function replacementOf(input: ApplyPresetInput, key: string): string {
  const raw = input.replacements?.[key]
  return typeof raw === 'string' ? raw.trim() : ''
}

export async function applyPreset(input: ApplyPresetInput): Promise<ApplyPresetResult> {
  const preset = await readPreset(input.presetId)
  let projectId = (input.projectId || '').trim()
  if (projectId === '') {
    const project = await createProject({
      name: input.projectName || `${preset.name} ${new Date().toISOString().slice(5, 10)}`,
      width: preset.width,
      height: preset.height,
      fps: preset.fps,
      profile: preset.profile,
    })
    projectId = project.id
  }
  const targetStartMs = Math.max(0, numberOr(input.targetStartMs, 0))
  const warnings: string[] = []
  let added = 0
  for (const item of preset.items) {
    const startMs = targetStartMs + Math.round(item.startUs / 1000)
    const durationMs = Math.max(1, Math.round(item.durationUs / 1000))
    if (item.kind === 'text') {
      const replacement = replacementOf(input, item.placeholder)
      const value = replacement !== '' ? replacement : item.text
      const run = async (track?: string): Promise<void> => {
        await addText(projectId, {
          text: value,
          startMs,
          durationMs,
          fontSize: item.fontSize,
          color: item.color,
          bold: item.bold,
          backgroundColor: item.backgroundColor,
          backgroundAlpha: item.backgroundAlpha,
          transformX: item.transformX,
          transformY: item.transformY,
          scale: item.scale,
          track,
        })
      }
      try {
        await run(item.track)
      } catch {
        try {
          await run(undefined)
        } catch (retry) {
          warnings.push(`${item.placeholder} 添加失败：${retry instanceof Error ? retry.message : String(retry)}`)
          continue
        }
      }
      added += 1
      continue
    }
    const replacement = replacementOf(input, item.placeholder)
    const path = replacement !== '' ? replacement : resolvePresetAsset(input.presetId, item)
    const run = async (track?: string): Promise<void> => {
      await addClip(projectId, {
        path,
        kind: item.kind,
        startMs,
        durationMs,
        trimStartMs: Math.round(item.trimStartUs / 1000),
        volume: item.volume,
        speed: item.speed,
        fadeInMs: Math.round(item.fadeInUs / 1000),
        fadeOutMs: Math.round(item.fadeOutUs / 1000),
        scaleX: item.scaleX,
        scaleY: item.scaleY,
        transformX: item.transformX,
        transformY: item.transformY,
        rotation: item.rotation,
        track,
      })
    }
    try {
      await run(item.track)
    } catch {
      try {
        await run(undefined)
      } catch (retry) {
        warnings.push(`${item.placeholder} 添加失败：${retry instanceof Error ? retry.message : String(retry)}`)
        continue
      }
    }
    added += 1
  }
  return { projectId, presetId: preset.id, presetName: preset.name, added, warnings }
}

export async function deletePreset(id: string): Promise<{ ok: true; id: string }> {
  const key = safeId(id)
  if (builtinPresetById(key) !== undefined) throw new Error('内置预设不能删除')
  const dir = presetDirOf(key)
  if (!existsSync(dir)) throw new Error(`预设 ${key} 不存在：可能已被删除，请刷新预设库`)
  await rm(dir, { recursive: true, force: true })
  return { ok: true, id: key }
}

export async function renamePreset(id: string, name: string, description?: string): Promise<AipddCutPreset> {
  const key = safeId(id)
  if (builtinPresetById(key) !== undefined) throw new Error('内置预设不能重命名')
  const preset = await readPreset(key)
  const next: AipddCutPreset = {
    ...preset,
    name: cleanLabel(name, preset.name),
    description: description === undefined ? preset.description : cleanLabel(description, preset.description),
    updatedAt: nowIso(),
  }
  await writeFile(join(presetDirOf(id), 'preset.json'), JSON.stringify(next, null, 2) + '\n', 'utf8')
  return next
}
