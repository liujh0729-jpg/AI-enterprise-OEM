/**
 * 视频剪辑工作台的纯逻辑层：时间线层的增删改、吸附、缩放换算与可撤销历史。
 *
 * 不碰 DOM 与网络，面板只负责把这里的文档渲染出来并发起播放；
 * 同一份文档也由 Agent 工具（`aipddcut_editor_*`）读写，所以所有操作都返回新对象、不改入参。
 */

/** 时间线上一层：一条轨道。 */
export interface EditorTrack {
  readonly id: string
  readonly kind: 'video' | 'audio' | 'text'
  readonly name: string
  readonly locked: boolean
  readonly muted: boolean
  readonly hidden: boolean
}

/** 时间线上一个片段：素材在轨道上的一个区间。 */
export interface EditorClip {
  readonly id: string
  readonly trackId: string
  readonly name: string
  /** 素材路径；文字层为空。 */
  readonly path: string
  readonly kind: 'video' | 'image' | 'audio' | 'text'
  /** 时间线上的起点（微秒）。 */
  readonly startUs: number
  readonly durationUs: number
  /** 从素材第几微秒开始取。 */
  readonly trimStartUs: number
  readonly speed: number
  readonly volume: number
  /** 文字层的内容。 */
  readonly text: string
  /** 缩放百分比（默认 100）。 */
  readonly scale?: number
  /** 等比缩放（默认 true）。 */
  readonly uniformScale?: boolean
  /** 画面位置偏移 X / Y（相对画布中心的比例，默认 0）。 */
  readonly positionX?: number
  readonly positionY?: number
  /** 旋转角度（度，默认 0）。 */
  readonly rotation?: number
  /** 混合 / 不透明度（0–1，默认 1）。 */
  readonly opacity?: number
  /** 视频防抖。 */
  readonly stabilize?: boolean
  /** 音频淡入 / 淡出时长（微秒，默认 0）。 */
  readonly fadeInUs?: number
  readonly fadeOutUs?: number
  /** 响度统一 / 人声美化 / 音频翻译（默认关闭）。 */
  readonly loudnessNormalize?: boolean
  readonly voiceBeautify?: boolean
  readonly audioTranslate?: boolean
  /** 人声美化强度（0–100，默认 50）。 */
  readonly voiceBeautifyLevel?: number
  /** 淡入 / 淡出曲线（默认 linear）。 */
  readonly fadeInCurve?: FadeCurve
  readonly fadeOutCurve?: FadeCurve
  /** 均衡器三段增益（dB，-12..12，默认 0）与 80Hz 低切（默认 false）。 */
  readonly eqBass?: number
  readonly eqMid?: number
  readonly eqTreble?: number
  readonly eqCutRumble?: boolean
  /** 调色参数：曝光 -2..2、对比度 -50..50、饱和度 -100..100、色温 -50..50、色调 -50..50。 */
  readonly exposure?: number
  readonly contrast?: number
  readonly saturation?: number
  readonly temperature?: number
  readonly tint?: number
  /** 混合模式（18 种之一，默认 normal）。 */
  readonly blendMode?: string
  /** 文字样式：字号 10..600（默认 60）、加粗、颜色（'#rrggbb'，默认 '#ffffff'）、描边颜色与宽度 0..40（默认 6）。 */
  readonly fontSize?: number
  readonly bold?: boolean
  readonly color?: string
  readonly outlineColor?: string
  readonly outlineWidth?: number
  /** 倒放 / 定格帧。 */
  readonly reversed?: boolean
  readonly freezeFrame?: boolean
}

/** 时间线上的一个标记（旗标）：在标尺上显示颜色与名称，可跳转。 */
export interface EditorMarker {
  readonly id: string
  /** 标记所在时间（微秒）。 */
  readonly timeUs: number
  readonly name: string
  /** 颜色名：white / yellow / green / blue / purple / red。 */
  readonly color: string
}

/** 一份可编辑的剪辑文档。 */
export interface EditorDocument {
  /** 工程显示名（剪映顶栏中间的项目名）。 */
  readonly name?: string
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly tracks: EditorTrack[]
  readonly clips: EditorClip[]
  /** 播放头位置（微秒）。 */
  readonly playheadUs: number
  /** 时间线标记（可选）。 */
  readonly markers?: EditorMarker[]
  /** 入出点（微秒，可选）：入点必须早于出点。 */
  readonly inUs?: number
  readonly outUs?: number
  /** 编辑历史：每次修改都把上一版压进 undo，最近的在末尾。 */
  readonly undo: EditorDocumentSnapshot[]
  readonly redo: EditorDocumentSnapshot[]
}

/** 历史里保存的文档快照（不含历史本身，避免递归增长）。 */
export interface EditorDocumentSnapshot {
  readonly tracks: EditorTrack[]
  readonly clips: EditorClip[]
  readonly playheadUs: number
  readonly markers?: EditorMarker[]
  readonly inUs?: number
  readonly outUs?: number
}

/** 时间线上的可见范围：每微秒多少像素与左侧偏移。 */
export interface EditorView {
  readonly pixelsPerSecond: number
  readonly scrollUs: number
}

export const MIN_CLIP_US = 100_000
const MAX_UNDO = 50

/**
 * 片段类型 → 应放置的轨道类型：audio 只进音频轨，text 只进文字轨，video / image 只进视频轨。
 * @param clipKind - 片段类型。
 * @returns 可容纳该片段的轨道类型。
 */
export function trackKindForClipKind(clipKind: EditorClip['kind']): EditorTrack['kind'] {
  if (clipKind === 'audio') return 'audio'
  if (clipKind === 'text') return 'text'
  return 'video'
}

/** 轨道类型的中文名，用于错误提示。 */
function trackKindLabel(trackKind: EditorTrack['kind']): string {
  return trackKind === 'audio' ? '音频轨道' : trackKind === 'text' ? '文字轨道' : '视频轨道'
}

