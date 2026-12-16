import type { Context } from '@deepseek-ai/cordis'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { attachExternal } from '../assets/library.js'
import { freezeArtifact, type ArtifactKind, type Provenance } from '../contract/artifact.js'
import { newArtifactId, type ProjectId } from '../contract/ids.js'
import { platformAssetsOf, requirePlatformAssets } from '../media/asset-oss.js'
import { CLOUD_ASSET_SOURCE_HINT } from '../media/tos.js'
import {
  ArtifactStore,
  artifactFileKey,
  assertKindMime,
  probeBytes,
} from './artifact-store.js'
import { requireProvenance } from './provenance.js'
import { projectDir } from '../store.js'
import type { ArtifactSyncOutcome, ArtifactSyncTargets, DramaSettings } from '../types.js'

export { platformAssetsOf }

/**
 * 需要公网地址的操作前置检查：数字资产管理未就绪时抛出可操作提示。
 *
 * 只用于用户显式提交的云端动作（例如开启云同步的工具任务）；
 * 建项目这类本地落盘动作不得调用它，本地优先不依赖云端。
 */
export async function ensureCloudAssets(ctx: Context): Promise<void> {
  await requirePlatformAssets(ctx)
}

/** 用户选择的对象存储通道是否已填必填项（bucket）；本地直连不需要云端通道。 */
function objectStorageReady(settings: DramaSettings): boolean {
  switch (settings.assetChannel) {
    case 'aliyun': return settings.aliyunOssBucket.trim() !== ''
    case 'tencent': return settings.tencentCosBucket.trim() !== ''
    case 'tos': return settings.tosBucket.trim() !== ''
    default: return false
  }
}

/** 用户是否显式要求云资产：开启了云同步，并且资产库通道指向云端（本地直连不算）。 */
export function demandsCloudArtifacts(settings: DramaSettings): boolean {
  return settings.artifactSync.cloud && settings.assetChannel !== 'local'
}

/** 探测云端资产通道是否可用：平台数字资产优先，其次看用户选定的对象存储通道。 */
async function probeCloudAssets(
  ctx: Context,
  settings: DramaSettings,
): Promise<{ ready: boolean; detail: string }> {
  const assets = platformAssetsOf(ctx)
  const status = assets?.status === undefined ? undefined : await assets.status().catch(() => undefined)
  if (status?.storageReady === true) return { ready: true, detail: '' }
  // 平台存储未就绪或未接入时，用户自己的对象存储通道同样能提供外链与上传。
  if (objectStorageReady(settings)) return { ready: true, detail: '' }
  if (assets?.status !== undefined) {
    return { ready: false, detail: status === undefined ? '' : status.detail.trim() }
  }
  return { ready: false, detail: '' }
}

/**
 * 建项目时的云端提示：本地项目照常创建，云端未就绪只降级为一条警告。
 *
 * 只有用户显式要求云资产（云同步开启且通道指向云端）且通道不可用时才返回提示；
 * 默认本地直连设置不探测云端、不产生提示。文案不含本机路径。
 * @param ctx - 宿主 Context，用于读取平台数字资产服务。
 * @param settings - 当前创作设置（决定是否显式要求云资产）。
 * @returns 可展示/可记日志的提示；无需提示时为 undefined。
 */
