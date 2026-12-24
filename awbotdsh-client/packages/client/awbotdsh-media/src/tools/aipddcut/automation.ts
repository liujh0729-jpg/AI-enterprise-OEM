import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'
import type { LlmRunner } from '../../llm.js'
import { parseJsonReply } from '../../llm.js'
import { pluginRoot } from '../../settings.js'
import { h264Args, currentEncoder, markEncoderBroken, SOFTWARE_ENCODER } from '../../pipeline/encoder.js'
import { ffmpegCommand, hasFfmpeg, runProcess } from './process.js'
import type {
  AutomationInput,
  AutomationPlan,
  AutomationRecord,
  AutomationSegment,
  AutomationStyle,
} from './automation-types.js'
import { addClip, addText, createProject, loadProject } from './project.js'
import { saveProjectDraft } from './draft.js'
import { AUTOMATION_CANCELLED_ERROR } from './job-state.js'
import type { SaveDraftResult, AIPDDCutProfile } from './types.js'
import { probeMedia } from './media.js'
import { installSavedDraft } from './install.js'
import { detectEditors, launchEditor, type DetectedEditor, type EditorId } from './editor.js'
import { AUTOMATION_TEMPLATES, automationTemplateIds, listAutomationTemplates, templateById } from './templates.js'
import { assetDescriptionLines, describableAssets, extractVideoFrame, searchAssets } from './asset-vision.js'
import {
  checkRawPlan,
  clamp,
  MAX_REPAIR_ROUNDS,
  MIN_SEGMENT_MS,
  normalizeSegmentFields,
  rawSegmentsOf,
  text,
  type RawPlan,
} from './plan-check.js'

/** 模板目录的唯一实现在 aipddcut-templates；这里保留原导出，调用方无需改动。 */
export { AUTOMATION_TEMPLATES, automationTemplateIds, listAutomationTemplates, templateById }

export interface AutomationAsset {
  readonly path: string
  readonly name: string
  readonly kind: 'video' | 'image' | 'audio'
  readonly durationMs: number
}

export interface BuildAutomationResult {
  readonly projectId: string
  readonly draft: SaveDraftResult
  readonly warnings: string[]
}

export interface PreviewAutomationResult {
  readonly path: string
  readonly skipped: string | null
  readonly warnings: string[]
  /** 预览文件实测宽度（px）；跳过渲染或探测失败时为 0。 */
  readonly width: number
  /** 预览文件实测高度（px）；跳过渲染或探测失败时为 0。 */
  readonly height: number
  /** 预览文件实测时长（秒）；跳过渲染或探测失败时为 0。 */
  readonly durationSec: number
}

const ASPECT_SIZES: Readonly<Record<string, readonly [number, number]>> = {
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
  '1:1': [1080, 1080],
  '4:3': [1440, 1080],
  '3:4': [1080, 1440],
  '4:5': [1080, 1350],
  '21:9': [2560, 1080],
}

const STYLES: readonly AutomationStyle[] = ['voiceover', 'montage', 'storyboard']
const PROFILES: readonly AIPDDCutProfile[] = ['jianying_pro_10', 'jianying_legacy', 'capcut_legacy']
const MAX_MEDIA = 100

/** Canvas size for the supported aspect shortcuts; unknown values fall back to 9:16. */
export function aspectSize(aspect: string): readonly [number, number] {
  return ASPECT_SIZES[aspect] ?? [1080, 1920]
}

/** Normalize the panel body into the bounded input this service accepts. */
export function normalizeAutomationInput(raw: Record<string, unknown>, settings: { aspectRatio?: string } = {}): AutomationInput {
  const brief = text(raw.brief).slice(0, 8000)
  if (brief === '') throw new Error('请填写主题或口播稿')
  const templateId = text(raw.templateId)
  const template = templateById(templateId)
  if (templateId !== '' && template === undefined) {
    throw new Error(`未知模板「${templateId}」；可用模板：${automationTemplateIds().join('、')}`)
  }
  const aspectRaw = text(raw.aspect)
  const aspect = aspectRaw in ASPECT_SIZES
    ? aspectRaw
    : template !== undefined && template.aspect in ASPECT_SIZES
      ? template.aspect
      : settings.aspectRatio && settings.aspectRatio in ASPECT_SIZES ? settings.aspectRatio : '9:16'
  const durationRaw = text(raw.targetDurationSec)
  let targetDurationSec: number
  if (durationRaw === '') {
    targetDurationSec = template?.targetDurationSec ?? 30
  } else {
    const duration = Number(durationRaw)
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error(`目标时长「${durationRaw}」无效；请填写 5–1800 之间的秒数`)
    }
    targetDurationSec = clamp(Math.round(duration), 5, 1800)
  }
  const styleRaw = text(raw.style)
  if (styleRaw !== '' && !STYLES.includes(styleRaw as AutomationStyle)) {
    throw new Error(`未知风格「${styleRaw}」；可选：voiceover（口播）、montage（混剪）、storyboard（图文分镜）`)
  }
  const style = STYLES.includes(styleRaw as AutomationStyle)
    ? styleRaw as AutomationStyle
    : template?.style ?? 'voiceover'
  const mediaRaw = Array.isArray(raw.mediaPaths)
    ? raw.mediaPaths.map(text)
    : text(raw.mediaPaths).split(/\r?\n/).map(item => item.trim())
  const mediaPaths: string[] = []
  for (const item of mediaRaw) {
    if (item === '') continue
    if (!isAbsolute(item)) throw new Error(`素材路径必须是本机绝对路径：${item}`)
    if (!mediaPaths.includes(item)) mediaPaths.push(item)
    if (mediaPaths.length >= MAX_MEDIA) break
  }
  const editor = raw.editor === 'jianying' || raw.editor === 'capcut' ? raw.editor : 'auto'
  return {
    title: text(raw.title).slice(0, 80),
    brief,
    aspect,
    targetDurationSec,
    style,
    mediaPaths,
    profile: PROFILES.includes(raw.profile as AIPDDCutProfile) ? raw.profile as AIPDDCutProfile : 'jianying_pro_10',
    editor,
    overwrite: raw.overwrite === true,
    generatePreview: raw.generatePreview !== false,
    openEditor: raw.openEditor === true,
    templateId: template?.id ?? '',
    install: raw.install !== false,
    model: text(raw.model),
  }
}

