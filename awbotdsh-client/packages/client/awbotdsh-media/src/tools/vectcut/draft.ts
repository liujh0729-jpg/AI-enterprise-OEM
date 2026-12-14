import { randomUUID } from 'node:crypto'
import { copyFile, cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { editorTargets } from './editor.js'
import { installSavedDraft } from './install.js'
import { renderIndexFor, totalDurationUs } from './project.js'
import { rootDir } from './paths.js'
import { isClipItem, isTextItem, object, safeDraftName, type ClipItem, type InstalledDraft, type JsonObject, type Project, type ProjectItem, type SaveDraftResult, type TextItem, type VectCutProfile } from './types.js'

interface ProfileInfo {
  readonly templateDir: string
  readonly contentFile: string
  readonly mirrors: readonly string[]
  readonly timeline: boolean
  readonly platform: JsonObject
}

const PROFILE_INFO: Readonly<Record<VectCutProfile, ProfileInfo>> = {
  jianying_pro_10: {
    templateDir: 'template_jianying_10_2',
    contentFile: 'draft_content.json',
    mirrors: ['draft_content.json.bak', 'template-2.tmp'],
    timeline: true,
    platform: { app_id: 3704, app_source: 'lv', app_version: '10.2.0', os: 'windows' },
  },
  jianying_legacy: {
    templateDir: 'template_jianying',
    contentFile: 'draft_info.json',
    mirrors: ['draft_info.json.bak', 'template-2.tmp'],
    timeline: false,
    platform: { app_id: 3704, app_source: 'lv', app_version: '10.2.0', os: 'windows' },
  },
  capcut_legacy: {
    templateDir: 'template',
    contentFile: 'draft_info.json',
    mirrors: ['draft_info.json.bak', 'template-2.tmp'],
    timeline: false,
    platform: {
      app_id: 359289,
      app_source: 'cc',
      app_version: '6.5.0',
      device_id: 'c4ca4238a0b923820dcc509a6f75849b',
      hard_disk_id: '307563e0192a94465c0e927fbc482942',
      mac_address: 'c3371f2d4fb02791c067ce44d8fb4ed5',
      os: 'mac',
      os_version: '15.5',
    },
  },
}

export interface SaveDraftOptions {
  readonly outputDir?: string | undefined
  readonly name?: string | undefined
  readonly overwrite?: boolean | undefined
  readonly install?: boolean | undefined
  readonly editor?: 'auto' | 'jianying' | 'capcut' | undefined
}

const EMPTY_DRAFT_DIRS: Readonly<Record<VectCutProfile, readonly string[]>> = {
  jianying_pro_10: ['Resources', 'adjust_mask', 'matting', 'qr_upload', 'smart_crop', 'subdraft'],
  jianying_legacy: [],
  capcut_legacy: [],
}

function templateRoot(profile: VectCutProfile): string {
  return fileURLToPath(new URL(`../../../assets/templates/${PROFILE_INFO[profile].templateDir}/`, import.meta.url))
}

export async function loadTemplateContent(profile: VectCutProfile): Promise<JsonObject> {
  const info = PROFILE_INFO[profile]
  return object(JSON.parse(await readFile(join(templateRoot(profile), info.contentFile), 'utf8')))
}

function id(): string {
  return randomUUID().replace(/-/g, '')
}

function upperUuid(): string {
  return randomUUID().toUpperCase()
}

function nowMicros(): number {
  return Date.now() * 1000
}

function safeFileName(name: string): string {
  return (name || 'asset').replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-').trim().slice(0, 120) || 'asset'
}

function outputRoot(raw?: string): string {
  if (raw === undefined || raw.trim() === '') return join(rootDir(), 'drafts')
  const text = raw.trim()
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(text)) throw new Error('输出目录只能是本机绝对路径')
  if (!isAbsolute(text)) throw new Error('输出目录必须是绝对路径')
  return resolve(text)
}

function color(hex: string, fallback: readonly [number, number, number]): readonly [number, number, number] {
  const match = /^#([0-9A-Fa-f]{6})$/.exec(hex)
  if (match === null) return fallback
  const digits = match[1] ?? ''
  return [
    Number.parseInt(digits.slice(0, 2), 16) / 255,
    Number.parseInt(digits.slice(2, 4), 16) / 255,
    Number.parseInt(digits.slice(4, 6), 16) / 255,
  ]
}

