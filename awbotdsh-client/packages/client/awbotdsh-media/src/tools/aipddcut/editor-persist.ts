/**
 * 视频剪辑文档的服务端存储与 Agent 工具：面板与 AI agent 读写同一份剪辑结果。
 *
 * 文档是面板 editor-core 的 EditorDocument（轨道 + 片段 + 播放头），按项目 id
 * 存在 `<aipddcut 根>/editor/<id>.json`；工具层用 defineTool 暴露 list/get/create/
 * add_clip/update_clip/remove_clip/split_clip，供 Agent 与 MCP 端点复用。
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { rootDir } from './paths.js'
import { draftsRoot } from './library.js'
import { numberOr, object, type JsonObject, type SaveDraftResult } from './types.js'
import { addClip, addText, createProject, loadProject } from './project.js'
import { saveProjectDraft } from './draft.js'

/** 剪辑文档的一层。 */
export interface EditorTrackRecord {
  readonly id: string
  readonly kind: 'video' | 'audio' | 'text'
  readonly name: string
  readonly locked: boolean
  readonly muted: boolean
  readonly hidden: boolean
}

/** 剪辑文档的一个片段。 */
export interface EditorClipRecord {
  readonly id: string
  readonly trackId: string
  readonly name: string
  readonly path: string
  readonly kind: 'video' | 'image' | 'audio' | 'text'
  readonly startUs: number
  readonly durationUs: number
  readonly trimStartUs: number
  readonly speed: number
  readonly volume: number
  readonly text: string
  /** 剪映属性面板字段（可选，旧文档没有）：缩放、等比缩放、位置、旋转、混合、防抖。 */
  readonly scale?: number
  readonly uniformScale?: boolean
  readonly positionX?: number
  readonly positionY?: number
  readonly rotation?: number
  readonly opacity?: number
  readonly stabilize?: boolean
  /** 音频字段：淡入/淡出（微秒）、响度统一、人声美化、音频翻译。 */
  readonly fadeInUs?: number
  readonly fadeOutUs?: number
  readonly loudnessNormalize?: boolean
  readonly voiceBeautify?: boolean
  readonly voiceBeautifyLevel?: number
  readonly audioTranslate?: boolean
  /** 淡入/淡出曲线：linear / easeIn / easeOut / smooth。 */
  readonly fadeInCurve?: 'linear' | 'easeIn' | 'easeOut' | 'smooth'
  readonly fadeOutCurve?: 'linear' | 'easeIn' | 'easeOut' | 'smooth'
  /** 均衡器三段增益（-12..12）与 80Hz 低切。 */
  readonly eqBass?: number
  readonly eqMid?: number
  readonly eqTreble?: number
  readonly eqCutRumble?: boolean
  /** 调色：曝光 -2..2、对比度 -50..50、饱和度 -100..100、色温 -50..50、色调 -50..50。 */
  readonly exposure?: number
  readonly contrast?: number
  readonly saturation?: number
  readonly temperature?: number
  readonly tint?: number
  /** 混合模式（18 种之一）。 */
  readonly blendMode?: string
  /** 文字样式：字号 10..600、加粗、颜色/描边颜色（#rrggbb）、描边宽度 0..40。 */
  readonly fontSize?: number
  readonly bold?: boolean
  readonly color?: string
  readonly outlineColor?: string
  readonly outlineWidth?: number
  /** 倒放 / 定格帧。 */
  readonly reversed?: boolean
  readonly freezeFrame?: boolean
}

/** 允许的混合模式名（与 panel/editor-core.ts 的 BLEND_MODES 一致）。 */
const BLEND_MODES: ReadonlySet<string> = new Set([
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
  'colorDodge', 'colorBurn', 'hardLight', 'softLight', 'difference', 'exclusion',
  'hue', 'saturation', 'color', 'luminosity', 'plusDarker', 'plusLighter',
])

/** 允许的淡入/淡出曲线名。 */
const FADE_CURVES: ReadonlySet<string> = new Set(['linear', 'easeIn', 'easeOut', 'smooth'])

/** #rrggbb 颜色格式。 */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/** 时间线上的一个标记（旗标）。 */
export interface EditorMarkerRecord {
  readonly id: string
  readonly timeUs: number
  readonly name: string
  readonly color: string
}

