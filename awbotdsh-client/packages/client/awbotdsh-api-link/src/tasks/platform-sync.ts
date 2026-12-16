/**
 * 平台任务同步：把绑定平台后流转给我的任务拉进本地「我的任务 → 个人任务」页签，
 * 本地办结后再回写平台，两端状态保持一致。
 *
 * - 拉取：用账号会话的 userToken 调 `/api/enterprise/my-tasks`（未办），按平台任务 id 做幂等锚；
 * - 状态映射：复用任务板的品牌/平台状态映射（board.ts 的 localStatusOf）；
 * - 回写：本地办结平台任务时调关闭接口，平台状态随之变化；
 * - 断线或未配对时静默跳过，不阻塞面板。
 */
import { strOf } from '../core/json.ts'
import { localStatusOf, type TaskBoard, type TaskStatus } from './board.ts'

/** 平台同步周期：足够看到任务流转，又不至于频繁请求。 */
const SYNC_INTERVAL_MS = 15_000

/** 镜像键前缀：平台任务在本地以它去重，平台 id 为后半段。 */
export const PLATFORM_TASK_PREFIX = 'mytask:'

/** 平台中心状态（OPEN/DOING/DONE/CANCELED/EXPIRED）→ 本地任务状态；EXPIRED 归入已关闭。 */
export function localStatusOfCenter(status: string): TaskStatus {
  const center = strOf(status).toUpperCase()
  if (center === 'OPEN') return localStatusOf('PENDING')
  if (center === 'DOING') return localStatusOf('DISPATCHED')
  if (center === 'DONE') return localStatusOf('DONE')
  if (center === 'CANCELED' || center === 'EXPIRED') return localStatusOf('CANCELED')
  return 'queued'
}

/** 平台任务接口的依赖：账号会话与任务板。 */
export interface PlatformTaskSyncOptions {
  /** 带 userToken 的平台调用；未配对时抛出。 */
  call: (pathname: string, init?: RequestInit) => Promise<Record<string, unknown>>
  board: TaskBoard
  /** 平台是否已配对；未配对时不拉取。 */
  paired: () => boolean
  logger: { info(message: string): void; warn(message: string): void }
}

/** 平台任务同步器：定时拉取 + 本地办结回写。 */
export class PlatformTaskSync {
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false

  constructor(private readonly options: PlatformTaskSyncOptions) {}

  start(): void {
    if (this.timer) return
    // 不在启动瞬间拉取：后台请求遇到 401 会触发平台的整份身份清除，
    // 首拉放在一个周期之后，避免开机即发请求改变既有会话状态。
    this.timer = setInterval(() => void this.sync(), SYNC_INTERVAL_MS)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** 拉取一页未办平台任务并镜像到本地个人任务页签。 */
  async sync(): Promise<void> {
    if (this.running || !this.options.paired()) return
    this.running = true
    try {
      const data = await this.options.call('/enterprise/my-tasks?page=1&pageSize=100')
      const list = Array.isArray(data.list) ? data.list : []
      for (const raw of list) {
        const row = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
        const id = strOf(row.id)
        if (!id) continue
        this.options.board.syncPlatform({
          commandCode: `${PLATFORM_TASK_PREFIX}${id}`,
          title: strOf(row.title) || '平台任务',
          hostName: strOf(row.sourceLabel) || '平台',
          status: localStatusOfCenter(strOf(row.status)),
          detail: strOf(row.description),
          group: 'personal',
        })
      }
    } catch (error: unknown) {
      // 未配对 / 断线 / 接口未开通都只是暂时不可用：下个周期再试，不打扰用户。
      this.options.logger.warn(`平台任务同步跳过：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      this.running = false
    }
  }

  /**
   * 本地办结了平台任务：done 回写平台关闭；failed 只保留本地结论，不替用户关平台任务。
   * @param platformId - 平台任务 id（镜像键里的后半段）。
   * @param status - 本地终态。
   */
  async report(platformId: string, status: 'done' | 'failed'): Promise<void> {
    if (!this.options.paired() || status !== 'done') return
    try {
      await this.options.call(`/enterprise/my-tasks/${platformId}/close`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
    } catch (error: unknown) {
      this.options.logger.warn(`平台任务回写失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
