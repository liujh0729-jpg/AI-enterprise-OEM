import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { DeviceTokenVault } from './vault.js'
import { ipv6GateFailure, type SmallWorldIpv6Gate } from './ipv6-gate.js'
import { createPetAdapter } from './pet-adapter.js'
import { TaskBridge, type TaskHost } from './task-bridge.js'
import { TaskBridgeFileStore } from './task-bridge-store.js'

import { SupplyService } from './supply/service.js'
import { dispatchSupplyAction } from './supply/routes.js'

export interface SmallWorldRuntime {
  init(): Promise<SmallWorldRuntime>
  status(): unknown
  pair(code: string, name: string): Promise<unknown>
  open(): Promise<unknown>
  close(): Promise<unknown>
  setVisibility(value: string): Promise<unknown>
  backup(destination: string, password: string): Promise<unknown>
  restoreInspect(filename: string, password: string): Promise<unknown>
  restore(filename: string, password: string, confirmation: string): Promise<unknown>
  network(): Promise<unknown>
  listChats(input: Record<string, unknown>): unknown
  listPendingComments(): unknown
  social(action: string, input?: Record<string, unknown>): Promise<unknown>
  themes(): unknown
  setTheme(id: string): unknown
  importTheme(content: string): unknown
  themeTemplate(): unknown
  startLive(options?: Record<string, unknown>): Promise<unknown>
  stopLive(sessionId?: string): Promise<unknown>
  liveAccess(): Promise<{ token: string; port: number }>
  obsSetup(input?: { host?: string }): unknown
  whipState(): unknown
  whipStop(): unknown
  exportSource(destination: string): Promise<unknown>
  shutdown(): Promise<void>
}

export interface SmallWorldContent {
  id: string
  kind: string
  title: string
  body: string
  visibility: string
  updated_at: number
}

export interface SmallWorldFile {
  id: string
  size: number
  mime: string
  created_at: number
}

export interface SmallWorldChannel {
  id: string
  name: string
  icon: string | null
  custom: number
}

export interface SmallWorldChatThread {
  id: string
  kind: string
  message_count: number
  last_message_at: number | null
}

export interface SmallWorldHome {
  name: string
  visibility: string
  contents: SmallWorldContent[]
  gallery: SmallWorldContent[]
  files: SmallWorldFile[]
  channels: SmallWorldChannel[]
  chats: SmallWorldChatThread[]
  live: { active?: boolean; mode?: string | null; supported?: boolean; message?: string }
}

type RuntimeStore = {
  setting(key: string, fallback?: string): string | null
  setSetting(key: string, value: string): void
  list(kind: string): SmallWorldContent[]
  db: { prepare(sql: string): { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown } }
}

type NetworkReport = {
  globalAddresses?: unknown
  preferredAddress?: unknown
}

type RuntimeWithStore = SmallWorldRuntime & {
  store: RuntimeStore
  room?: { status?: SmallWorldHome['live'] }
  live?: { status?: SmallWorldHome['live'] }
}

const RUNTIME_ROOT = new URL('../runtime/', import.meta.url)
const DATA_DIR = process.env.AWBOT_SMALL_WORLD_DATA_DIR || path.join(process.env.APPDATA || process.env.HOME || process.cwd(), 'AWBotDSH', 'data', 'plugins', 'xiaoshijie')

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

async function diagnoseRuntimeAddress(runtime: SmallWorldRuntime): Promise<unknown> {
  const report = await runtime.network() as NetworkReport
  const addresses = Array.isArray(report.globalAddresses)
    ? report.globalAddresses.filter((value): value is string => typeof value === 'string')
    : []
  const store = (runtime as RuntimeWithStore).store
  const configured = store.setting('ipv6')
  if (configured && addresses.includes(configured)) return report
  const preferred = report.preferredAddress
  if (typeof preferred === 'string' && addresses.includes(preferred)) store.setSetting('ipv6', preferred)
  return report
}

async function openRuntime(runtime: SmallWorldRuntime): Promise<unknown> {
  await diagnoseRuntimeAddress(runtime)
  // Upstream stores its open flag on the instance, shadowing the prototype method.
  const open = (Object.getPrototypeOf(runtime) as { open?: (this: SmallWorldRuntime) => Promise<unknown> }).open
  return typeof open === 'function' ? open.call(runtime) : runtime.open()
}

async function readHome(runtime: SmallWorldRuntime): Promise<SmallWorldHome> {
  const target = runtime as RuntimeWithStore
  const chats = await runtime.listChats({}) as { threads?: SmallWorldChatThread[] }
  return {
    name: target.store.setting('name', '小世界') || '小世界',
    visibility: target.store.setting('visibility', 'PUBLIC') || 'PUBLIC',
    contents: [...target.store.list('blog'), ...target.store.list('page')],
    gallery: [...target.store.list('gallery'), ...target.store.list('video')],
    files: target.store.db.prepare('SELECT id,size,mime,created_at FROM files ORDER BY created_at DESC').all() as SmallWorldFile[],
    channels: target.store.db.prepare('SELECT id,name,icon,custom FROM channels ORDER BY position').all() as SmallWorldChannel[],
    chats: chats.threads || [],
    live: target.live?.status || target.room?.status || { active: false, supported: false },
  }
}

