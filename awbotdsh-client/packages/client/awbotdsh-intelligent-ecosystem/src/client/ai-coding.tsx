/**
 * 「AI 编程」三栏工作台：左栏对话（嵌入 Conversation 工厂）、中栏工程运行、右栏 Agent 会话工作区。
 *
 * 三栏处在同一个 Session 作用域里：
 * - 左栏 renderFactorySlot('conversation.content')，嵌入完整的对话与输入框；
 * - 中栏是生态「编程」面板 iframe（工程按钮、运行、内嵌实时预览）；
 * - 右栏是工作区 iframe。点文件时把 @文件引用 插进左栏输入框（联动）。
 */
import { createElement, useCallback, useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
// Type-only imports load the SlotMap / standard-props augmentations this body composes against.
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './AiCoding.module.css'

/** 面板页地址：与智能工作「日常工作」面板同源；view 参数只渲染对应的子视图。 */
const DAILY_PANEL_URL = '/intelligent-work/daily'
const INSERT_MESSAGE = 'awbotdsh-intelligent-work:insert-reference'

/** 工作区面板发来的消息：点文件时请求插入 @引用。 */
interface WorkspaceMessage {
  type?: string
  path?: string
}

/** 右栏工作区：转发会话 id，接收点文件的插入请求。 */
function WorkspaceFrame({ sessionId, onInsert, title }: {
  sessionId: string
  onInsert: (path: string) => void
  title: string
}): ReactNode {
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    const receive = (event: MessageEvent<WorkspaceMessage>): void => {
      const element = frame.current
      if (element === null || event.source !== element.contentWindow || event.origin !== window.location.origin) return
      const data = event.data as WorkspaceMessage | null
      if (data !== null && data.type === INSERT_MESSAGE && typeof data.path === 'string' && data.path !== '') {
        onInsert(data.path)
      }
    }
    window.addEventListener('message', receive)
    return () => { window.removeEventListener('message', receive) }
  }, [onInsert])
  useEffect(() => {
    const element = frame.current
    if (element === null) return
    const deliver = (): void => {
      element.contentWindow?.postMessage({ type: 'awbotdsh-intelligent-work:session', sessionId }, window.location.origin)
    }
    element.addEventListener('load', deliver)
    deliver()
    return () => { element.removeEventListener('load', deliver) }
  }, [sessionId])
  return createElement('iframe', { ref: frame, src: `${DAILY_PANEL_URL}?view=workspace`, title, className: css.frame })
}

/** 中栏：生态编程面板的工程区（工程按钮、运行、内嵌预览）。 */
function ProjectFrame({ title }: { title: string }): ReactNode {
  return createElement('iframe', { src: `${DAILY_PANEL_URL}?view=project`, title, className: css.frame })
}

/**
 * 三栏工作台页签（sidebar.right.pane.tab 的 body）。
 * @param props - 页签运行 props、工厂渲染口、会话标准 props（含 inputActions）与本地化。
 */
export function AiCodingWorkbench(
  props: PropsRuntime<'sidebar.right.pane.tab'> & PropsRenderFactories & PropsLocale<'awbotdsh-intelligent-work'>,
): ReactNode {
  const { renderFactorySlot, sessionId, inputActions, t } = props
  // 联动：工作区点文件 → @引用插进左栏输入框；输入框未就绪时下一帧用新快照重试一次，绝不覆盖草稿。
  const insertReference = useCallback((path: string): void => {
    const reference = '@' + path.replace(/\\/g, '/') + ' '
    const attempt = (retries: number): void => {
      const span = inputActions.captureInsertion()
      if (inputActions.insertText(reference, span)) return
      if (retries > 0) setTimeout(() => { attempt(retries - 1) }, 50)
    }
    attempt(1)
  }, [inputActions])
  return createElement('div', { className: css.workbench },
    createElement('section', { className: css.column, 'data-column': 'chat', 'aria-label': t('aiCoding.chat') },
      createElement('header', { className: css.head }, t('aiCoding.chat')),
      createElement('div', { className: css.chatHint }, t('aiCoding.chatHint')),
      createElement('div', { className: css.chatBody },
        renderFactorySlot('conversation.content', {
          variant: 'embedded',
          phase: 'active',
          hero: false,
          onWorkspaceSelected: () => Promise.resolve(),
        }))),
    createElement('section', { className: css.column, 'data-column': 'project', 'aria-label': t('aiCoding.project') },
      createElement('header', { className: css.head }, t('aiCoding.project')),
      createElement(ProjectFrame, { title: t('aiCoding.project') })),
    createElement('section', { className: css.column, 'data-column': 'workspace', 'aria-label': t('aiCoding.workspace') },
      createElement('header', { className: css.head }, t('aiCoding.workspace')),
      createElement(WorkspaceFrame, { sessionId, onInsert: insertReference, title: t('aiCoding.workspace') })))
}