/** 片段类型的中文名，用于错误提示。 */
function clipKindLabel(clipKind: EditorClip['kind']): string {
  return clipKind === 'audio' ? '音频片段' : clipKind === 'text' ? '文字片段' : clipKind === 'image' ? '图片片段' : '视频片段'
}

/**
 * 片段类型与轨道类型必须匹配：视频 / 图片片段只能放在视频轨，音频片段只能放在音频轨，文字片段只能放在文字轨。
 * @param clipKind - 片段类型。
 * @param trackKind - 目标轨道类型。
 * @param trackName - 目标轨道名称（用于错误提示）。
 */
export function assertClipFitsTrack(clipKind: EditorClip['kind'], trackKind: EditorTrack['kind'], trackName?: string): void {
  if (trackKindForClipKind(clipKind) === trackKind) return
  throw new Error(`${clipKindLabel(clipKind)}不能放到${trackKindLabel(trackKind)}${trackName ? `「${trackName}」` : ''}上`)
}

/** 新建文档：默认一条视频轨、一条音频轨、一条文字轨。 */
export function createDocument(input: { width?: number; height?: number; fps?: number } = {}): EditorDocument {
  return {
    width: input.width ?? 1080,
    height: input.height ?? 1920,
    fps: input.fps ?? 30,
    tracks: [
      { id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false },
      { id: 'audio-1', kind: 'audio', name: '音频 1', locked: false, muted: false, hidden: false },
      { id: 'text-1', kind: 'text', name: '文字 1', locked: false, muted: false, hidden: false },
    ],
    clips: [],
    playheadUs: 0,
    undo: [],
    redo: [],
  }
}

/** 文档总时长（最后一个片段的结束点）。 */
export function documentDurationUs(document: EditorDocument): number {
  return document.clips.reduce((end, clip) => Math.max(end, clip.startUs + clip.durationUs), 0)
}

/** 一层的片段按起点排序。 */
export function clipsOfTrack(document: EditorDocument, trackId: string): EditorClip[] {
  return document.clips.filter(clip => clip.trackId === trackId).sort((left, right) => left.startUs - right.startUs)
}

function snapshot(document: EditorDocument): EditorDocumentSnapshot {
  return {
    tracks: document.tracks,
    clips: document.clips,
    playheadUs: document.playheadUs,
    ...(document.markers === undefined ? {} : { markers: document.markers }),
    ...(document.inUs === undefined ? {} : { inUs: document.inUs }),
    ...(document.outUs === undefined ? {} : { outUs: document.outUs }),
  }
}

/** 提交一次修改：上一版进 undo，清空 redo，undo 栈有上限。 */
function commit(document: EditorDocument, next: Partial<EditorDocumentSnapshot>): EditorDocument {
  const history = [...document.undo, snapshot(document)].slice(-MAX_UNDO)
  return {
    ...document,
    ...next,
    undo: history,
    redo: [],
  }
}

/** 撤销：把最近一版恢复到当前，并把当前压进 redo。 */
export function undo(document: EditorDocument): EditorDocument {
  const previous = document.undo[document.undo.length - 1]
  if (previous === undefined) return document
  return {
    ...document,
    ...previous,
    undo: document.undo.slice(0, -1),
    redo: [...document.redo, snapshot(document)],
  }
}

/**
 * 合并一次连续操作的历史：把 undo 截回操作开始前的深度，并只记一条“操作前”快照。
 * 拖动片段时每帧都会产生一条历史，松手后用它在一次撤销里整体回退。
 * @param document - 当前文档（已含拖动中的多次提交）。
 * @param origin - 操作开始时的文档快照。
 */
export function collapseHistory(document: EditorDocument, origin: EditorDocument): EditorDocument {
  const depth = origin.undo.length
  return {
    ...document,
    undo: [...origin.undo.slice(0, depth), snapshot(origin)].slice(-MAX_UNDO),
    redo: [],
  }
}

/** 重做：把 redo 里最近一版恢复回来。 */
export function redo(document: EditorDocument): EditorDocument {
  const next = document.redo[document.redo.length - 1]
  if (next === undefined) return document
  return {
    ...document,
    ...next,
    undo: [...document.undo, snapshot(document)],
    redo: document.redo.slice(0, -1),
  }
}

let clipCounter = 0

/**
 * 生成片段 id：前缀 + 自增序号，同一会话内不重复，并与文档里已有的片段 id 去重
 * （草稿/工程读入的片段 id 可能恰好也叫 clip-1）。
 * @param document - 当前文档；省略时只保证本次会话自增不重复。
 * @returns 文档内不存在的新片段 id。
 */
export function nextClipId(document?: Pick<EditorDocument, 'clips'>): string {
  const taken = new Set((document?.clips ?? []).map(clip => clip.id))
  let id = ''
  do {
    clipCounter += 1
    id = `clip-${clipCounter}`
  } while (taken.has(id))
  return id
}

/** 同层上与该区间重叠的片段（不含 excludedId）。 */
export function overlapping(document: EditorDocument, trackId: string, startUs: number, durationUs: number, excludedId = ''): EditorClip[] {
  return document.clips.filter(clip => clip.trackId === trackId && clip.id !== excludedId
    && startUs < clip.startUs + clip.durationUs && clip.startUs < startUs + durationUs)
}

/**
 * 添加片段；同层重叠时抛错（调用方应先找空隙或换层）。
 * @returns 新文档与加入的片段。
 */
