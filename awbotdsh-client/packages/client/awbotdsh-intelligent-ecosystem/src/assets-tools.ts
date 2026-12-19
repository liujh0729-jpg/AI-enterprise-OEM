/**
 * P2P 资产网络下载的 Agent 工具面。
 *
 * 下载本体由 `AssetsService.networkDownload` 承担：按 DHT 记录向成员节点分片取数，
 * 逐片与整包都校验 SHA-256，失败换源重试，并且只写本机插件下载目录。
 * 本模块只做参数边界（哈希、版本、落盘目录）、结果归一化与可行动错误；
 * 宿主未暴露该能力时返回可行动错误，不阻断其它资产工具。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/assets/tools
 */
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { assetsRoot } from './assets-service.ts'

/** 工具名：沿用 `intelligent_work_` 前缀，模型在资产域内一眼可辨。 */
export const ASSET_NETWORK_DOWNLOAD_TOOL = 'intelligent_work_asset_network_download'

/** `networkDownload` 的入参，与 `AssetsService.networkDownload` 对齐。 */
export interface AssetNetworkDownloadInput {
  /** 文件内容的 64 位十六进制 SHA-256。 */
  fileSha256: string
  /** 正整数版本号；省略时取成员公布的最高版本。 */
  version?: number
  /** 已解析到插件下载目录内的绝对路径；省略时由下载器按文件名生成。 */
  destination?: string
}

/** 宿主暴露的 P2P 网络下载能力。 */
export type AssetNetworkDownload = (input: AssetNetworkDownloadInput) => Promise<unknown>

const SHA256_HEX = /^[0-9a-f]{64}$/
const UNAVAILABLE = '当前宿主未提供 P2P 资产网络下载能力：请升级本插件，或先在「智慧生态 → 数字资产」用分享链接下载。'

function json(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: json(value) }],
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function numberOf(value: unknown): number {
  const parsed = Math.floor(Number(value) || 0)
  return parsed > 0 ? parsed : 0
}

/** 插件下载目录：与 `DriveStore` 的默认落盘位置同一根（`$DSH_HOME/<DATA_DIR>/assets/downloads`）。 */
function downloadRoot(): string {
  return join(assetsRoot(), 'downloads')
}

/**
 * 从服务实例上探测网络下载能力。
 * 老版本宿主没有该方法时返回 null，由工具给出可行动错误，而不是让注册失败。
 */
export function networkDownloadOf(service: object): AssetNetworkDownload | null {
  const candidate = (service as { networkDownload?: unknown }).networkDownload
  if (typeof candidate !== 'function') return null
  const download = candidate as AssetNetworkDownload
  return input => download.call(service, input)
}

/** 把底层错误补成模型可执行的下一步；未识别的错误原样返回。 */
function actionable(message: string): string {
  const detail = message.trim() || '未知错误'
  if (/尚未启动|未启动|not started|unavailable|no dht/i.test(detail)) {
    return `${detail}（P2P 共享网络未就绪：先在「智慧生态 → 设置」开启共享大数据网络，等节点上线后重试。）`
  }
  if (/未找到|没有成员|no peers|not found|no active/i.test(detail)) {
    return `${detail}（没有成员正在做种该文件：核对 fileSha256 与 version，或稍后重试。）`
  }
  if (/sha|hash|校验|mismatch|corrupt/i.test(detail)) {
    return `${detail}（分片或整包 SHA-256 校验未通过：临时文件已丢弃，请重试；持续失败说明来源数据已损坏。）`
  }
  return detail
}