export async function cloudAssetsWarning(ctx: Context, settings: DramaSettings): Promise<string | undefined> {
  if (!demandsCloudArtifacts(settings)) return undefined
  const probe = await probeCloudAssets(ctx, settings)
  if (probe.ready) return undefined
  const detail = probe.detail ? `（${probe.detail}）` : ''
  return `项目已建在本地：云资产暂未就绪${detail}。${CLOUD_ASSET_SOURCE_HINT}`
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm'])
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.flac'])

/** 落盘产物 → 契约产物种类；无法归类的交给 `other`（MIME 家族仍由探测校验）。 */
function artifactKindOf(path: string): ArtifactKind {
  const ext = extname(path).toLowerCase()
  if (IMAGE_EXT.has(ext)) return 'image'
  if (VIDEO_EXT.has(ext)) return 'video'
  if (AUDIO_EXT.has(ext)) return 'audio'
  return 'other'
}

function localLibraryDir(workspaceDir: string): string {
  return join(workspaceDir, '_digital-assets')
}

/**
 * 把生成产物提交进项目产物库（`ArtifactStore`），返回已提交的产物。
 *
 * 产物库只接受带真实 provenance 的产物：没有来源信息的文件不得入库，
 * 更不能退回素材台账——素材台账只登记用户素材。
 */
async function commitProjectArtifact(
  workspaceDir: string,
  projectId: string,
  filePath: string,
  relative: string,
  provenance: Provenance,
): Promise<void> {
  const bytes = new Uint8Array(await readFile(filePath))
  const kind = artifactKindOf(filePath)
  const probe = probeBytes(bytes, relative)
  assertKindMime(kind, probe.mime, relative)
  const artifactId = newArtifactId()
  const createdAt = new Date().toISOString()
  const artifact = freezeArtifact({
    artifactId,
    projectId: projectId as ProjectId,
    kind,
    version: { version: 1, createdAt },
    file: artifactFileKey(artifactId, 1, probe.mime),
    mime: probe.mime,
    bytes: probe.bytes,
    ...(probe.width === undefined ? {} : { width: probe.width }),
    ...(probe.height === undefined ? {} : { height: probe.height }),
    ...(probe.durationMs === undefined ? {} : { durationMs: probe.durationMs }),
    provenance: requireProvenance(provenance),
    createdAt,
  })
  const store = await ArtifactStore.open(projectDir(workspaceDir, projectId))
  await store.commit(artifact, bytes)
}

/**
 * 把生成产物同步到各目标（幂等，按 relative 去重）：
 * - project：提交进项目产物库（需要 provenance；缺失时跳过并说明，不写素材台账）；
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
    /** 产物来源；项目产物库只接受带 provenance 的产物。 */
    provenance?: Provenance
  },
): Promise<ArtifactSyncOutcome> {
  const outcome: ArtifactSyncOutcome = { project: 'skipped', local: 'skipped', cloud: 'skipped', messages: [] }
  const name = basename(options.filePath)

  if (options.targets.project) {
    if (options.provenance === undefined) {
      outcome.project = 'skipped'
      outcome.messages.push(`未写入项目产物库：${options.relative} 缺少 provenance；生成产物由产物库管理，不再登记素材台账`)
    } else {
      try {
        await commitProjectArtifact(options.workspaceDir, options.projectId, options.filePath, options.relative, options.provenance)
        outcome.project = 'done'
      } catch (error) {
        outcome.project = 'failed'
        outcome.messages.push(`同步到项目产物库失败：${error instanceof Error ? error.message : String(error)}`)
      }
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
    // 统一入口：只有数字资产管理能接收产物；未接入或未就绪时跳过并给出可操作说明。
    const assets = await requirePlatformAssets(ctx).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error)
      outcome.cloud = 'skipped'
      outcome.messages.push(`未同步到云数字资产，产物已保留在本地：${detail}`)
      return undefined
    })
    if (assets !== undefined) {
      try {
        const uploaded = await assets.upload({ path: options.filePath, filename: name })
        // 外链写回项目台账；项目同步关闭或条目缺失时 attachExternal 返回 null，不影响云端已上传的事实。
        try {
          await attachExternal(options.workspaceDir, options.projectId, options.relative, {
            url: uploaded.url,
            key: String(uploaded.id),
            channel: 'platform',
          })
          outcome.cloud = 'done'
        } catch (ledgerError) {
          // 对象已上传但台账没写回：尽量按对象 key 标记 pending 供重试，绝不留下无记录的已上传对象。
          const pending = await attachExternal(options.workspaceDir, options.projectId, options.relative, {
            key: String(uploaded.id),
            channel: 'platform',
            pending: true,
          }).catch(() => null)
          const detail = ledgerError instanceof Error ? ledgerError.message : String(ledgerError)
          outcome.cloud = 'failed'
          outcome.messages.push(pending?.externalPending === true
            ? `同步到云数字资产：对象已上传（资产 ${String(uploaded.id)}），但台账写回失败，已标记待重试：${detail}`
            : `同步到云数字资产：对象已上传（资产 ${String(uploaded.id)}），但台账写回失败且无法标记重试：${detail}`)
        }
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
  options: { workspaceDir: string; projectId: string; settings: DramaSettings; result: unknown; provenance?: Provenance },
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
        ...(options.provenance === undefined ? {} : { provenance: options.provenance }),
      }),
    })
  }
  return out
}