/** Probe every local path once; unreadable files become warnings instead of failures. */
export async function probeAutomationAssets(
  paths: string[],
  signal?: AbortSignal,
): Promise<{ assets: AutomationAsset[]; warnings: string[] }> {
  const assets: AutomationAsset[] = []
  const warnings: string[] = []
  for (const path of paths) {
    signal?.throwIfAborted()
    try {
      const probe = await probeMedia(path, {}, signal)
      assets.push({
        path: probe.path,
        name: probe.name,
        kind: probe.kind,
        durationMs: probe.kind === 'image' ? 0 : Math.round(probe.durationUs / 1000),
      })
    } catch (error) {
      warnings.push(`${path} 无法读取：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { assets, warnings }
}

/** Prompt pair sent to the AWBotDSH text model. Exported for tests. */
export function buildPlanPrompt(
  input: AutomationInput,
  assets: AutomationAsset[],
  assetDescriptions: ReadonlyArray<{ index: number; text: string }> = [],
): { system: string; user: string } {
  const styleText = input.style === 'voiceover'
    ? '口播讲解：每段都有口播文案，画面配合解说'
    : input.style === 'montage'
      ? '素材混剪：以本机素材为主，文案短、节奏快'
      : '图文分镜：以文字卡和图片为主，叙事清楚'
  const assetLines = assets.length === 0
    ? '（用户没有提供本机素材；请生成纯文字分镜，画面内容留空）'
    : assets.map((asset, index) => `${index + 1}. ${asset.kind} ${asset.name}${asset.durationMs > 0 ? `（${(asset.durationMs / 1000).toFixed(1)} 秒）` : ''}`).join('\n')
  const template = templateById(input.templateId)
  const templateLines = template === undefined
    ? []
    : [
      '',
      `模板：${template.name}（${template.tagline}）。`,
      `建议镜头数：约 ${template.shotCount} 段；建议素材：${template.mediaHint}。`,
      '结构要求：',
      ...template.structure.map(line => `- ${line}`),
      '画面与字幕：',
      ...template.tips.map(line => `- ${line}`),
      ...(template.examplePlan === undefined
        ? []
        : ['示例分镜（只参考结构与粒度，不要照抄内容）：', template.examplePlan]),
    ]
  const system = [
    '你是剪映短视频编导。把用户主题拆成可直接排进时间线的分镜。',
    '只输出一个 JSON 对象，不要 Markdown、不要解释。',
    'JSON 结构：{"title":"成片标题","segments":[{"narration":"口播或旁白（可为空）","caption":"屏幕字幕，最多 20 字（可为空）","durationSec":3.5,"visualHint":"画面建议","emphasis":[2,5],"transition":{"type":"dissolve","durationSec":0.5},"speed":1,"keyframes":[{"atMs":0,"scale":1},{"atMs":2000,"scale":1.2}]}]}',
    '要求：4-20 段；durationSec 总和接近目标时长；每段 1-12 秒；每段 narration 与 caption 至少一个非空；字幕不重复；中文文案自然、可直接朗读。',
    '可选字段（能提升成片质感，但不要滥用）：emphasis 是字幕里需要强调的字的起始下标数组；transition.type 只能是 dissolve/fade/wipe/slide，durationSec 0.3-2；speed 0.5-2；keyframes 至少两个且 atMs 递增、落在段内，scale 1-2 用于推拉镜头。',
    `风格：${styleText}。画幅：${input.aspect}。`,
    ...templateLines,
  ].join('\n')
  const described = assetDescriptionLines(assetDescriptions)
  const user = [
    `主题或口播稿：\n${input.brief}`,
    `目标时长：${input.targetDurationSec} 秒`,
    `可用本机素材：\n${assetLines}`,
    ...(described === '' ? [] : [described]),
    '请输出分镜 JSON。',
  ].join('\n\n')
  return { system, user }
}

interface RawSegment {
  narration?: unknown
  caption?: unknown
  durationSec?: unknown
  durationMs?: unknown
  visualHint?: unknown
}

/** 兼容旧调用方的再导出：RawPlan 的定义与校验同处 plan-check。 */
export type { RawPlan }

/** Bounded plan shared by planning, draft building and preview rendering. */
export function normalizePlan(
  raw: unknown,
  input: AutomationInput,
  assets: AutomationAsset[],
  model?: { provider: string; model: string },
  assetDescriptions: ReadonlyArray<{ index: number; text: string }> = [],
): AutomationPlan {
  const record = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as RawPlan : {}
  const segments = rawSegmentsOf(record)
  if (segments.length === 0) throw new Error('模型没有返回分镜，请重试或换用能力更强的文本模型')
  const warnings: string[] = []
  const visualAssets = assets.filter(asset => asset.kind === 'video' || asset.kind === 'image')
  const audioAssets = assets.filter(asset => asset.kind === 'audio')
  const title = text(record.title).replace(/\s+/g, ' ').slice(0, 80) || input.brief.split(/\r?\n/)[0]?.trim().slice(0, 24) || 'AI 剪辑'
  const planned: AutomationSegment[] = segments.map((segment, index) => {
    const fields = normalizeSegmentFields(segment)
    return {
      index: index + 1,
      kind: visualAssets.length > 0 ? 'visual' : 'text',
      narration: fields.narration,
      caption: fields.caption,
      durationMs: fields.durationMs,
      assetPath: '',
      assetKind: '',
      ...(fields.sourceStartMs > 0 ? { sourceStartMs: fields.sourceStartMs } : {}),
      ...(fields.speed === 1 ? {} : { speed: fields.speed }),
      ...(fields.volume === 1 ? {} : { volume: fields.volume }),
      ...(fields.transition === undefined ? {} : { transition: fields.transition }),
      ...(fields.keyframes === undefined ? {} : { keyframes: fields.keyframes }),
      ...(fields.emphasis === undefined ? {} : { emphasis: fields.emphasis }),
    }
  })
  const totalBefore = planned.reduce((sum, segment) => sum + segment.durationMs, 0)
  let total = totalBefore
  if (input.targetDurationSec > 0 && totalBefore > input.targetDurationSec * 1000 * 1.25) {
    const factor = (input.targetDurationSec * 1000) / totalBefore
    for (const segment of planned) segment.durationMs = clamp(Math.round(segment.durationMs * factor), MIN_SEGMENT_MS, 60_000)
    total = planned.reduce((sum, segment) => sum + segment.durationMs, 0)
    warnings.push(`分镜总时长已按目标 ${input.targetDurationSec} 秒压缩`)
  }
  if (visualAssets.length === 0) {
    warnings.push('没有可用的本机图片/视频素材，将生成纯文字草稿')
  } else {
    // 有看图描述时按语义给每段挑素材（用过的尽量不重复），否则保持顺序循环分配。
    const described = assetDescriptions.length > 0
      ? visualAssets.map((asset, position) => ({
        asset,
        description: assetDescriptions.find(entry => entry.index === position + 1)?.text ?? '',
      }))
      : []
    const used = new Set<string>()
    planned.forEach((segment, index) => {
      let asset = visualAssets[index % visualAssets.length] as AutomationAsset
      if (described.length > 0) {
        const query = `${segment.caption} ${segment.narration}`
        const candidates = described.map(item => ({ path: item.asset.path, name: item.asset.name, description: item.description }))
        const ranked = searchAssets(candidates, query)
        const fresh = ranked.find(hit => !used.has(hit.path))
        const pick = fresh ?? ranked[0]
        const matched = pick === undefined ? undefined : visualAssets.find(item => item.path === pick.path)
        if (matched !== undefined) asset = matched
      }
      used.add(asset.path)
      const kind = asset.kind === 'video' ? 'video' : 'image'
      segment.assetPath = asset.path
      segment.assetKind = kind
      if (asset.kind === 'video' && asset.durationMs > 0 && segment.durationMs > asset.durationMs) {
        segment.durationMs = clamp(asset.durationMs, MIN_SEGMENT_MS, 60_000)
        warnings.push(`第 ${segment.index} 段受素材时长限制缩短为 ${(segment.durationMs / 1000).toFixed(1)} 秒`)
      }
    })
    total = planned.reduce((sum, segment) => sum + segment.durationMs, 0)
  }
  for (const segment of planned) {
    if (segment.kind === 'visual' && segment.caption === '' && segment.narration !== '') {
      segment.caption = segment.narration.slice(0, 20)
    }
  }
  const [width, height] = aspectSize(input.aspect)
  const template = templateById(input.templateId)
  return {
    schemaVersion: 1,
    title,
    aspect: input.aspect,
    width,
    height,
    fps: 30,
    profile: input.profile,
    style: input.style,
    totalDurationMs: total,
    segments: planned,
    audioPath: audioAssets[0]?.path ?? '',
    warnings,
    ...(model === undefined ? {} : { model }),
    ...(template === undefined ? {} : { template: { id: template.id, name: template.name } }),
  }
}

/** 每段将拿到的素材时长（按循环分配推算），供越界检查使用。 */
function assetDurationsFor(raw: RawPlan, assets: readonly AutomationAsset[]): number[] {
  const visuals = assets.filter(asset => asset.kind === 'video' || asset.kind === 'image')
  if (visuals.length === 0) return []
  return rawSegmentsOf(raw).map((_item, index) => visuals[index % visuals.length]?.durationMs ?? 0)
}

/** 修复提示词：沿用原契约与结构约束，附上问题清单和上一版 JSON。 */
export function buildRepairPrompt(
  prompt: { system: string; user: string },
  issues: readonly string[],
  previous: string,
): { system: string; user: string } {
  const excerpt = previous.length > 6000 ? `${previous.slice(0, 6000)}…` : previous
  return {
    system: prompt.system,
    user: [
      prompt.user,
      '上一次的分镜有以下问题：',
      ...issues.map(issue => `- ${issue}`),
      '上一次的输出：',
      excerpt,
      '请按要求修正后重新输出完整的分镜 JSON（只输出 JSON）。',
    ].join('\n\n'),
  }
}

/** 生成并解析一次分镜；只有 JSON 不合法时带错误重问一次，模型调用本身失败直接抛出。 */
async function completePlanJson(
  llm: LlmRunner,
  prompt: { system: string; user: string },
  signal?: AbortSignal,
  purpose: 'plan' | 'repair' = 'plan',
  selection?: { provider: string; model: string },
): Promise<{ parsed: RawPlan; rawText: string }> {
  const parse = (rawText: string): { parsed: RawPlan; rawText: string } => {
    const parsed = parseJsonReply(rawText)
    return { parsed: parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}, rawText }
  }
  const picked = selection === undefined || selection.provider === '' ? {} : { selection }
  const first = await llm.complete({
    system: prompt.system,
    user: prompt.user,
    maxTokens: 8000,
    purpose,
    ...picked,
    ...(signal === undefined ? {} : { signal }),
  })
  try {
    return parse(first)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const retry = await llm.complete({
      system: prompt.system,
      user: buildRepairPrompt(prompt, [`输出不是合法 JSON：${reason}`], '').user,
      maxTokens: 8000,
      purpose,
      ...picked,
      ...(signal === undefined ? {} : { signal }),
    })
    return parse(retry)
  }
}

/** 规划选项：素材内容理解与“只做规划”的调用方按需开启。 */
export interface PlanAutomationOptions {
  /** 有视觉模型时，先看图理解素材，再把描述拼进提示词。 */
  readonly describeAssets?: ((asset: AutomationAsset, signal?: AbortSignal) => Promise<string>) | undefined
}

/**
 * Ask the configured AWBotDSH text model for a plan and normalize it.
 *
 * 生成后先按提示词契约做机器校验；有问题时最多再问一轮修复（MAX_REPAIR_ROUNDS）。
 * 修复轮本身失败不阻断：只要初版能归一化就采用初版，并把原因写进 warnings。
 */
export async function planAutomation(
  llm: LlmRunner,
  input: AutomationInput,
  signal?: AbortSignal,
  options: PlanAutomationOptions = {},
): Promise<AutomationPlan> {
  const { assets, warnings } = await probeAutomationAssets(input.mediaPaths, signal)
  const descriptions = options.describeAssets === undefined
    ? []
    : await describeAssets(assets, options.describeAssets, signal, warnings)
  const selection = input.model.trim() === ''
    ? llm.selection()
    : { provider: input.model.includes('|') ? input.model.slice(0, input.model.indexOf('|')) : '', model: input.model.includes('|') ? input.model.slice(input.model.indexOf('|') + 1) : input.model }
  const prompt = buildPlanPrompt(input, assets, descriptions)
  let { parsed, rawText } = await completePlanJson(llm, prompt, signal, 'plan', selection)
  const extraWarnings: string[] = []
  for (let round = 0; round < MAX_REPAIR_ROUNDS; round += 1) {
    const issues = checkRawPlan(parsed, input, assetDurationsFor(parsed, assets))
    if (issues.length === 0) break
    try {
      const repaired = await completePlanJson(llm, buildRepairPrompt(prompt, issues, rawText), signal, 'repair', selection)
      if (checkRawPlan(repaired.parsed, input, assetDurationsFor(repaired.parsed, assets)).length > issues.length) {
        extraWarnings.push(`自动修复未生效，沿用首次分镜（问题 ${issues.length} 项）`)
        break
      }
      ;({ parsed, rawText } = repaired)
      extraWarnings.push(`已自动修复分镜 ${round + 1} 轮`)
    } catch (error) {
      signal?.throwIfAborted()
      extraWarnings.push(`分镜自动修复失败，沿用首次结果：${error instanceof Error ? error.message : String(error)}`)
      break
    }
  }
  const plan = normalizePlan(parsed, input, assets, selection, descriptions)
  return { ...plan, warnings: [...warnings, ...extraWarnings, ...plan.warnings] }
}

/** 看图理解并发上限：并行加速但避免一次打满模型网关。 */
const DESCRIBE_CONCURRENCY = 3

/** 逐个素材看图理解；单个失败只记警告，不影响整体规划。 */
async function describeAssets(
  assets: readonly AutomationAsset[],
  describe: (asset: AutomationAsset, signal?: AbortSignal) => Promise<string>,
  signal: AbortSignal | undefined,
  warnings: string[],
): Promise<Array<{ index: number; text: string }>> {
  const targets = describableAssets(assets)
  const described: Array<{ index: number; text: string }> = []
  let cursor = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const position = cursor
      cursor += 1
      const asset = targets[position]
      if (asset === undefined) return
      signal?.throwIfAborted()
      try {
        const description = (await describe(asset, signal)).trim()
        if (description !== '') described.push({ index: assets.indexOf(asset) + 1, text: description.slice(0, 300) })
      } catch (error) {
        signal?.throwIfAborted()
        warnings.push(`${asset.name} 内容理解失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(DESCRIBE_CONCURRENCY, targets.length) }, worker))
  return described.sort((left, right) => left.index - right.index)
}