/** 允许的标记颜色（与 panel/jianying-editops.js 的 MARKER_COLORS 一致）。 */
const MARKER_COLORS: readonly string[] = ['white', 'yellow', 'green', 'blue', 'purple', 'red']

/** 落盘的剪辑文档（不含撤销历史）。 */
export interface EditorDocumentRecord {
  readonly id: string
  /** 工程显示名（剪映顶栏中间的项目名）；旧文档没有该字段。 */
  readonly name?: string
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly playheadUs: number
  readonly tracks: EditorTrackRecord[]
  readonly clips: EditorClipRecord[]
  /** 时间线标记（可选）。 */
  readonly markers?: EditorMarkerRecord[]
  /** 入出点（微秒，可选）：入点必须早于出点。 */
  readonly inUs?: number
  readonly outUs?: number
  readonly createdAt: string
  readonly updatedAt: string
}

export function editorRoot(): string {
  return join(rootDir(), 'editor')
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{3,80}$/

/** 拒绝可能越出剪辑目录的 id。 */
export function safeEditorId(id: string): string {
  if (!ID_PATTERN.test(id)) throw new Error('剪辑文档 id 无效')
  return id
}

function fileOf(id: string): string {
  return join(editorRoot(), `${safeEditorId(id)}.json`)
}

/** 文本字段截断；非字符串一律当空串。 */
function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function trackOf(raw: unknown, index: number): EditorTrackRecord | null {
  const record = object(raw)
  const kind = record.kind
  if (kind !== 'video' && kind !== 'audio' && kind !== 'text') return null
  return {
    id: str(record.id, 60) || `${kind}-${index + 1}`,
    kind,
    name: str(record.name, 60) || `${kind} ${index + 1}`,
    locked: record.locked === true,
    muted: record.muted === true,
    hidden: record.hidden === true,
  }
}

/**
 * 片段类型 → 应放置的轨道类型：audio 只进音频轨，text 只进文字轨，video / image 只进视频轨。
 * @param clipKind - 片段类型。
 * @returns 可容纳该片段的轨道类型。
 */
export function trackKindForClipKind(clipKind: EditorClipRecord['kind']): EditorTrackRecord['kind'] {
  if (clipKind === 'audio') return 'audio'
  if (clipKind === 'text') return 'text'
  return 'video'
}

/**
 * 片段类型与轨道类型必须匹配：视频 / 图片片段只能放在视频轨，音频片段只能放在音频轨，文字片段只能放在文字轨。
 * 与 panel/editor-core.ts 的 assertClipFitsTrack 同一口径。
 * @param clipKind - 片段类型。
 * @param trackKind - 目标轨道类型。
 * @param trackName - 目标轨道名称（用于错误提示）。
 */
export function assertClipFitsTrack(clipKind: EditorClipRecord['kind'], trackKind: EditorTrackRecord['kind'], trackName?: string): void {
  if (trackKindForClipKind(clipKind) === trackKind) return
  const clipLabel = clipKind === 'audio' ? '音频片段' : clipKind === 'text' ? '文字片段' : clipKind === 'image' ? '图片片段' : '视频片段'
  const trackLabel = trackKind === 'audio' ? '音频轨道' : trackKind === 'text' ? '文字轨道' : '视频轨道'
  throw new Error(`${clipLabel}不能放到${trackLabel}${trackName ? `「${trackName}」` : ''}上`)
}

function clipOf(raw: unknown, tracks: ReadonlyMap<string, EditorTrackRecord>): EditorClipRecord | null {
  const record = object(raw)
  const trackId = str(record.trackId, 60)
  const track = tracks.get(trackId)
  if (track === undefined) return null
  const kind = record.kind
  if (kind !== 'video' && kind !== 'image' && kind !== 'audio' && kind !== 'text') return null
  // 轨道类型与片段类型不匹配（历史错误数据）的片段在归一化时丢弃，避免视频片段落进音频轨等。
  if (trackKindForClipKind(kind) !== track.kind) return null
  const durationUs = Math.round(numberOr(record.durationUs, 0))
  if (durationUs < 100_000) return null
  const optionalNumber = (key: string, min: number, max: number): Record<string, number> => {
    if (record[key] === undefined) return {}
    return { [key]: Math.min(max, Math.max(min, numberOr(record[key], min))) }
  }
  const optionalFlag = (key: string): Record<string, boolean> => (
    record[key] === undefined ? {} : { [key]: record[key] === true }
  )
  // 白名单字符串字段：不在白名单里就丢弃（不写入该键）。
  const optionalChoice = <T extends string>(key: string, allowed: ReadonlySet<string>): Record<string, T> => {
    const value = record[key]
    return typeof value === 'string' && allowed.has(value) ? { [key]: value as T } : {}
  }
  // #rrggbb 颜色字段：格式不合法就丢弃。
  const optionalColor = (key: string): Record<string, string> => {
    const value = record[key]
    return typeof value === 'string' && HEX_COLOR.test(value) ? { [key]: value } : {}
  }
  return {
    id: str(record.id, 60) || randomUUID().replace(/-/g, '').slice(0, 16),
    trackId,
    name: str(record.name, 80) || '片段',
    path: str(record.path, 1000),
    kind,
    startUs: Math.max(0, Math.round(numberOr(record.startUs, 0))),
    durationUs,
    trimStartUs: Math.max(0, Math.round(numberOr(record.trimStartUs, 0))),
    speed: Math.min(10, Math.max(0.1, numberOr(record.speed, 1))),
    volume: Math.min(2, Math.max(0, numberOr(record.volume, 1))),
    text: str(record.text, 500),
    ...optionalNumber('scale', 1, 1000),
    ...optionalFlag('uniformScale'),
    ...optionalNumber('positionX', -100, 100),
    ...optionalNumber('positionY', -100, 100),
    ...optionalNumber('rotation', -3600, 3600),
    ...optionalNumber('opacity', 0, 1),
    ...optionalFlag('stabilize'),
    ...optionalNumber('fadeInUs', 0, durationUs),
    ...optionalNumber('fadeOutUs', 0, durationUs),
    ...optionalFlag('loudnessNormalize'),
    ...optionalFlag('voiceBeautify'),
    ...optionalNumber('voiceBeautifyLevel', 0, 100),
    ...optionalFlag('audioTranslate'),
    ...optionalChoice<'linear' | 'easeIn' | 'easeOut' | 'smooth'>('fadeInCurve', FADE_CURVES),
    ...optionalChoice<'linear' | 'easeIn' | 'easeOut' | 'smooth'>('fadeOutCurve', FADE_CURVES),
    ...optionalNumber('eqBass', -12, 12),
    ...optionalNumber('eqMid', -12, 12),
    ...optionalNumber('eqTreble', -12, 12),
    ...optionalFlag('eqCutRumble'),
    ...optionalNumber('exposure', -2, 2),
    ...optionalNumber('contrast', -50, 50),
    ...optionalNumber('saturation', -100, 100),
    ...optionalNumber('temperature', -50, 50),
    ...optionalNumber('tint', -50, 50),
    ...optionalChoice('blendMode', BLEND_MODES),
    ...optionalNumber('fontSize', 10, 600),
    ...optionalFlag('bold'),
    ...optionalColor('color'),
    ...optionalColor('outlineColor'),
    ...optionalNumber('outlineWidth', 0, 40),
    ...optionalFlag('reversed'),
    ...optionalFlag('freezeFrame'),
  }
}

/** 把请求体或文件内容收成合法文档；轨道/片段非法项被丢弃而不是让整个保存失败。 */
export function normalizeEditorDocument(raw: unknown, id?: string): EditorDocumentRecord {
  const record = object(raw)
  const tracks = (Array.isArray(record.tracks) ? record.tracks : [])
    .map(trackOf)
    .filter((item): item is EditorTrackRecord => item !== null)
    .slice(0, 40)
  if (tracks.length === 0) tracks.push({ id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false })
  const trackById = new Map(tracks.map(track => [track.id, track]))
  const clips = (Array.isArray(record.clips) ? record.clips : [])
    .map(clip => clipOf(clip, trackById))
    .filter((item): item is EditorClipRecord => item !== null)
    .slice(0, 2000)
  const now = new Date().toISOString()
  const name = typeof record.name === 'string' ? record.name.trim().slice(0, 120) : ''
  const markers = normalizeMarkers(record.markers)
  const inUs = record.inUs === undefined || record.inUs === null ? undefined : Math.max(0, Math.round(numberOr(record.inUs, 0)))
  const rawOutUs = record.outUs === undefined || record.outUs === null ? undefined : Math.max(0, Math.round(numberOr(record.outUs, 0)))
  // 入点必须早于出点：不合法的出点直接丢弃，而不是让整个文档保存失败。
  const outUs = rawOutUs !== undefined && (inUs === undefined || rawOutUs > inUs) ? rawOutUs : undefined
  return {
    id: id === undefined ? '' : safeEditorId(id),
    ...(name === '' ? {} : { name }),
    width: Math.min(7680, Math.max(16, Math.round(numberOr(record.width, 1080)))),
    height: Math.min(7680, Math.max(16, Math.round(numberOr(record.height, 1920)))),
    fps: Math.min(120, Math.max(1, Math.round(numberOr(record.fps, 30)))),
    playheadUs: Math.max(0, Math.round(numberOr(record.playheadUs, 0))),
    tracks,
    clips,
    ...(markers.length === 0 ? {} : { markers }),
    ...(inUs === undefined ? {} : { inUs }),
    ...(outUs === undefined ? {} : { outUs }),
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : now,
    updatedAt: now,
  }
}

/** 归一化时间线标记：非对象项被丢弃，颜色不在白名单里的回退到 yellow，缺失 id 自动补且不与已有 id 重复，最多 200 个。 */
function normalizeMarkers(raw: unknown): EditorMarkerRecord[] {
  if (!Array.isArray(raw)) return []
  const rows: EditorMarkerRecord[] = []
  const used = new Set<string>()
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    const item = entry as Record<string, unknown>
    let id = str(item.id, 60)
    if (id === '' || used.has(id)) {
      let n = rows.length + 1
      while (used.has(`mk-${n}`)) n += 1
      id = `mk-${n}`
    }
    used.add(id)
    const timeUs = Math.max(0, Math.round(numberOr(item.timeUs, 0)))
    const label = str(item.name, 60)
    const color = MARKER_COLORS.includes(str(item.color, 20)) ? str(item.color, 20) : 'yellow'
    rows.push({ id, timeUs, name: label, color })
  }
  return rows.slice(0, 200)
}

