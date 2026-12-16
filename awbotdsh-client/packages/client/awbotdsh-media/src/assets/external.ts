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
import { projectDir } from '../store.js'

/** 运行时签名结果；`expiresAt` 是本次签名的绝对过期时间（秒）。 */
export interface ResolvedAssetUrl {
  url: string
  expiresAt: number
}

/**
 * 台账只存 key/通道/过期策略；列表返回前按 key 现签，平台等稳定通道保留已存地址。
 * 旧对象存储条目的签名器不可用时保留条目、省略 URL，并记一条可操作警告，
 * 避免一条件失效导致整个列表失败，也不把失败静默吞掉。
 */
export async function signedLibrary(
  ctx: Context,
  settings: DramaSettings,
  workspaceDir: string,
  projectId: string,
): Promise<AssetLibrary> {
  const library = await listLibrary(workspaceDir, projectId)
  const sign = createAssetUrlSigner(ctx, settings)
  const entries = await Promise.all(
    library.entries.map(entry => withSignedExternalUrl(sign, entry, ctx)),
  )
  return { ...library, entries }
}

async function withSignedExternalUrl(sign: AssetUrlSigner, entry: AssetEntry, ctx: Context): Promise<AssetEntry> {
  // 待重试的条目只有 key、没有可信外链：不签名，界面按「未绑定」展示。
  if (entry.externalPending === true) return entry
  // 平台通道是稳定地址，已存的外链原样保留，不需要签名器。
  if (!isPresignedChannel(entry.externalChannel) || !entry.externalKey) return entry
  try {
    const url = await sign(entry.externalChannel ?? '', entry.externalKey, entry.externalUrlTtl)
    return url ? { ...entry, externalUrl: url } : entry
  } catch (error) {
    ctx.logger.warn(
      `素材 ${entry.relative} 的外链无法读取：${error instanceof Error ? error.message : String(error)}`,
    )
    return entry
  }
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
  const sign =  createAssetUrlSigner(ctx, settings)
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
 * 对象上传成功、台账写回失败时的补偿结果：
 * - `removed`：本次新建的条目/文件已撤掉；
 * - `pending`：既有条目保留 key 并标记待重试（没有可信外链）；
 * - `none`：补偿本身也没能落盘，调用方必须按「对象已上传、台账未记录」处理。
 */
export type AttachCompensation = 'removed' | 'pending' | 'none'

/** 外链写回失败，并带上补偿结果：调用方不能把它当成「什么都没发生」。 */
export class ExternalAttachError extends Error {
  constructor(
    message: string,
    /** 已上传的对象；上传本身失败时为 null。 */
    readonly external: ExternalUploadResult | null,
    readonly compensation: AttachCompensation,
    /** 补偿后留在台账里的条目；没有条目时为 null。 */
    readonly pendingEntry: AssetEntry | null,
    cause: unknown,
  ) {
    super(message, { cause })
    this.name = 'ExternalAttachError'
  }
}

/**
 * 上传对象存储并写回稳定事实；任一步失败都回滚本次流程新建的文件与台账条目，
 * 不留下「台账有、外链无」的半成品。台账条目在等待上传期间被并发的删除/同步移除时
 * 明确报错并走同一套回滚，而不是把已不在台账里的条目当成成功返回。
 *
 * 对象已上传但台账写回失败时：本次新建的行整条回滚；既有行保留 key 并标记 pending
 * （没有可信外链），而不是留下一条看似有效的空外链。补偿结果随 `ExternalAttachError`
 * 返回，补偿落盘失败时如实报告 `none`，不假装成功。平台服务只暴露上传与状态，
 * 无法远程删除已上传对象，因此不假装做过对象回滚。
 */
export async function attachExternalOrRollback(
  input: AttachExternalInput,
): Promise<{ entry: AssetEntry; external: ExternalUploadResult }> {
  const reused = await finalizePending(input)
  if (reused) return reused
  let external: ExternalUploadResult | undefined
  try {
    external = await uploadAssetExternal(input.ctx, {
      filePath: input.filePath,
      projectId: input.projectId,
      relative: input.entry.relative,
      rootDir: projectDir(input.workspaceDir, input.projectId),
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
    const message = error instanceof Error ? error.message : String(error)
    // 上传本身失败：没有已上传对象，只需撤本次新建的文件与条目。
    if (external === undefined) {
      await rollbackCreated(input)
      throw new ExternalAttachError(message, null, await settled(input), null, error)
    }
    const { compensation, pendingEntry } = await compensate(input, external)
    throw new ExternalAttachError(message, external, compensation, pendingEntry, error)
  }
}

/** 上传前失败的回滚结果：本次条目已不在台账即为 `removed`，否则是 `none`。 */
async function settled(input: AttachExternalInput): Promise<AttachCompensation> {
  return await stillLedgered(input.workspaceDir, input.projectId, input.entry.relative) ? 'none' : 'removed'
}

/**
 * 对象已上传、台账未写回时的补偿：本次新建的行整条回滚；既有行标记 pending 供重试。
 *
 * 每次尝试都重读台账，所以并发删除、重复重试都不会留下半条目：pending 只写 key/通道，
 * 不写 URL；重试成功由 `attachExternal` 覆盖同一条目（按相对路径，天然幂等）。
 */
async function compensate(
  input: AttachExternalInput,
  external: ExternalUploadResult,
): Promise<{ compensation: AttachCompensation; pendingEntry: AssetEntry | null }> {
  if (input.createdEntry) {
    await rollbackCreated(input)
    const stillThere = await stillLedgered(input.workspaceDir, input.projectId, input.entry.relative)
    return { compensation: stillThere ? 'none' : 'removed', pendingEntry: null }
  }
  // 既有行：只标 pending，不新建、不删除条目；文件通常不属于本次流程。
  const pendingEntry = await attachExternal(input.workspaceDir, input.projectId, input.entry.relative, {
    key: external.key,
    channel: external.channel,
    pending: true,
  }).catch(() => null)
  if (input.createdFile && !await stillLedgered(input.workspaceDir, input.projectId, input.entry.relative)) {
    await unlink(input.filePath).catch(() => undefined)
  }
  return pendingEntry?.externalPending === true
    ? { compensation: 'pending', pendingEntry }
    : { compensation: 'none', pendingEntry: null }
}

/**
 * 重试既有 pending 条目：对象已上传过（key 由内容派生，重复上传落同一 key），
 * 只补写台账，不再重新上传。台账里已没有该条目时返回 null，走正常上传流程。
 */
async function finalizePending(
  input: AttachExternalInput,
): Promise<{ entry: AssetEntry; external: ExternalUploadResult } | null> {
  const channel = input.entry.externalChannel
  const key = input.entry.externalKey
  if (input.entry.externalPending !== true || !key || !isPresignedChannel(channel)) return null
  const presigned = channel as ExternalUploadResult['channel']
  const url = await createAssetUrlSigner(input.ctx, input.settings)(presigned, key, input.entry.externalUrlTtl)
    .catch(() => null)
  if (!url) return null
  const ttl = input.entry.externalUrlTtl ?? ASSET_URL_TTL_SECONDS
  const external: ExternalUploadResult = { url, key, channel: presigned, ttl }
  const updated = await attachExternal(input.workspaceDir, input.projectId, input.entry.relative, {
    url,
    key,
    channel: presigned,
    ttl,
  })
  if (!updated) return null
  return { entry: updated, external }
}
/**
 * 撤掉本次新建的台账条目与文件；尽力而为，失败不掩盖原始错误。
 *
 * 只删本次条目（按 id），文件还要求 `createdFile` 且没有被其他行引用，
 * 避免误删共享素材。
 */
async function rollbackCreated(input: AttachExternalInput): Promise<void> {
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
