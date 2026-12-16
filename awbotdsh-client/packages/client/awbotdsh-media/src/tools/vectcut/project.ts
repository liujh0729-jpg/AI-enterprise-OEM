import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { probeMedia, readSubtitleFile, type MediaProbeOverrides, type SubtitleCue } from './media.js'
import { rootDir } from './paths.js'
import { isClipItem, isTextItem, type ClipItem, type ClipKind, type Keyframe, type Mask, type OverlayItem, type Project, type ProjectItem, type TextAnimation, type TextItem, type Transition, type VectCutProfile } from './types.js'

const PROFILES = new Set<VectCutProfile>(['jianying_pro_10', 'jianying_legacy', 'capcut_legacy'])
const TRACK_BASE: Readonly<Record<'video' | 'audio' | 'text' | 'effect' | 'sticker', number>> = { video: 0, audio: 0, text: 15_000, effect: 20_000, sticker: 25_000 }

export interface CreateProjectInput {
  readonly name?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly fps?: number | undefined
  readonly profile?: VectCutProfile | undefined
}

export interface ClipInput extends MediaProbeOverrides {
  readonly path: string
  readonly mediaDurationMs?: number | undefined
  readonly startMs?: number | undefined
  readonly trimStartMs?: number | undefined
  readonly volume?: number | undefined
  readonly speed?: number | undefined
  readonly fadeInMs?: number | undefined
  readonly fadeOutMs?: number | undefined
  readonly scale?: number | undefined
  readonly scaleX?: number | undefined
  readonly scaleY?: number | undefined
  readonly transformX?: number | undefined
  readonly transformY?: number | undefined
  readonly rotation?: number | undefined
  readonly track?: string | undefined
  /** 关键帧动画（时间相对片段起点）。 */
  readonly keyframes?: readonly Keyframe[] | undefined
  /** 与下一段之间的转场。 */
  readonly transition?: Transition | undefined
  /** 蒙版（引用剪映自带蒙版资源）。 */
  readonly mask?: Mask | undefined
}

export interface TextInput {
  readonly text: string
  readonly startMs?: number | undefined
  readonly durationMs: number
  readonly fontSize?: number | undefined
  readonly color?: string | undefined
  readonly bold?: boolean | undefined
  readonly backgroundColor?: string | undefined
  readonly backgroundAlpha?: number | undefined
  readonly transformX?: number | undefined
  readonly transformY?: number | undefined
  readonly scale?: number | undefined
  /** 描边颜色与宽度。 */
  readonly strokeColor?: string | undefined
  readonly strokeWidth?: number | undefined
  /** 阴影颜色与透明度。 */
  readonly shadowColor?: string | undefined
  readonly shadowAlpha?: number | undefined
  /** 入场/出场动画（引用剪映自带动画资源）。 */
  readonly animationIn?: TextAnimation | undefined
  readonly animationOut?: TextAnimation | undefined
  readonly track?: string | undefined
}

/** 独立特效/贴纸的入参：只引用剪映资源库里的 id。 */
export interface OverlayInput {
  readonly effectId: string
  readonly resourceId: string
  readonly name?: string | undefined
  readonly durationMs: number
  readonly startMs?: number | undefined
  readonly track?: string | undefined
}

export interface ClipPatch {
  readonly startMs?: number | undefined
  readonly durationMs?: number | undefined
  readonly trimStartMs?: number | undefined
  readonly volume?: number | undefined
  readonly speed?: number | undefined
  readonly fadeInMs?: number | undefined
  readonly fadeOutMs?: number | undefined
  readonly scale?: number | undefined
  readonly scaleX?: number | undefined
  readonly scaleY?: number | undefined
  readonly transformX?: number | undefined
  readonly transformY?: number | undefined
  readonly rotation?: number | undefined
}