/**
 * 只重写方案里的一段，其余段（含素材分配）逐字段保留。
 * @param llm - 文本模型。
 * @param input - 原自动化入参（主题、模板约束沿用）。
 * @param plan - 当前已归一化的方案。
 * @param segmentIndex - 目标段序号（从 1 开始，与 plan.segments[].index 一致）。
 * @param instruction - 用户对这一段的具体要求。
 * @param signal - 取消信号。
 */
export async function replanSegment(
  llm: LlmRunner,
  input: AutomationInput,
  plan: AutomationPlan,
  segmentIndex: number,
  instruction: string,
  signal?: AbortSignal,
): Promise<AutomationPlan> {
  if (!Number.isInteger(segmentIndex) || segmentIndex < 1 || segmentIndex > plan.segments.length) {
    throw new Error(`段号 ${segmentIndex} 超出范围：当前方案共 ${plan.segments.length} 段`)
  }
  const request = instruction.trim()
  if (request === '') throw new Error('请填写对这一段的具体要求')
  const prompt = buildPlanPrompt(input, [])
  const target = plan.segments[segmentIndex - 1]
  if (target === undefined) throw new Error(`段号 ${segmentIndex} 超出范围：当前方案共 ${plan.segments.length} 段`)
  const context = plan.segments.map(segment => ({
    index: segment.index,
    narration: segment.narration,
    caption: segment.caption,
    durationSec: Math.round(segment.durationMs / 100) / 10,
  }))
  const user = [
    prompt.user,
    `当前分镜：\n${JSON.stringify(context, null, 2)}`,
    `只改写第 ${segmentIndex} 段（当前：${JSON.stringify(target.caption || target.narration)}）。要求：${request.slice(0, 1000)}`,
    '只输出一个 JSON 对象：{"narration":"...","caption":"...","durationSec":3.5,"visualHint":"..."}；不要输出其它段。',
  ].join('\n\n')
  const rawText = await llm.complete({
    system: prompt.system,
    user,
    maxTokens: 2000,
    purpose: 'repair',
    ...(signal === undefined ? {} : { signal }),
  })
  const parsed = parseJsonReply(rawText)
  const record = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as RawSegment : {}
  const fields = normalizeSegmentFields(record)
  if (fields.narration === '' && fields.caption === '') throw new Error('模型没有返回这一段的有效文案，请重试')
  const segments = plan.segments.map(segment => segment.index === segmentIndex
    ? {
      ...segment,
      narration: fields.narration,
      caption: fields.caption === '' ? fields.narration.slice(0, 20) : fields.caption,
      durationMs: fields.durationMs,
    }
    : segment)
  const totalDurationMs = segments.reduce((sum, segment) => sum + segment.durationMs, 0)
  // 只移除与目标段相关的旧提示，其余段的警告原样保留。
  const label = `第 ${segmentIndex} 段`
  const warnings = plan.warnings.filter(warning => !warning.startsWith(label))
  return {
    ...plan,
    segments,
    totalDurationMs,
    warnings: [...warnings, `${label}已按要求重写`],
  }
}

