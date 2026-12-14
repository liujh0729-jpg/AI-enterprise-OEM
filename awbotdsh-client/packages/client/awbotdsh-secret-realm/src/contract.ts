/**
 * 智慧生态依赖解析：本插件只消费生态 `./api` 契约，不 import 生态内部实现。
 * @module @aipdd/dsh-awbotdsh-secret-realm/contract
 */
import type {
  EcosystemCapability,
  EcosystemInfo,
  EcosystemLedger,
  EcosystemP2P,
  EcosystemReciprocity,
  EcosystemTickets,
  EcosystemWorld,
} from '@aipdd/dsh-awbotdsh-intelligent-ecosystem/api'

/** 本插件支持的最低生态契约版本；tests/contract-drift.spec.ts 对照生态常量防漂移。 */
export const MIN_ECOSYSTEM_API_VERSION = 2

/**
 * 宿主 Cordis 服务名（生态 `ECOSYSTEM_SERVICE_NAMES` 的镜像清单）；
 * 运行时只经 ctx.get 解析本插件消费的那几项，不在加载阶段 import 生态实现。
 */
export const ECOSYSTEM_SERVICE_NAMES = {
  world: 'awbotdshWorld',
  info: 'awbotdshEcosystemInfo',
  p2p: 'awbotdshP2P',
  tickets: 'awbotdshTickets',
  apps: 'awbotdshApps',
  reciprocity: 'awbotdshReciprocity',
  ledger: 'awbotdshLedger',
  identity: 'awbotdshIdentity',
  content: 'awbotdshContent',
  knowledge: 'awbotdshKnowledge',
  documents: 'awbotdshDocuments',
  diagrams: 'awbotdshDiagrams',
  runner: 'awbotdshRunner',
  mail: 'awbotdshMail',
  appCenter: 'awbotdshAppCenter',
} as const

/** 只读取命名服务的最小 Context 面；宿主 Context 结构上满足它。 */
export interface ContextLike {
  get(name: string): unknown
}

/** 依赖解析失败：调用方据此进入阻塞态，而不是假装能运行。 */
export interface EcosystemProblem {
  code: 'ECOSYSTEM_REQUIRED' | 'ECOSYSTEM_INCOMPATIBLE'
  message: string
  missing: readonly string[]
  minVersion: number
}

export interface EcosystemServices {
  p2p: EcosystemP2P
  tickets: EcosystemTickets
  reciprocity: EcosystemReciprocity
  ledger: EcosystemLedger
  world: EcosystemWorld
  info: EcosystemInfo
}

export type EcosystemResolution =
  | { ok: true; services: EcosystemServices }
  | { ok: false; problem: EcosystemProblem }

/** 游戏运行所需的最小能力面；缺一项即阻塞。 */
const REQUIRED_CAPABILITIES = ['p2p.records', 'tickets', 'reciprocity', 'ledger', 'world.social'] as const satisfies readonly EcosystemCapability[]

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- 该类型参数是调用点的契约（serviceOf<EcosystemP2P>），删掉就要在每个调用点重复断言
function serviceOf<T>(ctx: ContextLike, name: string, methods: readonly string[]): T | null {
  const value = ctx.get(name)
  if (typeof value !== 'object' || value === null) return null
  const row = value as Record<string, unknown>
  for (const method of methods) {
    if (typeof row[method] !== 'function') return null
  }
  return value as T
}

function worldOf(ctx: ContextLike): EcosystemWorld | null {
  const value = serviceOf<EcosystemWorld>(ctx, ECOSYSTEM_SERVICE_NAMES.world, ['status', 'home', 'social', 'open', 'diagnose'])
  if (!value) return null
  return typeof (value as { available?: unknown }).available === 'boolean' ? value : null
}

function infoOf(ctx: ContextLike): EcosystemInfo | null {
  const value = ctx.get(ECOSYSTEM_SERVICE_NAMES.info)
  if (typeof value !== 'object' || value === null) return null
  const row = value as Record<string, unknown>
  if (typeof row.version !== 'number') return null
  if (!Array.isArray(row.capabilities) || !row.capabilities.every(item => typeof item === 'string')) return null
  if (typeof row.panelIds !== 'object' || row.panelIds === null) return null
  return value as EcosystemInfo
}

/**
 * 解析生态依赖。缺失或版本过低都返回结构化问题，不抛异常。
 * @param ctx - 宿主 Context。
 * @returns 服务集合或依赖问题。
 */
export function resolveEcosystem(ctx: ContextLike): EcosystemResolution {
  const p2p = serviceOf<EcosystemP2P>(ctx, ECOSYSTEM_SERVICE_NAMES.p2p, ['node', 'publish', 'find', 'publishAsset', 'findAssets', 'searchAssets', 'publishWorld', 'findWorld', 'searchWorlds', 'requireNetwork'])
  const tickets = serviceOf<EcosystemTickets>(ctx, ECOSYSTEM_SERVICE_NAMES.tickets, ['issue', 'verify', 'revokeEpoch'])
  const reciprocity = serviceOf<EcosystemReciprocity>(ctx, ECOSYSTEM_SERVICE_NAMES.reciprocity, ['status', 'require', 'requirePublic', 'enable'])
  const ledger = serviceOf<EcosystemLedger>(ctx, ECOSYSTEM_SERVICE_NAMES.ledger, ['record', 'appState', 'summary'])
  const world = worldOf(ctx)
  const info = infoOf(ctx)

  const missing: string[] = []
  if (!p2p) missing.push(ECOSYSTEM_SERVICE_NAMES.p2p)
  if (!tickets) missing.push(ECOSYSTEM_SERVICE_NAMES.tickets)
  if (!reciprocity) missing.push(ECOSYSTEM_SERVICE_NAMES.reciprocity)
  if (!ledger) missing.push(ECOSYSTEM_SERVICE_NAMES.ledger)
  if (!world) missing.push(ECOSYSTEM_SERVICE_NAMES.world)
  if (!info) missing.push(ECOSYSTEM_SERVICE_NAMES.info)

  if (missing.length > 0) {
    return {
      ok: false,
      problem: {
        code: 'ECOSYSTEM_REQUIRED',
        message: '秘境奇遇依赖智慧生态：请先安装并启用 awbotdsh-intelligent-ecosystem',
        missing,
        minVersion: MIN_ECOSYSTEM_API_VERSION,
      },
    }
  }

  const resolvedInfo = info as EcosystemInfo
  if (resolvedInfo.version < MIN_ECOSYSTEM_API_VERSION) {
    return {
      ok: false,
      problem: {
        code: 'ECOSYSTEM_INCOMPATIBLE',
        message: `智慧生态契约版本过低：需要 ${MIN_ECOSYSTEM_API_VERSION}，当前 ${resolvedInfo.version}`,
        missing: [],
        minVersion: MIN_ECOSYSTEM_API_VERSION,
      },
    }
  }

  const absent = REQUIRED_CAPABILITIES.filter(capability => !resolvedInfo.capabilities.includes(capability))
  if (absent.length > 0) {
    return {
      ok: false,
      problem: {
        code: 'ECOSYSTEM_INCOMPATIBLE',
        message: `智慧生态缺少能力：${absent.join('、')}`,
        missing: absent,
        minVersion: MIN_ECOSYSTEM_API_VERSION,
      },
    }
  }

  return {
    ok: true,
    services: {
      p2p: p2p as EcosystemP2P,
      tickets: tickets as EcosystemTickets,
      reciprocity: reciprocity as EcosystemReciprocity,
      ledger: ledger as EcosystemLedger,
      world: world as EcosystemWorld,
      info: resolvedInfo,
    },
  }
}
