/**
 * 思路熔炼自 Beatra 技能包的「视频 / 视频控制项 / 视频方案 / 图片 / 上传」参考：
 * 只保留与具体服务无关、可本地复现的规则。它依赖的 MCP 服务、积分、模型实时卡
 * 与账号授权一律不学；模型选择与估价由用户自己在 AWBotDSH 模型设置里完成。
 */
import type { HubModule } from './hub.ts'
import { articleToMarkdown } from '../rich-text.ts'

/** 视频路线：一条请求只走一条，互不替代。 */
export type VideoRoute =
  | 'generate' | 'enhance_prompt' | 'animate' | 'interpolate'
  | 'generate_from_references' | 'edit' | 'extend' | 'compose'

export interface RouteRequest {
  /** 要改动一段已有视频。 */
  hasExistingClip?: boolean
  /** 要在一段视频前后补充画面。 */
  extendOneClip?: boolean
  /** 要把多段片段拼成一条。 */
  joinClips?: boolean
  /** 有严格的最后一帧。 */
  hasLastImage?: boolean
  /** 有严格的首帧。 */
  hasOpeningImage?: boolean
  /** 有多张有序参考图/视频/音频。 */
  hasOrderedReferences?: boolean
  /** 只要改写提示词，不生成媒体。 */
  promptOnly?: boolean
}

export interface RouteDecision {
  route: VideoRoute
  reason: string
  /** 有歧义时给出需要向用户确认的一句话。 */
  clarification?: string
}

/**
 * 按「一个动作一条路线」选择视频路线。
 *
 * 严格首帧属于 animate，必须的尾帧属于 interpolate：两者同时给出时不自行取舍，
 * 返回澄清问题。
 * @param request - 本次请求的特征。
 */
export function chooseVideoRoute(request: RouteRequest): RouteDecision {
  if (request.joinClips) return { route: 'compose', reason: '把多段片段拼成一条' }
  if (request.hasExistingClip) return { route: 'edit', reason: '改动一段已有视频' }
  if (request.extendOneClip) return { route: 'extend', reason: '围绕一段视频补充前后画面' }
  if (request.hasLastImage && request.hasOpeningImage) {
    return { route: 'interpolate', reason: '首尾帧都在：优先按尾帧路线', clarification: '首帧和尾帧你希望哪个是严格约束？首帧严格请选 animate，尾帧严格请选 interpolate。' }
  }
  if (request.hasLastImage) return { route: 'interpolate', reason: '必须的尾帧决定路线' }
  if (request.hasOpeningImage) return { route: 'animate', reason: '严格首帧决定路线' }
  if (request.hasOrderedReferences) return { route: 'generate_from_references', reason: '有序参考素材做引导' }
  if (request.promptOnly) return { route: 'enhance_prompt', reason: '只要改写提示词，不生成媒体' }
  return { route: 'generate', reason: '没有画面输入，从文本生成' }
}

/** 一条媒体值：只允许三种形态，绝不接受本地路径。 */
export type MediaValue =
  | { type: 'artifact'; artifact_id: string }
  | { type: 'url'; url: string }
  | { type: 'data_uri'; data: string }

const PRIVATE_HOST = /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|169\.254\.|::1|\[::1\]|.*\.local$)/iu
const PRIVATE_172 = /^172\.(1[6-9]|2\d|3[01])\./u

/**
 * 校验媒体值：artifact 需非空 ID，url 必须直连 HTTPS 且不是内网地址，
 * data_uri 必须是 data:<mime>;base64, 形式。
 * @param value - 待校验的媒体值。
 */