export class SmallWorldSession {
  readonly runtime: Promise<SmallWorldRuntime>
  readonly initialization: Promise<SmallWorldRuntime>
  private readonly context: Context
  private supply?: Promise<SupplyService>
  private taskBridge?: TaskBridge
  private disposed = false
  private disposal?: Promise<void>

  constructor(ctx: Context) {
    this.context = ctx
    const moduleUrl = new URL('lib/runtime.js', RUNTIME_ROOT).href
    const loaded = import(moduleUrl) as Promise<{ Runtime: new (options: Record<string, unknown>) => SmallWorldRuntime }>
    const vault = new DeviceTokenVault(DATA_DIR)
    const pet = createPetAdapter(ctx, {
      sky: {
        baseUrl: process.env.AIWORKIN_BASE_URL?.trim() || 'https://api.aiworkin.com',
        token: () => vault.get('aiworkin-owner-token'),
        mcpKey: () => Promise.resolve(process.env.AIWORKIN_MCP_KEY?.trim() || null),
      },
    })
    this.runtime = loaded.then(({ Runtime }) => new Runtime({
      ctx,
      dataDir: vault.dataDir,
      baseUrl: process.env.AIWORKIN_BASE_URL?.trim() || 'https://api.aiworkin.com',
      sourceDir: fileURLToPath(RUNTIME_ROOT),
      capabilities: {
        services: ['awbotdsh-small-world'], panel: false, menu: true, camera: false,
        electron: !!process.versions.electron, mediaAdapter: false, structuredRepair: false,
        petHost: pet.seams,
      },
      adapter: {
        getCredential: async (name: string) => {
          if (name === 'small-world-aiworkin-token') {
            const unified = await resolveCredentialRef(ctx, credentialRef('AIPDD_API_KEY')).catch(() => undefined)
            return (unified || '').trim() || null
          }
          if (name === 'small-world-device-token') {
            // 供需市场与社交只认 AIPDD API Key；设备 Token 是没有 Key 且已配对时的兜底，不是前置条件。
            const unified = await resolveCredentialRef(ctx, credentialRef('AIPDD_API_KEY')).catch(() => undefined)
            return (unified || '').trim() || vault.get(name)
          }
          return vault.get(name)
        },
        setCredential: async (name: string, value: string) => {
          if (name === 'small-world-aiworkin-token') return
          await vault.set(value, name)
        },
        pet,
      },
    }))
    this.initialization = this.runtime.then(runtime => runtime.init()).then(() => this.runtime)
    this.startTaskBridge()
  }

  get available(): boolean {
    return !this.disposed
  }

  /** 供需服务：首次使用时创建并复用；数据目录沿用并入前的 `$DSH_HOME/awbotdsh-supply`。 */
  supplyService(): Promise<SupplyService> {
    this.supply ??= SupplyService.create(this.context)
    return this.supply
  }