export function addClip(document: EditorDocument, input: Omit<EditorClip, 'id'>): { document: EditorDocument; clip: EditorClip } {
  const track = document.tracks.find(item => item.id === input.trackId)
  if (track === undefined) throw new Error(`轨道 ${input.trackId} 不存在`)
  if (track.locked) throw new Error(`轨道「${track.name}」已锁定`)
  assertClipFitsTrack(input.kind, track.kind, track.name)
  if (input.durationUs < MIN_CLIP_US) throw new Error(`片段至少 ${MIN_CLIP_US / 1_000_000} 秒`)
  if (input.startUs < 0) throw new Error('开始时间不能为负')
  if (input.speed < 0.1 || input.speed > 10) throw new Error('速度范围是 0.1-10')
  if (input.volume < 0 || input.volume > 2) throw new Error('音量范围是 0-2')
  const clash = overlapping(document, input.trackId, input.startUs, input.durationUs)
  if (clash.length > 0) throw new Error(`轨道「${track.name}」在该时间段已有片段「${clash[0]?.name ?? ''}」，请换层或移动`)
  const clip: EditorClip = { ...input, id: nextClipId(document) }
  return { document: commit(document, { clips: [...document.clips, clip] }), clip }
}

/** 删除片段；不存在时原样返回。 */
export function removeClip(document: EditorDocument, clipId: string): EditorDocument {
  if (!document.clips.some(clip => clip.id === clipId)) return document
  return commit(document, { clips: document.clips.filter(clip => clip.id !== clipId) })
}

/** 可修改的片段字段；区间与层会重新做重叠检查。 */
export type ClipPatch = Partial<Pick<EditorClip, 'trackId' | 'startUs' | 'durationUs' | 'trimStartUs' | 'speed' | 'volume' | 'text' | 'name' | 'scale' | 'uniformScale' | 'positionX' | 'positionY' | 'rotation' | 'opacity' | 'stabilize' | 'fadeInUs' | 'fadeOutUs' | 'loudnessNormalize' | 'voiceBeautify' | 'audioTranslate' | 'voiceBeautifyLevel' | 'fadeInCurve' | 'fadeOutCurve' | 'eqBass' | 'eqMid' | 'eqTreble' | 'eqCutRumble' | 'exposure' | 'contrast' | 'saturation' | 'temperature' | 'tint' | 'blendMode' | 'fontSize' | 'bold' | 'color' | 'outlineColor' | 'outlineWidth' | 'reversed' | 'freezeFrame'>>

/** 修改片段；目标不存在或有重叠/越界时抛错。 */
export function updateClip(document: EditorDocument, clipId: string, patch: ClipPatch): EditorDocument {
  const current = document.clips.find(clip => clip.id === clipId)
  if (current === undefined) throw new Error(`片段 ${clipId} 不存在`)
  const next: EditorClip = { ...current, ...patch }
  const track = document.tracks.find(item => item.id === next.trackId)
  if (track === undefined) throw new Error(`轨道 ${next.trackId} 不存在`)
  if (track.locked) throw new Error(`轨道「${track.name}」已锁定`)
  assertClipFitsTrack(next.kind, track.kind, track.name)
  if (next.startUs < 0) throw new Error('开始时间不能为负')
  if (next.durationUs < MIN_CLIP_US) throw new Error(`片段至少 ${MIN_CLIP_US / 1_000_000} 秒`)
  if (next.speed < 0.1 || next.speed > 10) throw new Error('速度范围是 0.1-10')
  if (next.volume < 0 || next.volume > 2) throw new Error('音量范围是 0-2')
  if (next.scale !== undefined && (next.scale < 1 || next.scale > 1000)) throw new Error('缩放范围是 1-1000')
  if (next.opacity !== undefined && (next.opacity < 0 || next.opacity > 1)) throw new Error('混合不透明度范围是 0-1')
  if (next.rotation !== undefined && (next.rotation < -3600 || next.rotation > 3600)) throw new Error('旋转角度范围是 -3600 到 3600')
  if (next.fadeInUs !== undefined && (next.fadeInUs < 0 || next.fadeInUs > next.durationUs)) throw new Error('淡入时长不能超过片段时长')
  if (next.fadeOutUs !== undefined && (next.fadeOutUs < 0 || next.fadeOutUs > next.durationUs)) throw new Error('淡出时长不能超过片段时长')
  if (next.voiceBeautifyLevel !== undefined && (next.voiceBeautifyLevel < 0 || next.voiceBeautifyLevel > 100)) throw new Error('人声美化强度范围是 0-100')
  if (next.fadeInCurve !== undefined && !isFadeCurve(next.fadeInCurve)) throw new Error('淡入曲线无效')
  if (next.fadeOutCurve !== undefined && !isFadeCurve(next.fadeOutCurve)) throw new Error('淡出曲线无效')
  if (next.eqBass !== undefined && (next.eqBass < -12 || next.eqBass > 12)) throw new Error('低频增益范围是 -12 到 12')
  if (next.eqMid !== undefined && (next.eqMid < -12 || next.eqMid > 12)) throw new Error('中频增益范围是 -12 到 12')
  if (next.eqTreble !== undefined && (next.eqTreble < -12 || next.eqTreble > 12)) throw new Error('高频增益范围是 -12 到 12')
  if (next.exposure !== undefined && (next.exposure < -2 || next.exposure > 2)) throw new Error('曝光范围是 -2 到 2')
  if (next.contrast !== undefined && (next.contrast < -50 || next.contrast > 50)) throw new Error('对比度范围是 -50 到 50')
  if (next.saturation !== undefined && (next.saturation < -100 || next.saturation > 100)) throw new Error('饱和度范围是 -100 到 100')
  if (next.temperature !== undefined && (next.temperature < -50 || next.temperature > 50)) throw new Error('色温范围是 -50 到 50')
  if (next.tint !== undefined && (next.tint < -50 || next.tint > 50)) throw new Error('色调范围是 -50 到 50')
  if (next.blendMode !== undefined && !isBlendMode(next.blendMode)) throw new Error('混合模式无效')
  if (next.fontSize !== undefined && (next.fontSize < 10 || next.fontSize > 600)) throw new Error('字号范围是 10-600')
  if (next.color !== undefined && !isHexColor(next.color)) throw new Error('文字颜色格式无效')
  if (next.outlineColor !== undefined && !isHexColor(next.outlineColor)) throw new Error('描边颜色格式无效')
  if (next.outlineWidth !== undefined && (next.outlineWidth < 0 || next.outlineWidth > 40)) throw new Error('描边宽度范围是 0-40')
  const clash = overlapping(document, next.trackId, next.startUs, next.durationUs, clipId)
  if (clash.length > 0) throw new Error(`该时间段已有片段「${clash[0]?.name ?? ''}」`)
  return commit(document, { clips: document.clips.map(clip => (clip.id === clipId ? next : clip)) })
}