export async function saveEditorDocument(document: EditorDocumentRecord): Promise<EditorDocumentRecord> {
  const id = document.id === '' ? `vcedit-${randomUUID().replace(/-/g, '').slice(0, 12)}` : document.id
  const saved: EditorDocumentRecord = { ...document, id }
  const file = fileOf(id)
  await mkdir(editorRoot(), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(saved, null, 2) + '\n', 'utf8')
  await rename(temporary, file)
  return saved
}

export async function loadEditorDocument(id: string): Promise<EditorDocumentRecord> {
  let raw: string
  try {
    raw = await readFile(fileOf(id), 'utf8')
  } catch {
    throw new Error(`剪辑文档 ${id} 不存在`)
  }
  return normalizeEditorDocument(JSON.parse(raw), id)
}

/** 读取草稿目录里的剪映草稿内容（draft_content.json / draft_info.json）。 */
async function readDraftContent(draftDir: string): Promise<JsonObject> {
  for (const name of ['draft_content.json', 'draft_info.json']) {
    try {
      return object(JSON.parse(await readFile(join(draftDir, name), 'utf8')))
    } catch {
      continue
    }
  }
  throw new Error('草稿缺少 draft_content.json 或 draft_info.json')
}

/** 从剪映文字素材的 content（JSON 字符串）里取出纯文本。 */
function textOfTextMaterial(material: JsonObject): string {
  const raw = typeof material.content === 'string' ? material.content : ''
  if (raw === '') return ''
  try {
    const parsed = object(JSON.parse(raw))
    return typeof parsed.text === 'string' ? parsed.text : ''
  } catch {
    return ''
  }
}

