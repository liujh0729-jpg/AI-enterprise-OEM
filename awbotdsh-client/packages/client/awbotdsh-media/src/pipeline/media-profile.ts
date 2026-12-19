/**
 * 平台成片规格：每个发布平台的分辨率、比例、帧率、编码与时长上限。
 *
 * 设计借鉴 OpenMontage（AGPLv3）lib/media_profiles.py 的规格组织方式，
 * 按常见平台参数独立实现。
 */

/** 画面比例。 */
export type AspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '21:9' | '4:5'

/** 一个平台的成片规格。 */
export interface MediaProfile {
  readonly name: string
  readonly width: number
  readonly height: number
  readonly aspectRatio: AspectRatio
  readonly fps: number
  readonly videoCodec: string
  readonly audioCodec: string
  readonly crf: number
  readonly pixelFormat: string
  readonly maxDurationSec?: number
  readonly maxFileSizeMb?: number
  readonly notes?: string
}

/** 内置平台规格；键是稳定的平台 id。 */
export const MEDIA_PROFILES: Readonly<Record<string, MediaProfile>> = {
  douyin: { name: '抖音 / TikTok', width: 1080, height: 1920, aspectRatio: '9:16', fps: 30, videoCodec: 'libx264', audioCodec: 'aac', crf: 20, pixelFormat: 'yuv420p', maxDurationSec: 900, notes: '竖屏，封面单独上传' },
  xiaohongshu: { name: '小红书', width: 1080, height: 1440, aspectRatio: '4:5', fps: 30, videoCodec: 'libx264', audioCodec: 'aac', crf: 20, pixelFormat: 'yuv420p', maxDurationSec: 900 },
  shorts: { name: 'YouTube Shorts', width: 1080, height: 1920, aspectRatio: '9:16', fps: 30, videoCodec: 'libx264', audioCodec: 'aac', crf: 20, pixelFormat: 'yuv420p', maxDurationSec: 180 },
  bilibili: { name: 'B 站', width: 1920, height: 1080, aspectRatio: '16:9', fps: 30, videoCodec: 'libx264', audioCodec: 'aac', crf: 21, pixelFormat: 'yuv420p', maxFileSizeMb: 8192 },
  youtube: { name: 'YouTube', width: 1920, height: 1080, aspectRatio: '16:9', fps: 30, videoCodec: 'libx264', audioCodec: 'aac', crf: 21, pixelFormat: 'yuv420p' },
  wechat_channels: { name: '视频号', width: 1080, height: 1920, aspectRatio: '9:16', fps: 30, videoCodec: 'libx264', audioCodec: 'aac', crf: 20, pixelFormat: 'yuv420p', maxDurationSec: 1800 },
}

/** 平台 id 列表。 */
export function mediaProfileIds(): string[] {
  return Object.keys(MEDIA_PROFILES)
}

/**
 * 取一个平台的规格。
 * @param id - 平台 id。
 * @returns 规格；未知 id 明确报错并列出可用项，不静默回退。
 */
export function mediaProfile(id: string): MediaProfile {
  const profile = MEDIA_PROFILES[id.trim().toLowerCase()]
  if (profile === undefined) throw new Error(`未知平台「${id}」：可用平台为 ${mediaProfileIds().join(' / ')}`)
  return profile
}

/** 按比例求画布尺寸：固定长边（短边按比例），并取偶数（H.264 要求）。 */
export function canvasFor(aspect: AspectRatio, longSide = 1920): { width: number; height: number } {
  const [w, h] = aspect.split(':').map(Number)
  if (!w || !h) throw new Error(`无效比例：${aspect}`)
  const even = (value: number): number => Math.max(2, Math.round(value / 2) * 2)
  if (w >= h) return { width: even(longSide), height: even((longSide * h) / w) }
  return { width: even((longSide * w) / h), height: even(longSide) }
}

/**
 * 判断成片是否超出平台限制。
 * @param profile - 平台规格。
 * @param facts - 成片时长（秒）与文件大小（MB）。
 * @returns 中文问题列表；合规时为空数组。
 */
export function profileIssues(profile: MediaProfile, facts: { durationSec: number; sizeMb: number }): string[] {
  const issues: string[] = []
  if (profile.maxDurationSec !== undefined && facts.durationSec > profile.maxDurationSec) {
    issues.push(`时长 ${Math.round(facts.durationSec)} 秒超过 ${profile.name} 的 ${profile.maxDurationSec} 秒上限`)
  }
  if (profile.maxFileSizeMb !== undefined && facts.sizeMb > profile.maxFileSizeMb) {
    issues.push(`文件 ${Math.round(facts.sizeMb)} MB 超过 ${profile.name} 的 ${profile.maxFileSizeMb} MB 上限`)
  }
  return issues
}
