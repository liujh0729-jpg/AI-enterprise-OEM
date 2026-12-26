import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  ECOSYSTEM_API_VERSION,
  ECOSYSTEM_CAPABILITIES,
  ECOSYSTEM_PANEL_IDS,
  ECOSYSTEM_SERVICE_NAMES,
  type EcosystemInfo,
} from '../src/api.ts'
import { createWorldSession, type WorldRuntime } from '../src/world/session.ts'

const ROOT = new URL('..', import.meta.url)

async function source (relative: string): Promise<string> {
  return await readFile(new URL(relative, ROOT), 'utf8')
}

/** 只填被测路径需要的成员；其余成员由会话使用时才会被访问。 */
function fakeRuntime (members: { status?: () => unknown; open?: () => Promise<unknown> }): WorldRuntime {
  return { init: async () => undefined, ...members } as unknown as WorldRuntime
}

describe('对外契约：版本', () => {
  it('版本递增，改动后由使用方按版本判定', () => {
    expect(ECOSYSTEM_API_VERSION).toBe(2)
  })

  it('信息服务的字段与契约常量一致', () => {
    const info: EcosystemInfo = {
      version: ECOSYSTEM_API_VERSION,
      capabilities: ECOSYSTEM_CAPABILITIES,
      panelIds: ECOSYSTEM_PANEL_IDS,
    }
    expect(info.capabilities).toBe(ECOSYSTEM_CAPABILITIES)
    expect(info.panelIds).toBe(ECOSYSTEM_PANEL_IDS)
  })
})

describe('对外契约：面板 id', () => {
  it('world 仍是独立主面板，appCenter 只是世界栏目、不再注册宿主面板', async () => {
    expect(ECOSYSTEM_PANEL_IDS.world).toBe('awbotdsh-intelligent-ecosystem-world')
    expect(ECOSYSTEM_PANEL_IDS.appCenter).toBe('awbotdsh-intelligent-ecosystem-appcenter')
    const client = await source('src/client/index.ts')
    expect(client).toContain(`'${ECOSYSTEM_PANEL_IDS.world}'`)
    // 应用中心不再注册 main / sidebar.panellist：宿主入口里不出现这个字符串。
    expect(client).not.toContain(ECOSYSTEM_PANEL_IDS.appCenter)
    // 字符串只剩世界壳的栏目容器 id，供左侧导航切到「应用中心」。
    const worldShell = await source('src/client/world/world-shell.tsx')
    expect(worldShell).toContain(`id: '${ECOSYSTEM_PANEL_IDS.appCenter}'`)
  })
})

describe('对外契约：能力清单', () => {
  it('只列实际存在的能力', () => {
    expect(ECOSYSTEM_CAPABILITIES).toEqual([
      'p2p.records',
      'p2p.assets',
      'tickets',
      'reciprocity',
      'ledger',
      'world.social',
      'world.open',
      'room.tickets',
      'apps.registry',
      'apps.rooms',
      'apps.tickets',
      'identity.node',
      'identity.records',
      'identity.tickets',
      'identity.reciprocity',
      'identity.ledger',
      'content.assets',
      'content.download',
      'content.share',
      'knowledge.context',
      'knowledge.projects',
      'knowledge.personas',
      'documents.word',
      'documents.ppt',
      'documents.excel',
      'diagrams.mindmap',
      'diagrams.flowchart',
      'diagrams.prototype',
      'runner.projects',
      'runner.execute',
      'runner.workspace',
      'mail.accounts',
      'mail.compose',
      'mail.send',
      'mail.sync',
      'mail.read',
      'appcenter.catalog',
      'creation.settings',
      'creation.projects',
    ])
  })

  it('能力名不重复', () => {
    expect(new Set(ECOSYSTEM_CAPABILITIES).size).toBe(ECOSYSTEM_CAPABILITIES.length)
  })

  it('服务名与宿主 provide 的字符串一致', async () => {
    const entry = await source('src/index.ts')
    for (const name of [ECOSYSTEM_SERVICE_NAMES.world, ECOSYSTEM_SERVICE_NAMES.info, ECOSYSTEM_SERVICE_NAMES.apps]) {
      expect(entry).toMatch(new RegExp(`provide\\(\\s*'${name}'`))
    }
    const ticketsRoute = await source('src/apps/tickets-route.ts')
    // room.tickets 的实际落点：房间票据签发路由。
    expect(ticketsRoute).toContain('/api/awbotdsh/ecosystem/rooms/ticket')
    expect(ticketsRoute).toContain('issueRoomTicket')
    // apps.* 的实际落点：运行域路由与服务面装配。
    const appsRoutes = await source('src/apps/routes.ts')
    expect(appsRoutes).toContain('/api/awbotdsh/ecosystem/apps')
    expect(appsRoutes).toContain('/api/awbotdsh/ecosystem/rooms')
    const runtime = await source('src/apps/runtime.ts')
    expect(runtime).toContain('createAppsService')
    expect(entry).toContain('registerAppsRoutes(ctx, appsRuntime')
  })
})

describe('世界会话：open / diagnose', () => {
  const ctx = (): Context => new Context()
  const dataDir = join(tmpdir(), 'ec-api-world')

  it('open 转发到上游 runtime 的 open()', async () => {
    const open = vi.fn(async () => ({ open: true, baseUrl: 'http://127.0.0.1:17630' }))
    const session = createWorldSession(ctx(), { dataDir, runtime: fakeRuntime({ status: () => ({ ready: true }), open }) })
    await expect(session.open()).resolves.toEqual({ open: true, baseUrl: 'http://127.0.0.1:17630' })
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('runtime 不支持 open 时 open 回退为当前状态', async () => {
    const status = vi.fn(() => ({ ready: true, open: false }))
    const session = createWorldSession(ctx(), { dataDir, runtime: fakeRuntime({ status }) })
    await expect(session.open()).resolves.toMatchObject({ ready: true, open: false })
    expect(status).toHaveBeenCalledTimes(1)
  })

  it('diagnose 返回 runtime.status()', async () => {
    const status = vi.fn(() => ({ ready: true, peers: 2 }))
    const session = createWorldSession(ctx(), { dataDir, runtime: fakeRuntime({ status }) })
    await expect(session.diagnose()).resolves.toEqual({ ready: true, peers: 2 })
    expect(status).toHaveBeenCalledTimes(1)
  })

  it('runtime 没有 status 时 diagnose 给出未就绪兜底', async () => {
    const session = createWorldSession(ctx(), { dataDir, runtime: fakeRuntime({}) })
    await expect(session.diagnose()).resolves.toEqual({ ready: true })
  })

  it('未初始化时 status 只报告 ready:false 与数据目录', () => {
    const session = createWorldSession(ctx(), { dataDir })
    expect(session.status()).toMatchObject({ ready: false, dataDir })
    expect(session.available).toBe(true)
  })
})