export interface TextPatch {
  readonly text?: string | undefined
  readonly startMs?: number | undefined
  readonly durationMs?: number | undefined
  readonly fontSize?: number | undefined
  readonly color?: string | undefined
  readonly bold?: boolean | undefined
  readonly backgroundColor?: string | undefined
  readonly backgroundAlpha?: number | undefined
  readonly transformX?: number | undefined
  readonly transformY?: number | undefined
  readonly scale?: number | undefined
}

export function projectsRoot(): string {
  return join(rootDir(), 'projects')
}

function projectDir(id: string): string {
  if (!/^[a-z0-9][a-z0-9-]{5,80}$/.test(id)) throw new Error('项目标识无效')
  return join(projectsRoot(), id)
}

function projectFile(id: string): string {
  return join(projectDir(id), 'project.json')
}

function nowIso(): string {
  return new Date().toISOString()
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

function numberOr(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** Keep a `#RRGGBB` color or fall back; accepts undefined without asserting. */
function hexOr(value: string | undefined, fallback: string): string {
  return /^#[0-9A-Fa-f]{6}$/.test(value ?? '') ? value as string : fallback
}

function cleanName(value: string, fallback: string): string {
  const text = (value || '').trim().replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-').replace(/\s+/g, ' ').slice(0, 80)
  return text || fallback
}

function micros(value: unknown): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error('时间必须是大于等于 0 的毫秒数')
  return Math.round(parsed * 1000)
}

const TRANSITION_TYPES: ReadonlySet<Transition['type']> = new Set(['dissolve', 'fade', 'wipe', 'slide'])

/** 关键帧：丢弃段外时间与非法值，按时间升序去重；至少两个才保留。 */
function cleanKeyframes(input: readonly Keyframe[], durationUs: number): Keyframe[] {
  const byTime = new Map<number, Keyframe>()
  for (const frame of input) {
    const atMs = frame.atMs
    if (!Number.isFinite(atMs) || atMs < 0 || atMs * 1000 > durationUs) continue
    const entry: Keyframe = {
      atMs: Math.round(atMs),
      ...(Number.isFinite(Number(frame.scale)) ? { scale: clamp(Number(frame.scale), 0.01, 10) } : {}),
      ...(Number.isFinite(Number(frame.x)) ? { x: clamp(Number(frame.x), -2, 2) } : {}),
      ...(Number.isFinite(Number(frame.y)) ? { y: clamp(Number(frame.y), -2, 2) } : {}),
      ...(Number.isFinite(Number(frame.opacity)) ? { opacity: clamp(Number(frame.opacity), 0, 1) } : {}),
    }
    byTime.set(entry.atMs, entry)
  }
  const sorted = [...byTime.values()].sort((left, right) => left.atMs - right.atMs)
  return sorted.length >= 2 ? sorted : []
}

/** 转场：类型只认四种，时长钳制到 0.1–5 秒。 */
function cleanTransition(input: Transition): Transition {
  const type = TRANSITION_TYPES.has(input.type) ? input.type : 'dissolve'
  return { type, durationMs: clamp(numberOr(input.durationMs, 500), 100, 5000) }
}

function positiveMicros(value: unknown, label: string): number {
  const parsed = micros(value)
  if (parsed <= 0) throw new Error(`${label}必须大于 0`)
  return parsed
}

function family(kind: ProjectItem['kind']): 'video' | 'audio' | 'text' | 'effect' | 'sticker' {
  if (kind === 'audio') return 'audio'
  if (kind === 'text') return 'text'
  if (kind === 'effect') return 'effect'
  if (kind === 'sticker') return 'sticker'
  return 'video'
}

function itemEnd(item: ProjectItem): number {
  return item.startUs + item.durationUs
}

function projectDuration(project: Project): number {
  return project.items.reduce((maximum, item) => Math.max(maximum, itemEnd(item)), 0)
}

function tracksFor(project: Project, kind: ProjectItem['kind']): string[] {
  const wanted = family(kind)
  return [...new Set(project.items.filter(item => family(item.kind) === wanted).map(item => item.track))]
}

function defaultTrackName(kind: ProjectItem['kind']): string {
  return family(kind) === 'video' ? 'main' : family(kind)
}

function nextTrackName(project: Project, kind: ProjectItem['kind']): string {
  const existing = new Set(tracksFor(project, kind))
  const base = defaultTrackName(kind)
  if (!existing.has(base)) return base
  let index = 2
  while (existing.has(`${family(kind)} ${index}`)) index += 1
  return `${family(kind)} ${index}`
}

function overlaps(project: Project, track: string, startUs: number, durationUs: number, excludedId?: string): boolean {
  return project.items.some(item => item.id !== excludedId && item.track === track
    && startUs < itemEnd(item) && item.startUs < startUs + durationUs)
}

function selectTrack(project: Project, kind: ProjectItem['kind'], startUs: number, durationUs: number, requested?: string): string {
  if (requested !== undefined && requested.trim() !== '') {
    const track = requested.trim().slice(0, 60)
    const occupied = new Set(project.items.filter(item => item.track === track).map(item => family(item.kind)))
    if (occupied.size > 0 && !occupied.has(family(kind))) throw new Error(`轨道 ${track} 属于其他素材类型，不能混放`)
    if (overlaps(project, track, startUs, durationUs)) throw new Error(`轨道 ${track} 在目标时间段已有片段，请换一个开始时间或轨道`)
    return track
  }
  for (const track of tracksFor(project, kind)) {
    if (!overlaps(project, track, startUs, durationUs)) return track
  }
  return nextTrackName(project, kind)
}

function trackRenderIndex(project: Project, item: ProjectItem): number {
  const names = tracksFor(project, item.kind)
  const index = Math.max(0, names.indexOf(item.track))
  return TRACK_BASE[family(item.kind)] + index * 1000
}

export function renderIndexFor(project: Project, item: ProjectItem): number {
  return trackRenderIndex(project, item)
}

export function totalDurationUs(project: Project): number {
  return projectDuration(project)
}

function validProject(value: unknown): Project {
  if (typeof value !== 'object' || value === null) throw new Error('项目文件损坏')
  const record = value as Record<string, unknown>
  if (record.schemaVersion !== 1 || typeof record.id !== 'string' || typeof record.name !== 'string'
    || !Number.isFinite(record.width) || !Number.isFinite(record.height) || !Number.isFinite(record.fps)
    || !PROFILES.has(record.profile as VectCutProfile) || !Array.isArray(record.items)) {
    throw new Error('项目文件格式无效')
  }
  return value as Project
}

async function writeProject(project: Project): Promise<void> {
  const directory = projectDir(project.id)
  await mkdir(directory, { recursive: true })
  const temporary = join(directory, `.project-${randomUUID()}.tmp`)
  await writeFile(temporary, JSON.stringify(project, null, 2) + '\n', 'utf8')
  await rename(temporary, projectFile(project.id))
}

export async function saveProject(project: Project): Promise<Project> {
  await writeProject(project)
  return project
}

export async function loadProject(id: string): Promise<Project> {
  const raw = await readFile(projectFile(id), 'utf8')
  return validProject(JSON.parse(raw))
}

export async function listProjects(limit = 50): Promise<Project[]> {
  const entries = await readdir(projectsRoot(), { withFileTypes: true }).catch(() => [])
  const projects: Project[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    try {
      projects.push(await loadProject(entry.name))
    } catch {
      continue
    }
  }
  return projects.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).slice(0, Math.max(1, Math.min(limit, 200)))
}