function family(kind: ProjectItem['kind']): 'video' | 'audio' | 'text' {
  if (kind === 'audio') return 'audio'
  if (kind === 'text') return 'text'
  return 'video'
}

function clipSettings(item: ClipItem | TextItem): JsonObject {
  const scaleX = isTextItem(item) ? item.scale : item.scaleX
  const scaleY = isTextItem(item) ? item.scale : item.scaleY
  return {
    alpha: 1,
    flip: { horizontal: false, vertical: false },
    rotation: isTextItem(item) ? 0 : item.rotation,
    scale: { x: scaleX, y: scaleY },
    transform: { x: item.transformX, y: item.transformY },
  }
}

function baseSegment(materialId: string, item: ProjectItem, renderIndex: number, volume: number): JsonObject {
  return {
    enable_adjust: true,
    enable_color_correct_adjust: false,
    enable_color_curves: true,
    enable_color_match_adjust: false,
    enable_color_wheels: true,
    enable_lut: true,
    enable_smart_color_adjust: false,
    last_nonzero_volume: volume,
    reverse: false,
    track_attribute: 0,
    track_render_index: 0,
    visible: true,
    id: id(),
    material_id: materialId,
    target_timerange: { start: item.startUs, duration: item.durationUs },
    common_keyframes: [],
    keyframe_refs: [],
    render_index: renderIndex,
  }
}

function videoMaterial(item: ClipItem, path: string, project: Project): JsonObject {
  const materialId = id()
  return {
    audio_fade: null,
    category_id: '',
    category_name: 'local',
    check_flag: 63487,
    crop: {
      upper_left_x: 0, upper_left_y: 0, upper_right_x: 1, upper_right_y: 0,
      lower_left_x: 0, lower_left_y: 1, lower_right_x: 1, lower_right_y: 1,
    },
    crop_ratio: 'free',
    crop_scale: 1,
    duration: item.mediaDurationUs,
    height: item.height || project.height,
    id: materialId,
    local_material_id: '',
    material_id: materialId,
    material_name: item.name,
    media_path: '',
    path,
    remote_url: null,
    type: item.kind === 'image' ? 'photo' : 'video',
    width: item.width || project.width,
  }
}

function audioMaterial(item: ClipItem): JsonObject {
  const materialId = id()
  return {
    app_id: 0,
    category_id: '',
    category_name: 'local',
    check_flag: 1,
    copyright_limit_type: 'none',
    duration: item.mediaDurationUs,
    effect_id: '',
    formula_id: '',
    id: materialId,
    intensifies_path: '',
    is_ai_clone_tone: false,
    is_text_edit_overdub: false,
    is_ugc: false,
    local_material_id: materialId,
    music_id: materialId,
    name: item.name,
    path: '',
    remote_url: null,
    query: '',
    request_id: '',
    resource_id: '',
    search_id: '',
    source_from: '',
    source_platform: 0,
    team_id: '',
    text_id: '',
    tone_category_id: '',
    tone_category_name: '',
    tone_effect_id: '',
    tone_effect_name: '',
    tone_platform: '',
    tone_second_category_id: '',
    tone_second_category_name: '',
    tone_speaker: '',
    tone_type: '',
    type: 'extract_music',
    video_id: '',
    wave_points: [],
  }
}

