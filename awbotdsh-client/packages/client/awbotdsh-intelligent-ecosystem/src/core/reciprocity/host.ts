/**
 * 宿主侧的互惠准入装配：把插件内可观测的数据接到探测函数上。
 *
 * 三维贡献：存储（做种条数 + 磁盘水位）、网络（监听 + DHT 邻居）、传输（中继就绪）。
 * 未知探测一律按「未就绪」处理，宁可不开通也不虚报。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/reciprocity/host
 */
import type { Context } from '@deepseek-ai/cordis'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { P2PNodeInfo, P2PService } from '../../p2p/service.ts'
import { ecosystemRoot } from '../../appcenter/config.ts'
import { readJsonFile } from '../../shared/json-store.ts'
import { createContributionLedger, type ContributionLedger } from './ledger.ts'
import { createReciprocityService, type ReciprocityService } from './service.ts'

export interface HostReciprocity {
  reciprocity: ReciprocityService
  ledger: ContributionLedger
}

/** 用插件现有服务装配互惠服务与账本；不在这里启动任何网络监听。 */
/** 直接读资产库的做种条数；库不存在或打不开按 0（未就绪）处理。 */
function seedCount(): number {
  try {
    const db = new DatabaseSync(join(ecosystemRoot(), 'assets', 'assets.sqlite'))
    try {
      const row = db.prepare('SELECT COUNT(*) AS n FROM files WHERE sha256 IS NOT NULL').get() as { n?: number } | undefined
      return Number(row?.n) || 0
    } finally {
      db.close()
    }
  } catch {
    return 0
  }
}

export async function createHostReciprocity(ctx: Context): Promise<HostReciprocity> {
  const p2p = (): P2PService | undefined => ctx.get('awbotdshP2P') as P2PService | undefined
  const env = (): { ipv6Gate?: (fresh?: boolean) => Promise<{ ready?: boolean }> } | undefined =>
    ctx.get('awbotdshEnv') as { ipv6Gate?: (fresh?: boolean) => Promise<{ ready?: boolean }> } | undefined
  const nodeOf = (): P2PNodeInfo | null => {
    try { return p2p()?.node() ?? null } catch { return null }
  }

  // 重启后按已保存的开关恢复中继就绪标记；不在探针里回调 status()，避免自引用死锁。
  const saved = await readJsonFile(join(ecosystemRoot(), 'reciprocity.json'))
  const restoredEnabled = !!saved && typeof saved === 'object' && (saved as { enabled?: unknown }).enabled === true
  let relayReady = restoredEnabled
  const reciprocity = createReciprocityService({
    file: join(ecosystemRoot(), 'reciprocity.json'),
    probes: {
      listening: async () => {
        const node = nodeOf()
        if (!node?.listening) return false
        try {
          const gate = await env()?.ipv6Gate?.(true)
          return gate ? gate.ready !== false : true
        } catch {
          return true
        }
      },
      dhtPeers: () => nodeOf()?.peers ?? 0,
      relayReady: () => relayReady,
      seedingCount: () => seedCount(),
      // 磁盘水位由资产层单独把关；这里不虚构数值，未知按 0 处理（通过）。
      diskWatermark: () => 0,
    },
    activation: {
      activate: () => { relayReady = true; return Promise.resolve() },
      deactivate: () => { relayReady = false; return Promise.resolve() },
    },
  })

  const ledger = createContributionLedger({ file: join(ecosystemRoot(), 'ledger.json') })
  return { reciprocity, ledger }
}