export async function createProject(input: CreateProjectInput = {}): Promise<Project> {
  const timestamp = nowIso()
  const id = `vc-${randomUUID().replace(/-/g, '').slice(0, 12)}`
  const project: Project = {
    schemaVersion: 1,
    id,
    name: cleanName(input.name ?? '', `本地剪辑 ${timestamp.slice(0, 16).replace('T', ' ')}`),
    width: Math.round(clamp(numberOr(input.width, 1080), 16, 8192)),
    height: Math.round(clamp(numberOr(input.height, 1920), 16, 8192)),
    fps: Math.round(clamp(numberOr(input.fps, 30), 1, 120)),
    profile: PROFILES.has(input.profile ?? 'jianying_pro_10') ? (input.profile ?? 'jianying_pro_10') : 'jianying_pro_10',
    createdAt: timestamp,
    updatedAt: timestamp,
    items: [],
  }
  await writeProject(project)
  return project
}

function appendStart(project: Project, kind: ProjectItem['kind'], requested?: number): { startUs: number; track: string } {
  if (requested !== undefined) return { startUs: micros(requested), track: '' }
  const existing = tracksFor(project, kind)
  const startUs = project.items
    .filter(item => family(item.kind) === family(kind))
    .reduce((maximum, item) => Math.max(maximum, itemEnd(item)), 0)
  return { startUs, track: existing[0] ?? defaultTrackName(kind) }
}