function textMaterial(item: TextItem): JsonObject {
  const rgb = color(item.color, [1, 1, 1])
  const style = {
    fill: { alpha: 1, content: { render_type: 'solid', solid: { alpha: 1, color: rgb } } },
    range: [0, Array.from(item.text).length],
    size: item.fontSize,
    bold: item.bold,
    italic: false,
    underline: false,
    strokes: [],
  }
  const material: JsonObject = {
    id: id(),
    content: JSON.stringify({ styles: [style], text: item.text }),
    typesetting: 0,
    alignment: 0,
    letter_spacing: 0,
    line_spacing: 0.02,
    line_feed: 1,
    line_max_width: 0.82,
    force_apply_line_max_width: false,
    check_flag: item.backgroundColor ? 23 : 7,
    type: 'text',
    fixed_width: -1,
    fixed_height: -1,
    font_category_id: '',
    font_category_name: '',
    font_id: '',
    font_name: '',
    font_path: '',
    font_resource_id: '',
    font_size: 15,
    font_source_platform: 0,
    font_team_id: '',
    font_title: 'none',
    font_url: '',
    fonts: [],
  }
  if (item.backgroundColor) {
    Object.assign(material, {
      background_style: 0,
      background_color: item.backgroundColor,
      background_alpha: item.backgroundAlpha,
      background_round_radius: 0,
      background_height: 0.14,
      background_width: 0.14,
      background_horizontal_offset: 0,
      background_vertical_offset: 0,
    })
  }
  return material
}

function speedMaterial(speed: number | null): JsonObject {
  return { curve_speed: null, id: id(), mode: 0, speed, type: 'speed' }
}

function fadeMaterial(item: ClipItem): JsonObject | null {
  if (item.fadeInUs <= 0 && item.fadeOutUs <= 0) return null
  return {
    id: id(),
    fade_in_duration: item.fadeInUs,
    fade_out_duration: item.fadeOutUs,
    fade_type: 0,
    type: 'audio_fade',
  }
}

interface TrackGroup {
  readonly name: string
  readonly type: 'video' | 'audio' | 'text'
  renderIndex: number
  readonly segments: JsonObject[]
}

function buildInto(
  content: JsonObject,
  project: Project,
  assetPaths: ReadonlyMap<string, string>,
): { content: JsonObject; durationUs: number } {
  const tracks = new Map<string, TrackGroup>()
  const videos: JsonObject[] = []
  const audios: JsonObject[] = []
  const texts: JsonObject[] = []
  const speeds: JsonObject[] = []
  const fades: JsonObject[] = []

  for (const item of project.items) {
    const renderIndex = renderIndexFor(project, item)
    const type = family(item.kind)
    const group = tracks.get(item.track) ?? { name: item.track, type, renderIndex, segments: [] }
    group.renderIndex = Math.max(group.renderIndex, renderIndex)
    tracks.set(item.track, group)

    if (isClipItem(item)) {
      const path = assetPaths.get(item.id) ?? item.path
      const sourceDuration = Math.round(item.durationUs * item.speed)
      if (item.kind === 'audio') {
        const material = audioMaterial(item)
        material.path = path
        const speed = speedMaterial(item.speed)
        speeds.push(speed)
        const fade = fadeMaterial(item)
        if (fade !== null) fades.push(fade)
        const segment = baseSegment(String(material.id), item, renderIndex, item.volume)
        Object.assign(segment, {
          source_timerange: { start: item.trimStartUs, duration: sourceDuration },
          speed: item.speed,
          volume: item.volume,
          extra_material_refs: [String(speed.id), ...(fade === null ? [] : [String(fade.id)])],
          clip: null,
          hdr_settings: null,
        })
        audios.push(material)
        group.segments.push(segment)
        continue
      }
      const material = videoMaterial(item, path, project)
      const speedValue = item.speed === 1 ? null : item.speed
      const speed = speedMaterial(speedValue)
      speeds.push(speed)
      const segment = baseSegment(String(material.id), item, renderIndex, item.volume)
      Object.assign(segment, {
        source_timerange: item.kind === 'image' ? null : { start: item.trimStartUs, duration: sourceDuration },
        speed: item.kind === 'image' ? null : speedValue,
        volume: item.volume,
        extra_material_refs: [String(speed.id)],
        clip: clipSettings(item),
        uniform_scale: { on: item.scaleX === item.scaleY, value: item.scaleX },
        hdr_settings: { intensity: 1, mode: 1, nits: 1000 },
      })
      videos.push(material)
      group.segments.push(segment)
      continue
    }

    const material = textMaterial(item)
    const speed = speedMaterial(1)
    speeds.push(speed)
    const segment = baseSegment(String(material.id), item, renderIndex, 1)
    Object.assign(segment, {
      source_timerange: null,
      speed: 1,
      volume: 1,
      extra_material_refs: [String(speed.id)],
      clip: clipSettings(item),
      uniform_scale: { on: true, value: item.scale },
    })
    texts.push(material)
    group.segments.push(segment)
  }

  const materials = object(content.materials)
  materials.videos = videos
  materials.audios = audios
  materials.texts = texts
  materials.speeds = speeds
  materials.audio_fades = fades
  materials.stickers = []
  materials.effects = []
  materials.transitions = []
  materials.video_effects = []
  materials.material_animations = []
  materials.canvases = []
  materials.masks = []
  if ('common_mask' in materials) materials.common_mask = []

  const ordered = [...tracks.values()].sort((left, right) => left.renderIndex - right.renderIndex
    || ['video', 'audio', 'text'].indexOf(left.type) - ['video', 'audio', 'text'].indexOf(right.type))
  const durationUs = totalDurationUs(project)
  const canvas = { width: project.width, height: project.height, ratio: project.width === project.height ? '1:1' : project.width > project.height ? '16:9' : '9:16' }
  Object.assign(content, {
    id: upperUuid(),
    name: project.name,
    fps: project.fps,
    duration: durationUs,
    canvas_config: canvas,
    create_time: nowMicros(),
    update_time: nowMicros(),
    last_modified_platform: PROFILE_INFO[project.profile].platform,
    platform: PROFILE_INFO[project.profile].platform,
    materials,
    tracks: ordered.map(group => ({
      attribute: 0,
      flag: 0,
      id: id(),
      is_default_name: false,
      name: group.name,
      segments: group.segments,
      type: group.type,
    })),
  })
  return { content, durationUs }
}