/** 按边界切割片段：positionUs 必须落在片段内部。 */
export function splitClip(document: EditorDocument, clipId: string, positionUs: number): EditorDocument {
  const current = document.clips.find(clip => clip.id === clipId)
  if (current === undefined) throw new Error(`片段 ${clipId} 不存在`)
  const offset = positionUs - current.startUs
  if (offset < MIN_CLIP_US || current.durationUs - offset < MIN_CLIP_US) throw new Error('切割点离片段边缘太近')
  const left: EditorClip = { ...current, durationUs: offset }
  const right: EditorClip = {
    ...current,
    id: nextClipId(document),
    startUs: positionUs,
    durationUs: current.durationUs - offset,
    trimStartUs: current.trimStartUs + Math.round(offset * current.speed),
  }
  return commit(document, { clips: document.clips.flatMap(clip => (clip.id === clipId ? [left, right] : [clip])) })
}

/** 把片段整体移到新位置（可跨轨）；重叠/锁定/越界时抛错。 */
export function moveClip(document: EditorDocument, clipId: string, trackId: string, startUs: number): EditorDocument {
  const current = document.clips.find(clip => clip.id === clipId)
  if (current === undefined) throw new Error(`片段 ${clipId} 不存在`)
  const track = document.tracks.find(item => item.id === trackId)
  if (track === undefined) throw new Error(`轨道 ${trackId} 不存在`)
  if (track.locked) throw new Error(`轨道「${track.name}」已锁定`)
  assertClipFitsTrack(current.kind, track.kind, track.name)
  const start = Math.max(0, Math.round(startUs))
  const clash = overlapping(document, trackId, start, current.durationUs, clipId)
  if (clash.length > 0) throw new Error(`轨道「${track.name}」在该时间段已有片段「${clash[0]?.name ?? ''}」`)
  return commit(document, {
    clips: document.clips.map(clip => (clip.id === clipId ? { ...clip, trackId, startUs: start } : clip)),
  })
}

/**
 * 成组平移：选中的片段一起移动，相对位置保持不变。
 * 整体位移会被钳制到不小于 0；任一目标位置与未移动片段冲突或所在轨道锁定时整体不动。
 * @returns 新文档（无法移动时原样返回）。
 */
export function moveClips(document: EditorDocument, clipIds: readonly string[], deltaUs: number): EditorDocument {
  const ids = new Set(clipIds)
  const moving = document.clips.filter(clip => ids.has(clip.id))
  if (moving.length === 0 || deltaUs === 0) return document
  const minStart = Math.min(...moving.map(clip => clip.startUs))
  const delta = Math.max(deltaUs, -minStart)
  const shifted = moving.map(clip => ({ ...clip, startUs: clip.startUs + delta }))
  const still = document.clips.filter(clip => !ids.has(clip.id))
  for (const clip of shifted) {
    const track = document.tracks.find(item => item.id === clip.trackId)
    if (track === undefined || track.locked) throw new Error(`轨道「${track?.name ?? clip.trackId}」已锁定`)
    const clash = still.find(other => other.trackId === clip.trackId
      && clip.startUs < other.startUs + other.durationUs && other.startUs < clip.startUs + clip.durationUs)
    if (clash !== undefined) throw new Error(`轨道「${track.name}」上有片段「${clash.name}」挡住去路`)
  }
  const byId = new Map(shifted.map(clip => [clip.id, clip]))
  return commit(document, { clips: document.clips.map(clip => byId.get(clip.id) ?? clip) })
}

/**
 * 波纹删除：删掉片段并把同层后面的片段整体左移，补上空出来的时长。
 * 用于“删掉这一段，后面的内容紧跟前移”的常见剪辑操作。
 */
export function rippleDelete(document: EditorDocument, clipId: string): EditorDocument {
  const current = document.clips.find(clip => clip.id === clipId)
  if (current === undefined) return document
  const gapEnd = current.startUs + current.durationUs
  const clips = document.clips
    .filter(clip => clip.id !== clipId)
    .map(clip => (clip.trackId === current.trackId && clip.startUs >= gapEnd
      ? { ...clip, startUs: Math.max(0, clip.startUs - current.durationUs) }
      : clip))
  return commit(document, { clips })
}

/**
 * 复制片段：副本紧接原片段之后找第一个不重叠的位置。
 * @returns 新文档与副本。
 */
export function duplicateClip(document: EditorDocument, clipId: string): { document: EditorDocument; clip: EditorClip } {
  const current = document.clips.find(clip => clip.id === clipId)
  if (current === undefined) throw new Error(`片段 ${clipId} 不存在`)
  let start = current.startUs + current.durationUs
  for (let attempt = 0; attempt < 60 && overlapping(document, current.trackId, start, current.durationUs).length > 0; attempt += 1) {
    start += current.durationUs
  }
  if (overlapping(document, current.trackId, start, current.durationUs).length > 0) throw new Error('同一层没有足够的空位放副本')
  const clip: EditorClip = { ...current, id: nextClipId(document), startUs: start }
  return { document: commit(document, { clips: [...document.clips, clip] }), clip }
}