export async function addClip(projectId: string, input: ClipInput, signal?: AbortSignal): Promise<{ project: Project; item: ClipItem }> {
  const project = await loadProject(projectId)
  const probe = await probeMedia(input.path, {
    kind: input.kind,
    durationMs: input.mediaDurationMs,
    width: input.width,
    height: input.height,
  }, signal)
  const trimStartUs = micros(input.trimStartMs ?? 0)
  const speed = clamp(numberOr(input.speed, 1), 0.1, 10)
  const availableUs = probe.kind === 'image' ? 0 : probe.durationUs - trimStartUs
  if (probe.kind !== 'image' && availableUs <= 0) throw new Error('trimStartMs 不能超过素材时长')
  const requestedDuration = input.durationMs === undefined ? undefined : micros(input.durationMs)
  const durationUs = requestedDuration ?? (probe.kind === 'image' ? 3_000_000 : Math.round(availableUs / speed))
  if (durationUs <= 0) throw new Error('片段时长必须大于 0')
  if (probe.kind !== 'image' && durationUs * speed > availableUs) {
    throw new Error(`片段需要 ${(durationUs * speed / 1_000_000).toFixed(3)} 秒素材，但裁剪后只剩 ${(availableUs / 1_000_000).toFixed(3)} 秒`)
  }
  const placement = appendStart(project, probe.kind, input.startMs)
  const track = selectTrack(project, probe.kind, placement.startUs, durationUs, input.track ?? placement.track)
  const scale = clamp(numberOr(input.scale, 1), 0.01, 10)
  const fadeInUs = Math.min(durationUs, micros(input.fadeInMs ?? 0))
  const fadeOutUs = Math.min(durationUs, micros(input.fadeOutMs ?? 0))
  const item: ClipItem = {
    id: randomUUID().replace(/-/g, ''),
    kind: probe.kind,
    startUs: placement.startUs,
    durationUs,
    track,
    path: probe.path,
    name: probe.name,
    mediaDurationUs: probe.kind === 'image' ? 10_800_000_000 : probe.durationUs,
    trimStartUs,
    volume: clamp(numberOr(input.volume, 1), 0, 2),
    speed,
    fadeInUs,
    fadeOutUs,
    width: probe.width,
    height: probe.height,
    scaleX: clamp(numberOr(input.scaleX, scale), 0.01, 10),
    scaleY: clamp(numberOr(input.scaleY, scale), 0.01, 10),
    transformX: clamp(numberOr(input.transformX, 0), -2, 2),
    transformY: clamp(numberOr(input.transformY, 0), -2, 2),
    rotation: clamp(numberOr(input.rotation, 0), -180, 180),
    ...(input.keyframes === undefined || input.keyframes.length === 0 ? {} : { keyframes: cleanKeyframes(input.keyframes, durationUs) }),
    ...(input.transition === undefined ? {} : { transition: cleanTransition(input.transition) }),
    ...(input.mask === undefined ? {} : { mask: input.mask }),
  }
  const updated: Project = {
    ...project,
    updatedAt: nowIso(),
    items: [...project.items, item].sort((left, right) => left.startUs - right.startUs),
  }
  await writeProject(updated)
  return { project: updated, item }
}