async function copyAssets(
  project: Project,
  draftDir: string,
  signal?: AbortSignal,
): Promise<{ paths: Map<string, string>; count: number }> {
  const paths = new Map<string, string>()
  const cache = new Map<string, string>()
  const clips = project.items.filter(isClipItem)
  let count = 0
  for (const item of clips) {
    signal?.throwIfAborted()
    const key = `${item.kind}:${item.path}`
    let destination = cache.get(key)
    if (destination === undefined) {
      count += 1
      const folder = item.kind === 'image' ? 'image' : item.kind
      const directory = join(draftDir, 'assets', folder)
      await mkdir(directory, { recursive: true })
      destination = join(directory, `${String(count).padStart(3, '0')}-${safeFileName(basename(item.path, extname(item.path)))}${extname(item.path)}`)
      await copyFile(item.path, destination)
      cache.set(key, destination)
    }
    paths.set(item.id, destination)
  }
  return { paths, count }
}

async function writeText(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text, 'utf8')
}

async function writeDraftJson(draftDir: string, profile: VectCutProfile, content: JsonObject): Promise<void> {
  const info = PROFILE_INFO[profile]
  const text = JSON.stringify(content, null, 2)
  for (const relative of [info.contentFile, ...info.mirrors]) await writeText(join(draftDir, relative), text)
  if (!info.timeline) return
  const timelinesDir = join(draftDir, 'Timelines')
  const entries = await readdir(timelinesDir, { withFileTypes: true }).catch(() => [])
  const first = entries.find(entry => entry.isDirectory())
  if (first === undefined) return
  const timelineId = String(content.id)
  let timelineDir = join(timelinesDir, first.name)
  const desired = join(timelinesDir, timelineId)
  if (timelineDir !== desired) {
    await rm(desired, { recursive: true, force: true })
    await rename(timelineDir, desired)
    timelineDir = desired
  }
  for (const relative of [info.contentFile, ...info.mirrors, 'template.tmp']) await writeText(join(timelineDir, relative), text)
  const timestamp = nowMicros()
  const projectId = upperUuid()
  const timelineProject = {
    config: { color_space: -1, render_index_track_mode_on: false, use_float_render: false },
    create_time: timestamp,
    id: projectId,
    main_timeline_id: timelineId,
    timelines: [{ create_time: timestamp, id: timelineId, is_marked_delete: false, name: 'Timeline 1', update_time: timestamp }],
    update_time: timestamp,
    version: 0,
  }
  for (const relative of ['project.json', 'project.json.bak']) {
    await writeText(join(timelinesDir, relative), JSON.stringify(timelineProject, null, 2))
  }
  const layoutPath = join(draftDir, 'timeline_layout.json')
  const layout = await readFile(layoutPath, 'utf8').catch(() => '')
  if (layout) {
    const parsed = object(JSON.parse(layout))
    const dockItems = Array.isArray(parsed.dockItems) ? parsed.dockItems : []
    parsed.dockItems = dockItems.map(item => ({ ...object(item), timelineIds: [timelineId], timelineNames: ['Timeline 1'] }))
    await writeText(layoutPath, JSON.stringify(parsed, null, 2))
  }
}