/**
 * Build a local AIPDDCut project, save its draft and install it into the editor directory.
 * @param plan - normalized plan to assemble.
 * @param input - the automation input (install/editor/overwrite flags).
 * @param signal - cancellation; checked at every phase boundary and handed to the
 *   draft writer, so a cancelled run stops before submitting further artifacts.
 */
export async function buildAutomationDraft(
  plan: AutomationPlan,
  input: AutomationInput,
  signal?: AbortSignal,
): Promise<BuildAutomationResult> {
  signal?.throwIfAborted()
  const warnings: string[] = []
  const template = templateById(plan.template?.id ?? input.templateId)
  const project = await createProject({
    name: plan.title,
    width: plan.width,
    height: plan.height,
    fps: plan.fps,
    profile: plan.profile,
  })
  const accent = template?.accent ?? '#000000'
  const caption = template?.captionStyle ?? 'white'
  let cursorMs = 0
  for (const segment of plan.segments) {
    signal?.throwIfAborted()
    if (segment.kind === 'visual' && segment.assetPath !== '') {
      try {
        await addClip(project.id, {
          path: segment.assetPath,
          startMs: cursorMs,
          durationMs: segment.durationMs,
          kind: segment.assetKind === 'video' ? 'video' : 'image',
          ...(segment.sourceStartMs === undefined ? {} : { trimStartMs: segment.sourceStartMs }),
          ...(segment.speed === undefined ? {} : { speed: segment.speed }),
          ...(segment.volume === undefined ? {} : { volume: segment.volume }),
          ...(segment.keyframes === undefined ? {} : { keyframes: segment.keyframes }),
          ...(segment.transition === undefined ? {} : { transition: segment.transition }),
        })
      } catch (error) {
        warnings.push(`第 ${segment.index} 段素材添加失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const label = segment.kind === 'visual' ? segment.caption : segment.narration || segment.caption
    if (label !== '') {
      const boxed = caption === 'boxed'
      // 有重点词下标时按词拆成多段轮流高亮（卡拉 OK 式）；否则保持单段字幕。
      const emphasis = (segment.emphasis ?? []).filter(at => at >= 0 && at < label.length)
      if (segment.kind === 'visual' && emphasis.length > 0) {
        const boundaries = [...new Set([0, ...emphasis, label.length])].sort((left, right) => left - right)
        const span = segment.durationMs / Math.max(1, boundaries.length - 1)
        for (let part = 0; part < boundaries.length - 1; part += 1) {
          const slice = label.slice(boundaries[part], boundaries[part + 1]).trim()
          if (slice === '') continue
          const highlighted = emphasis.includes(boundaries[part] ?? -1)
          await addText(project.id, {
            text: slice,
            startMs: Math.round(cursorMs + part * span),
            durationMs: Math.round(span),
            fontSize: boxed ? 6 : 5.5,
            bold: highlighted || boxed,
            color: highlighted ? '#FFE14D' : '#FFFFFF',
            backgroundColor: boxed ? accent : '#000000',
            backgroundAlpha: boxed ? 0.85 : 0.55,
            transformY: 0.42,
          })
        }
      } else {
        await addText(project.id, {
          text: label,
          startMs: cursorMs,
          durationMs: segment.durationMs,
          fontSize: segment.kind === 'visual' ? (boxed ? 6 : 5.5) : 9,
          bold: segment.kind === 'text' || boxed,
          color: segment.kind === 'visual' ? (caption === 'yellow' && !boxed ? '#FFE14D' : '#FFFFFF') : '#FFFFFF',
          backgroundColor: segment.kind === 'visual' ? (boxed ? accent : '#000000') : accent,
          backgroundAlpha: segment.kind === 'visual' ? (boxed ? 0.85 : 0.55) : 0.8,
          transformY: segment.kind === 'visual' ? 0.42 : 0,
          strokeColor: segment.kind === 'visual' ? '#000000' : '',
          strokeWidth: segment.kind === 'visual' ? 0.06 : 0,
        })
      }
    }
    cursorMs += segment.durationMs
  }
  signal?.throwIfAborted()
  const hasVisual = plan.segments.some(segment => segment.kind === 'visual')
  if (hasVisual && plan.title !== '') {
    const titleStyle = template?.titleStyle ?? 'minimal'
    await addText(project.id, {
      text: plan.title,
      startMs: 0,
      durationMs: Math.min(2600, Math.max(1200, plan.totalDurationMs)),
      fontSize: titleStyle === 'big' ? 14 : titleStyle === 'band' ? 12 : 8,
      bold: titleStyle !== 'minimal',
      color: '#FFFFFF',
      backgroundColor: titleStyle === 'minimal' ? '#000000' : accent,
      backgroundAlpha: titleStyle === 'minimal' ? 0.35 : 0.9,
      transformY: titleStyle === 'big' ? 0 : -0.55,
    })
  }
  if (plan.audioPath !== '') {
    signal?.throwIfAborted()
    try {
      const probe = await probeMedia(plan.audioPath, { kind: 'audio' })
      await addClip(project.id, {
        path: probe.path,
        startMs: 0,
        durationMs: Math.min(Math.round(probe.durationUs / 1000), plan.totalDurationMs),
        kind: 'audio',
        volume: 0.5,
      })
    } catch (error) {
      warnings.push(`音频添加失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  signal?.throwIfAborted()
  const projectFinal = await loadProject(project.id)
  const draft = await saveProjectDraft(projectFinal, {
    name: plan.title,
    install: input.install,
    editor: input.editor,
    overwrite: input.overwrite,
  }, signal)
  return { projectId: project.id, draft, warnings }
}

/** Reason the timeline cannot be previewed locally; `null` means it can. */
export function previewSkipReason(plan: AutomationPlan): string | null {
  const visuals = plan.segments.some(segment => segment.kind === 'visual' && segment.assetPath !== '')
  return visuals ? null : '没有可预览的图片/视频素材'
}

/** 实测预览文件宽高/时长；探测失败时退回规划的尺寸与时长，不影响预览结果。 */
async function previewMediaFacts(
  path: string,
  plan: AutomationPlan,
): Promise<{ width: number; height: number; durationSec: number }> {
  const fallback = {
    width: plan.width,
    height: plan.height,
    durationSec: Math.round(plan.totalDurationMs / 10) / 100,
  }
  try {
    const probe = await probeMedia(path, { kind: 'video' })
    return {
      width: probe.width > 0 ? probe.width : fallback.width,
      height: probe.height > 0 ? probe.height : fallback.height,
      durationSec: probe.durationUs > 0 ? Math.round(probe.durationUs / 10000) / 100 : fallback.durationSec,
    }
  } catch {
    return fallback
  }
}

/** Render a rough local preview of the visual timeline with ffmpeg. */
export async function renderAutomationPreview(
  plan: AutomationPlan,
  outputDir: string,
  signal: AbortSignal,
): Promise<PreviewAutomationResult> {
  const visuals = plan.segments
    .filter(segment => segment.kind === 'visual' && segment.assetPath !== '')
    .slice(0, 40)
  const unsupported = previewSkipReason(plan)
  if (unsupported !== null) return { path: '', skipped: unsupported, warnings: [], width: 0, height: 0, durationSec: 0 }
  // 本机没有 ffmpeg 时预览是可选的降级项：给出原因而不是让整个任务失败。
  if (!await hasFfmpeg(signal)) {
    return { path: '', skipped: '本机没有可用的 ffmpeg，已跳过预览渲染', warnings: [], width: 0, height: 0, durationSec: 0 }
  }
  const warnings: string[] = []
  const inputs: string[] = []
  const filters: string[] = []
  visuals.forEach((segment, index) => {
    const seconds = (segment.durationMs / 1000).toFixed(3)
    if (segment.assetKind === 'image') inputs.push('-loop', '1', '-t', seconds, '-i', segment.assetPath)
    else inputs.push('-t', seconds, '-i', segment.assetPath)
    filters.push(`[${index}:v]scale=${plan.width}:${plan.height}:force_original_aspect_ratio=decrease,pad=${plan.width}:${plan.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${plan.fps},format=yuv420p[v${index}]`)
  })
  filters.push(`${visuals.map((_, index) => `[v${index}]`).join('')}concat=n=${visuals.length}:v=1:a=0[v]`)
  const audioIndex = visuals.length
  const withAudio = plan.audioPath !== ''
  if (withAudio) inputs.push('-i', plan.audioPath)
  const totalSeconds = (plan.totalDurationMs / 1000).toFixed(3)
  await mkdir(outputDir, { recursive: true })
  const output = join(outputDir, 'preview.mp4')
  const base = ['-y', ...inputs, '-filter_complex', filters.join(';'), '-map', '[v]']
  if (withAudio) base.push('-map', `${audioIndex}:a:0`, '-c:a', 'aac', '-b:a', '128k')
  const tail = ['-t', totalSeconds, '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output]
  const ffmpeg = ffmpegCommand()
  // 硬件编码器能跑就跑，跑不了自动回 x264；x264 也失败才降级 mpeg4。
  const probeRun = async (args: string[]): Promise<{ code: number }> => ({ code: (await runProcess(ffmpeg, args, signal, 10_000)).code })
  const hardware = await currentEncoder({ ffmpegPath: ffmpeg, run: probeRun })
  const codecArgs = h264Args(plan.width, plan.height, hardware, plan.fps)
  let result = await runProcess(ffmpeg, [...base, ...codecArgs, ...tail], signal, 30 * 60 * 1000)
  if (result.code !== 0 && hardware !== SOFTWARE_ENCODER) {
    markEncoderBroken(hardware)
    const softwareArgs = h264Args(plan.width, plan.height, SOFTWARE_ENCODER, plan.fps)
    result = await runProcess(ffmpeg, [...base, ...softwareArgs, ...tail], signal, 30 * 60 * 1000)
  }
  if (result.code !== 0) {
    warnings.push('H.264 编码不可用，已改用 mpeg4 编码')
    result = await runProcess(ffmpeg, [...base, '-c:v', 'mpeg4', '-q:v', '3', ...tail], signal, 30 * 60 * 1000)
  }
  if (result.code !== 0) throw new Error(`预览渲染失败：${result.stderr.slice(-600) || `ffmpeg 退出码 ${result.code}`}`)
  // 预览成功后再读取实际宽高/时长；读取不到就用规划值，绝不因为探测失败让预览失败。
  const facts = await previewMediaFacts(output, plan)
  return { path: output, skipped: null, warnings, ...facts }
}

/**
 * 预览回看自评：从渲染好的预览里抽若干帧，交给视觉模型检查字幕遮挡、节奏和画面匹配，
 * 返回中文改进建议。没有预览文件或抽帧失败时返回空数组，不影响主流程。
 * @param llm - 提供 complete 的文本/视觉模型。
 * @param previewPath - 已渲染的预览视频。
 * @param plan - 对应分镜方案，用于给出时间坐标。
 * @param signal - 取消信号。
 */
export async function reviewAutomationPreview(
  llm: LlmRunner,
  previewPath: string,
  plan: AutomationPlan,
  signal?: AbortSignal,
): Promise<string[]> {
  if (previewPath === '') return []
  const abort = signal ?? new AbortController().signal
  if (!await hasFfmpeg(abort)) return []
  const sampleMs = [0.15, 0.45, 0.8].map(ratio => Math.round(plan.totalDurationMs * ratio))
  const images: Array<{ data: Uint8Array; mediaType: 'image/png' }> = []
  for (const at of sampleMs) {
    try {
      images.push(await extractVideoFrame(previewPath, at * 2, abort, ffmpegCommand()))
    } catch {
      abort.throwIfAborted()
    }
  }
  if (images.length === 0) return []
  const reply = await llm.complete({
    system: [
      '你是短视频成片审片人。看预览截帧，检查三件事：字幕是否遮挡主体或超出安全区、镜头节奏是否拖沓或跳切、画面是否与文案匹配。',
      '只输出问题清单，每条一行、不超过 30 字、以“- ”开头；没有问题就输出“- 无明显问题”。',
    ].join('\n'),
    user: `成片《${plan.title}》，共 ${plan.segments.length} 段、${(plan.totalDurationMs / 1000).toFixed(1)} 秒。截帧来自约 15%、45%、80% 处，请点评。`,
    images,
    maxTokens: 600,
    ...(signal === undefined ? {} : { signal }),
  })
  return reply.split(/\r?\n/).map(line => line.replace(/^[-*\d.\s]+/, '').trim()).filter(line => line !== '')
}

/** Directory holding automation records (not drafts); drafts stay in the configured AIPDDCut root. */
export function automationRoot(): string {
  return join(pluginRoot(), 'aipddcut-automation')
}

export function newAutomationId(): string {
  return `vcauto-${randomUUID().replace(/-/g, '').slice(0, 12)}`
}

/** Reject ids that could escape the automation directory. */
export function safeAutomationId(id: string): string {
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(id)) throw new Error('自动化任务 id 无效')
  return id
}

const PHASE_LABELS: Readonly<Record<AutomationRecord['phase'], string>> = {
  planning: '规划分镜',
  assembling: '生成草稿',
  preview: '渲染预览',
  launching: '打开剪映',
  done: '完成',
  failed: '失败',
  cancelled: '已取消',
}

/** 阶段的中文名，记录列表与断点恢复共用。 */
export function automationPhaseLabel(phase: AutomationRecord['phase']): string {
  return PHASE_LABELS[phase]
}

/**
 * 记录里已有预览文件但缺少实测元数据时，读取一次容器信息并补上。
 * 读取失败（文件缺失、格式不支持）直接跳过，交给保存阶段的规划值兜底。
 */
async function persistPreviewFacts(record: AutomationRecord): Promise<AutomationRecord> {
  if (record.previewPath === '') return record
  const hasFacts = (record.previewWidth ?? 0) > 0
    && (record.previewHeight ?? 0) > 0
    && (record.previewDurationSec ?? 0) > 0
  if (hasFacts) return record
  try {
    const probe = await probeMedia(record.previewPath, { kind: 'video' })
    return {
      ...record,
      ...(probe.width > 0 ? { previewWidth: probe.width } : {}),
      ...(probe.height > 0 ? { previewHeight: probe.height } : {}),
      ...(probe.durationUs > 0 ? { previewDurationSec: Math.round(probe.durationUs / 10000) / 100 } : {}),
    }
  } catch {
    return record
  }
}

/**
 * 保存前补齐便于展示/恢复的派生字段：
 * 模板 id、成片标题、阶段中文名，以及预览成功后从规划回填的宽高/时长。
 * 阶段名始终跟随 phase，避免记录里残留上一阶段的文案。
 */
function withRecordMetadata(record: AutomationRecord): AutomationRecord {
  const templateId = (record.templateId ?? '').trim()
    || record.input.templateId
    || record.plan?.template?.id
    || ''
  const title = (record.title ?? '').trim()
    || record.plan?.title.trim()
    || record.input.title
    || ''
  const previewed = record.previewPath !== ''
  return {
    ...record,
    templateId,
    title,
    phaseLabel: automationPhaseLabel(record.phase),
    ...(previewed
      ? {
        previewWidth: record.previewWidth ?? record.plan?.width ?? 0,
        previewHeight: record.previewHeight ?? record.plan?.height ?? 0,
        previewDurationSec: record.previewDurationSec
          ?? (record.plan === null ? 0 : Math.round(record.plan.totalDurationMs / 10) / 100),
      }
      : {}),
  }
}

export function createAutomationRecord(id: string, input: AutomationInput): AutomationRecord {
  const now = new Date().toISOString()
  return {
    id,
    templateId: input.templateId,
    title: input.title,
    phaseLabel: automationPhaseLabel('planning'),
    status: 'running',
    phase: 'planning',
    createdAt: now,
    updatedAt: now,
    input,
    plan: null,
    progress: { done: 0, total: 4, label: '规划分镜' },
    projectId: '',
    draftDir: '',
    installed: null,
    installError: '',
    previewPath: '',
    editorLaunch: null,
    warnings: [],
    error: '',
    log: [],
  }
}

function recordFile(id: string): string {
  return join(automationRoot(), `${safeAutomationId(id)}.json`)
}

export async function saveAutomationRecord(record: AutomationRecord): Promise<void> {
  // 先补齐模板/标题/阶段/预览元数据，再落盘，保证列表与恢复直接可用。
  const decorated = withRecordMetadata(await persistPreviewFacts(record))
  Object.assign(record, decorated)
  const file = recordFile(decorated.id)
  await mkdir(automationRoot(), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, JSON.stringify(decorated, null, 2) + '\n', 'utf8')
  await rename(temporary, file)
}

/** Whether a filesystem error means "this record does not exist". */
function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}

const RECORD_STATUSES = ['running', 'done', 'failed', 'cancelled'] as const satisfies readonly AutomationRecord['status'][]
const RECORD_PHASES = [
  'planning', 'assembling', 'preview', 'launching', 'done', 'failed', 'cancelled',
] as const satisfies readonly AutomationRecord['phase'][]

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return values.some(item => item === value)
}

/**
 * Rebuild one stored record. Status and phase come from the stored union, and
 * the fields this build added later (preview path, install error, log, …) fall
 * back to their empty values instead of reaching readers as `undefined`.
 */
function readAutomationRecord(parsed: unknown, id: string): AutomationRecord {
  const stored = parsed as Partial<AutomationRecord> | null
  if (stored === null || typeof stored !== 'object' || stored.id !== id) throw new Error('自动化任务记录无效')
  if (!isOneOf(RECORD_STATUSES, stored.status)) throw new Error('自动化任务记录状态无效')
  if (!isOneOf(RECORD_PHASES, stored.phase)) throw new Error('自动化任务记录阶段无效')
  const input = stored.input
  if (input === undefined) throw new Error('自动化任务记录缺少入参')
  const createdAt = stored.createdAt ?? ''
  return withRecordMetadata({
    // 保留记录里的全部字段（含其它模块后加的），只用本模块的默认值补齐缺失项。
    ...stored,
    id,
    status: stored.status,
    phase: stored.phase,
    createdAt,
    updatedAt: stored.updatedAt ?? createdAt,
    input,
    plan: stored.plan ?? null,
    progress: stored.progress ?? { done: 0, total: 4, label: '' },
    projectId: stored.projectId ?? '',
    draftDir: stored.draftDir ?? '',
    installed: stored.installed ?? null,
    installError: stored.installError ?? '',
    previewPath: stored.previewPath ?? '',
    editorLaunch: stored.editorLaunch ?? null,
    warnings: stored.warnings ?? [],
    error: stored.error ?? '',
    log: stored.log ?? [],
  })
}

export async function loadAutomationRecord(id: string): Promise<AutomationRecord> {
  let raw: string
  try {
    raw = await readFile(recordFile(id), 'utf8')
  } catch (error) {
    if (isMissingFile(error)) throw new Error(`自动化任务 ${id} 不存在`)
    throw error
  }
  return readAutomationRecord(JSON.parse(raw), id)
}

/** Read every readable record; unreadable files are skipped, never fatal. */
async function loadAutomationRecords(): Promise<AutomationRecord[]> {
  const entries = await readdir(automationRoot(), { withFileTypes: true }).catch(() => [])
  const records: AutomationRecord[] = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    try {
      records.push(await loadAutomationRecord(entry.name.slice(0, -5)))
    } catch {
      continue
    }
  }
  return records
}

export async function listAutomationRecords(limit = 20): Promise<AutomationRecord[]> {
  const records = await loadAutomationRecords()
  return records
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, Math.max(1, Math.min(limit, 100)))
}

