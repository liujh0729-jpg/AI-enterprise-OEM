import type { Context } from '@deepseek-ai/cordis'
import type { ReactElement } from 'react'

export const name: string
/** 右侧栏 ComfyUI 页签的 kind；宿主用它在右侧栏打开该页签（如工作流市场）。 */
export const TAB_KIND: string
export const inject: Record<string, boolean>
export function apply(ctx: Context): void
export function installLocale(ctx: Context): void
export function ComfyUIPanel(props: { sessionId: string }): ReactElement

/** ComfyUI 打开流程的阶段：opening 读设置，starting 拉起本机服务。 */
export type ComfyOpenPhase = 'opening' | 'starting'

/** 打开 ComfyUI 失败的分类，供面板选择本地化提示。 */
export type ComfyOpenErrorCode = 'need-setup' | 'timeout' | 'connect-failed' | 'unsupported' | 'failed'

export interface LaunchComfyUIOptions {
  /** 把已就绪的 ComfyUI 地址交给宿主浏览器打开。 */
  readonly openUrl: (url: string) => void
  /** 通知调用方当前阶段（读取设置 / 启动中）。 */
  readonly onPhase?: (phase: ComfyOpenPhase) => void
  readonly signal?: AbortSignal
  /** 等待 ComfyUI 就绪的最长时间，默认 120 秒。 */
  readonly timeoutMs?: number
  /** 就绪轮询间隔，默认 1 秒。 */
  readonly pollingMs?: number
}

/** 在浏览器中打开 ComfyUI；本机未运行时先拉起并等待就绪。失败时错误带 `code`。 */
export function launchAndOpenComfyUI(options: LaunchComfyUIOptions): Promise<void>

export interface ProbeComfyUIOptions {
  readonly signal?: AbortSignal
}

/** ComfyUI 是否已安装/设置好（运行中、已配置本机启动路径，或共享算力托管环境已装好）。 */
export function probeComfyUI(options?: ProbeComfyUIOptions): Promise<boolean>
