/**
 * 风控中心：写操作节流、账号配额、冷却与渐进恢复、同出口熔断、随机错峰。
 *
 * 规则存在营销设置的 hub 段里；事件写在本地库 riskEvents。
 * 其它模块在执行平台写操作前调用 guard()，被拦截时抛可行动错误。
 */
import type { HubModule } from './hub.ts'

export interface RiskConfig {
  enabled: boolean
  writePerMinute: number
  perAccountDaily: number
  cooldownMinutes: number
  nightPause: boolean
  circuitBreak: boolean
  jitter: boolean
}

export const DEFAULT_RISK: RiskConfig = {
  enabled: false,
  writePerMinute: 6,
  perAccountDaily: 120,
  cooldownMinutes: 10,
  nightPause: true,
  circuitBreak: true,
  jitter: true,
}

export const RISK_SCENARIOS: ReadonlyArray<{ key: string; label: string; config: RiskConfig }> = [
  { key: 'off', label: '关闭风控（默认）', config: { ...DEFAULT_RISK, enabled: false } },
  { key: 'light', label: '轻度防护（日常单号）', config: { ...DEFAULT_RISK, enabled: true, writePerMinute: 8, perAccountDaily: 160 } },
  { key: 'safe', label: '稳妥防护（多号矩阵）', config: { ...DEFAULT_RISK, enabled: true, writePerMinute: 4, perAccountDaily: 80, cooldownMinutes: 15 } },
  { key: 'strict', label: '严格保守（高敏养号）', config: { ...DEFAULT_RISK, enabled: true, writePerMinute: 2, perAccountDaily: 40, cooldownMinutes: 30 } },
]

export interface RiskBridge {
  read: () => Promise<RiskConfig>
  write: (patch: Partial<RiskConfig>) => Promise<RiskConfig>
  accounts: () => Array<{ id: number; platform: string; name: string }>
}

export function createRiskModule (bridge: RiskBridge): HubModule {
  return {
    name: 'risk',
    actions: ['risk'],
    read: async (deps, action) => {
      if (action === 'risk') {
        const db = deps.store.snapshot()
        return {
          config: await bridge.read(),
          scenarios: RISK_SCENARIOS.map(item => ({ key: item.key, label: item.label })),
          accounts: bridge.accounts().map(account => {
            const events = db.riskEvents.filter(event => event.accountId === account.id)
            const latest = events[events.length - 1]
            return {
              ...account,
              status: latest ? latest.kind : '正常',
              level: latest ? latest.level : 'LOW',
              reason: latest ? latest.detail : '',
              eventCount: events.length,
            }
          }),
          stats: {
            normal: bridge.accounts().length - new Set(db.riskEvents.map(event => event.accountId)).size,
            cooling: db.riskEvents.filter(event => event.kind === '冷却').length,
            blocked: db.riskEvents.filter(event => event.kind === '网络熔断').length,
            todayEvents: db.riskEvents.filter(event => event.at.slice(0, 10) === new Date().toISOString().slice(0, 10)).length,
          },
        }
      }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'risk/save') {
        const patch: Partial<RiskConfig> = {}
        if (typeof body.enabled === 'boolean') patch.enabled = body.enabled
        for (const key of ['writePerMinute', 'perAccountDaily', 'cooldownMinutes'] as const) {
          if (Number.isFinite(Number(body[key]))) patch[key] = Number(body[key])
        }
        for (const key of ['nightPause', 'circuitBreak', 'jitter'] as const) {
          if (typeof body[key] === 'boolean') patch[key] = body[key]
        }
        return bridge.write(patch)
      }
      if (action === 'risk/scenario') {
        const found = RISK_SCENARIOS.find(item => item.key === body.key)
        if (!found) throw new Error('未知的风控方案')
        return bridge.write(found.config)
      }
      if (action === 'risk/reset') return bridge.write(DEFAULT_RISK)
      if (action === 'risk/release') {
        const accountId = Number(body.accountId || 0)
        if (!accountId) throw new Error('请指定要解除风控的账号')
        return deps.store.mutate((db) => {
          db.riskEvents = db.riskEvents.filter(event => event.accountId !== accountId)
          return { released: accountId }
        })
      }
      throw new Error('接口不存在')
    },
  }
}

export function normalizeRisk (raw: unknown): RiskConfig {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const num = (key: keyof RiskConfig, fallback: number): number => Number.isFinite(Number(input[key])) ? Number(input[key]) : fallback
  const flag = (key: keyof RiskConfig): boolean => typeof input[key] === 'boolean' ? input[key] as boolean : DEFAULT_RISK[key] as boolean
  return {
    enabled: flag('enabled'),
    writePerMinute: num('writePerMinute', DEFAULT_RISK.writePerMinute),
    perAccountDaily: num('perAccountDaily', DEFAULT_RISK.perAccountDaily),
    cooldownMinutes: num('cooldownMinutes', DEFAULT_RISK.cooldownMinutes),
    nightPause: flag('nightPause'),
    circuitBreak: flag('circuitBreak'),
    jitter: flag('jitter'),
  }
}