/**
 * 最近更新的自动化记录，按 updatedAt 倒序，供服务端列表直接调用。
 * @param limit - 返回条数，默认 10，范围 1–50。
 */
export async function listRecentAutomationRecords(limit = 10): Promise<AutomationRecord[]> {
  const records = await loadAutomationRecords()
  return records
    .sort((left, right) => (right.updatedAt || right.createdAt).localeCompare(left.updatedAt || left.createdAt))
    .slice(0, Math.max(1, Math.min(limit, 50)))
}

/** Existing preview file for a record, confined to the automation directory. */
export async function previewFileOf(id: string): Promise<string> {
  const record = await loadAutomationRecord(id)
  if (record.previewPath === '') throw new Error('还没有预览视频')
  const root = resolve(automationRoot())
  const file = resolve(record.previewPath)
  if (file !== root && !file.startsWith(root + sep)) throw new Error('预览路径越界')
  const info = await stat(file).catch(() => null)
  if (info === null || !info.isFile()) throw new Error('预览视频不存在')
  return file
}

/**
 * Launch the requested editor, or the first installed one for `auto`.
 * @param editor - requested editor, or `auto` to use whatever is installed.
 * @param detected - editor probe; tests pass a fixed list.
 * @param signal - cancellation; a cancelled run must not open an editor.
 * @returns the editor that was launched.
 */