function textItem(input: TextInput, startUs: number, track: string): TextItem {
  const text = input.text.trim()
  if (!text) throw new Error('文字内容不能为空')
  const durationUs = positiveMicros(input.durationMs, '文字时长')
  return {
    id: randomUUID().replace(/-/g, ''),
    kind: 'text',
    startUs,
    durationUs,
    track,
    text: text.slice(0, 5000),
    fontSize: clamp(numberOr(input.fontSize, 8), 1, 100),
    color: hexOr(input.color, '#FFFFFF'),
    bold: input.bold === true,
    backgroundColor: hexOr(input.backgroundColor, ''),
    backgroundAlpha: clamp(numberOr(input.backgroundAlpha, 0.65), 0, 1),
    transformX: clamp(numberOr(input.transformX, 0), -2, 2),
    transformY: clamp(numberOr(input.transformY, 0), -2, 2),
    scale: clamp(numberOr(input.scale, 1), 0.01, 10),
    strokeColor: hexOr(input.strokeColor, ''),
    strokeWidth: clamp(numberOr(input.strokeWidth, 0), 0, 1),
    shadowColor: hexOr(input.shadowColor, ''),
    shadowAlpha: clamp(numberOr(input.shadowAlpha, 0), 0, 1),
    ...(input.animationIn === undefined ? {} : { animationIn: cleanAnimation(input.animationIn) }),
    ...(input.animationOut === undefined ? {} : { animationOut: cleanAnimation(input.animationOut) }),
  }
}

/** 动画：保留剪映资源 id 与名称，时长钳制到 0.1–5 秒。 */
function cleanAnimation(input: TextAnimation): TextAnimation {
  return {
    effectId: input.effectId.slice(0, 120),
    resourceId: input.resourceId.slice(0, 120),
    name: (input.name || 'animation').slice(0, 80),
    durationMs: clamp(numberOr(input.durationMs, 500), 100, 5000),
  }
}

/** 添加独立轨道上的特效或贴纸；不需要素材文件，只引用剪映资源 id。 */
async function addOverlay(projectId: string, kind: 'effect' | 'sticker', input: OverlayInput): Promise<{ project: Project; item: OverlayItem }> {
  const project = await loadProject(projectId)
  const effectId = input.effectId.trim()
  const resourceId = input.resourceId.trim()
  if (effectId === '' || resourceId === '') throw new Error('特效/贴纸需要剪映资源 id（effectId 与 resourceId）')
  const durationUs = positiveMicros(input.durationMs, '特效时长')
  const placement = appendStart(project, kind, input.startMs)
  const track = selectTrack(project, kind, placement.startUs, durationUs, input.track ?? placement.track)
  const item: OverlayItem = {
    id: randomUUID().replace(/-/g, ''),
    kind,
    startUs: placement.startUs,
    durationUs,
    track,
    effectId: effectId.slice(0, 120),
    resourceId: resourceId.slice(0, 120),
    name: (input.name || kind).slice(0, 80),
  }
  const updated: Project = {
    ...project,
    updatedAt: nowIso(),
    items: [...project.items, item].sort((left, right) => left.startUs - right.startUs),
  }
  await writeProject(updated)
  return { project: updated, item }
}

/** 添加一个特效元素（独立特效轨道）。 */
export async function addEffect(projectId: string, input: OverlayInput): Promise<{ project: Project; item: OverlayItem }> {
  return await addOverlay(projectId, 'effect', input)
}

/** 添加一个贴纸元素（独立贴纸轨道）。 */
export async function addSticker(projectId: string, input: OverlayInput): Promise<{ project: Project; item: OverlayItem }> {
  return await addOverlay(projectId, 'sticker', input)
}

