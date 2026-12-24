/**
 * 设备绑定的服务契约（Host 半）。
 *
 * link.json 的写方是本插件的 LinkStore；知识中心、线上知识库与云端多维表格等
 * 本机插件不再各自解析那份文件，而是按 `ctx.get('awbotdshLink')` 取当前档案。
 * 令牌只经进程内服务传递：不写日志、不进面板状态，文件格式仍由 LinkStore 独占。
 *
 * 本模块不读文件也不碰上下文，只把「档案来源」投影成服务对象，便于单独验证。
 */

/** 当前激活服务器档案的绑定视图（link.json 顶层字段的投影）。 */
export interface AWBotDSHLinkBinding {
  /** 平台地址，原样取自档案；https / 回环校验由消费方按自己的出站规则完成。 */
  baseUrl: string
  username: string
  /** 平台用户会话令牌；调平台后端接口时作为 Bearer。 */
  userToken: string
  /** 主机配对令牌：档案里叫 `token`，服务面按语义命名。 */
  hostToken: string
  /** 平台登记的主机编号；未配对时为 0。 */
  hostId: number
  hostName: string
  siteName: string
}

/** 自动修复请求通道：把一条校验过的错误交给 Agent 执行修复。 */
export type FixRequester = (input: { module: string; content: string; detail?: string }) => Promise<{ ok: boolean; message: string }>

/** 本机其它插件消费的设备绑定服务。 */
export interface AWBotDSHLinkService {
  /** 当前激活档案；没有平台地址（本机未绑定）时返回 null。 */
  current(): AWBotDSHLinkBinding | null
  /** 重新读 link.json，并尽力用平台会话补昵称、头像与站点名；平台离线不抛错。 */
  refresh(): Promise<void>
  /** 上报一条客户端错误（未绑定时进本地队列）。 */
  reportError(input: unknown): Promise<{ delivered: boolean; queued: boolean; pending: number }>
  /** 注入自动修复通道；传 undefined 清除。来源未实现时静默忽略。 */
  setFixRequester(fn: FixRequester | undefined): void
  /** 请求自动修复一条错误。 */
  requestFix(input: unknown): Promise<{ ok: boolean; message: string }>
}

/** 服务读取的档案来源：由 LinkStore 实现，测试可替换成固定档案。 */
export interface LinkProfileSource {
  /** 内存里的当前档案视图。 */
  currentBinding(): AWBotDSHLinkBinding | null
  /** 重新读 link.json（外部改写或手工修复后让内存档案跟上）。 */
  reload(): Promise<void>
  /** 用平台会话补昵称、头像与站点名。 */
  refreshProfile(): Promise<void>
  /** 错误上报（可选：实现方提供时暴露给其它插件）。 */
  reportError?(input: unknown): Promise<{ delivered: boolean; queued: boolean; pending: number }>
  /** 注入自动修复通道（可选）。 */
  setFixRequester?(fn: FixRequester | undefined): void
  /** 请求自动修复一条错误（可选）。 */
  requestFix?(input: unknown): Promise<{ ok: boolean; message: string }>
}

/**
 * 把档案来源包装成服务对象。
 * @param source - 当前档案的读取与刷新入口；实现 reportError / setFixRequester / requestFix 时一并透出错误上报与自动修复能力。
 * @returns 由 `ctx.provide('awbotdshLink', …)` 提供给其它插件的服务；来源未实现错误上报时 reportError / requestFix 抛出明确错误，setFixRequester 为空操作。
 */
export function createLinkService(source: LinkProfileSource): AWBotDSHLinkService {
  return {
    current: () => source.currentBinding(),
    // 刷新是尽力而为：档案读不到就保留现有值，平台离线也不让调用方失败。
    refresh: async () => {
      await source.reload()
      await source.refreshProfile().catch(() => undefined)
    },
    reportError: async (input) => {
      if (!source.reportError) throw new Error('错误上报服务不可用')
      return source.reportError(input)
    },
    setFixRequester: (fn) => {
      source.setFixRequester?.(fn)
    },
    requestFix: async (input) => {
      if (!source.requestFix) throw new Error('错误上报服务不可用')
      return source.requestFix(input)
    },
  }
}