async function updateDraftMetadata(draftDir: string, outputDir: string, name: string, draftId: string): Promise<void> {
  const path = join(draftDir, 'draft_meta_info.json')
  const raw = await readFile(path, 'utf8').catch(() => '{}')
  const meta = object(JSON.parse(raw))
  Object.assign(meta, {
    draft_fold_path: draftDir,
    draft_id: draftId,
    draft_name: name,
    draft_root_path: outputDir,
    draft_timeline_materials_size: 0,
  })
  await writeText(path, JSON.stringify(meta, null, 2))
  const settingsPath = join(draftDir, 'draft_settings')
  const settings = await readFile(settingsPath, 'utf8').catch(() => '')
  if (settings) {
    const seconds = Math.floor(Date.now() / 1000)
    await writeText(settingsPath, settings
      .replace(/^draft_create_time=.*$/m, `draft_create_time=${seconds}`)
      .replace(/^draft_last_edit_time=.*$/m, `draft_last_edit_time=${seconds}`))
  }
}

/**
 * Write one VectCut draft into the configured root.
 * @param project - project to export.
 * @param options - output directory, name, install target and overwrite flag.
 * @param signal - cancellation; a cancelled save leaves no half-written draft
 *   directory behind, so a later resume regenerates instead of colliding with it.
 */
export async function saveProjectDraft(project: Project, options: SaveDraftOptions = {}, signal?: AbortSignal): Promise<SaveDraftResult> {
  signal?.throwIfAborted()
  const outputDir = outputRoot(options.outputDir)
  await mkdir(outputDir, { recursive: true })
  const name = safeDraftName(options.name, project.name)
  const draftDir = join(outputDir, name)
  const existing = await stat(draftDir).catch(() => undefined)
  if (existing !== undefined) {
    if (options.overwrite !== true) throw new Error(`草稿 ${name} 已存在；需要覆盖时显式设置 overwrite`)
    signal?.throwIfAborted()
    await rm(draftDir, { recursive: true, force: true })
  }
  try {
    await cp(templateRoot(project.profile), draftDir, { recursive: true })
    for (const relative of EMPTY_DRAFT_DIRS[project.profile]) await mkdir(join(draftDir, relative), { recursive: true })
    signal?.throwIfAborted()
    const assets = await copyAssets(project, draftDir, signal)
    const template = await loadTemplateContent(project.profile)
    const built = buildInto(template, project, assets.paths)
    // 写入草稿 JSON 与安装都会在磁盘上留下产物：取消后不再执行。
    signal?.throwIfAborted()
    await writeDraftJson(draftDir, project.profile, built.content)
    await updateDraftMetadata(draftDir, outputDir, name, String(built.content.id))
    const editors = editorTargets()
    let installed: InstalledDraft | null = null
    let installError: string | null = null
    if (options.install === true) {
      signal?.throwIfAborted()
      try {
        installed = await installSavedDraft(draftDir, { editor: options.editor ?? 'auto', overwrite: options.overwrite, profile: project.profile })
      } catch (error) {
        installError = error instanceof Error ? error.message : String(error)
      }
    }
    return {
      projectId: project.id,
      name,
      profile: project.profile,
      draftDir,
      durationUs: built.durationUs,
      itemCount: project.items.length,
      assetCount: assets.count,
      editors,
      installed,
      installError,
    }
  } catch (error) {
    // 取消时清掉半成品目录：它还没被记录为已提交步骤，不能挡住断点恢复重新生成。
    if (signal?.aborted === true) await rm(draftDir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}