export async function addText(projectId: string, input: TextInput): Promise<{ project: Project; item: TextItem }> {
  const project = await loadProject(projectId)
  const durationUs = positiveMicros(input.durationMs, '文字时长')
  const placement = appendStart(project, 'text', input.startMs)
  const track = selectTrack(project, 'text', placement.startUs, durationUs, input.track ?? placement.track)
  const item = textItem(input, placement.startUs, track)
  const updated: Project = {
    ...project,
    updatedAt: nowIso(),
    items: [...project.items, item].sort((left, right) => left.startUs - right.startUs),
  }
  await writeProject(updated)
  return { project: updated, item }
}

export interface SubtitleInput {
  readonly path: string
  readonly offsetMs?: number | undefined
  readonly fontSize?: number | undefined
  readonly color?: string | undefined
  readonly bold?: boolean | undefined
  readonly backgroundColor?: string | undefined
  readonly backgroundAlpha?: number | undefined
  readonly track?: string | undefined
}

export async function importSubtitles(projectId: string, input: SubtitleInput): Promise<{ project: Project; count: number }> {
  let project = await loadProject(projectId)
  const cues: SubtitleCue[] = await readSubtitleFile(input.path)
  const offsetUs = micros(input.offsetMs ?? 0)
  const newItems: TextItem[] = []
  for (const cue of cues) {
    const startUs = cue.startUs + offsetUs
    if (startUs < 0) continue
    const track = input.track ?? selectTrack({ ...project, items: [...project.items, ...newItems] }, 'text', startUs, cue.durationUs)
    const item = textItem({
      text: cue.text,
      durationMs: cue.durationUs / 1000,
      fontSize: input.fontSize,
      color: input.color,
      bold: input.bold,
      backgroundColor: input.backgroundColor,
      backgroundAlpha: input.backgroundAlpha,
    }, startUs, track)
    newItems.push(item)
  }
  if (newItems.length === 0) throw new Error('没有可导入的字幕条目')
  project = { ...project, updatedAt: nowIso(), items: [...project.items, ...newItems].sort((left, right) => left.startUs - right.startUs) }
  await writeProject(project)
  return { project, count: newItems.length }
}

function replaceItem(project: Project, item: ProjectItem): Project {
  return { ...project, updatedAt: nowIso(), items: project.items.map(existing => existing.id === item.id ? item : existing) }
}

export async function updateClip(projectId: string, itemId: string, patch: ClipPatch): Promise<{ project: Project; item: ClipItem }> {
  const project = await loadProject(projectId)
  const current = project.items.find(item => item.id === itemId)
  if (current === undefined || !isClipItem(current)) throw new Error('没有这个视频/图片/音频片段')
  const startUs = patch.startMs === undefined ? current.startUs : micros(patch.startMs)
  const speed = patch.speed === undefined ? current.speed : clamp(numberOr(patch.speed, current.speed), 0.1, 10)
  const durationUs = patch.durationMs === undefined ? current.durationUs : positiveMicros(patch.durationMs, '片段时长')
  const trimStartUs = patch.trimStartMs === undefined ? current.trimStartUs : micros(patch.trimStartMs)
  if (current.kind !== 'image' && durationUs * speed > current.mediaDurationUs - trimStartUs) {
    throw new Error('更新后的片段超出素材可用时长')
  }
  if (overlaps(project, current.track, startUs, durationUs, current.id)) throw new Error(`轨道 ${current.track} 在目标时间段已有片段`)
  const scale = clamp(numberOr(patch.scale, current.scaleX), 0.01, 10)
  const item: ClipItem = {
    ...current,
    startUs,
    durationUs,
    trimStartUs,
    speed,
    volume: clamp(numberOr(patch.volume, current.volume), 0, 2),
    fadeInUs: Math.min(durationUs, patch.fadeInMs === undefined ? current.fadeInUs : micros(patch.fadeInMs)),
    fadeOutUs: Math.min(durationUs, patch.fadeOutMs === undefined ? current.fadeOutUs : micros(patch.fadeOutMs)),
    scaleX: clamp(numberOr(patch.scaleX, patch.scale === undefined ? current.scaleX : scale), 0.01, 10),
    scaleY: clamp(numberOr(patch.scaleY, patch.scale === undefined ? current.scaleY : scale), 0.01, 10),
    transformX: clamp(numberOr(patch.transformX, current.transformX), -2, 2),
    transformY: clamp(numberOr(patch.transformY, current.transformY), -2, 2),
    rotation: clamp(numberOr(patch.rotation, current.rotation), -180, 180),
  }
  const updated = replaceItem(project, item)
  await writeProject(updated)
  return { project: updated, item }
}

