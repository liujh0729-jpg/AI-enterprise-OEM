import { redacted } from './knowledge-prompts.js'
import { record, records, strOf } from './narrow.js'

export interface DiscoveredTool { name: string; description: string; parameters: string[] }
export interface ToolDiscovery {
  available: boolean
  scope: 'global' | 'session'
  sessionId?: string
  warning?: string
  tools: DiscoveredTool[]
}
/** Context surface consumed for discovery: the service store, optional tools facade and agents service. */
interface DiscoveryContext {
  get?(name: string): unknown
  tools?: unknown
  agents?: { get?(sessionId: string): unknown }
}

/** Read the same public schema registry used by the Host, without executing tools. */
export function discoverHostTools(ctx: DiscoveryContext, sessionId = ''): ToolDiscovery {
  const result: ToolDiscovery = { available: false, scope: 'global', tools: [] }
  try {
    const registry = record(ctx.get?.('tools') ?? ctx.tools)
    const listSchemas = registry.schemas
    if (typeof listSchemas !== 'function') {
      return { ...result, warning: '宿主工具目录暂不可读取，手动登记仍可使用。' }
    }
    const readSchemas = listSchemas as (agent: unknown) => unknown
    // agents 是可选服务：走服务存储读取，未提供时按宿主全局工具目录处理。
    const agents = record(ctx.get?.('agents') ?? ctx.agents)
    const readAgent = agents.get
    const agent = sessionId && typeof readAgent === 'function'
      ? (readAgent as (id: string) => unknown).call(agents, sessionId)
      : undefined
    if (agent) {
      result.scope = 'session'
      result.sessionId = sessionId
    } else if (sessionId) {
      result.warning = '该会话尚无活动工具上下文，当前显示宿主全局工具；未启动或恢复会话。'
    }
    const listed = readSchemas.call(registry, agent)
    if (!Array.isArray(listed)) throw new Error('Invalid registry response')
    const unique = new Map<string, DiscoveredTool>()
    for (const schema of records(listed)) {
      if (typeof schema.name !== 'string' || !schema.name) continue
      unique.set(schema.name, {
        name: redacted(schema.name).slice(0, 200),
        description: redacted(strOf(schema.description)).slice(0, 2000),
        parameters: Object.keys(record(record(schema.parameters).properties)).map(key => redacted(key).slice(0, 100)),
      })
    }
    return { ...result, available: true, tools: [...unique.values()].sort((a, b) => a.name.localeCompare(b.name)) }
  } catch {
    return { ...result, warning: '读取宿主工具目录失败，保留手动登记；可稍后刷新重试。' }
  }
}
