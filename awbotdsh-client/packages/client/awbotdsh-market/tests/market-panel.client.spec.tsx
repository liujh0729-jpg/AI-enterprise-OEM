// @vitest-environment jsdom
/**
 * 插件广场面板：加载时渲染 3 列骨架屏；本地目录先到先显示；GitHub 数据后到排在最前，
 * GitHub 失败只留一行提示并在后台按退避重试。
 */
import { createElement as h } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'

type Panel = () => ReturnType<typeof h>

/** 最小 ctx：记录 slots.register 的组件，effect 立即执行并返回清理函数。 */
function panelFromApply(): Panel {
  let panel: Panel | undefined
  const ctx = {
    effect: (fn: () => (() => void) | undefined) => fn(),
    slots: {
      inject: (_key: string, callback: () => unknown) => callback(),
      register: (options: { id?: string }, component: Panel) => {
        if (options.id === 'awbotdsh-market') panel = component
        return () => undefined
      },
    },
    get: () => undefined,
  }
  apply(ctx as never)
  if (!panel) throw new Error('市场面板未注册')
  return panel
}

interface Answer { items?: unknown[]; catalog?: unknown; error?: string }

/** 按 method 应答的 fetch 替身；返回 Error 时模拟网络失败。 */
function stubFetch(respond: (method: string, body: Record<string, unknown>) => Answer | Error | Promise<Answer>): string[] {
  const methods: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>
    const method = String(body.method)
    methods.push(method)
    const answer = await respond(method, body)
    if (answer instanceof Error) throw answer
    return { json: async () => ({ ok: true, ...answer }) } as Response
  }))
  return methods
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('plugin market panel', () => {
  it('shows the skeleton card grid while the first catalog answer is pending', async () => {
    let release: ((value: Answer) => void) | undefined
    const pending = new Promise<Answer>((resolve) => { release = resolve })
    stubFetch(method => (method === 'plugins.searchLocal' ? pending : { items: [] }))
    const Panel = panelFromApply()
    render(h(Panel))
    expect(screen.getByRole('status', { name: '加载中' })).toBeTruthy()
    expect(document.querySelectorAll('.adm-card[data-skeleton]')).toHaveLength(6)
    expect(document.querySelectorAll('.adm-grid .adm-card')).toHaveLength(6)
    await act(async () => {
      release?.({ items: [{ name: '@acme/bundled', version: '1.0.0', source: 'bundled' }] })
    })
    expect(screen.queryByRole('status', { name: '加载中' })).toBeNull()
    expect(screen.getByText('@acme/bundled')).toBeTruthy()
  })

  it('renders the local catalog first, then prepends github rows without duplicating a plugin', async () => {
    let releaseGithub: ((value: Answer) => void) | undefined
    const github = new Promise<Answer>((resolve) => { releaseGithub = resolve })
    stubFetch((method) => {
      if (method === 'plugins.searchLocal') {
        return { items: [{ name: '@acme/bundled', version: '1.0.0', source: 'bundled' }] }
      }
      if (method === 'plugins.search') return github
      return { items: [] }
    })
    const Panel = panelFromApply()
    render(h(Panel))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByText('@acme/bundled')).toBeTruthy()
    await act(async () => {
      releaseGithub?.({
        items: [
          { name: '@acme/github', version: '2.0.0', source: 'github-releases' },
          { name: '@acme/bundled', version: '2.0.0', source: 'github-releases' },
        ],
        catalog: { github: { error: null } },
      })
    })
    const names = [...document.querySelectorAll('.adm-name')].map(node => node.textContent)
    expect(names).toEqual(['@acme/github', '@acme/bundled'])
    expect(screen.getAllByText('v2.0.0')).toHaveLength(2)
  })

  it('keeps the list usable when github fails, shows one quiet note, and retries with backoff', async () => {
    vi.useFakeTimers()
    let githubAttempts = 0
    const methods = stubFetch((method) => {
      if (method === 'plugins.searchLocal') return { items: [{ name: '@acme/bundled', source: 'bundled' }] }
      if (method === 'plugins.search') {
        githubAttempts += 1
        if (githubAttempts === 1) return { items: [{ name: '@acme/bundled', source: 'bundled' }], catalog: { github: { error: 'offline' } } }
        return { items: [{ name: '@acme/github', source: 'github-releases' }], catalog: { github: { error: null } } }
      }
      return { items: [] }
    })
    const Panel = panelFromApply()
    render(h(Panel))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText('@acme/bundled')).toBeTruthy()
    expect(screen.getByText('GitHub 插件目录暂时不可用，正在后台重试')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(9_000) })
    expect(methods.filter(method => method === 'plugins.search')).toHaveLength(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(methods.filter(method => method === 'plugins.search')).toHaveLength(2)
    expect(screen.getByText('@acme/github')).toBeTruthy()
    expect(screen.queryByText('GitHub 插件目录暂时不可用，正在后台重试')).toBeNull()
  })
})
