import { unlink } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { DramaSettings } from '../types.js'
import {
  ASSET_URL_TTL_SECONDS,
  createAssetUrlSigner,
  uploadAssetExternal,
  type AssetUrlSigner,
  type ExternalUploadResult,
} from '../media/asset-oss.js'
import {
  attachExternal,
  isPresignedChannel,
  listLibrary,
  removeEntry,
  type AssetEntry,
  type AssetLibrary,
} from './library.js'

/** 运行时签名结果；`expiresAt` 是本次签名的绝对过期时间（秒）。 */
export interface ResolvedAssetUrl {
  url: string
  expiresAt: number
}

/**
 * 台账只存 key/通道/过期策略；列表返回前按 key 现签，平台等稳定通道保留已存地址。
 * 通道配置缺失时静默省略 URL，避免一条件失效导致整个列表失败。
 */
export async function signedLibrary(
  ctx: Context,
  settings: DramaSettings,
  workspaceDir: string,
  projectId: string,
): Promise<AssetLibrary> {
  const library = await listLibrary(workspaceDir, projectId)
  const sign = await createAssetUrlSigner(ctx, settings)
  const entries = await Promise.all(
    library.entries.map(entry => withSignedExternalUrl(sign, entry)),
  )
  return { ...library, entries }
}

async function withSignedExternalUrl(sign: AssetUrlSigner, entry: AssetEntry): Promise<AssetEntry> {
  if (!isPresignedChannel(entry.externalChannel) || !entry.externalKey) return entry
  const url = await sign(entry.externalChannel ?? '', entry.externalKey, entry.externalUrlTtl)
  return url ? { ...entry, externalUrl: url } : entry
}

/**
 * 单条台账的现签。预签名通道配置缺失时抛错而不是回退旧地址：
 * 旧地址可能已过期或原本就不该被持久化。
 */
export async function signEntryExternal(
  ctx: Context,
  settings: DramaSettings,
  entry: AssetEntry,
): Promise<ResolvedAssetUrl | null> {
  if (!isPresignedChannel(entry.externalChannel) || !entry.externalKey) return null
  const ttl = entry.externalUrlTtl ?? ASSET_URL_TTL_SECONDS
  const sign = await createAssetUrlSigner(ctx, settings)
  const url = await sign(entry.externalChannel ?? '', entry.externalKey, ttl)
  if (!url) {
    throw new Error(
      `资产外链无法重新签名：${entry.externalChannel} 通道未配置或密钥已失效，`
      + '请到「设置 → 创作 → 资产外链」检查桶与访问密钥',
    )
  }
  return { url, expiresAt: Math.floor(Date.now() / 1000) + ttl }
}

export interface AttachExternalInput {
  ctx: Context
  settings: DramaSettings
  workspaceDir: string
  projectId: string
  entry: AssetEntry
  /** 要上传的本地绝对路径。 */
  filePath: string
  /** 该文件是否由本次流程新建；是则失败时删除。 */
  createdFile?: boolean
  /** 台账条目是否由本次流程新建；是则失败时删除。 */
  createdEntry?: boolean
}

/**
 * 上传对象存储并写回稳定事实；任一步失败都回滚本次流程新建的文件与台账条目，
 * 不留下「台账有、外链无」的半成品。台账条目在等待上传期间被并发的删除/同步移除时
 * 明确报错并走同一套回滚，而不是把已不在台账里的条目当成成功返回。
 */
export async function attachExternalOrRollback(
  input: AttachExternalInput,
): Promise<{ entry: AssetEntry; external: ExternalUploadResult }> {
  try {
    const external = await uploadAssetExternal(input.ctx, input.settings, {
      filePath: input.filePath,
      projectId: input.projectId,
      relative: input.entry.relative,
    })
    const updated = await attachExternal(input.workspaceDir, input.projectId, input.entry.relative, {
      url: external.url,
      key: external.key,
      channel: external.channel,
      ttl: external.ttl,
    })
    if (!updated) {
      throw new Error(
        `台账里已没有 ${input.entry.relative}（可能已被删除）；外链未写回，请重新上传或重新绑定该素材`,
      )
    }
    return { entry: updated, external }
  } catch (error) {
    await rollbackAttach(input)
    throw error
  }
}

/**
 * 回滚是尽力而为：原始错误优先抛出，回滚失败不掩盖它。
 *
 * 只撤本次新建的台账条目（按 id），文件由 `createdFile` 决定；条目仍被其他行引用时
 * 保留文件，避免误删共享素材。
 */
async function rollbackAttach(input: AttachExternalInput): Promise<void> {
  if (input.createdEntry) {
    // 文件去留由下面的 createdFile 决定，这里不顺手删文件。
    await removeEntry(input.workspaceDir, input.projectId, input.entry.id, { deleteFile: false }).catch(() => undefined)
  }
  if (input.createdFile && !await stillLedgered(input.workspaceDir, input.projectId, input.entry.relative)) {
    await unlink(input.filePath).catch(() => undefined)
  }
}

/** 台账里是否还有其他行引用同一相对路径。读不出结果时按「仍被引用」处理，宁可留文件。 */
async function stillLedgered(workspaceDir: string, projectId: string, relative: string): Promise<boolean> {
  try {
    return (await listLibrary(workspaceDir, projectId)).entries.some(entry => entry.relative === relative)
  } catch {
    return true
  }
}
