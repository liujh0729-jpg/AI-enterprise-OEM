import { resolve, sep } from 'node:path'

/** 草稿格式：剪映专业版 10、剪映旧版、CapCut 旧版。 */
export type VectCutProfile = 'jianying_pro_10' | 'jianying_legacy' | 'capcut_legacy'

/** 本机剪辑器 id：检测、拉起与草稿安装共用。 */
export type EditorId = 'jianying' | 'capcut'

/** 自动化分镜风格：口播、混剪、图文分镜。 */
export type AutomationStyle = 'voiceover' | 'montage' | 'storyboard'

/** 模板建议使用的素材类型；空数组表示纯文字也能成片。 */
export type AutomationTemplateMedia = 'video' | 'image' | 'audio'

/** 模板字幕样式。 */
export type TemplateCaptionStyle = 'yellow' | 'white' | 'boxed'

/** 模板标题样式。 */
export type TemplateTitleStyle = 'band' | 'big' | 'minimal'

export type ClipKind = 'video' | 'image' | 'audio'

export type ItemKind = ClipKind | 'text'

interface BaseItem {
  readonly id: string
  readonly kind: ItemKind
  readonly startUs: number
  readonly durationUs: number
  readonly track: string
}

export interface ClipItem extends BaseItem {
  readonly kind: ClipKind
  readonly path: string
  readonly name: string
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

export interface TextItem extends BaseItem {
  readonly kind: 'text'
  readonly text: string
  readonly fontSize: number
  readonly color: string
  readonly bold: boolean
  readonly backgroundColor: string
  readonly backgroundAlpha: number
  readonly transformX: number
  readonly transformY: number
  readonly scale: number
}

export type ProjectItem = ClipItem | TextItem

export interface Project {
  readonly schemaVersion: 1
  readonly id: string
  readonly name: string
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly profile: VectCutProfile
  readonly createdAt: string
  readonly updatedAt: string
  readonly items: ProjectItem[]
}

export interface MediaProbe {
  readonly path: string
  readonly name: string
  readonly kind: ClipKind
  readonly durationUs: number
  readonly width: number
  readonly height: number
  readonly size: number
  readonly durationSource: 'container' | 'provided' | 'estimated' | 'still'
}

export interface SaveDraftResult {
  readonly projectId: string
  readonly name: string
  readonly profile: VectCutProfile
  readonly draftDir: string
  readonly durationUs: number
  readonly itemCount: number
  readonly assetCount: number
  readonly editors: readonly EditorTarget[]
  readonly installed: InstalledDraft | null
  readonly installError: string | null
}

export interface EditorTarget {
  readonly id: 'jianying' | 'capcut'
  readonly name: string
  readonly draftDir: string
  readonly profiles: readonly VectCutProfile[]
  readonly exists: boolean
}

export interface InstalledDraft {
  readonly editor: EditorTarget
  readonly draftDir: string
  readonly name: string
}

export function isClipItem(item: ProjectItem): item is ClipItem {
  return item.kind !== 'text'
}

export function isTextItem(item: ProjectItem): item is TextItem {
  return item.kind === 'text'
}

/** 外部 JSON（草稿、预设、库）的统一对象形态。 */
export type JsonObject = Record<string, unknown>

/**
 * 共享读取 helper：草稿保存、草稿库与预设库都用这一份口径，
 * 避免同一个 JSON 值在三个文件里各收一次。
 */

/** 把未知值收成对象；数组与原始值都按空对象处理。 */
export function object(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : {}
}

/** 有限数字，否则回退默认值。 */
export function numberOr(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** 子路径是否落在父目录内；解析后比较，`..` 越界会被挡下。 */
export function inside(parent: string, child: string): boolean {
  const base = resolve(parent) + sep
  return resolve(child).startsWith(base)
}

/**
 * 草稿名清洗：替换非法字符、压缩空白、去掉尾部空格与点，最长 80 字。
 * @param raw - 用户提供的名称；缺省时用 fallback。
 * @param fallback - 回退名称。
 * @throws 清洗后为空、「.」或「..」时。
 */
export function safeDraftName(raw: string | undefined, fallback: string): string {
  const value = (raw ?? fallback).trim().replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-').replace(/\s+/g, ' ').replace(/[. ]+$/g, '').slice(0, 80)
  if (value === '' || value === '.' || value === '..') throw new Error('草稿名称无效')
  return value
}