/** 落盘路径只允许在插件下载目录内：拒绝绝对路径与任何向上跳出的相对路径。 */
function destinationOf(value: unknown): { path?: string; error?: string } {
  // 省略或空串都按“交给下载器自己取名”处理；类型越界由工具 schema 拒绝。
  if (value === undefined || value === '') return {}
  const raw = textOf(value)
  const root = resolve(downloadRoot())
  const target = resolve(root, raw)
  const scope = relative(root, target)
  // `..` 只按完整路径段拒绝：`..notes/a.bin` 仍落在下载目录内，不能被误伤。
  if (!scope || scope === '..' || scope.startsWith(`..${sep}`) || isAbsolute(scope)) {
    return { error: `destination 只允许插件下载目录内的相对路径，收到：${raw.slice(0, 200)}` }
  }
  // 下载器按 process.cwd() 解析相对路径，这里先解析成目录内绝对路径，落点才真正被限制住。
  return { path: target }
}

/**
 * 资产网络下载工具：入参校验、能力探测、结果归一化（path/sha256/bytes/pieces/endpoint）。
 * @param service 数字资产服务实例（`AssetsService`）；缺少 `networkDownload` 时工具返回可行动错误。
 */
export function assetNetworkDownloadTools(service: object): ToolDefinition[] {
  return [
    defineTool({
      name: ASSET_NETWORK_DOWNLOAD_TOOL,
      description: '从 P2P 成员节点按 DHT 记录分片下载资产文件：逐片校验 SHA-256、下载完成后校验整包 SHA-256，来源失败自动换源重试，只写本机插件下载目录、不上传任何字节。中文：必填 fileSha256（64 位十六进制），version 与 destination 可选（destination 只允许下载目录内的路径）；返回 path/sha256/bytes/pieces/endpoint。英文：Download an asset from P2P members by DHT record with per-piece and whole-file SHA-256 verification, retrying another source on failure, writing only inside the local plugin download directory.',
      parameters: {
        fileSha256: { type: 'string' as const, required: true, description: '文件内容的 64 位十六进制 SHA-256：取「数字资产」搜索结果的 fileSha256，或分享信息里的 version.sha256。' },
        version: { type: 'integer' as const, description: '可选：正整数版本号；省略时取成员公布的最高版本。' },
        destination: { type: 'string' as const, description: '可选：插件下载目录内的相对路径（如 reports/q3.pdf），工具会解析为该目录内的绝对路径；绝对路径与跳出下载目录的路径会被拒绝。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>): Promise<JsonValue> => {
        const fileSha256 = textOf(args.fileSha256).toLowerCase()
        if (!SHA256_HEX.test(fileSha256)) {
          return jsonValue({ ok: false, error: 'fileSha256 必须是 64 位十六进制内容哈希：先在「数字资产」搜索或在分享信息里拿到 fileSha256 再重试。' })
        }
        let version: number | undefined
        if (args.version !== undefined) {
          version = Math.floor(Number(args.version))
          if (!Number.isInteger(version) || version <= 0) {
            return jsonValue({ ok: false, error: 'version 必须是正整数；不确定版本时直接省略该参数。' })
          }
        }
        const destination = destinationOf(args.destination)
        if (destination.error) return jsonValue({ ok: false, error: destination.error })
        const download = networkDownloadOf(service)
        if (!download) return jsonValue({ ok: false, error: UNAVAILABLE })
        const request: AssetNetworkDownloadInput = {
          fileSha256,
          ...(version === undefined ? {} : { version }),
          ...(destination.path === undefined ? {} : { destination: destination.path }),
        }
        try {
          const raw = recordOf(await download(request))
          const path = textOf(raw.path)
          const failure = textOf(raw.error)
          if (raw.ok === false || !path) {
            return jsonValue({ ok: false, error: actionable(failure || '下载未完成：成员没有返回落地文件路径。') })
          }
          return jsonValue({
            ok: true,
            path,
            sha256: textOf(raw.sha256) || textOf(raw.fileSha256) || fileSha256,
            bytes: numberOf(raw.bytes),
            pieces: numberOf(raw.pieces ?? raw.completed),
            endpoint: textOf(raw.endpoint),
          })
        } catch (error) {
          return jsonValue({ ok: false, error: actionable(error instanceof Error ? error.message : String(error)) })
        }
      },
    }),
  ]
}