export async function updateText(projectId: string, itemId: string, patch: TextPatch): Promise<{ project: Project; item: TextItem }> {
  const project = await loadProject(projectId)
  const current = project.items.find(item => item.id === itemId)
  if (current === undefined || !isTextItem(current)) throw new Error('没有这个文字片段')
  const startUs = patch.startMs === undefined ? current.startUs : micros(patch.startMs)
  const durationUs = patch.durationMs === undefined ? current.durationUs : positiveMicros(patch.durationMs, '文字时长')
  if (overlaps(project, current.track, startUs, durationUs, current.id)) throw new Error(`轨道 ${current.track} 在目标时间段已有片段`)
  const item: TextItem = {
    ...current,
    startUs,
    durationUs,
    text: patch.text === undefined ? current.text : (patch.text).trim().slice(0, 5000) || current.text,
    fontSize: clamp(numberOr(patch.fontSize, current.fontSize), 1, 100),
    color: hexOr(patch.color, current.color),
    bold: patch.bold === undefined ? current.bold : patch.bold,
    backgroundColor: hexOr(patch.backgroundColor, current.backgroundColor),
    backgroundAlpha: clamp(numberOr(patch.backgroundAlpha, current.backgroundAlpha), 0, 1),
    transformX: clamp(numberOr(patch.transformX, current.transformX), -2, 2),
    transformY: clamp(numberOr(patch.transformY, current.transformY), -2, 2),
    scale: clamp(numberOr(patch.scale, current.scale), 0.01, 10),
  }
  const updated = replaceItem(project, item)
  await writeProject(updated)
  return { project: updated, item }
}

export async function removeItem(projectId: string, itemId: string): Promise<Project> {
  const project = await loadProject(projectId)
  const next = project.items.filter(item => item.id !== itemId)
  if (next.length === project.items.length) throw new Error('没有这个片段')
  const updated: Project = { ...project, updatedAt: nowIso(), items: next }
  await writeProject(updated)
  return updated
}

export function itemSummary(item: ProjectItem): Record<string, unknown> {
  const base = {
    id: item.id,
    kind: item.kind,
    startMs: item.startUs / 1000,
    durationMs: item.durationUs / 1000,
    endMs: itemEnd(item) / 1000,
    track: item.track,
  }
  if (isClipItem(item)) {
    return { ...base, name: item.name, path: item.path, volume: item.volume, speed: item.speed, trimStartMs: item.trimStartUs / 1000 }
  }
  if (isTextItem(item)) return { ...base, text: item.text, fontSize: item.fontSize, color: item.color, bold: item.bold }
  return { ...base, name: item.name, effectId: item.effectId }
}

export function projectSummary(project: Project): Record<string, unknown> {
  return {
    id: project.id,
    name: project.name,
    width: project.width,
    height: project.height,
    fps: project.fps,
    profile: project.profile,
    durationMs: projectDuration(project) / 1000,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    items: project.items.map(itemSummary),
  }
}

export function defaultClipKindHint(value: unknown): ClipKind | undefined {
  return value === 'video' || value === 'image' || value === 'audio' ? value : undefined
}