  /** 供需动作入口：动作是原 `/api/supply/<action>` 的路径段，读接口的查询参数在 `query`，写接口的参数在其余字段里。 */
  async supplyAction(input: Record<string, unknown>): Promise<unknown> {
    const service = await this.supplyService()
    const [path, search = ''] = text(input.supplyAction).split('?')
    const action = (path ?? '').replace(/^\/?(?:api\/supply\/?)?/, '')
    const query = new URLSearchParams(search)
    const params = input.query
    if (params && typeof params === 'object' && !Array.isArray(params)) {
      for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
        if (value !== undefined && value !== null && value !== '') query.set(key, text(value))
      }
    }
    const { action: _action, supplyAction: _supplyAction, query: _query, ...body } = input
    return dispatchSupplyAction(service, action, query, body)
  }

  /**
   * 任务桥：把 Bot 待审批、评论待审与备份提醒统一同步到宿主任务管理。
   * 宿主 Schedule 服务缺席时桥退化为不可用，小世界本体照常工作。
   */
  tasks(): TaskBridge | undefined {
    return this.taskBridge
  }

  private startTaskBridge(): void {
    // 宿主任务管理是可选服务：没有它时桥退化为不可用，不阻塞小世界本体。
    const host = this.context.get('schedule', false) as TaskHost | undefined
    this.taskBridge = new TaskBridge({
      runtime: {
        social: async (action, input) => (await this.initialization).social(action, input),
        listPendingComments: async () => {
          const rows: unknown = (await this.initialization).listPendingComments()
          return Array.isArray(rows) ? rows as Array<{ id: string; content_id: string; created_at: number }> : []
        },
        listPendingApprovals: async () => {
          // 灵宠审批表是本地 SQLite：只读待批记录，不调用审批本身。
          const runtime = await this.initialization as SmallWorldRuntime & RuntimeWithStore
          const rows = runtime.store.db.prepare("SELECT id,tool_name,risk FROM companion_approvals WHERE state='PENDING' AND expires_at>? ORDER BY created_at DESC LIMIT 200").all(Date.now())
          return Array.isArray(rows) ? rows as Array<{ id: string; tool_name?: string; risk?: string }> : []
        },
        listPendingSupplyMatches: async () => {
          // 已发起匹配、尚未确认沟通预览的批次：每个批次在任务管理里只留一条任务。
          const service = await this.supplyService()
          return service.records()
            .filter(record => record.matchRunId && record.status !== 'CONFIRMED')
            .map(record => ({ listingId: record.listingId, matchRunId: record.matchRunId, title: record.title }))
        },
      },
      host,
      store: new TaskBridgeFileStore(path.join(DATA_DIR, 'task-bridge.json')),
      intervalMs: 5 * 60 * 1000,
      log: (level, message) => {
        if (level === 'warn') this.context.logger.warn(message)
        else this.context.logger.info(message)
      },
    })
    void this.taskBridge.start().then(() => this.taskBridge?.reconcile()).catch((error: unknown) => {
      this.context.logger.warn(`任务桥启动失败：${error instanceof Error ? error.message : String(error)}`)
    })
  }

  private async ipv6Gate(): Promise<SmallWorldIpv6Gate | null> {
    const env = this.context.get('awbotdshEnv') as { ipv6Gate?: (fresh?: boolean) => Promise<SmallWorldIpv6Gate> } | undefined
    if (!env || typeof env.ipv6Gate !== 'function') return null
    try {
      return await env.ipv6Gate(true)
    } catch {
      return null
    }
  }

  /** Public access needs IPv6. Without the link service the runtime keeps its own check. */
  private async requireIpv6(): Promise<void> {
    const error = ipv6GateFailure(await this.ipv6Gate())
    if (error) throw error
  }

  async invoke(id: string, input: Record<string, unknown>): Promise<unknown> {
    const runtime = await this.initialization
    switch (id) {
      case 'small-world:pair': return runtime.pair(text(input.code), text(input.name, 'AWBotDSH'))
      case 'small-world:open': {
        await this.requireIpv6()
        return openRuntime(runtime)
      }
      case 'small-world:close': return runtime.close()
      case 'small-world:visibility': return runtime.setVisibility(text(input.visibility))
      case 'small-world:backup': return runtime.backup(text(input.destination), text(input.password))
      case 'small-world:restore-inspect': return runtime.restoreInspect(text(input.filename), text(input.password))
      case 'small-world:restore': return runtime.restore(text(input.filename), text(input.password), text(input.confirmation))
      case 'small-world:ipv6': {
        const report = await diagnoseRuntimeAddress(runtime)
        const gate = await this.ipv6Gate()
        return gate ? { gate, runtime: report } : report
      }
      case 'small-world:home': return readHome(runtime)
      case 'small-world:social': return runtime.social(text(input.socialAction), input)
      case 'small-world:tasks-status': return {
        available: !!this.taskBridge?.available,
        categories: ['bot-approval', 'comment-moderation', 'pet-approval', 'supply-preview', 'backup'],
      }
      case 'small-world:tasks-sync': return this.taskBridge ? this.taskBridge.reconcile() : { degraded: true }
      case 'small-world:themes': return runtime.themes()
      case 'small-world:theme-set': return runtime.setTheme(text(input.id))
      case 'small-world:theme-import': return runtime.importTheme(text(input.content))
      case 'small-world:theme-template': return runtime.themeTemplate()
      case 'supply:api': return this.supplyAction(input)
      case 'small-world:live-start': {
        await this.requireIpv6()
        return runtime.startLive(input)
      }
      case 'small-world:live-stop': return runtime.stopLive(text(input.sessionId) || undefined)
      case 'small-world:live-access': return runtime.liveAccess()
      case 'small-world:live-obs': return runtime.obsSetup(typeof input.host === 'string' ? { host: input.host } : {})
      case 'small-world:whip-state': return runtime.whipState()
      case 'small-world:whip-stop': return runtime.whipStop()
      case 'small-world:source-state': {
        const { sourceState } = await import(new URL('lib/source.js', RUNTIME_ROOT).href) as { sourceState: (directory: string) => Promise<unknown> }
        return sourceState(fileURLToPath(RUNTIME_ROOT))
      }
      case 'small-world:source-export': return runtime.exportSource(text(input.destination))
      default: throw new Error('unknown small-world action')
    }
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal
    this.disposed = true
    this.taskBridge?.dispose()
    this.disposal = (async () => {
      await this.initialization.catch(() => undefined)
      const runtime = await this.runtime.catch(() => undefined)
      await runtime?.shutdown()
    })()
    return this.disposal
  }
}