/**
 * 拖动手柄调整片段边缘。
 * @param edge - `start` 改起点（同时改裁剪起点），`end` 改时长。
 * @param deltaUs - 相对拖动开始时的偏移（正数向右）。
 * @param origin - 拖动开始时的片段快照；用它计算，避免逐帧累积误差。
 */
export function trimClip(
  document: EditorDocument,
  clipId: string,
  edge: 'start' | 'end',
  deltaUs: number,
  origin: Pick<EditorClip, 'startUs' | 'durationUs' | 'trimStartUs' | 'speed' | 'kind'>,
): EditorDocument {
  const current = document.clips.find(clip => clip.id === clipId)
  if (current === undefined) throw new Error(`片段 ${clipId} 不存在`)
  if (edge === 'end') {
    const durationUs = Math.max(MIN_CLIP_US, origin.durationUs + Math.round(deltaUs))
    return updateClip(document, clipId, { durationUs })
  }
  // 起点最多缩到 0；向左扩展不能超过素材已裁剪掉的部分。
  const minDelta = -origin.startUs
  const maxExtendLeft = origin.kind === 'text' ? 0 : -origin.trimStartUs / origin.speed
  const delta = Math.max(minDelta, Math.max(maxExtendLeft, Math.min(origin.durationUs - MIN_CLIP_US, deltaUs)))
  return updateClip(document, clipId, {
    startUs: origin.startUs + Math.round(delta),
    durationUs: origin.durationUs - Math.round(delta),
    trimStartUs: Math.max(0, origin.trimStartUs + Math.round(delta * origin.speed)),
  })
}

/** 新增一条轨道（同类轨道追加编号）；锁定状态等默认关闭。 */
export function addTrack(document: EditorDocument, kind: EditorTrack['kind']): EditorDocument {
  const count = document.tracks.filter(track => track.kind === kind).length + 1
  const name = kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '文字'
  const track: EditorTrack = { id: `${kind}-${count}-${Date.now().toString(36)}`, kind, name: `${name} ${count}`, locked: false, muted: false, hidden: false }
  return commit(document, { tracks: [...document.tracks, track] })
}

/**
 * 删除一条空轨道；非空轨道被拒绝，至少保留一条轨道。
 * @returns 新文档。
 */
export function removeTrack(document: EditorDocument, trackId: string): EditorDocument {
  const track = document.tracks.find(item => item.id === trackId)
  if (track === undefined) throw new Error(`轨道 ${trackId} 不存在`)
  if (document.clips.some(clip => clip.trackId === trackId)) throw new Error(`轨道「${track.name}」上还有片段，先清空再删除`)
  if (document.tracks.length <= 1) throw new Error('至少保留一条轨道')
  return commit(document, { tracks: document.tracks.filter(item => item.id !== trackId) })
}

/** 重命名轨道；空白名被拒绝，超长截断到 40 字。 */
export function renameTrack(document: EditorDocument, trackId: string, name: string): EditorDocument {
  const clean = name.trim().slice(0, 40)
  if (clean === '') throw new Error('轨道名不能为空')
  if (!document.tracks.some(item => item.id === trackId)) throw new Error(`轨道 ${trackId} 不存在`)
  return commit(document, { tracks: document.tracks.map(item => (item.id === trackId ? { ...item, name: clean } : item)) })
}

/* ── 视频片段：分离音频 / 人声分离 ── */

/** 分离产物角色：整段音频 / 人声 / 伴奏。 */
export type SeparationRole = 'audio' | 'vocal' | 'accompaniment'

/** 服务端返回的一个分离产物：生成文件的路径、片段显示名与角色。 */
export interface SeparationFileInput {
  readonly path: string
  readonly name: string
  readonly role?: SeparationRole
}

/** 分离角色的中文名，用于片段命名与界面提示。 */
export function separationRoleLabel(role: SeparationRole): string {
  return role === 'vocal' ? '人声' : role === 'accompaniment' ? '伴奏' : '音频'
}

/**
 * 分离产物的片段显示名：去掉原素材扩展名，拼上角色后缀（如「镜头.mp4」→「镜头-音频」），最长 80 字。
 * @param sourceName - 原视频片段名。
 * @param role - 产物角色。
 * @returns 新片段显示名。
 */
export function separationClipName(sourceName: string, role: SeparationRole): string {
  const raw = String(sourceName ?? '').trim()
  const withoutExt = raw.replace(/\.[A-Za-z0-9]{1,8}$/u, '')
  const base = (withoutExt === '' ? raw : withoutExt) || '视频'
  return `${base.slice(0, 74)}-${separationRoleLabel(role)}`
}

/**
 * 是否为可执行「分离音频 / 人声分离」的片段：必须是视频片段且带素材路径。
 * 音频、图片、文字片段都返回 false，右键菜单据此显示/隐藏两项。
 * @param clip - 待判断的片段（可为空）。
 * @returns 可分离时为 true。
 */
export function canSeparateAudio(clip: Pick<EditorClip, 'kind' | 'path'> | undefined | null): boolean {
  if (!clip) return false
  return clip.kind === 'video' && String(clip.path ?? '').trim() !== ''
}

/**
 * 在指定轨道上从 startUs 起找第一个不重叠的起点：先试原位置，冲突时每次后移一个片段时长（最多 60 次）。
 * 与面板 addClipAt 的找空隙方式一致。
 * @param document - 当前文档。
 * @param trackId - 目标轨道 id。
 * @param startUs - 期望起点（微秒）。
 * @param durationUs - 片段时长（微秒）。
 * @returns 可放置的起点；找不到时抛中文错误。
 */
