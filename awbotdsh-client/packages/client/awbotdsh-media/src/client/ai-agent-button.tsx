/**
 * 「AI Agent」按钮：基座（awbotdsh-api-link 的 aiSurface）只给状态与回调，
 * 这里统一外观；按钮由各页头在合适位置渲染，不再浮在页面右上角。
 */
import { createElement, type ReactElement } from 'react'
import type { AiSurfaceButtonInjected } from '@aipdd/dsh-awbotdsh-api-link/client'

/** 一个原生页需要的 AI Agent 按钮注入。 */
export interface AiAgentToggleInjected {
  /** 为页面 kind 渲染按钮；该页没有 AI Agent 面时返回 null。 */
  readonly aiAgentButton: (kind: string) => ReactElement | null
}

/**
 * 渲染 AI Agent 按钮。
 * @param face - 基座给的状态与回调。
 * @param title - 页面标题（打开右栏标签时显示）。
 * @param kind - 页面 kind。
 * @returns 按钮元素。
 */
export function AiAgentButton({ face, title, kind }: {
  face: AiSurfaceButtonInjected
  title: string
  kind: string
}): ReactElement {
  const active = face.active(kind)
  return createElement('button', {
    type: 'button',
    'data-ai-surface-toggle': kind,
    'aria-pressed': active,
    title: face.enabled ? undefined : face.t('noSession'),
    disabled: !face.enabled,
    style: {
      display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, padding: '0 10px', borderRadius: 999,
      border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,.35))', background: 'transparent',
      // 不用 inherit：浅色页头会把文字染成同样的浅色而看不清，固定用宿主主文字色。
      color: 'var(--dsw-alias-label-primary, #1f2329)', fontSize: 12, lineHeight: 1, cursor: face.enabled ? 'pointer' : 'not-allowed',
      opacity: face.enabled ? 1 : 0.5, whiteSpace: 'nowrap', flex: 'none',
    },
    onClick: () => { if (active) face.close(kind); else face.open({ kind, title }) },
  }, createElement('span', { 'aria-hidden': true }, '✦'), active ? face.t('close') : face.t('process'))
}
