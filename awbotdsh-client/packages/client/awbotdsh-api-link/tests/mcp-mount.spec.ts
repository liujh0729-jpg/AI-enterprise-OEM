/**
 * MCP 组合点的回归测试。
 *
 * 合并前这里测的是「shim 包再导出 mcp-server」；合并后 shim 不存在了，
 * 要守的东西变成两件事：① 门面确实把 mcp-server 挂成子 fiber 且原样传配置，
 * ② 入口 id 与 `path` / `consent` 仍随包声明走，否则升级后端点会静默变默认值。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-mcp-server', () => ({
  apply: () => undefined,
  inject: ['webServer', 'tools', 'agents', 'attachments', 'systemPrompt'],
  Config: {},
}))

const { mountMcp } = await import('../src/integrations/mcp.ts')

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  name: string
  dsh?: { id?: string; bundle?: { patch?: string }; update?: { sources?: Array<{ kind?: string; url?: string; asset?: string }> } }
}

type Mounted = { name?: string; inject?: readonly string[]; apply?: unknown }

describe('MCP 网关组合点', () => {
  it('把 mcp-server 挂成子 fiber，并把端点与授权方式原样传下去', () => {
    const mounted: Mounted[] = []
    const configs: unknown[] = []
    const ctx = {
      plugin: (definition: Mounted, config?: unknown) => {
        mounted.push(definition)
        configs.push(config)
      },
    }
    mountMcp(ctx as never, { path: '/mcp', consent: 'elicit' })
    assert.equal(mounted.length, 1)
    assert.equal(mounted[0]?.name, 'awbotdsh-mcp')
    assert.deepEqual(mounted[0]?.inject, ['webServer', 'tools', 'agents', 'attachments', 'systemPrompt'])
    assert.deepEqual(configs[0], { path: '/mcp', consent: 'elicit' })
  })

  it('自定义端点不被写死：传什么挂什么', () => {
    const configs: unknown[] = []
    mountMcp({ plugin: (_def: unknown, config?: unknown) => configs.push(config) } as never, {
      path: '/internal/mcp',
      consent: 'auto',
    })
    assert.deepEqual(configs[0], { path: '/internal/mcp', consent: 'auto' })
  })

  it('入口 id、bundle 声明与更新源都指向合并后的包', () => {
    assert.equal(manifest.name, '@aipdd/dsh-awbotdsh-api-link')
    assert.equal(manifest.dsh?.id, 'awbotdsh-api-link')
    assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
    // 更新源先问 npm，再回落到滚动 plugins 索引（与其它 AWBotDSH 包同一通道），不按包名挑 GitHub 资产。
    const sources = manifest.dsh?.update?.sources ?? []
    assert.equal(sources[0]?.kind, 'npm')
    assert.equal(sources[1]?.kind, 'index')
    assert.match(sources[1]?.url ?? '', /\/releases\/download\/plugins\/plugins-index\.json$/u)
  })

  it('cordis 行仍带 path 与 consent，且不再有独立的 awbotdsh-mcp 入口', () => {
    const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
    assert.match(patch, /id: awbotdsh-api-link/u)
    assert.match(patch, /path: \/mcp/u)
    assert.match(patch, /consent: elicit/u)
    assert.doesNotMatch(patch, /- id: awbotdsh-mcp/u)
  })
})
