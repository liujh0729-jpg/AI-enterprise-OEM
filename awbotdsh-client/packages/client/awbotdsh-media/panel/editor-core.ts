/**
 * 视频剪辑工作台的纯逻辑层：时间线层的增删改、吸附、缩放换算与可撤销历史。
 *
 * 不碰 DOM 与网络，面板只负责把这里的文档渲染出来并发起播放；
 * 同一份文档也由 Agent 工具（`vectcut_editor_*`）读写，所以所有操作都返回新对象、不改入参。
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
