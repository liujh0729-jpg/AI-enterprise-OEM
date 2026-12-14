/**
 * 应用运行域宿主装配（设计 §6.2 运行时分级、§6.2 房间协议与传输、§13.2 邀请与房间载荷）。
 *
 * 宿主只装配一次：{@link AppRegistry} 管应用登记与 active 指针，{@link RoomManager} 管房主房间与座位，
 * 传输按房间挂接（首期 webServer 上的 WebSocket，二期 WebRTC DataChannel）。
 * `dispose` 关闭全部挂接的传输并结束房间，之后挂接被拒绝——运行域不跨插件代际泄漏状态。
 *
 * 对外只暴露 {@link createAppsService} 的只读面：注册表与房间状态是快照，唯一可变入口是房间票据签发。
 * HTTP 入口在 `apps/routes.ts`，房间票据路由在 `apps/tickets-route.ts`，两者共用同一实例。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/apps/runtime
 */
import type { EcosystemApps } from '../api.ts'
import type { TicketService } from '../core/tickets.ts'
import { createAppRegistry, type AppRegistry } from './registry.ts'
import { createRoomManager, type RoomManager } from './rooms.ts'
import { issueRoomTicket } from './ticket-issue.ts'
import type { Transport, Unsubscribe } from './transport.ts'

/** 装配输入：票据服务是房间的唯一身份依赖，时钟与断线宽限只为测试可注入。 */
export interface AppsRuntimeOptions {
  tickets: TicketService
  /** 注入时钟（毫秒）；默认 `Date.now`。 */
  now?: (() => number) | undefined
  /** 断线保留座位时长（毫秒），透传给 {@link RoomManager}。 */
  graceMs?: number | undefined
}

/** 运行域拒绝原因；调用方按码分支，不解析文案。 */
export type AppsRuntimeErrorCode = 'APPS_DISPOSED' | 'ROOM_ID'

/** 运行域错误：装配后挂接非法输入，或运行域关闭后仍有调用方挂接传输。 */
export class AppsRuntimeError extends Error {
  readonly code: AppsRuntimeErrorCode

  constructor(code: AppsRuntimeErrorCode, message: string) {
    super(message)
    this.name = 'AppsRuntimeError'
    this.code = code
  }
}

/**
 * 应用运行域：注册表、房间管理器与传输挂接点。
 * 房间管理器与注册表本身不提供网络入口，传输由宿主按连接挂接，宿主要负责回收。
 */
export interface AppsRuntime {
  readonly registry: AppRegistry
  readonly rooms: RoomManager
  readonly tickets: TicketService
  /** true 表示已执行 dispose，之后不再接受传输挂接。 */
  readonly disposed: boolean
  /** 已挂接传输的房间 id，按首次挂接顺序（诊断用）。 */
  transportRooms (): readonly string[]
  /** 挂接一条房间传输；返回解绑函数，可重复调用。 */
  attach (roomId: string, transport: Transport): Unsubscribe
  /** 关闭全部传输并结束全部房间；幂等。 */
  dispose (): void
}

class HostedAppsRuntime implements AppsRuntime {
  readonly registry = createAppRegistry()
  readonly rooms: RoomManager
  readonly tickets: TicketService
  private readonly transports = new Map<string, Set<Transport>>()
  private closed = false

  constructor (options: AppsRuntimeOptions) {
    this.tickets = options.tickets
    this.rooms = createRoomManager({
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
    })
  }

  get disposed (): boolean {
    return this.closed
  }

  transportRooms (): readonly string[] {
    return [...this.transports.keys()]
  }

  attach (roomId: string, transport: Transport): Unsubscribe {
    if (this.closed) throw new AppsRuntimeError('APPS_DISPOSED', '应用运行域已关闭，不能再挂接传输')
    const key = typeof roomId === 'string' ? roomId.trim() : ''
    if (!key) throw new AppsRuntimeError('ROOM_ID', 'roomId 不能为空')
    const set = this.transports.get(key) ?? new Set<Transport>()
    set.add(transport)
    this.transports.set(key, set)
    let released = false
    return () => {
      if (released) return
      released = true
      set.delete(transport)
      if (set.size === 0) this.transports.delete(key)
    }
  }

  dispose (): void {
    if (this.closed) return
    this.closed = true
    for (const set of this.transports.values()) {
      for (const transport of set) {
        try {
          transport.close()
        } catch {
          // 单条传输关闭失败不阻断其余连接的回收；运行域关闭后不再有人持有它。
        }
      }
    }
    this.transports.clear()
    // 先结束再清理：结束会清空成员与座位，sweep 只删除已结束/已过期的记录。
    for (const room of this.rooms.listRooms()) this.rooms.endRoom(room.roomId)
    this.rooms.sweep()
  }
}

/** 装配应用运行域；宿主随后用 `registerAppsRoutes` 挂 HTTP，用 `ctx.provide` 暴露 {@link createAppsService}。 */
export function createAppsRuntime (options: AppsRuntimeOptions): AppsRuntime {
  return new HostedAppsRuntime(options)
}

/**
 * 由运行域派生稳定服务面（对应 `awbotdshApps`）。
 * 只返回只读快照与票据签发，不暴露注册表、房间管理器或票据服务的可变对象。
 */
export function createAppsService (runtime: AppsRuntime): EcosystemApps {
  return {
    applications: () => runtime.registry.list(),
    application: (appId, version) => runtime.registry.get(appId, version),
    activeVersion: appId => runtime.registry.activeVersionOf(appId),
    rooms: () => runtime.rooms.listRooms(),
    room: roomId => runtime.rooms.getRoom(roomId),
    issueRoomTicket: (roomId, ttlSec) => {
      const issued = issueRoomTicket(runtime.tickets, roomId, ttlSec)
      return { ticket: issued.ticket, roomId: issued.roomId, expiresAt: issued.expiresAt }
    },
  }
}