/**
 * 把草稿库里的剪映/CapCut 草稿读成剪辑文档。
 * 轨道与片段都来自草稿 JSON 的 tracks/segments 与 materials（videos/audios/texts），
 * 不认识的素材类型（贴纸/特效等）跳过而不是让整份草稿打不开。
 * @param draftId - 草稿目录名（DraftSummary.id）。
 * @returns 尚未落盘的剪辑文档（id 为空，由调用方 saveEditorDocument 分配）。
 */
export async function editorDocumentFromDraft(draftId: string): Promise<EditorDocumentRecord> {
  const safe = (draftId || '').trim()
  if (safe === '' || safe === '.' || safe === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(safe)) throw new Error('草稿标识无效')
  const draftDir = join(draftsRoot(), safe)
  const content = await readDraftContent(draftDir)
  const canvas = object(content.canvas_config)
  const materials = object(content.materials)
  const videos = (Array.isArray(materials.videos) ? materials.videos : []).map(object)
  const audios = (Array.isArray(materials.audios) ? materials.audios : []).map(object)
  const texts = (Array.isArray(materials.texts) ? materials.texts : []).map(object)
  const materialById = new Map<string, { kind: 'video' | 'image' | 'audio' | 'text'; material: JsonObject }>()
  for (const material of videos) {
    const id = typeof material.id === 'string' ? material.id : ''
    if (id !== '') materialById.set(id, { kind: material.type === 'photo' ? 'image' : 'video', material })
  }
  for (const material of audios) {
    const id = typeof material.id === 'string' ? material.id : ''
    if (id !== '') materialById.set(id, { kind: 'audio', material })
  }
  for (const material of texts) {
    const id = typeof material.id === 'string' ? material.id : ''
    if (id !== '') materialById.set(id, { kind: 'text', material })
  }
  const tracks: EditorTrackRecord[] = []
  const clips: EditorClipRecord[] = []
  const rawTracks = (Array.isArray(content.tracks) ? content.tracks : []).map(object)
  rawTracks.forEach((track, trackIndex) => {
    const rawType = typeof track.type === 'string' ? track.type : 'video'
    const kind: EditorTrackRecord['kind'] = rawType === 'audio' ? 'audio' : rawType === 'text' ? 'text' : 'video'
    const trackId = `track-${trackIndex + 1}-${kind}`
    const trackName = (typeof track.name === 'string' && track.name.trim()) ||
      (kind === 'video' ? `视频 ${trackIndex + 1}` : kind === 'audio' ? `音频 ${trackIndex + 1}` : `文字 ${trackIndex + 1}`)
    tracks.push({ id: trackId, kind, name: trackName, locked: false, muted: false, hidden: false })
  })
  /** 按类型找轨道：优先已有的同类轨道，没有就新建一条，保证草稿里的素材不会落进类型不匹配的轨道。 */
  const trackForKind = (kind: EditorTrackRecord['kind']): EditorTrackRecord => {
    const existing = tracks.find(track => track.kind === kind)
    if (existing !== undefined) return existing
    const count = tracks.filter(track => track.kind === kind).length + 1
    const created: EditorTrackRecord = {
      id: `track-${tracks.length + 1}-${kind}`,
      kind,
      name: kind === 'video' ? `视频 ${count}` : kind === 'audio' ? `音频 ${count}` : `文字 ${count}`,
      locked: false,
      muted: false,
      hidden: false,
    }
    tracks.push(created)
    return created
  }
  rawTracks.forEach((track, trackIndex) => {
    const rawType = typeof track.type === 'string' ? track.type : 'video'
    const kind: EditorTrackRecord['kind'] = rawType === 'audio' ? 'audio' : rawType === 'text' ? 'text' : 'video'
    const trackId = `track-${trackIndex + 1}-${kind}`
    const segments = (Array.isArray(track.segments) ? track.segments : []).map(object)
    segments.forEach((segment, segmentIndex) => {
      const materialId = typeof segment.material_id === 'string' ? segment.material_id : ''
      const found = materialById.get(materialId)
      const range = object(segment.target_timerange)
      const durationUs = Math.max(0, Math.round(numberOr(range.duration, 0)))
      if (durationUs < 100_000) return
      const startUs = Math.max(0, Math.round(numberOr(range.start, 0)))
      const source = object(segment.source_timerange)
      const isText = found !== undefined ? found.kind === 'text' : kind === 'text'
      const clipKind: EditorClipRecord['kind'] = found !== undefined
        ? found.kind
        : isText ? 'text' : kind === 'audio' ? 'audio' : 'video'
      // 片段按自身类型落到对应轨道：草稿里音频轨出现视频素材（或反之）时改放到匹配的轨道。
      const targetKind = trackKindForClipKind(clipKind)
      const targetTrack = kind === targetKind ? tracks.find(item => item.id === trackId)! : trackForKind(targetKind)
      const material = found === undefined ? {} : found.material
      const path = clipKind === 'text'
        ? ''
        : (typeof material.path === 'string' && material.path) || (typeof material.media_path === 'string' ? material.media_path : '')
      const name = (typeof material.material_name === 'string' && material.material_name) ||
        (typeof material.name === 'string' && material.name) ||
        (clipKind === 'text' ? textOfTextMaterial(material).slice(0, 20) : '') ||
        `片段 ${segmentIndex + 1}`
      clips.push({
        id: `clip-${trackIndex + 1}-${segmentIndex + 1}-${randomUUID().slice(0, 6)}`,
        trackId: targetTrack.id,
        name,
        path,
        kind: clipKind,
        startUs,
        durationUs,
        trimStartUs: Math.max(0, Math.round(numberOr(source.start, 0))),
        speed: Math.min(10, Math.max(0.1, numberOr(segment.speed, 1))),
        volume: Math.min(2, Math.max(0, numberOr(segment.volume, 1))),
        text: clipKind === 'text' ? textOfTextMaterial(material) : '',
      })
    })
  })
  // 草稿里没有轨道时至少给一条视频轨，编辑器才能继续加内容。
  if (tracks.length === 0) tracks.push({ id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false })
  const now = new Date().toISOString()
  const draftName = await (async () => {
    try {
      const meta = object(JSON.parse(await readFile(join(draftDir, 'draft_meta_info.json'), 'utf8')))
      if (typeof meta.draft_name === 'string' && meta.draft_name) return meta.draft_name
    } catch {
      // 元信息缺失时退回内容里的名字。
    }
    return typeof content.name === 'string' ? content.name : ''
  })()
  return {
    id: '',
    name: draftName || safe,
    width: Math.min(7680, Math.max(16, Math.round(numberOr(canvas.width, 1080)))),
    height: Math.min(7680, Math.max(16, Math.round(numberOr(canvas.height, 1920)))),
    fps: Math.min(120, Math.max(1, Math.round(numberOr(content.fps, 30)))),
    playheadUs: 0,
    tracks,
    clips,
    createdAt: now,
    updatedAt: now,
  }
}

