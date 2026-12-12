export type VectCutProfile = 'jianying_pro_10' | 'jianying_legacy' | 'capcut_legacy'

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
