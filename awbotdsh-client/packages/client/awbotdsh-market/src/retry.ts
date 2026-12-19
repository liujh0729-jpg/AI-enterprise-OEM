/**
 * GitHub 拉取失败的退避节奏（Host 与 Client 共用，不依赖运行时内置模块）。
 */

/**
 * 指数退避：第 n 次重试等待 10s·2^n，并以配置的上限（分钟）封顶。
 * @param attempt - 已失败次数，从 0 开始。
 * @param maxMinutes - 最长间隔（分钟）。
 * @returns 下一次重试的等待毫秒数。
 */
export function nextRetryDelay(attempt: number, maxMinutes: number): number {
  const cap = Math.max(1, maxMinutes) * 60_000
  const steps = Math.max(0, Math.min(8, Math.trunc(attempt)))
  return Math.min(cap, 10_000 * 2 ** steps)
}
