import { resolve, sep } from 'node:path'

/** 草稿格式：剪映专业版 10、剪映旧版、CapCut 旧版。 */
export type AIPDDCutProfile = 'jianying_pro_10' | 'jianying_legacy' | 'capcut_legacy'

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

export type ItemKind = ClipKind | 'text' | 'effect' | 'sticker'

/** 关键帧属性：值是相对基准的倍率/偏移，时间相对片段起点。 */
export interface Keyframe {
  readonly atMs: number
  readonly scale?: number
  readonly x?: number
  readonly y?: number
  readonly opacity?: number
}

/** 段间转场；挂在本片段上，作用于它与下一段之间。 */
export interface Transition {
  readonly type: 'dissolve' | 'fade' | 'wipe' | 'slide'
  readonly durationMs: number
}

/** 剪映原生资源的身份三件套，由剪映资源库提供。 */
export interface NativeResource {
  readonly effectId: string
  readonly resourceId: string
  readonly name: string
}

/** 文字入场/出场动画（引用剪映自带动画资源）。 */
export interface TextAnimation extends NativeResource {
  readonly durationMs: number
}

/** 独立轨道上的特效或贴纸。 */
export interface OverlayEffect extends NativeResource {
  readonly kind: 'effect' | 'sticker'
}

/** 片段蒙版。 */
export interface Mask extends NativeResource {
  readonly shape: 'linear' | 'mirror' | 'circle' | 'rectangle'
  readonly centerX: number
  readonly centerY: number
  readonly width: number
  readonly height: number
  readonly feather: number
}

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
  /** 关键帧动画（缩放/位移/不透明度），为空表示静态。 */
  readonly keyframes?: readonly Keyframe[]
  /** 与下一段之间的转场。 */
  readonly transition?: Transition
  /** 蒙版（引用剪映自带蒙版资源）。 */
  readonly mask?: Mask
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
  /** 描边颜色（空串表示无描边）。 */
  readonly strokeColor?: string
  readonly strokeWidth?: number
  /** 阴影颜色与透明度（空串表示无阴影）。 */
  readonly shadowColor?: string
  readonly shadowAlpha?: number
  /** 入场/出场动画（引用剪映自带动画资源）。 */
  readonly animationIn?: TextAnimation
  readonly animationOut?: TextAnimation
}

/** 独立特效/贴纸元素：只引用剪映资源，不携带素材文件。 */
export interface OverlayItem extends BaseItem {
  readonly kind: 'effect' | 'sticker'
  readonly effectId: string
  readonly resourceId: string
  readonly name: string
}

export type ProjectItem = ClipItem | TextItem | OverlayItem

export interface Project {
  readonly schemaVersion: 1
  readonly id: string
  readonly name: string
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly profile: AIPDDCutProfile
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
  readonly profile: AIPDDCutProfile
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
  readonly profiles: readonly AIPDDCutProfile[]
  readonly exists: boolean
}

export interface InstalledDraft {
  readonly editor: EditorTarget
  readonly draftDir: string
  readonly name: string
}

export function isClipItem(item: ProjectItem): item is ClipItem {
  return item.kind !== 'text' && item.kind !== 'effect' && item.kind !== 'sticker'
}

export function isTextItem(item: ProjectItem): item is TextItem {
  return item.kind === 'text'
}

export function isOverlayItem(item: ProjectItem): item is OverlayItem {
  return item.kind === 'effect' || item.kind === 'sticker'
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
