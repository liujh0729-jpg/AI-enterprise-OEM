/**
 * 电脑工作区列表：只供手机选择「向主机发送指令」的目标工作区。
 * 覆盖登记表映射、登记表为空时按会话目录合成、编号为空的行丢弃、服务缺失时回空表。
 */
import { describe, expect, it } from 'vitest'
import { WorkspaceBrowser } from '../src/platform/workspace-browser.ts'

interface WorkspaceRow {
  id: string
  title: string
  path: string
}

interface SessionRow {
  header: Record<string, unknown>
}

interface Spec {
  workspaces?: WorkspaceRow[] | 'missing' | 'no-list' | 'bad-list'
  sessions?: SessionRow[] | 'missing' | 'bad-list' | 'no-list'
}

/** 宿主替身：只提供 ctx.get 与工作区列表用到的服务方法。 */
function harness(spec: Spec = {}): WorkspaceBrowser {
  const services: Record<string, unknown> = {}
  if (spec.workspaces !== 'missing') {
    const rows = Array.isArray(spec.workspaces) ? spec.workspaces : []
    const registry: Record<string, unknown> = {}
    if (spec.workspaces !== 'no-list') registry.list = () => (spec.workspaces === 'bad-list' ? 'oops' : rows)
    services.workspaceRegistry = registry
  }
  if (spec.sessions !== 'missing') {
    const rows = Array.isArray(spec.sessions) ? spec.sessions : []
    const query: Record<string, unknown> = {}
    if (spec.sessions !== 'no-list') query.listSessions = async () => (spec.sessions === 'bad-list' ? 'oops' : rows)
    services.sessionQuery = query
  }
  const ctx = { get: (name: string) => services[name] }
  return new WorkspaceBrowser({ ctx: ctx as never })
}

function session(cwd: string): SessionRow {
  return { header: { id: `s-${cwd}`, cwd, createdAt: 1_700_000_000_000 } }
}

describe('工作区列表', () => {
  it('回编号、名称与目录，顺序跟登记表', async () => {
    const browser = harness({
      workspaces: [
        { id: 'ws-1', title: '企业后台', path: 'C:/work/enterprise' },
        { id: 'ws-2', title: '小程序', path: 'C:/work/miniapp' },
      ],
    })
    expect(await browser.listWorkspaces()).toEqual([
      { id: 'ws-1', title: '企业后台', path: 'C:/work/enterprise' },
      { id: 'ws-2', title: '小程序', path: 'C:/work/miniapp' },
    ])
  })

  it('登记表为空时按会话目录合成工作区，同名目录只留一条', async () => {
    const browser = harness({
      workspaces: [],
      sessions: [session('C:/work/a'), session('C:/work/a'), session('C:/work/b')],
    })
    expect(await browser.listWorkspaces()).toEqual([
      { id: 'C:/work/a', title: 'a', path: 'C:/work/a' },
      { id: 'C:/work/b', title: 'b', path: 'C:/work/b' },
    ])
  })

  it('编号为空的行丢弃；登记表或会话服务缺失时回空表', async () => {
    expect(await harness({ workspaces: [{ id: '', title: '坏行', path: 'C:/x' }] }).listWorkspaces()).toEqual([])
    expect(await harness({ workspaces: 'missing' }).listWorkspaces()).toEqual([])
    expect(await harness({ workspaces: 'no-list', sessions: 'missing' }).listWorkspaces()).toEqual([])
    expect(await harness({ workspaces: 'bad-list', sessions: 'bad-list' }).listWorkspaces()).toEqual([])
  })
})