/** 剪辑文档列表行：id 与可直接展示的统计。 */
export interface EditorDocumentSummary {
  readonly id: string
  readonly clips: number
  readonly durationUs: number
  readonly updatedAt: string
}

/** 文档总时长（最后一个片段的结束点）。 */
export function editorDurationUs(clips: readonly EditorClipRecord[]): number {
  return clips.reduce((end, clip) => Math.max(end, clip.startUs + clip.durationUs), 0)
}

export async function listEditorDocuments(limit = 20): Promise<EditorDocumentSummary[]> {
  const entries = await readdir(editorRoot(), { withFileTypes: true }).catch(() => [])
  const rows: EditorDocumentSummary[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    try {
      const document = await loadEditorDocument(entry.name.slice(0, -5))
      const durationUs = editorDurationUs(document.clips)
      rows.push({ id: document.id, clips: document.clips.length, durationUs, updatedAt: document.updatedAt })
    } catch {
      continue
    }
  }
  return rows.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).slice(0, Math.max(1, Math.min(limit, 100)))
}

/** 往文档里加一个片段（重叠检查与面板一致）。 */
export function addEditorClip(document: EditorDocumentRecord, input: JsonObject): EditorDocumentRecord {
  const trackId = str(input.trackId, 60)
  const track = document.tracks.find(item => item.id === trackId)
  if (track === undefined) throw new Error(`轨道 ${trackId} 不存在`)
  if (track.locked) throw new Error(`轨道「${track.name}」已锁定`)
  const kind: EditorClipRecord['kind'] = input.kind === 'image' || input.kind === 'audio' || input.kind === 'text' ? input.kind : 'video'
  assertClipFitsTrack(kind, track.kind, track.name)
  const startUs = Math.max(0, Math.round(numberOr(input.startUs, editorDurationUs(document.clips))))
  const durationUs = Math.round(numberOr(input.durationUs, 3_000_000))
  if (durationUs < 100_000) throw new Error('片段至少 0.1 秒')
  const clash = document.clips.find(clip => clip.trackId === trackId
    && startUs < clip.startUs + clip.durationUs && clip.startUs < startUs + durationUs)
  if (clash !== undefined) throw new Error(`轨道「${track.name}」在该时间段已有片段「${clash.name}」`)
  const clip: EditorClipRecord = {
    id: `clip-${randomUUID().replace(/-/g, '').slice(0, 10)}`,
    trackId,
    name: str(input.name, 80) || '片段',
    path: str(input.path, 1000),
    kind,
    startUs,
    durationUs,
    trimStartUs: Math.max(0, Math.round(numberOr(input.trimStartUs, 0))),
    speed: Math.min(10, Math.max(0.1, numberOr(input.speed, 1))),
    volume: Math.min(2, Math.max(0, numberOr(input.volume, 1))),
    text: str(input.text, 500),
  }
  return { ...document, clips: [...document.clips, clip], updatedAt: new Date().toISOString() }
}

