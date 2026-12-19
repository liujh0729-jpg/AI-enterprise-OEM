/**
 * AWBot 平台线上知识库连接器。
 *
 * - 登录态来自设备绑定：读 <DSH_HOME>/awbotdsh-link/link.json 的 baseUrl 与 userToken，
 *   与多维表格、api-link 共用同一凭据，不再单独保存账号密码或平台令牌。
 * - `enabled` 是用户开关：关闭时线上工具直接拒绝，不发任何请求。
 * - 本地偏好与同步统计：<DSH_HOME>/awbotdsh-kb/online.json（0600）。
 */
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { list, record, records, strOf, text, num } from './narrow.js'
import { isBound, readDeviceBinding, type DeviceBinding } from '../shared/device-binding.ts'

/** 把任意错误收口成一行可展示的原因。 */
function reasonOf (error: unknown): string {
  if (error instanceof Error) return error.message || String(error)
  return typeof error === 'string' ? error : JSON.stringify(error)
}

/** online.json 只存本地偏好与同步统计；登录态来自设备绑定。 */
export interface OnlineKbState {
  enabled: boolean
  spaceId: number
  spaceName: string
  syncedAt: string
  syncStats: { pages: number; memories: number; entities: number; written: number }
  serviceSyncedAt: string
  serviceDir: string
  serviceStats: { topics: number; systems: number; items: number; bytes: number }
}

const EMPTY: OnlineKbState = {
  enabled: false,
  spaceId: 0,
  spaceName: '',
  syncedAt: '',
  syncStats: { pages: 0, memories: 0, entities: 0, written: 0 },
  serviceSyncedAt: '',
  serviceDir: '',
  serviceStats: { topics: 0, systems: 0, items: 0, bytes: 0 },
}

export class OnlineKb {
  private state: OnlineKbState = { ...EMPTY }
  private binding: DeviceBinding = { baseUrl: '', userToken: '', username: '', siteName: '', hostToken: '' }

  constructor(private readonly home: string) {}

  /** 读取当前的设备绑定（每次调用前刷新，绑定在「账号与余额」改变后立即生效）。 */
  private async bound(): Promise<DeviceBinding> {
    this.binding = await readDeviceBinding()
    return this.binding
  }

  private get file(): string {
    return join(this.home, 'awbotdsh-kb', 'online.json')
  }