export function findFreeStart(document: EditorDocument, trackId: string, startUs: number, durationUs: number): number {
  let start = Math.max(0, Math.round(startUs))
  for (let attempt = 0; attempt < 60 && overlapping(document, trackId, start, durationUs).length > 0; attempt += 1) {
    start += durationUs
  }
  if (overlapping(document, trackId, start, durationUs).length > 0) throw new Error('音频轨道没有足够的空位放置分离结果，请先整理时间线')
  return start
}

/** 一次分离规划的结果：新文档（含撤销历史）、新增的轨道与片段。 */
export interface PlannedSeparation {
  readonly document: EditorDocument
  readonly tracks: EditorTrack[]
  readonly clips: EditorClip[]
}

/**
 * 把分离出来的音频产物加到文档上：
 * - 每个产物优先落到与视频片段同一时间的空闲音频轨（未锁定、该区间无重叠）；
 * - 现有音频轨都被占用时自动新建一条音频轨；
 * - 新片段 `kind: 'audio'`、`startUs` 尽量与视频片段一致，时长相同，`volume: 1`，保留原视频片段不动；
 * - 整次分离只记一条撤销历史。
 * 轨道类型由 `trackKindForClipKind` 决定并经 `assertClipFitsTrack` 校验，音频只会进音频轨。
 * @param document - 当前文档。
 * @param sourceClipId - 被分离的视频片段 id。
 * @param files - 分离产物（路径 / 显示名 / 角色）。
 * @returns 新文档与新增的轨道/片段；源片段不是视频或产物为空时抛中文错误。
 */
export function planSeparatedClips(
  document: EditorDocument,
  sourceClipId: string,
  files: readonly SeparationFileInput[],
): PlannedSeparation {
  const source = document.clips.find(clip => clip.id === sourceClipId)
  if (source === undefined) throw new Error(`片段 ${sourceClipId} 不存在`)
  if (source.kind !== 'video') throw new Error('只有视频片段支持分离音频或人声分离')
  if (files.length === 0) throw new Error('没有可添加的分离结果')
  const durationUs = Math.max(MIN_CLIP_US, Math.round(source.durationUs))
  let tracks: EditorTrack[] = [...document.tracks]
  let clips: EditorClip[] = [...document.clips]
  const createdTracks: EditorTrack[] = []
  const createdClips: EditorClip[] = []
  for (const file of files) {
    const filePath = String(file?.path ?? '').trim()
    if (filePath === '') throw new Error('分离结果缺少文件路径')
    const role: SeparationRole = file.role === 'vocal' || file.role === 'accompaniment' ? file.role : 'audio'
    const name = String(file?.name ?? '').trim() || separationClipName(source.name, role)
    let working: EditorDocument = { ...document, tracks, clips }
    // 第一条在该区间空闲的音频轨；找不到就新建一条音频轨，保证新片段与视频片段对齐。
    let track = tracks.find(item =>
      item.kind === 'audio'
      && !item.locked
      && overlapping(working, item.id, source.startUs, durationUs).length === 0)
    if (track === undefined) {
      const count = tracks.filter(item => item.kind === 'audio').length + 1
      track = {
        id: `audio-${count}-${Date.now().toString(36)}`,
        kind: 'audio',
        name: `音频 ${count}`,
        locked: false,
        muted: false,
        hidden: false,
      }
      tracks = [...tracks, track]
      createdTracks.push(track)
      working = { ...document, tracks, clips }
    }
    assertClipFitsTrack('audio', track.kind, track.name)
    const startUs = findFreeStart(working, track.id, source.startUs, durationUs)
    const clip: EditorClip = {
      id: nextClipId({ clips }),
      trackId: track.id,
      name: name.slice(0, 80),
      path: filePath,
      kind: 'audio',
      startUs,
      durationUs,
      trimStartUs: 0,
      speed: 1,
      volume: 1,
      text: '',
    }
    clips = [...clips, clip]
    createdClips.push(clip)
  }
  return {
    document: commit(document, { tracks, clips }),
    tracks: createdTracks,
    clips: createdClips,
  }
}

/** 把播放头移到某个时间点（钳制到不早于 0）。 */
export function seek(document: EditorDocument, playheadUs: number): EditorDocument {
  return { ...document, playheadUs: Math.max(0, Math.round(playheadUs)) }
}

/** 吸附：拖动时对齐到附近片段边缘或播放头，容差以内才生效。 */
export function snapUs(document: EditorDocument, rawUs: number, toleranceUs: number, excludedId = ''): number {
  const targets = [0, document.playheadUs]
  for (const clip of document.clips) {
    if (clip.id === excludedId) continue
    targets.push(clip.startUs, clip.startUs + clip.durationUs)
  }
  let best = Math.max(0, rawUs)
  let distance = toleranceUs + 1
  for (const target of targets) {
    const gap = Math.abs(target - rawUs)
    if (gap <= toleranceUs && gap < distance) {
      distance = gap
      best = target
    }
  }
  return best
}

/** 微秒 → 轨道内像素位置。 */
export function usToPx(view: EditorView, us: number): number {
  return ((us - view.scrollUs) / 1_000_000) * view.pixelsPerSecond
}

/** 轨道内像素 → 微秒（钳制到不早于 0）。 */
export function pxToUs(view: EditorView, px: number): number {
  return Math.max(0, Math.round(view.scrollUs + (px / view.pixelsPerSecond) * 1_000_000))
}

/** 缩放：以某个时间点为中心改变缩放比例（默认围绕播放头保持不动）。 */
export function zoom(view: EditorView, factor: number, anchorUs: number): EditorView {
  const pixelsPerSecond = Math.min(4000, Math.max(2, view.pixelsPerSecond * factor))
  const anchorPx = usToPx(view, anchorUs)
  const scrollUs = Math.max(0, Math.round(anchorUs - (anchorPx / pixelsPerSecond) * 1_000_000))
  return { pixelsPerSecond, scrollUs }
}

