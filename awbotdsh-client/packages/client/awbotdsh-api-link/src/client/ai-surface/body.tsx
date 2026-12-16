/**
 * 右栏标签正文：渲染被「AI 处理」移进来的那个功能页，并与宿主做往返。
 *
 * 正文在同一个源上对 `/api/awbotdsh-ai-surface` 长轮询：
 * - 取到指令 → 在页面文档里执行 → 回传结果 → 继续挂起；
 * - 页面卸载 → 通知宿主释放通道。
 *
 * 页面渲染器由打开它的插件提供（`AiSurfacePage`）。默认执行器把页面根
 * 节点当作执行范围；根内只有一个同源 iframe 时自动进入其文档执行。
 */
import { useEffect, useRef, type ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AiSurfaceCommandResult, AiSurfaceExecutorRequest } from './exchange.ts'
import { runSurface } from './runner.ts'
import type { NS } from './locales.ts'

/** 宿主路由前缀，与 Host 半一致。 */
const ROUTE = '/api/awbotdsh-ai-surface'

/** 投递给页面的指令。 */
interface BridgeCommand {
  readonly id: string
  readonly request: AiSurfaceExecutorRequest
}

/** 页面渲染器：插件提供自己的 React 组件，并把 `rootRef` 挂到页面最外层容器。 */
export interface AiSurfacePage {
  /** 页面种类，同时是右栏标签 kind。 */
  readonly kind: string
  /** 标签 chip 的标题（每次读取当前语言）。 */
  readonly title: () => string
  readonly render: (binding: { readonly rootRef: (element: Element | null) => void }) => ReactNode
}

/** 打开记录：右栏标签的导航参数。 */
export interface AiSurfaceOpenParams {
  readonly kind: string
  readonly title: string
  /** 打开它的插件 id。 */
  readonly ownerId: string
}

/** 正文注入面：本席位服务的页面。 */
export interface AiSurfaceBodyInjected {
  readonly page: AiSurfacePage
}

/** 正文组件 props。 */
export type AiSurfaceBodyProps =
  & PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<typeof NS>
  & InjectFace<AiSurfaceBodyInjected>

/** 一个 POST，返回解析后的 JSON；失败时抛错。 */
async function post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const response = await fetch(ROUTE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  })
  const data: unknown = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = data !== null && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : ''
    throw new Error(message || `HTTP ${response.status}`)
  }
  return data !== null && typeof data === 'object' ? data as Record<string, unknown> : {}
}

/**
 * 在页面根节点里执行一次观察或动作：根内只有单个同源 iframe 时进入其文档
 * （工作台类页面），否则在根子树内直接执行（React 页面）。
 */
async function executeInRoot(request: AiSurfaceExecutorRequest, root: Element | null): Promise<AiSurfaceCommandResult> {
  if (root === null) return { error: 'the page is not ready' }
  const frames = root.querySelectorAll('iframe')
  if (frames.length === 1) {
    const frame = frames[0] as HTMLIFrameElement
    let doc: Document | null = null
    try { doc = frame.contentDocument } catch { doc = null }
    if (doc === null) return { error: 'the embedded page is cross-origin and cannot be operated' }
    if (doc.readyState === 'loading') return { error: 'the embedded page is still loading' }
    return runSurface(request, doc)
  }
  return runSurface(request, root)
}

/**
 * 渲染「AI 处理」标签正文。
 * @param props - 框架席位与注入面。
 * @returns 页面内容；未登记时给出提示。
 */
export function AiSurfaceBody(props: AiSurfaceBodyProps): ReactNode {
  const { page, sessionId } = props
  const kind = page.kind
  const root = useRef<Element | null>(null)

  const rootRef = (element: Element | null): void => {
    root.current = element
  }

  useEffect(() => {
    let stopped = false
    let current: AbortController | null = null
    const loop = async (): Promise<void> => {
      while (!stopped) {
        current = new AbortController()
        let command: BridgeCommand | null = null
        try {
          const data = await post({ action: 'poll', sessionId, kind }, current.signal)
          command = (data.command ?? null) as BridgeCommand | null
        } catch {
          if (stopped) return
          await new Promise(resolve => setTimeout(resolve, 1000))
          continue
        }
        if (stopped) return
        if (command === null) continue
        const result = await executeInRoot(command.request, root.current)
        try {
          await post({ action: 'settle', sessionId, kind, commandId: command.id, result })
        } catch {
          // 回传失败时页面继续挂起：宿主侧超时会给出可读错误，不重复执行指令。
        }
      }
    }
    void loop()
    return () => {
      stopped = true
      current?.abort()
      void post({ action: 'release', sessionId, kind }).catch(() => undefined)
    }
  }, [kind, page, sessionId])

  // 右栏标签正文容器需要撑满可用高度：子页面（iframe 工作台）用 height:100% 填满，
  // 否则父 div 高度退化成内容高度，iframe 只剩默认 150px，右栏只看到顶部一小截。
  return (
    <div
      data-ai-surface-host={kind}
      style={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, minWidth: 0, height: '100%', width: '100%' }}
    >
      {page.render({ rootRef })}
    </div>
  )
}