export async function openAutomationEditor(
  editor: 'auto' | EditorId,
  detected: () => DetectedEditor[] = detectEditors,
  signal?: AbortSignal,
): Promise<DetectedEditor> {
  signal?.throwIfAborted()
  if (editor !== 'auto') return await launchEditor(editor, signal)
  const [first] = detected()
  if (first === undefined) {
    throw new Error('没有找到剪映/CapCut：请先安装，或设置环境变量 JIANYING_PATH / CAPCUT_EXE')
  }
  return await launchEditor(first.id, signal)
}

/** 断点恢复可执行的步骤。 */
export type ResumeAutomationStep = 'plan' | 'draft' | 'install' | 'preview' | 'launch'

export interface ResumeAutomationResult {
  readonly record: AutomationRecord
  /** 本次真正执行的步骤。 */
  readonly ran: ResumeAutomationStep[]
  /** 已有产物、因此跳过的步骤。 */
  readonly skipped: ResumeAutomationStep[]
}

export interface ResumeAutomationOptions {
  /** 记录里还没有分镜方案时用来重新规划；已有方案时可以不传。 */
  readonly llm?: LlmRunner | undefined
  readonly signal?: AbortSignal | undefined
  /** 重新规划时是否看图理解素材（与首次规划一致）。 */
  readonly describeAssets?: PlanAutomationOptions['describeAssets'] | undefined
  /** 测试注入点：默认使用真实草稿/安装/预览/编辑器实现。 */
  readonly build?: typeof buildAutomationDraft | undefined
  readonly install?: typeof installSavedDraft | undefined
  readonly preview?: typeof renderAutomationPreview | undefined
  readonly launch?: typeof openAutomationEditor | undefined
}

