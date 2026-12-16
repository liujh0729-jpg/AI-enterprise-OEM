/**
 * 平台对接的单一出口：设备注册、心跳、拉任务、任务事件、续租与取消，
 * 全部以 API Key 鉴权（`Authorization: Bearer sk-…` 与 `x-api-key`，走 TLS）。
 *
 * 按「平台已完成」的前提实现完整链路：调用方不拼 URL、不碰 Key 明文；
 * 接口路径集中在 `PLATFORM_ROUTES`，与平台最终路径不一致时只改这里。
 * 本模块不返回、不计算任何积分。
 */
import { aipddPlatformBaseUrl } from './key.js'
import type { EvidenceMeta, TaskCredential } from './evidence.js'

/** 平台接口路径。 */
export const PLATFORM_ROUTES = Object.freeze({
  /** 注册或更新本设备，返回设备 id。 */
  registerDevice: '/shared-tasks/devices',
  /** 修改设备名。 */
  updateDevice: (deviceId: string) => `/shared-tasks/devices/${encodeURIComponent(deviceId)}`,
  /** 上报心跳与 accepting。 */
  heartbeat: (deviceId: string) => `/shared-tasks/devices/${encodeURIComponent(deviceId)}/heartbeat`,
  /** 任务通道连接信息（Redis 地址/口令/键前缀）：平台按 API Key 鉴权下发，用户不填写。 */
  taskChannel: '/shared-tasks/devices/task-channel',
  /** 上报任务事件与用量证据。 */
  taskEvent: (taskId: string) => `/shared-tasks/assignments/${encodeURIComponent(taskId)}/events`,
  /** 续租：长任务执行期间保持租约。 */
  renewLease: (taskId: string) => `/shared-tasks/assignments/${encodeURIComponent(taskId)}/lease`,
  /** 取消：用户停止或任务被撤回时的确认。 */
  cancel: (taskId: string) => `/shared-tasks/assignments/${encodeURIComponent(taskId)}/cancel`,
})

/** 设备注册信息：本机身份 + 能力 + 资源。 */
export interface DeviceRegistration {
  readonly name: string
  readonly machineCodeHash: string
  readonly nodeId: string
  readonly nodeSecret: string
  readonly version: string
  readonly capabilities: readonly string[]
  /** 本机基础信息（主机名、平台、CPU、内存），不含用户凭据。 */
  readonly baseInfo: Record<string, unknown>
  /** 运行中可用的服务与能力描述。 */
  readonly runtimeInfo: Record<string, unknown>
  /** 资源槽：每类能力一个槽，容量为并发数。 */
  readonly resourceSlots: ReadonlyArray<{ slotType: string; resourceKey: string; capacity: number; usedCapacity: number; status: string }>
  /** 证据签名 sidecar 的设备公钥（dev_pub）；未配置 sidecar 时省略。平台用它绑定 nodeId 并验签。 */
  readonly devicePubKey?: string
}

/** 已注册的设备。 */
export interface RegisteredDevice {
  readonly id: string
  readonly name: string
}

/** 一次任务事件。 */
export interface TaskEvent {
  readonly taskId: string
  readonly phase: 'started' | 'finished' | 'failed'
  readonly evidenceMs: number
  readonly detail?: Record<string, unknown>
  /** 平台原始任务凭证：sidecar 签名时原样转发，平台据此核对任务身份。 */
  readonly credential?: TaskCredential
  /** sidecar 采集的证据元数据（指标、产物摘要、日志摘要、采集时间、设备公钥）。 */
  readonly evidenceMeta?: EvidenceMeta
  /** sidecar 对完整证据结构的签名；平台验签失败即判证据无效。 */
  readonly proofSignature?: string
}

/** 平台客户端的失败：带状态码，便于区分鉴权失败与瞬时错误。 */
export class PlatformError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'PlatformError'
  }
}

/** 请求选项：方法、请求体、中止信号。 */
interface CallOptions {
  readonly method?: string
  readonly body?: unknown
  readonly signal?: AbortSignal | undefined
}

/** 单次请求超时：心跳与拉任务应秒回，避免长连接占住循环。 */
const REQUEST_TIMEOUT_MS = 30_000

async function call<T>(key: string, path: string, init: CallOptions = {}): Promise<T> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  const response = await fetch(`${aipddPlatformBaseUrl()}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${key}`,
      'x-api-key': key,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    signal,
    redirect: 'manual',
  })
  if (!response.ok) {
    const detail = await response.text().catch((): string => '')
    throw new PlatformError(`平台返回 HTTP ${response.status}${detail ? `：${detail.slice(0, 200)}` : ''}`, response.status)
  }
  const text = await response.text()
  return (text ? JSON.parse(text) : null) as T
}

/** 平台侧共享算力接口的客户端；只持有所需的 Key，不落盘。 */
export interface PlatformClient {
  register(device: DeviceRegistration, signal?: AbortSignal): Promise<RegisteredDevice>
  rename(deviceId: string, name: string, signal?: AbortSignal): Promise<void>
  heartbeat(deviceId: string, accepting: boolean, signal?: AbortSignal): Promise<void>
  /** 取任务通道连接信息；任务本身经 Redis 队列下发，不再用双向流。 */
  taskChannel(signal?: AbortSignal): Promise<unknown>
  report(event: TaskEvent, signal?: AbortSignal): Promise<void>
  renewLease(taskId: string, signal?: AbortSignal): Promise<void>
  cancel(taskId: string, signal?: AbortSignal): Promise<void>
}

/**
 * 用 API Key 创建平台客户端。
 * @param key - 用户配置的 AIPDD API Key（只在内存中使用）。
 * @returns 客户端。
 */
export function createPlatformClient(key: string): PlatformClient {
  return {
    register: (device, signal) => call<RegisteredDevice>(key, PLATFORM_ROUTES.registerDevice, { method: 'POST', body: device, signal }),
    rename: async (deviceId, name, signal) => {
      await call<null>(key, PLATFORM_ROUTES.updateDevice(deviceId), { method: 'PUT', body: { name }, signal })
    },
    heartbeat: async (deviceId, accepting, signal) => {
      await call<null>(key, PLATFORM_ROUTES.heartbeat(deviceId), { method: 'POST', body: { accepting }, signal })
    },
    taskChannel: (signal) => call<unknown>(key, PLATFORM_ROUTES.taskChannel, { signal }),
    report: async (event, signal) => {
      await call<null>(key, PLATFORM_ROUTES.taskEvent(event.taskId), { method: 'POST', body: event, signal })
    },
    renewLease: async (taskId, signal) => {
      await call<null>(key, PLATFORM_ROUTES.renewLease(taskId), { method: 'POST', body: {}, signal })
    },
    cancel: async (taskId, signal) => {
      await call<null>(key, PLATFORM_ROUTES.cancel(taskId), { method: 'POST', body: {}, signal })
    },
  }
}