export function validateMediaValue(value: unknown): string[] {
  if (!value || typeof value !== 'object') return ['媒体值必须是对象']
  const item = value as Record<string, unknown>
  if (item.type === 'artifact') {
    return typeof item.artifact_id === 'string' && item.artifact_id.trim() !== '' ? [] : ['artifact 需要非空 artifact_id']
  }
  if (item.type === 'url') {
    const url = String(item.url ?? '')
    if (!/^https:\/\//iu.test(url)) return ['url 必须是 https 直链']
    let host = ''
    try { host = new URL(url).hostname } catch { return ['url 无法解析'] }
    if (PRIVATE_HOST.test(host) || PRIVATE_172.test(host)) return [`url 指向内网地址（${host}）：请使用公网直链`]
    return []
  }
  if (item.type === 'data_uri') {
    return /^data:[\w.+-]+\/[\w.+-]+;base64,/u.test(String(item.data ?? ''))
      ? []
      : ['data_uri 必须是 data:<mime>;base64,<数据> 形式']
  }
  return ['媒体值只支持 artifact / url / data_uri 三种形态（不接受本地文件路径）']
}

/** 参考素材：按同类从 1 编号并保留提交顺序。 */
export interface ReferenceItem {
  kind: 'image' | 'video' | 'audio'
  label: string
}

/**
 * 给参考素材编号：每类从 1 开始，顺序保持不变。
 * @param items - 提交顺序的参考素材。
 */
export function numberReferences(items: ReferenceItem[]): Array<ReferenceItem & { index: number; tag: string }> {
  const counters: Record<ReferenceItem['kind'], number> = { image: 0, video: 0, audio: 0 }
  return items.map((item) => {
    counters[item.kind] += 1
    return { ...item, index: counters[item.kind], tag: `@${item.kind}${counters[item.kind]}` }
  })
}

/** 各操作对参考素材的要求。 */
export const REFERENCE_SLOTS: Record<VideoRoute, { required: string[]; optional: string[]; note: string }> = {
  generate: { required: [], optional: [], note: '纯文本生成，不需要参考素材' },
  enhance_prompt: { required: [], optional: [], note: '只返回改写后的提示词' },
  animate: { required: ['image(首帧)'], optional: [], note: '首帧严格' },
  interpolate: { required: ['image(尾帧)'], optional: ['image(首帧)'], note: '尾帧严格' },
  generate_from_references: { required: ['至少一个视觉参考'], optional: ['audio'], note: '音频参考必须同时有视觉参考并开启 generate_audio' },
  edit: { required: ['video(源片)'], optional: ['image'], note: '不可再传额外视频' },
  extend: { required: ['video(源片)'], optional: [], note: '目标时长必须大于源片' },
  compose: { required: ['video(自有片段)'], optional: ['audio(旁白/配乐)'], note: '1-12 段自有片段' },
}

/** 合成约束。 */
export interface ComposeClip {
  durationSec: number
  keepAudio?: boolean
}

export interface ComposeInput {
  clips: ComposeClip[]
  canvas: string
  subtitles?: Array<{ start: number; end: number; text: string }> | undefined
  narrationSec?: number | undefined
  music?: { source: string; volume: number } | undefined
}

export const COMPOSE_LIMITS = { maxClips: 12, maxSubtitles: 200, maxSubtitleChars: 80, canvases: ['9:16', '16:9', '1:1', '3:4'] }

/**
 * 校验合成请求：片段数、画布、字幕条数与单条字数、旁白不得长于片段总时长。
 * @param input - 合成请求。
 */
export function validateCompose(input: ComposeInput): string[] {
  const issues: string[] = []
  if (input.clips.length < 1 || input.clips.length > COMPOSE_LIMITS.maxClips) issues.push(`片段数必须在 1-${String(COMPOSE_LIMITS.maxClips)} 段之间（现在 ${String(input.clips.length)} 段）`)
  if (!COMPOSE_LIMITS.canvases.includes(input.canvas)) issues.push(`画布只支持 ${COMPOSE_LIMITS.canvases.join(' / ')}`)
  const subtitles = input.subtitles ?? []
  if (subtitles.length > COMPOSE_LIMITS.maxSubtitles) issues.push(`字幕最多 ${String(COMPOSE_LIMITS.maxSubtitles)} 条（现在 ${String(subtitles.length)} 条）`)
  for (const [index, item] of subtitles.entries()) {
    if ([...item.text].length > COMPOSE_LIMITS.maxSubtitleChars) issues.push(`第 ${String(index + 1)} 条字幕超过 ${String(COMPOSE_LIMITS.maxSubtitleChars)} 字`)
    if (!(item.end > item.start)) issues.push(`第 ${String(index + 1)} 条字幕结束时间必须晚于开始时间`)
  }
  const total = input.clips.reduce((sum, clip) => sum + Math.max(0, clip.durationSec), 0)
  if (input.narrationSec !== undefined && input.narrationSec > total) issues.push(`旁白 ${String(input.narrationSec)} 秒长于片段总时长 ${String(total)} 秒：请加片段或缩短旁白`)
  if (input.music && !(input.music.volume > 0 && input.music.volume <= 1)) issues.push('配乐音量应在 (0, 1]')
  return issues
}

/** 准入错误分类：可重试与否，以及下一步动作。 */
export interface AdmissionError {
  code: string
  retryable: boolean
  category: string
  hint: string
}

/**
 * 分类一次准入失败。
 * @param code - 错误码。
 * @param candidateCodes - details.candidate_failures[].code（如有）。
 */
export function classifyAdmissionError(code: string, candidateCodes: string[] = []): AdmissionError {
  if (code === 'unsupported_option') {
    const detail = candidateCodes[0]
    const label = detail === 'unsupported_resolution' ? '分辨率'
      : detail === 'unsupported_duration' ? '时长'
        : detail === 'unsupported_aspect_ratio' ? '画幅'
          : detail === 'unsupported_control' ? '控制项' : '参数'
    return { code, retryable: false, category: '参数不被支持', hint: `当前模型不支持该${label}：去掉或换成支持的${label}，不要静默丢弃用户明确要求的控制项。` }
  }
  if (code === 'no_eligible_model') return { code, retryable: false, category: '无可用模型', hint: '按现有要求没有可用模型：说明哪项要求导致不可用，让用户决定放宽哪一项。' }
  if (code === 'model_unavailable') return { code, retryable: true, category: '模型暂时不可用', hint: '稍后用同一请求重试；已接受的参数不变就用同一个请求标识。' }
  if (code === 'invalid_request') return { code, retryable: false, category: '请求格式错误', hint: '按报错指出的字段修正请求后再提交。' }
  return { code, retryable: false, category: '未知错误', hint: '保留错误原文，先核对请求字段，不猜测原因。' }
}

/** 图片意图：生成、按参考图转换、在底图上编辑。 */
export function chooseImageIntent(input: { hasBaseImage?: boolean; hasReferences?: boolean }): 'generate' | 'transform' | 'edit' {
  if (input.hasBaseImage) return 'edit'
  if (input.hasReferences) return 'transform'
  return 'generate'
}

/** 一个归一化编辑区域：0-1 坐标，宽高为比例。 */
export interface EditRegion {
  imageIndex: number
  x: number
  y: number
  width: number
  height: number
}

/**
 * 校验图片编辑区域：坐标必须在 0-1 且区域在图内，每张输入最多两个区域。
 * @param regions - 编辑区域列表。
 */
export function validateEditRegions(regions: EditRegion[]): string[] {
  const issues: string[] = []
  const perImage = new Map<number, number>()
  for (const [index, region] of regions.entries()) {
    const label = `第 ${String(index + 1)} 个区域`
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      if (!(region[key] >= 0 && region[key] <= 1)) issues.push(`${label} 的 ${key} 必须在 0-1 之间`)
    }
    if (region.x + region.width > 1) issues.push(`${label} 右边超出图片`)
    if (region.y + region.height > 1) issues.push(`${label} 下边超出图片`)
    const count = (perImage.get(region.imageIndex) ?? 0) + 1
    perImage.set(region.imageIndex, count)
    if (count > 2) issues.push(`每张输入图最多 2 个编辑区域（图 ${String(region.imageIndex)} 已有 ${String(count)} 个）`)
  }
  return issues
}

