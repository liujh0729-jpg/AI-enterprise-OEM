/**
 * 通用 iframe 页面：把一个同源内嵌页（智慧工作、日常工作、创作面板等）
 * 作为「AI 处理」页面。渲染只是 iframe 本身；执行由 {@link AiSurfaceBody}
 * 的默认执行器进入同源文档，这里不持有任何状态。
 */
import { createElement, type ReactNode } from 'react'
import type { AiSurfacePage } from './body.tsx'

/** iframe 页面登记项。 */
export interface AiSurfaceFramePage {
  /** 页面种类。 */
  readonly kind: string
  /** 内嵌页地址（同源）。 */
  readonly src: string
  /** 标签与无障碍标题（每次读取当前语言）。 */
  readonly title: () => string
}

/**
 * 构造 iframe 页面的渲染器。
 * @param spec - 页面种类、地址与标题。
 * @returns 可交给 `ctx.aiSurface.registerPage` 的页面。
 */
export function framePage(spec: AiSurfaceFramePage): AiSurfacePage {
  return {
    kind: spec.kind,
    title: spec.title,
    render: ({ rootRef }) => createElement('div', {
      ref: (element: HTMLDivElement | null) => { rootRef(element) },
      style: { display: 'flex', minHeight: 0, height: '100%' },
    }, createElement('iframe', {
      src: spec.src,
      title: spec.title(),
      style: { flex: 1, minHeight: 0, border: 0, width: '100%', height: '100%' },
    })) as ReactNode,
  }
}
