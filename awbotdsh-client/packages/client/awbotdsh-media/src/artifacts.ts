import type { Context } from '@deepseek-ai/cordis'
import { copyFile, mkdir } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { AssetKind } from './assets/library.js'
import { attachExternal, upsertEntry } from './assets/library.js'
import type { ArtifactSyncOutcome, ArtifactSyncTargets, DramaSettings } from './types.js'

/** 平台数字资产服务（由 awbotdsh-api-link 提供）；未接入时为 undefined。 */
interface PlatformAssets {
  upload(input: { path: string; filename?: string; name?: string; type?: string }): Promise<{ id: number; url: string }>
  status?(): Promise<{ storageReady: boolean; detail: string }>
}

export function platformAssetsOf(ctx: Context): PlatformAssets | undefined {
  return ctx.get('awbotdshPlatformAssets') as PlatformAssets | undefined
}

/**
 * 需要公网地址的操作前置检查：云数字资产未就绪时抛出可操作提示。
 * 本机「本地直连」不算已配置，只有平台云资产或对象存储通道才算。
 */
export async function ensureCloudAssets(ctx: Context): Promise<void> {
  const assets = platformAssetsOf(ctx)
  if (assets?.status === undefined) return
  const status = await assets.status()
  if (status.storageReady) return
  throw new Error(
    `${status.detail || '云数字资产管理未配置'}。请先完成配置：管理员在「平台管理后台 → 系统配置」配置文件存储；`
    + '本机也可在设置页配置对象存储通道（阿里云 OSS / 腾讯云 COS / 火山 TOS）。',
  )
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm'])
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.flac'])

function kindOf(path: string): AssetKind {
  const ext = extname(path).toLowerCase()
  if (IMAGE_EXT.has(ext)) return 'frames'
  if (VIDEO_EXT.has(ext)) return 'videos'
  if (AUDIO_EXT.has(ext)) return 'audios'
  return 'uploads'
}

function localLibraryDir(workspaceDir: string): string {
  return join(workspaceDir, '_digital-assets')
}

/**
 * 把生成产物同步到资产库（幂等，按 relative 去重）：
 * - project：写进当前影视项目的资产库台账；
 * - local：复制进工作区的本地数字资产管理目录；
 * - cloud：上传平台数字资产并写回外链。
 * 每个目标独立成败，单项失败只记入 messages，不阻断其余目标。
 */
export async function syncArtifact(
  ctx: Context,
  options: {
    workspaceDir: string
    projectId: string
    filePath: string
    relative: string
    targets: ArtifactSyncTargets
  },
): Promise<ArtifactSyncOutcome> {
  const outcome: ArtifactSyncOutcome = { project: 'skipped', local: 'skipped', cloud: 'skipped', messages: [] }
  const name = basename(options.filePath)
  const kind = kindOf(options.filePath)

  if (options.targets.project) {
    try {
      await upsertEntry(options.workspaceDir, options.projectId, { name, relative: options.relative, kind })
      outcome.project = 'done'
    } catch (error) {
      outcome.project = 'failed'
      outcome.messages.push(`同步到影视项目失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (options.targets.local) {
    try {
      const dir = localLibraryDir(options.workspaceDir)
      await mkdir(dir, { recursive: true })
      await copyFile(options.filePath, join(dir, name))
      outcome.local = 'done'
    } catch (error) {
      outcome.local = 'failed'
      outcome.messages.push(`同步到本地数字资产失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (options.targets.cloud) {
    const assets = platformAssetsOf(ctx)
    if (assets === undefined) {
      outcome.cloud = 'failed'
      outcome.messages.push('同步到云数字资产失败：平台数字资产服务未接入')
    } else {
      try {
        const uploaded = await assets.upload({ path: options.filePath, filename: name })
        // 外链写回项目台账；项目同步关闭或条目缺失时 attachExternal 返回 null，不影响云端已上传的事实。
        await attachExternal(options.workspaceDir, options.projectId, options.relative, {
          url: uploaded.url,
          key: String(uploaded.id),
          channel: 'platform',
        })
        outcome.cloud = 'done'
      } catch (error) {
        outcome.cloud = 'failed'
        outcome.messages.push(`同步到云数字资产失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  return outcome
}

/** 从设置读出同步目标（旧配置文件经 normalizeSettings 已补齐默认值）。 */
export function syncTargetsOf(settings: DramaSettings): ArtifactSyncTargets {
  return settings.artifactSync
}

/**
 * 从工具结果里收集落盘的媒体文件（有 absolute 路径才可同步，纯 URL 结果跳过），逐个同步。
 * 返回每个文件的同步结果，任务结果原样带回界面。
 */
export async function syncToolArtifacts(
  ctx: Context,
  options: { workspaceDir: string; projectId: string; settings: DramaSettings; result: unknown },
): Promise<Array<{ file: string; outcome: ArtifactSyncOutcome }>> {
  const targets = syncTargetsOf(options.settings)
  if (!targets.project && !targets.local && !targets.cloud) return []
  const files: Array<{ path: string; relative: string }> = []
  const seen = new Set<string>()
  const walk = (value: unknown): void => {
    if (value === null || value === undefined || files.length >= 24) return
    if (Array.isArray(value)) { for (const item of value) walk(item); return }
    if (typeof value !== 'object') return
    const record = value as Record<string, unknown>
    if (typeof record.path === 'string' && typeof record.relative === 'string' && !seen.has(record.relative)) {
      seen.add(record.relative)
      files.push({ path: record.path, relative: record.relative })
    }
    for (const item of Object.values(record)) walk(item)
  }
  walk(options.result)
  const out: Array<{ file: string; outcome: ArtifactSyncOutcome }> = []
  for (const file of files) {
    out.push({
      file: file.relative,
      outcome: await syncArtifact(ctx, {
        workspaceDir: options.workspaceDir,
        projectId: options.projectId,
        filePath: file.path,
        relative: file.relative,
        targets,
      }),
    })
  }
  return out
}