/** 修改一个片段（可传 trackId 换轨）；不存在的 id、目标轨道不存在或轨道类型不匹配时报错。 */
export function updateEditorClip(document: EditorDocumentRecord, clipId: string, patch: JsonObject): EditorDocumentRecord {
  const current = document.clips.find(clip => clip.id === clipId)
  if (current === undefined) throw new Error(`片段 ${clipId} 不存在`)
  const trackId = patch.trackId === undefined ? current.trackId : str(patch.trackId, 60)
  const track = document.tracks.find(item => item.id === trackId)
  if (track === undefined) throw new Error(`轨道 ${trackId} 不存在`)
  assertClipFitsTrack(current.kind, track.kind, track.name)
  const next: EditorClipRecord = {
    ...current,
    trackId,
    ...(patch.name === undefined ? {} : { name: str(patch.name, 80) }),
    ...(patch.text === undefined ? {} : { text: str(patch.text, 500) }),
    ...(patch.startUs === undefined ? {} : { startUs: Math.max(0, Math.round(numberOr(patch.startUs, current.startUs))) }),
    ...(patch.durationUs === undefined
      ? {}
      : { durationUs: Math.max(100_000, Math.round(numberOr(patch.durationUs, current.durationUs))) }),
    ...(patch.trimStartUs === undefined ? {} : { trimStartUs: Math.max(0, Math.round(numberOr(patch.trimStartUs, current.trimStartUs))) }),
    ...(patch.speed === undefined ? {} : { speed: Math.min(10, Math.max(0.1, numberOr(patch.speed, current.speed))) }),
    ...(patch.volume === undefined ? {} : { volume: Math.min(2, Math.max(0, numberOr(patch.volume, current.volume))) }),
  }
  const clash = document.clips.find(clip => clip.id !== clipId && clip.trackId === next.trackId
    && next.startUs < clip.startUs + clip.durationUs && clip.startUs < next.startUs + next.durationUs)
  if (clash !== undefined) throw new Error(`该时间段已有片段「${clash.name}」`)
  return { ...document, clips: document.clips.map(clip => (clip.id === clipId ? next : clip)), updatedAt: new Date().toISOString() }
}