/**
 * 口播驱动视频的准入时长：大于等于语音秒数的最小整数。
 * @param speechSeconds 实际合成的语音时长。
 */
export function admittedDuration(speechSeconds: number): number {
  return Math.max(1, Math.ceil(speechSeconds))
}

/** 口播视频的准备清单。 */
export interface PresenterInput {
  portraitMime: string
  portraitBytes: number
  speechSeconds: number
  duration: number
  aspectRatio: string
  generateAudio: boolean
  references: ReferenceItem[]
}

export const PORTRAIT_MAX_BYTES = 10 * 1024 * 1024

/**
 * 校验口播视频准备：人像格式/大小、时长、画幅、音轨与参考顺序。
 * @param input - 已准备的口播素材。
 */
export function validatePresenter(input: PresenterInput): string[] {
  const issues: string[] = []
  if (!['image/png', 'image/jpeg'].includes(input.portraitMime)) issues.push('人像只支持 PNG / JPEG')
  if (input.portraitBytes > PORTRAIT_MAX_BYTES) issues.push(`人像超过 ${String(PORTRAIT_MAX_BYTES / 1024 / 1024)}MB`)
  if (!Number.isInteger(input.duration) || input.duration < admittedDuration(input.speechSeconds)) {
    issues.push(`视频时长必须是不小于语音 ${input.speechSeconds.toFixed(2)} 秒的整数（建议 ${String(admittedDuration(input.speechSeconds))}）`)
  }
  if (input.aspectRatio === '' || input.aspectRatio === 'adaptive') issues.push('口播必须显式指定与人像比例一致的画幅')
  if (!input.generateAudio) issues.push('口播需要开启 generate_audio')
  if (input.references[0]?.kind !== 'image') issues.push('参考素材第一位必须是人像图')
  if (input.references[1]?.kind !== 'audio') issues.push('参考素材第二位必须是旁白音频')
  return issues
}