/**
 * 缩放到全部：让整条时间线恰好放进可见宽度。
 * @param document - 当前文档。
 * @param viewportPx - 时间线可见宽度（像素）。
 * @param paddingPx - 两侧留白。
 */
export function fitView(document: EditorDocument, viewportPx: number, paddingPx = 32): EditorView {
  const durationUs = Math.max(1_000_000, documentDurationUs(document))
  const usable = Math.max(120, viewportPx - paddingPx * 2)
  const pixelsPerSecond = Math.min(4000, Math.max(2, (usable / durationUs) * 1_000_000))
  return { pixelsPerSecond, scrollUs: 0 }
}

/** 时间码：HH:MM:SS.mmm（millis 可选）。 */
export function timecode(us: number, withMillis = false): string {
  const total = Math.max(0, us)
  const hours = Math.floor(total / 3_600_000_000)
  const minutes = Math.floor((total % 3_600_000_000) / 60_000_000)
  const seconds = Math.floor((total % 60_000_000) / 1_000_000)
  const millis = Math.floor((total % 1_000_000) / 1000)
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0')
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${withMillis ? `.${pad(millis, 3)}` : ''}`
}

/** 在播放头处播放时，当前应显示的片段（同层按起点优先）。 */
export function clipAtPlayhead(document: EditorDocument, trackId: string): EditorClip | undefined {
  const at = document.playheadUs
  return clipsOfTrack(document, trackId).find(clip => at >= clip.startUs && at < clip.startUs + clip.durationUs)
}

/* ── 预览：按轨道配置（隐藏 / 静音 / 多视频轨 / 音频轨）挑选播放头处的画面与声音 ── */

/** 预览画面图层：一条可见图片/视频片段，按导出叠层顺序排列（底 → 顶）。 */
export interface PreviewVisualEntry {
  readonly trackId: string
  readonly trackIndex: number
  readonly clip: EditorClip
}

/** 预览声音条目：一条未静音、未隐藏轨道上的音频片段。 */
export interface PreviewAudioEntry {
  readonly trackId: string
  readonly trackIndex: number
  readonly clip: EditorClip
  /** 片段音量（0–2，与导出 gain() 同口径；`<audio>.volume` 只支持 0–1，播放时钳制）。 */
  readonly volume: number
}

/** 预览文字图层：一条可见文字轨在播放头处的文字片段。 */
export interface PreviewTextEntry {
  readonly trackId: string
  readonly trackIndex: number
  readonly clip: EditorClip
}

/**
 * 预览音量：与导出渲染的 gain() 同一口径（见 src/tools/aipddcut/editor-render.ts），
 * 缺省按 1；非正数或非法值按 0（静音）；上限 2（EditorClip.volume 的合法范围）。
 * @param volume - 片段上的 volume 字段。
 * @returns 0..2 的线性音量。
 */
export function previewClipVolume(volume: unknown): number {
  if (volume === undefined || volume === null) return 1
  const value = Number(volume)
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.min(2, value)
}

/** 片段在播放头处：playheadUs ∈ [startUs, startUs + durationUs)。 */
function coversPlayhead(document: EditorDocument, clip: EditorClip): boolean {
  return document.playheadUs >= clip.startUs && document.playheadUs < clip.startUs + clip.durationUs
}

/** 轨道索引表：找不到返回 undefined（与导出渲染的 visibleClips 一致，无轨道则跳过）。 */
function trackIndexById(document: EditorDocument): Map<string, { track: EditorTrack; index: number }> {
  const byId = new Map<string, { track: EditorTrack; index: number }>()
  document.tracks.forEach((track, index) => { byId.set(track.id, { track, index }) })
  return byId
}

/**
 * 预览画面图层：所有未隐藏轨道上、覆盖播放头且带素材路径的图片/视频片段，
 * 顺序与导出渲染 renderMp4 的叠加顺序一致（按 document.clips 顺序，后出现的盖在上面）。
 * 轨道的静音只影响声音，不影响画面。
 * @param document - 当前剪辑文档。
 * @returns 叠层顺序（底 → 顶）的画面图层。
 */
export function previewVisualLayers(document: EditorDocument): PreviewVisualEntry[] {
  const entries: PreviewVisualEntry[] = []
  const tracks = trackIndexById(document)
  for (const clip of document.clips) {
    if (clip.kind !== 'video' && clip.kind !== 'image') continue
    if (String(clip.path ?? '') === '') continue
    if (!coversPlayhead(document, clip)) continue
    const info = tracks.get(clip.trackId)
    if (info === undefined || info.track.hidden === true) continue
    // 历史文档里轨道类型与片段类型不匹配（如视频片段落在音频轨）时不当画面渲染。
    if (trackKindForClipKind(clip.kind) !== info.track.kind) continue
    entries.push({ trackId: clip.trackId, trackIndex: info.index, clip })
  }
  return entries
}

/**
 * 预览声音条目：所有未静音、未隐藏轨道上覆盖播放头的音频片段（多轨即混音同时播放）。
 * 与导出渲染一致（src/tools/aipddcut/editor-render.ts 的 renderWav 注释：只混音频轨道，忽略视频轨的声音），
 * 视频轨在预览里永远静音。
 * @param document - 当前剪辑文档。
 * @returns 按片段顺序排列的发声条目。
 */
export function previewAudioLayers(document: EditorDocument): PreviewAudioEntry[] {
  const entries: PreviewAudioEntry[] = []
  const tracks = trackIndexById(document)
  for (const clip of document.clips) {
    if (clip.kind !== 'audio') continue
    if (String(clip.path ?? '') === '') continue
    if (!coversPlayhead(document, clip)) continue
    const info = tracks.get(clip.trackId)
    if (info === undefined || info.track.hidden === true || info.track.muted === true) continue
    if (trackKindForClipKind(clip.kind) !== info.track.kind) continue
    entries.push({ trackId: clip.trackId, trackIndex: info.index, clip, volume: previewClipVolume(clip.volume) })
  }
  return entries
}

/**
 * 预览文字图层：所有未隐藏轨道上覆盖播放头且有内容的文字片段，按导出烧录顺序排列。
 * @param document - 当前剪辑文档。
 * @returns 文字图层（底 → 顶）。
 */
export function previewTextLayers(document: EditorDocument): PreviewTextEntry[] {
  const entries: PreviewTextEntry[] = []
  const tracks = trackIndexById(document)
  for (const clip of document.clips) {
    if (clip.kind !== 'text' || !clip.text) continue
    if (!coversPlayhead(document, clip)) continue
    const info = tracks.get(clip.trackId)
    if (info === undefined || info.track.hidden === true) continue
    if (trackKindForClipKind(clip.kind) !== info.track.kind) continue
    entries.push({ trackId: clip.trackId, trackIndex: info.index, clip })
  }
  return entries
}

/* ── 向导式计算：淡入淡出曲线 / 分贝换算 / 均衡器预设 / 混合模式 / 响度增益 ── */

/** 淡入 / 淡出曲线。 */
export type FadeCurve = 'linear' | 'easeIn' | 'easeOut' | 'smooth'

/** 全部淡入淡出曲线名。 */
export const FADE_CURVES: readonly FadeCurve[] = ['linear', 'easeIn', 'easeOut', 'smooth']

/** 是否为合法淡入淡出曲线名。 */
export function isFadeCurve(value: unknown): value is FadeCurve {
  return typeof value === 'string' && (FADE_CURVES as readonly string[]).indexOf(value) !== -1
}

/**
 * 淡入 / 淡出在某进度处的增益系数（0–1）。
 * @param curve - 曲线类型；缺省按 linear。
 * @param progress - 进度（0–1，超出范围先钳制）。
 * @returns 增益系数。
 */
export function fadeGain(curve: FadeCurve | undefined, progress: number): number {
  const p = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0))
  if (curve === 'easeIn') return p * p * p
  if (curve === 'easeOut') return 1 - (1 - p) * (1 - p) * (1 - p)
  if (curve === 'smooth') return p * p * (3 - 2 * p)
  return p
}

/**
 * 分贝 → 线性增益；-59.5dB 及以下视为静音。
 * @param db - 分贝值。
 * @returns 线性增益。
 */
export function dbToLinear(db: number): number {
  if (db <= -59.5) return 0
  return Math.pow(10, db / 20)
}

/**
 * 线性增益 → 分贝（钳制到 -60..12）；0.0001 及以下视为静音（-60dB）。
 * @param value - 线性增益。
 * @returns 分贝值。
 */
export function linearToDb(value: number): number {
  if (value <= 0.0001) return -60
  return Math.min(12, Math.max(-60, 20 * Math.log10(value)))
}

/** 均衡器预设：名称 key 与三段增益（dB）、80Hz 低切开关。 */
export interface EqPreset {
  readonly name: string
  readonly bass: number
  readonly mid: number
  readonly treble: number
  readonly cutRumble: boolean
}

/** 5 个均衡器预设（参照 Editroom）：清晰人声 / 背景音乐 / 电话音 / 更饱满 / 更清脆。 */
export const EQ_PRESETS: readonly EqPreset[] = [
  { name: 'clearerVoice', bass: -2, mid: 1.5, treble: 2.5, cutRumble: true },
  { name: 'backgroundMusic', bass: 1, mid: -4, treble: 1.5, cutRumble: false },
  { name: 'phoneCall', bass: -12, mid: 4, treble: -12, cutRumble: true },
  { name: 'fuller', bass: 3, mid: -1, treble: -3, cutRumble: false },
  { name: 'crisper', bass: -1, mid: 1, treble: 4, cutRumble: false },
]

/**
 * 把均衡器预设应用到片段上（经 updateClip 写入，返回新文档）。
 * @param document - 当前文档。
 * @param clipId - 目标片段 id。
 * @param presetName - 预设名称 key（如 clearerVoice）。
 * @returns 新文档；预设名未知或片段不存在时抛错。
 */
export function applyEqPreset(document: EditorDocument, clipId: string, presetName: string): EditorDocument {
  const preset = EQ_PRESETS.find(item => item.name === presetName)
  if (preset === undefined) throw new Error(`均衡器预设 ${presetName} 不存在`)
  return updateClip(document, clipId, {
    eqBass: preset.bass,
    eqMid: preset.mid,
    eqTreble: preset.treble,
    eqCutRumble: preset.cutRumble,
  })
}

/** 18 种混合模式（与 CSS mix-blend-mode 及剪映混合列表对应）。 */
export const BLEND_MODES: readonly string[] = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
  'colorDodge', 'colorBurn', 'hardLight', 'softLight', 'difference', 'exclusion',
  'hue', 'saturation', 'color', 'luminosity', 'plusDarker', 'plusLighter',
]

/**
 * 是否为合法混合模式名。
 * @param value - 待检查的值。
 * @returns 命中 18 种混合模式之一时为 true。
 */
export function isBlendMode(value: unknown): value is string {
  return typeof value === 'string' && BLEND_MODES.indexOf(value) !== -1
}

/**
 * 是否为 #rrggbb 颜色字符串（不区分大小写）。
 * @param value - 待检查的值。
 * @returns 合法时为 true。
 */
export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
}

/**
 * 响度统一的目标增益（dB）：目标响度减去素材响度，钳制到 -60..40。
 * @param lufs - 素材当前响度（LUFS）。
 * @param targetLufs - 目标响度（LUFS）。
 * @returns 需要施加的增益（dB）。
 */
export function estimateLoudnessGain(lufs: number, targetLufs: number): number {
  return Math.max(-60, Math.min(40, targetLufs - lufs))
}