  async init(): Promise<void> {
    let saved: Record<string, unknown> = {}
    try {
      const parsed: unknown = JSON.parse(await readFile(this.file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = record(parsed)
    } catch {
      saved = {}
    }
    this.state = {
      ...EMPTY,
      enabled: Boolean(saved.enabled),
      spaceId: num(saved.spaceId),
      spaceName: strOf(saved.spaceName),
      syncedAt: strOf(saved.syncedAt),
      syncStats: { ...EMPTY.syncStats, ...record(saved.syncStats) },
      serviceSyncedAt: strOf(saved.serviceSyncedAt),
      serviceDir: strOf(saved.serviceDir),
      serviceStats: { ...EMPTY.serviceStats, ...record(saved.serviceStats) },
    }
  }

  private async persist(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    await writeFile(this.file, JSON.stringify(this.state, null, 2), { mode: 0o600 })
    await chmod(this.file, 0o600).catch(() => undefined)
  }

  /** 面板状态：连接与否取决于设备绑定，本地偏好与同步统计来自 online.json。 */
  async status(spaces?: unknown[]) {
    const binding = await this.bound()
    return {
      enabled: this.state.enabled,
      bound: isBound(binding),
      baseUrl: binding.baseUrl,
      username: binding.username,
      connected: isBound(binding),
      spaceId: this.state.spaceId,
      spaceName: this.state.spaceName,
      syncedAt: this.state.syncedAt,
      syncStats: this.state.syncStats,
      serviceSyncedAt: this.state.serviceSyncedAt,
      serviceDir: this.state.serviceDir,
      serviceStats: this.state.serviceStats,
      spaces: spaces || [],
    }
  }

  async save(input: { enabled?: unknown; spaceId?: unknown }): Promise<unknown> {
    if (input.enabled !== undefined) this.state.enabled = Boolean(input.enabled)
    if (input.spaceId !== undefined) {
      const spaceId = Math.max(0, Math.floor(num(input.spaceId)))
      if (spaceId !== this.state.spaceId) {
        this.state.syncedAt = ''
        this.state.syncStats = { ...EMPTY.syncStats }
      }
      this.state.spaceId = spaceId
      this.state.spaceName = ''
    }
    await this.persist()
    return this.status()
  }

  private async call(pathname: string, init: RequestInit = {}): Promise<unknown> {
    const binding = await this.bound()
    if (!isBound(binding)) throw new Error('设备尚未绑定：请先在「设置 → 账号与余额」完成设备绑定')
    const res = await fetch(`${binding.baseUrl}${pathname}`, {
      ...init,
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${binding.userToken}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...record(init.headers),
      },
      signal: AbortSignal.timeout(30000),
    })
    const parsed: unknown = await res.json().catch(() => null)
    const data = record(parsed)
    if (res.status === 401) throw new Error('设备绑定已失效：请到「设置 → 账号与余额」重新绑定')
    if (!res.ok) {
      const reason = text(data.message) || text(data.error)
      throw new Error(reason ? `平台返回：${reason}` : `平台返回 HTTP ${res.status}`)
    }
    if (typeof data.code === 'number' && data.code !== 0) {
      const reason = text(data.message)
      throw new Error(reason ? `平台返回：${reason}` : '平台知识库请求失败')
    }
    return parsed && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed
  }

  async listSpaces(): Promise<Record<string, unknown>[]> {
    return records(await this.call('/api/backend/enterprise/kb/spaces'))
  }

  /** 当前平台账号身份（用于判断企业/服务商内部共享范围）。 */
  async me(): Promise<Record<string, unknown>> {
    return record(await this.call('/api/backend/enterprise/me'))
  }

  /** 可见知识空间下的页面列表（内部共享知识库同步用，可分页）。 */
  async listPages(spaceId: number, page = 1, pageSize = 200): Promise<Record<string, unknown>> {
    const params = new URLSearchParams({ spaceId: String(spaceId), page: String(page), pageSize: String(pageSize) })
    return record(await this.call(`/api/backend/enterprise/kb/pages?${params.toString()}`))
  }

  /** 写入平台知识页（把选中本地知识分享到组织内部知识库）。 */
  async writePage(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await this.call('/api/backend/enterprise/kb/pages/write', {
      method: 'POST',
      body: JSON.stringify(body),
    })
    return record(response)
  }

  /** 创建知识空间（首次内部分享时自动建 ORG 空间）。 */
  async createSpace(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await this.call('/api/backend/enterprise/kb/spaces/create', {
      method: 'POST',
      body: JSON.stringify(body),
    })
    return record(response)
  }

  /** 平台知识库文件字节（知识中心同步用）。 */
  async platformFile(itemId: number): Promise<Buffer> {
    return this.downloadItem(itemId)
  }

  private async ensureSpace(): Promise<number> {
    if (this.state.spaceId) return this.state.spaceId
    const spaces = await this.listSpaces()
    if (!spaces.length) throw new Error('平台上还没有可用的知识库空间')
    const first = record(spaces[0])
    this.state.spaceId = num(first.id)
    this.state.spaceName = strOf(first.name)
    await this.persist()
    return this.state.spaceId
  }

  private ensureEnabled(): void {
    if (!this.state.enabled) throw new Error('线上知识库未开启：到「设置 → 知识库」打开开关')
  }

  private failure(code: string, message: string): Error {
    return Object.assign(new Error(message), { code })
  }

  /**
   * 一键同步：先验证设备绑定，再把平台侧 Agent 记忆提炼进当前空间，
   * 记录页数与记忆统计；成功后自动开启线上分支。
   */
  async sync(): Promise<unknown> {
    const binding = await this.bound()
    if (!binding.baseUrl || !binding.userToken) {
      throw this.failure('DEVICE_UNBOUND', '设备尚未绑定：请先到「设置 → 账号与余额」用平台生成的配对码完成设备绑定')
    }
    const spaceId = await this.ensureSpace()
    let consolidated: Record<string, unknown>
    try {
      consolidated = record(await this.call('/api/backend/enterprise/kb/consolidate', {
        method: 'POST',
        body: JSON.stringify({ spaceId, limit: 100 }),
      }))
    } catch (error) {
      // 提炼这一步会调用平台侧 AI 模型；失败时指明是平台模型的问题，并给出该检查的配置项。
      throw this.failure('CONSOLIDATE_FAILED', `平台记忆提炼失败（该步骤由平台侧 AI 模型完成），原始信息：${reasonOf(error)}。请在平台后台检查 AI 模型配置：默认文本模型是否已选择、渠道密钥是否有效、账户额度是否充足。`)
    }
    const pages = record(await this.call(`/api/backend/enterprise/kb/pages?spaceId=${spaceId}&page=1&pageSize=1`))
    const listedPages = list(pages.items)
    const rawTotal = pages.total
    const total = rawTotal === undefined || rawTotal === null ? listedPages.length || 0 : Number(rawTotal) || 0
    this.state.enabled = true
    this.state.syncedAt = new Date().toISOString()
    this.state.syncStats = {
      pages: total,
      memories: num(consolidated.eventsScanned),
      entities: num(consolidated.entitiesUpdated),
      written: list(consolidated.pagesWritten).length,
    }
    const spaces = await this.listSpaces().catch(() => [])
    await this.persist()
    return { ...await this.status(spaces), spaceId }
  }

  async readPage(pageId: number): Promise<Record<string, unknown>> {
    this.ensureEnabled()
    const id = Math.max(0, Math.floor(num(pageId)))
    if (!id) throw new Error('线上知识页 ID 无效')
    return record(await this.call(`/api/backend/enterprise/kb/pages/${id}`))
  }

  async search(query: string, topK = 8): Promise<unknown> {
    this.ensureEnabled()
    const spaceId = await this.ensureSpace()
    const params = new URLSearchParams({
      spaceId: String(spaceId),
      q: strOf(query).slice(0, 200),
      topK: String(Math.max(1, Math.min(20, Math.floor(topK) || 8))),
    })
    const data = await this.call(`/api/backend/enterprise/kb/search?${params.toString()}`)
    return { spaceId, query, result: data }
  }

  async ask(question: string): Promise<unknown> {
    this.ensureEnabled()
    const spaceId = await this.ensureSpace()
    const data = await this.call('/api/backend/enterprise/kb/ask', {
      method: 'POST',
      body: JSON.stringify({ spaceId, question: strOf(question).slice(0, 2000) }),
    })
    return { spaceId, question, result: data }
  }

  /** 平台知识库服务目录：主题 / 知识体系 / 文件条目（需已完成设备绑定）。 */
  async serviceManifest(): Promise<Record<string, unknown>> {
    return record(await this.call('/api/backend/enterprise/kb-service/manifest'))
  }

  /**
   * 下载平台知识库服务内容到本机：按「主题 / 知识体系 / 文件名」落盘。
   * 只要求设备绑定；是否开启线上检索开关不影响显式下载。
   */
  async downloadServices(): Promise<unknown> {
    const manifest = await this.serviceManifest()
    const topics = records(manifest.topics)
    const root = join(this.home, 'awbotdsh-kb', 'services')
    let systems = 0
    let items = 0
    let bytes = 0
    for (const topic of topics) {
      const topicName = segment(topic.name, `topic-${num(topic.id)}`)
      for (const system of records(topic.systems)) {
        systems += 1
        const systemName = segment(system.name, `system-${num(system.id)}`)
        for (const item of records(system.items)) {
          const itemId = num(item.id)
          if (!itemId) continue
          const fileName = segment(item.fileName || item.title, `item-${itemId}`)
          const bytesOfItem = await this.downloadItem(itemId)
          const target = join(root, topicName, systemName, fileName)
          await mkdir(dirname(target), { recursive: true })
          await writeFile(target, bytesOfItem)
          items += 1
          bytes += bytesOfItem.byteLength
        }
      }
    }
    this.state.serviceSyncedAt = new Date().toISOString()
    this.state.serviceDir = root
    this.state.serviceStats = { topics: topics.length, systems, items, bytes }
    await this.persist()
    const spaces = await this.listSpaces().catch(() => [])
    return {
      ...await this.status(spaces),
      serviceDir: root,
      serviceStats: this.state.serviceStats,
    }
  }

  private async downloadItem(itemId: number): Promise<Buffer> {
    const binding = await this.bound()
    if (!isBound(binding)) throw new Error('设备尚未绑定：请先在「设置 → 账号与余额」完成设备绑定')
    const res = await fetch(`${binding.baseUrl}/api/backend/enterprise/kb-service/items/${itemId}/file`, {
      headers: { authorization: `Bearer ${binding.userToken}` },
      signal: AbortSignal.timeout(120000),
    })
    if (res.status === 401) throw new Error('设备绑定已失效：请到「设置 → 账号与余额」重新绑定')
    if (!res.ok) {
      const data = record(await res.json().catch(() => null))
      throw new Error(text(data.message) || text(data.error) || `平台返回 HTTP ${res.status}`)
    }
    return Buffer.from(await res.arrayBuffer())
  }
}

/** 路径段只保留安全字符，避免平台侧名称带出目录穿越。 */
function segment(raw: unknown, fallback: string): string {
  const value = strOf(raw)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+$/, '')
    .trim()
    .slice(0, 120)
  return value || fallback
}