/** 上传边界：通用上限 100MB，必须是普通文件并带确切 MIME。 */
export const UPLOAD_MAX_BYTES = 100 * 1024 * 1024

/**
 * 校验本地媒体上传。
 * @param input - 文件名、字节数、MIME 与是否为普通文件。
 */
export function validateUpload(input: { name: string; bytes: number; mime: string; regularFile: boolean }): string[] {
  const issues: string[] = []
  if (!input.regularFile) issues.push('只能上传普通文件')
  if (input.bytes <= 0 || input.bytes > UPLOAD_MAX_BYTES) issues.push(`文件大小必须在 (0, ${String(UPLOAD_MAX_BYTES / 1024 / 1024)}MB] 之间`)
  if (!/^[\w.+-]+\/[\w.+-]+$/u.test(input.mime)) issues.push('需要确切的 MIME 类型（例如 video/mp4）')
  if (input.name.trim() === '') issues.push('文件名不能为空')
  return issues
}

/** 需要用户明确同意的用途：声音克隆与人像保存。 */
export const CONSENT_REQUIRED = ['voice_clone', 'avatar_save'] as const

/**
 * 授权门：克隆声音或保存人像前，必须有明确同意且写明主体。
 * @param purpose - 用途。
 * @param consent - 用户是否已明确同意。
 * @param subject - 主体：self 或 authorized_other。
 */
export function checkConsent(purpose: typeof CONSENT_REQUIRED[number], consent: boolean, subject?: string): string[] {
  if (!consent) return [`${purpose === 'voice_clone' ? '克隆声音' : '保存人像'}前必须取得本人明确同意`]
  if (subject !== 'self' && subject !== 'authorized_other') return ['请写明素材主体：本人（self）或已获授权者（authorized_other）']
  return []
}

export function createVideoBriefModule(): HubModule {
  return {
    name: 'video-brief',
    actions: ['video-brief'],
    read: (_deps, action) => {
      if (action !== 'video-brief/meta') throw new Error('接口不存在')
      return { routes: REFERENCE_SLOTS, composeLimits: COMPOSE_LIMITS, uploadMaxBytes: UPLOAD_MAX_BYTES, consentRequired: CONSENT_REQUIRED }
    },
    write: (_deps, action, body) => {
      if (action === 'video-brief/route') {
        const flag = (key: string): boolean => body[key] === true
        return chooseVideoRoute({
          hasExistingClip: flag('hasExistingClip'), extendOneClip: flag('extendOneClip'), joinClips: flag('joinClips'),
          hasLastImage: flag('hasLastImage'), hasOpeningImage: flag('hasOpeningImage'),
          hasOrderedReferences: flag('hasOrderedReferences'), promptOnly: flag('promptOnly'),
        })
      }
      if (action === 'video-brief/compose') {
        const clips = Array.isArray(body.clips)
          ? body.clips.flatMap((entry): ComposeClip[] => (entry && typeof entry === 'object'
            ? [{ durationSec: Number((entry as Record<string, unknown>).durationSec ?? 0), keepAudio: (entry as Record<string, unknown>).keepAudio === true }]
            : []))
          : []
        return {
          issues: validateCompose({
            clips, canvas: String(body.canvas ?? '9:16'),
            subtitles: Array.isArray(body.subtitles) ? body.subtitles as ComposeInput['subtitles'] : undefined,
            narrationSec: body.narrationSec === undefined ? undefined : Number(body.narrationSec),
            music: body.music && typeof body.music === 'object' ? body.music as ComposeInput['music'] : undefined,
          }),
        }
      }
      if (action === 'video-brief/media') {
        const issues = validateMediaValue(body.value)
        return { issues, ok: issues.length === 0 }
      }
      // 公众号 / 知乎等文章页：抓取由调用方用宿主网页能力完成，这里只解析 HTML。
      if (action === 'video-brief/article') {
        const html = String(body.html ?? '')
        const url = String(body.url ?? '').trim()
        if (!html.trim()) throw new Error('请先提供已抓取的页面 HTML')
        if (!/^https?:\/\//iu.test(url)) throw new Error('请提供原文 URL（http/https）')
        return articleToMarkdown(html, url, body.fetchedAt === undefined ? undefined : String(body.fetchedAt))
      }
      throw new Error('接口不存在')
    },
  }
}
