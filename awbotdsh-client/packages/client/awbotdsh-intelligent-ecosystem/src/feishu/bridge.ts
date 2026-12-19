/**
 * 产品桥接：把 FeishuService 映射为 products.ts 使用的 `FeishuBridge` 接口。
 * 只做结构适配与结果提取；不复制任何权限/确认逻辑。
 */
import type { FeishuOperationResult, FeishuService } from './service.ts'
import type {
  FeishuBridge,
  FeishuBridgePublishMarkdownInput,
  FeishuBridgePublishMarkdownResult,
  FeishuBridgeSendTextInput,
  FeishuBridgeSendTextResult,
  FeishuBridgeUploadFileInput,
  FeishuBridgeUploadFileResult,
} from './products.ts'

function findString(raw: unknown, keys: readonly string[], depth = 0): string {
  if (depth > 5 || raw === null || raw === undefined) return ''
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const found = findString(item, keys, depth + 1)
      if (found) return found
    }
    return ''
  }
  if (typeof raw !== 'object') return ''
  const row = raw as Record<string, unknown>
  for (const key of keys) {
    const value = row[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  for (const value of Object.values(row)) {
    const found = findString(value, keys, depth + 1)
    if (found) return found
  }
  return ''
}

function bridgeUrl(data: unknown): string {
  const url = findString(data, ['url', 'doc_url', 'document_url', 'web_url', 'open_url', 'message_url', 'link'])
  return /^https?:\/\//i.test(url) ? url : ''
}

function bridgeToken(data: unknown): string {
  return findString(data, ['document_id', 'documentId', 'obj_token', 'objToken', 'file_token', 'fileToken', 'token'])
}

function failureOf(result: FeishuOperationResult): string {
  return result.error || result.hint || result.code || '飞书操作失败 / Feishu operation failed'
}

function mapOpResult<T extends { ok: boolean; url?: string; token?: string; error?: string }>(
  result: FeishuOperationResult,
  base: Omit<T, 'ok'>,
): T {
  if (!result.ok) return { ...base, ok: false, error: failureOf(result) } as T
  const url = bridgeUrl(result.data)
  const token = bridgeToken(result.data)
  return {
    ...base,
    ok: true,
    ...(url ? { url } : {}),
    ...(token ? { token } : {}),
  } as T
}

/** 用真实 FeishuService 构造产品发布桥。 */
export function createFeishuBridge(service: FeishuService): FeishuBridge {
  return {
    async isConfigured(): Promise<boolean> {
      try {
        return (await service.status()).configured
      } catch {
        return false
      }
    },
    async sendText(input: FeishuBridgeSendTextInput): Promise<FeishuBridgeSendTextResult> {
      const chatId = input.chatId?.trim() ?? ''
      const userId = input.userId?.trim() ?? ''
      if (Boolean(chatId) === Boolean(userId)) {
        return { ok: false, error: '发送消息需要 chatId 或 userId（二选一） / Send requires chatId or userId' }
      }
      try {
        const result = await service.sendTextMessage({
          text: input.text,
          ...(chatId ? { chatId } : {}),
          ...(userId ? { userId } : {}),
          ...(input.identity ? { as: input.identity } : {}),
          ...(input.confirm !== undefined ? { confirm: input.confirm } : {}),
        })
        const mapped = mapOpResult<FeishuBridgeSendTextResult>(result, {})
        if (!mapped.ok) return mapped
        return 'url' in mapped ? mapped : { ok: true }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
    async publishMarkdown(input: FeishuBridgePublishMarkdownInput): Promise<FeishuBridgePublishMarkdownResult> {
      try {
        const result = await service.publishMarkdownDoc({
          title: input.title,
          markdown: input.markdown,
          ...(input.folderToken ? { folderToken: input.folderToken } : {}),
          confirm: true,
        })
        const mapped = mapOpResult<FeishuBridgePublishMarkdownResult>(result, {})
        if (!mapped.ok) return mapped
        return {
          ok: true,
          ...(mapped.url ? { url: mapped.url } : {}),
          ...(mapped.token ? { token: mapped.token } : {}),
        }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
    async uploadFile(input: FeishuBridgeUploadFileInput): Promise<FeishuBridgeUploadFileResult> {
      try {
        const result = await service.uploadFile({
          name: input.name,
          ...(input.path ? { path: input.path } : {}),
          ...(input.base64 ? { base64: input.base64 } : {}),
          ...(input.mime ? { mime: input.mime } : {}),
          confirm: true,
        })
        const mapped = mapOpResult<FeishuBridgeUploadFileResult>(result, {})
        if (!mapped.ok) return mapped
        return {
          ok: true,
          ...(mapped.url ? { url: mapped.url } : {}),
          ...(mapped.token ? { token: mapped.token } : {}),
        }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}