function mergeWarnings(...groups: readonly (readonly string[])[]): string[] {
  const merged: string[] = []
  for (const group of groups) {
    for (const item of group) {
      if (item !== '' && !merged.includes(item)) merged.push(item)
    }
  }
  return merged.slice(0, 200)
}

/**
 * 断点恢复：读取已有记录，从未完成的步骤继续。
 * - 已有 plan 不重新规划；已有草稿目录不重新生成文件，只补安装；
 * - 已有预览不重复渲染；已拉起过编辑器不重复拉起；
 * - 运行中或已完成的记录拒绝恢复，避免重复生成。
 * @param id - 自动化记录 id。
 * @param options - 文本模型与可注入的步骤实现。
 * @returns 恢复后的记录，以及本次执行/跳过的步骤。
 */
export async function resumeAutomation(
  id: string,
  options: ResumeAutomationOptions = {},
): Promise<ResumeAutomationResult> {
  const record = await loadAutomationRecord(id)
  if (record.status === 'running') {
    throw new Error(`自动化任务 ${id} 仍在运行；请等待结束，或先取消再恢复`)
  }
  if (record.status === 'done') throw new Error(`自动化任务 ${id} 已完成，无需恢复`)
  const input = record.input
  const hasDraft = record.projectId !== '' && record.draftDir !== ''
  const needsPlan = record.plan === null
  const needsDraft = !hasDraft
  const needsInstall = hasDraft && input.install && record.installed === null
  const needsPreview = input.generatePreview && record.previewPath === ''
  const needsLaunch = input.openEditor && record.editorLaunch === null
  if (!needsPlan && !needsDraft && !needsInstall && !needsPreview && !needsLaunch) {
    throw new Error(`自动化任务 ${id} 没有未完成的步骤，无需恢复`)
  }
  if (needsPlan && options.llm === undefined) {
    throw new Error(`自动化任务 ${id} 还没有分镜方案；恢复需要可用的文本模型`)
  }
  const signal = options.signal ?? new AbortController().signal
  const ran: ResumeAutomationStep[] = []
  const skipped: ResumeAutomationStep[] = []
  const update = async (patch: Partial<AutomationRecord>): Promise<void> => {
    Object.assign(record, patch, { updatedAt: new Date().toISOString() })
    await saveAutomationRecord(record)
  }
  const note = async (line: string): Promise<void> => {
    record.log = [...record.log.slice(-100), line]
    await update({})
  }
  try {
    await update({ status: 'running', error: '' })
    let plan = record.plan
    if (plan !== null) {
      skipped.push('plan')
    } else {
      await update({ phase: 'planning', progress: { done: 0, total: 4, label: '规划分镜' } })
      plan = await planAutomation(options.llm as LlmRunner, input, signal, { describeAssets: options.describeAssets })
      await update({ plan })
      ran.push('plan')
    }

    if (hasDraft) {
      skipped.push('draft')
    } else {
      await update({ phase: 'assembling', progress: { done: 1, total: 4, label: '生成草稿' } })
      signal.throwIfAborted()
      const built = await (options.build ?? buildAutomationDraft)(plan, input, signal)
      // 草稿已落盘即为提交点：先记账再继续，取消后的 resume 才能跳过已提交步骤。
      await update({
        projectId: built.projectId,
        draftDir: built.draft.draftDir,
        installed: built.draft.installed ?? null,
        installError: built.draft.installError ?? '',
        warnings: mergeWarnings(record.warnings, plan.warnings, built.warnings),
      })
      await note(built.draft.installed !== null
        ? `草稿已安装：${built.draft.installed.draftDir}`
        : `草稿已保存：${built.draft.draftDir}`)
      ran.push('draft')
    }

    if (needsInstall) {
      // 草稿文件已在磁盘上，这里只重新安装，不重新生成草稿内容。
      signal.throwIfAborted()
      await update({ phase: 'assembling', progress: { done: 2, total: 4, label: '安装草稿' } })
      try {
        const installed = await (options.install ?? installSavedDraft)(record.draftDir, {
          editor: input.editor,
          overwrite: input.overwrite,
          profile: input.profile,
        })
        await update({ installed, installError: '' })
        await note(`草稿已重新安装：${installed.draftDir}`)
      } catch (error) {
        // 取消不是安装失败：直接走终态，不再写入新的警告/产物。
        if (signal.aborted) throw error
        const message = error instanceof Error ? error.message : String(error)
        await update({ installError: message, warnings: mergeWarnings(record.warnings, [`草稿安装失败：${message}`]) })
        await note(`草稿安装失败：${message}`)
      }
      ran.push('install')
    } else if (hasDraft) {
      skipped.push('install')
    }

    if (!needsPreview) {
      skipped.push('preview')
    } else {
      signal.throwIfAborted()
      await update({ phase: 'preview', progress: { done: 3, total: 4, label: '渲染预览' } })
      const preview = await (options.preview ?? renderAutomationPreview)(plan, join(automationRoot(), id), signal)
      if (preview.skipped !== null) {
        const line = `预览已跳过：${preview.skipped}`
        await update({ warnings: mergeWarnings(record.warnings, [line], preview.warnings) })
        await note(line)
      } else {
        await update({
          previewPath: preview.path,
          previewWidth: preview.width > 0 ? preview.width : plan.width,
          previewHeight: preview.height > 0 ? preview.height : plan.height,
          previewDurationSec: preview.durationSec > 0 ? preview.durationSec : Math.round(plan.totalDurationMs / 10) / 100,
          warnings: mergeWarnings(record.warnings, preview.warnings),
        })
        await note(`预览已生成：${preview.path}`)
      }
      ran.push('preview')
    }

    if (!needsLaunch) {
      skipped.push('launch')
    } else {
      signal.throwIfAborted()
      await update({ phase: 'launching', progress: { done: 3, total: 4, label: '打开剪映' } })
      try {
        const editor = await (options.launch ?? openAutomationEditor)(input.editor, undefined, signal)
        await update({ editorLaunch: editor })
      } catch (error) {
        // 取消不是拉起失败：直接走终态，避免把取消记成编辑器警告。
        if (signal.aborted) throw error
        const line = `打开编辑器失败：${error instanceof Error ? error.message : String(error)}`
        await update({ warnings: mergeWarnings(record.warnings, [line]) })
        await note(line)
      }
      ran.push('launch')
    }

    signal.throwIfAborted()
    await update({
      status: 'done',
      phase: 'done',
      error: '',
      progress: { done: 4, total: 4, label: '完成' },
    })
    return { record, ran, skipped }
  } catch (error) {
    const cancelled = signal.aborted
    const message = error instanceof Error ? error.message : String(error)
    await update({
      status: cancelled ? 'cancelled' : 'failed',
      phase: cancelled ? 'cancelled' : 'failed',
      error: cancelled ? AUTOMATION_CANCELLED_ERROR : message,
    }).catch(() => {
      // 记录写入失败时不要掩盖真正的恢复错误。
    })
    throw error
  }
}