/** 删除片段；不存在时报错（与面板的静默返回不同，Agent 需要明确反馈）。 */
export function removeEditorClip(document: EditorDocumentRecord, clipId: string): EditorDocumentRecord {
  if (!document.clips.some(clip => clip.id === clipId)) throw new Error(`片段 ${clipId} 不存在`)
  return { ...document, clips: document.clips.filter(clip => clip.id !== clipId), updatedAt: new Date().toISOString() }
}

/** 在时间点切割片段。 */
export function splitEditorClip(document: EditorDocumentRecord, clipId: string, positionUs: number): EditorDocumentRecord {
  const current = document.clips.find(clip => clip.id === clipId)
  if (current === undefined) throw new Error(`片段 ${clipId} 不存在`)
  const offset = Math.round(positionUs) - current.startUs
  if (offset < 100_000 || current.durationUs - offset < 100_000) throw new Error('切割点离片段边缘太近')
  const left: EditorClipRecord = { ...current, durationUs: offset }
  const right: EditorClipRecord = {
    ...current,
    id: `clip-${randomUUID().replace(/-/g, '').slice(0, 10)}`,
    startUs: Math.round(positionUs),
    durationUs: current.durationUs - offset,
    trimStartUs: current.trimStartUs + Math.round(offset * current.speed),
  }
  return {
    ...document,
    clips: document.clips.flatMap(clip => (clip.id === clipId ? [left, right] : [clip])),
    updatedAt: new Date().toISOString(),
  }
}

/** 剪辑文档的操作分派：HTTP 路由与 MCP 工具共用这一张表。 */
export type EditorAction = 'list' | 'get' | 'create' | 'save' | 'addClip' | 'updateClip' | 'removeClip' | 'splitClip' | 'separateAudio'

/** 导出画布允许的最小/最大边长（与 normalizeEditorDocument 的尺寸范围一致）。 */
const MIN_CANVAS_SIZE = 16
const MAX_CANVAS_SIZE = 7680

/**
 * 导出画布边长：优先用导出面板给出的尺寸，必须是 16..7680 的有限数字并四舍五入；
 * 缺失或非法时回退到文档尺寸（不修改文档本身）。
 */
function exportCanvasSize(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  if (value < MIN_CANVAS_SIZE || value > MAX_CANVAS_SIZE) return fallback
  return Math.round(value)
}

/**
 * 把剪辑文档重建为 AIPDDCut 项目并写出剪映/CapCut 草稿，可直接在剪映中打开。
 * 视频/图片/音频/文字各自按轨道顺序加入；单段素材失败只记警告，不丢整份草稿。
 * @param document - 剪辑文档。
 * @param options - 草稿名、是否覆盖、是否安装到编辑器目录、导出画布尺寸。
 * @returns 草稿目录、安装结果与警告。
 */
export async function exportEditorDraft(
  document: EditorDocumentRecord,
  options: {
    name?: string
    overwrite?: boolean
    install?: boolean
    /** 导出画布尺寸（来自导出面板的分辨率/画幅换算）；缺省用文档尺寸。 */
    width?: number
    height?: number
  } = {},
): Promise<{ draftDir: string; installed: SaveDraftResult['installed']; installError: string | null; warnings: string[] }> {
  const project = await createProject({
    name: options.name ?? `剪辑 ${document.id}`,
    width: exportCanvasSize(options.width, document.width),
    height: exportCanvasSize(options.height, document.height),
    fps: document.fps,
  })
  const warnings: string[] = []
  const ordered = [...document.clips].sort((left, right) => left.startUs - right.startUs)
  // 同一轨道上的片段按顺序加入，保证投影轨道内不重叠。
  const trackOrder = new Map(document.tracks.map((track, index) => [track.id, index]))
  ordered.sort((left, right) => (trackOrder.get(left.trackId) ?? 0) - (trackOrder.get(right.trackId) ?? 0) || left.startUs - right.startUs)
  for (const clip of ordered) {
    const track = document.tracks.find(item => item.id === clip.trackId)
    if (track === undefined || track.hidden) continue
    try {
      if (clip.kind === 'text') {
        await addText(project.id, {
          text: clip.text || clip.name,
          startMs: clip.startUs / 1000,
          durationMs: clip.durationUs / 1000,
          track: track.name,
        })
      } else if (clip.path !== '') {
        await addClip(project.id, {
          path: clip.path,
          kind: clip.kind,
          startMs: clip.startUs / 1000,
          durationMs: clip.durationUs / 1000,
          trimStartMs: clip.trimStartUs / 1000,
          speed: clip.speed,
          volume: clip.volume,
          track: track.name,
        })
      }
    } catch (error) {
      warnings.push(`片段「${clip.name}」未写入草稿：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const saved = await saveProjectDraft(await loadProject(project.id), {
    name: options.name ?? project.name,
    overwrite: options.overwrite === true,
    install: options.install === true,
  })
  return { draftDir: saved.draftDir, installed: saved.installed, installError: saved.installError, warnings }
}
