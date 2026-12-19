/**
 * 矩阵发布计划：一批账号 + 一批草稿的错峰分发。
 *
 * 移植自 AiToEarn 的矩阵发布（计划、绑定账号、草稿供给策略）。计划记录在本地库
 * matrixPlans；供给时按策略从草稿池取草稿，生成发布记录写入 publishes（status QUEUED，
 * 等待发布队列执行）：
 * - CONSUME：每消费一次草稿 useCount +1，优先取用得最少的草稿；
 * - REUSE：同一批草稿可反复分发，不累加 useCount。
 * 只有 ACTIVE 的计划才允许供给；账号必须存在且状态 ACTIVE。
 */
import type { HubDeps, HubModule } from './hub.ts'
import type { HubDraft, HubMatrixPlan, HubPublishTask } from './hub-store.ts'
import { HUB_PLATFORMS } from './hub.ts'
import { PLATFORM_LABELS } from './hub-overview.ts'
import { bumpDraftUseCount, draftUseCountOf } from './hub-drafts.ts'

/** 发布记录上的计划归属（HubPublishTask 没有该字段，作为扩展记录保存）。 */
type PublishRow = HubPublishTask & { planId?: number; draftId?: number }

const PLAN_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'DONE'] as const
const MAX_SUPPLY_RECORDS = 200

function numberList (raw: unknown): number[] {
  return Array.isArray(raw) ? [...new Set(raw.map(Number).filter(value => Number.isFinite(value)))] : []
}

function planOf (db: ReturnType<HubDeps['store']['snapshot']>, id: number): HubMatrixPlan {
  const plan = db.matrixPlans.find(item => item.id === id)
  if (!plan) throw new Error('矩阵发布计划不存在或已被删除')
  return plan
}

function planSummary (deps: HubDeps, plan: HubMatrixPlan): Record<string, unknown> {
  const db = deps.store.snapshot()
  const accounts = plan.accountIds.map(id => db.accounts.find(item => item.id === id)).filter(item => item !== undefined)
  const records = db.publishes.filter(item => (item as PublishRow).planId === plan.id)
  const statusCount = (status: string): number => records.filter(item => item.status === status).length
  return {
    ...plan,
    accountCount: accounts.length,
    missingAccounts: plan.accountIds.length - accounts.length,
    activeAccounts: accounts.filter(item => item.status === 'ACTIVE').length,
    platforms: [...new Set(accounts.map(item => item.platform))],
    draftSupplyCount: db.drafts.length,
    records: records.length,
    recordStatus: {
      QUEUED: statusCount('QUEUED'), RUNNING: statusCount('RUNNING'), DONE: statusCount('DONE'),
      FAILED: statusCount('FAILED'), CANCELLED: statusCount('CANCELLED'), DRAFT: statusCount('DRAFT'),
    },
    updatedAt: plan.createdAt,
  }
}

function draftMatchesAccount (draft: HubDraft, platform: string): boolean {
  const keys = Object.keys(draft.platformOptions ?? {})
  return keys.length === 0 || keys.includes(platform)
}

function pickDraft (pool: HubDraft[], strategy: HubMatrixPlan['draftSupply']): HubDraft | undefined {
  const sorted = pool.slice().sort((a, b) => strategy === 'CONSUME'
    ? draftUseCountOf(a) - draftUseCountOf(b) || a.id - b.id
    : a.id - b.id)
  return sorted[0]
}

function readMatrixPlan (deps: HubDeps, action: string, query: URLSearchParams): unknown {
  if (action === 'matrix-plan') {
    return { plans: deps.store.snapshot().matrixPlans.map(plan => planSummary(deps, plan)), statuses: PLAN_STATUSES }
  }
  if (action === 'matrix-plan/get') {
    const plan = planOf(deps.store.snapshot(), Number(query.get('id') || 0))
    const summary = planSummary(deps, plan)
    const db = deps.store.snapshot()
    return {
      plan: summary,
      accounts: plan.accountIds.map(id => db.accounts.find(item => item.id === id) ?? { id, missing: true }),
      overview: {
        accounts: summary.accountCount,
        activeAccounts: summary.activeAccounts,
        draftSupply: summary.draftSupplyCount,
        records: summary.records,
        recordStatus: summary.recordStatus,
      },
    }
  }
  if (action === 'matrix-plan/overview') {
    const platform = query.get('platform') || ''
    const db = deps.store.snapshot()
    const keys = platform ? [platform] : HUB_PLATFORMS
    return {
      platforms: keys.map((key) => {
        const accountIds = new Set(db.accounts.filter(item => item.platform === key).map(item => item.id))
        const plans = db.matrixPlans.filter(plan => plan.accountIds.some(id => accountIds.has(id)))
        const records = db.publishes.filter(item => (item.platform === key) || (item as PublishRow).planId && plans.some(plan => plan.id === (item as PublishRow).planId))
        return {
          platform: key,
          label: PLATFORM_LABELS[key] ?? key,
          plans: plans.length,
          activePlans: plans.filter(plan => plan.status === 'ACTIVE').length,
          records: records.length,
          queued: records.filter(item => item.status === 'QUEUED').length,
          done: records.filter(item => item.status === 'DONE').length,
        }
      }),
      totalPlans: db.matrixPlans.length,
      totalRecords: db.publishes.length,
    }
  }
  throw new Error('接口不存在')
}

async function supplyDrafts (deps: HubDeps, body: Record<string, unknown>): Promise<unknown> {
  const id = Number(body.id || 0)
  const plan = planOf(deps.store.snapshot(), id)
  if (plan.status !== 'ACTIVE') throw new Error(`计划「${plan.name}」当前是 ${plan.status}：请先把状态改为 ACTIVE 再供给草稿`)
  if (!plan.accountIds.length) throw new Error('该计划还没有绑定账号：请先绑定至少一个账号')
  const groupId = Number(body.groupId || 0)
  const perAccount = Math.min(20, Math.max(1, Number(body.count || 1) || 1))
  const scheduledAt = String(body.scheduledAt || '')

  return deps.store.mutate((db) => {
    const target = db.matrixPlans.find(item => item.id === id)
    if (!target) throw new Error('矩阵发布计划不存在或已被删除')
    if (target.status !== 'ACTIVE') throw new Error('计划状态已变化：只有 ACTIVE 的计划允许供给草稿')
    const accounts = target.accountIds
      .map(accountId => db.accounts.find(item => item.id === accountId))
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
    const usable = accounts.filter(item => item.status === 'ACTIVE')
    if (!usable.length) throw new Error('计划绑定的账号都不可用（不存在或非 ACTIVE）：请先到账号矩阵重新登录')

    const created: Array<{ id: number; accountId: number; draftId: number }> = []
    const skipped: Array<{ accountId: number; reason: string }> = []
    for (const account of usable) {
      for (let index = 0; index < perAccount; index += 1) {
        if (created.length >= MAX_SUPPLY_RECORDS) break
        const pool = db.drafts.filter(draft =>
          (!groupId || draft.groupId === groupId)
          && !db.publishes.some(row => (row as PublishRow).draftId === draft.id && (row as PublishRow).planId === id && row.status !== 'DONE' && row.status !== 'FAILED' && row.status !== 'CANCELLED')
          && draftMatchesAccount(draft, account.platform))
        const draft = pickDraft(pool, target.draftSupply)
        if (!draft) {
          skipped.push({ accountId: account.id, reason: '草稿池没有可用草稿' })
          break
        }
        const publishId = deps.store.nextId(db, 'publishes')
        const row: PublishRow = {
          id: publishId, platform: account.platform, accountIds: [account.id],
          title: draft.title, body: draft.desc, topics: draft.topics.slice(),
          media: draft.mediaIds.map(mediaId => String(db.mediaAssets.find(asset => asset.id === mediaId)?.path ?? mediaId)),
          cover: '', mode: 'LOCAL_DRAFT', status: 'QUEUED', scheduledAt, error: '', resultUrl: '',
          createdAt: new Date().toISOString(), planId: id, draftId: draft.id,
        }
        db.publishes.push(row)
        if (target.draftSupply === 'CONSUME') bumpDraftUseCount(draft)
        created.push({ id: publishId, accountId: account.id, draftId: draft.id })
      }
    }
    return {
      planId: id, supply: target.draftSupply, created: created.length, rows: created,
      skipped, hint: target.draftSupply === 'CONSUME' ? '已按消费策略推进草稿 useCount' : '复用策略：草稿可重复分发，useCount 不变',
    }
  })
}

async function writeMatrixPlan (deps: HubDeps, action: string, body: Record<string, unknown>): Promise<unknown> {
  if (action === 'matrix-plan/save') {
    const id = Number(body.id || 0)
    const name = String(body.name ?? '').trim()
    if (!name) throw new Error('请填写计划名称')
    const accountIds = numberList(body.accountIds)
    const supply = body.draftSupply === 'REUSE' ? 'REUSE' : body.draftSupply === 'CONSUME' ? 'CONSUME' : undefined
    return deps.store.mutate((db) => {
      const existing = id ? db.matrixPlans.find(item => item.id === id) : undefined
      if (existing) {
        existing.name = name
        if (body.accountIds !== undefined) existing.accountIds = accountIds
        if (supply) existing.draftSupply = supply
        return { id: existing.id, updated: true }
      }
      const plan: HubMatrixPlan = {
        id: deps.store.nextId(db, 'matrixPlans'), name, status: 'DRAFT',
        accountIds, draftSupply: supply ?? 'CONSUME', createdAt: new Date().toISOString(),
      }
      db.matrixPlans.push(plan)
      return { id: plan.id, created: true }
    })
  }
  if (action === 'matrix-plan/status') {
    const id = Number(body.id || 0)
    const status = String(body.status || '').toUpperCase()
    if (!(PLAN_STATUSES as readonly string[]).includes(status)) throw new Error('状态只能是 DRAFT / ACTIVE / PAUSED / DONE')
    return deps.store.mutate((db) => {
      const plan = planOf(db, id)
      plan.status = status as HubMatrixPlan['status']
      return { id, status: plan.status }
    })
  }
  if (action === 'matrix-plan/delete') {
    const id = Number(body.id || 0)
    return deps.store.mutate((db) => {
      planOf(db, id)
      db.matrixPlans = db.matrixPlans.filter(item => item.id !== id)
      return { deleted: id }
    })
  }
  if (action === 'matrix-plan/bind') {
    const id = Number(body.id || 0)
    const accountIds = numberList(body.accountIds)
    if (!accountIds.length) throw new Error('请选择要绑定的账号')
    return deps.store.mutate((db) => {
      const plan = planOf(db, id)
      const known = accountIds.filter(accountId => db.accounts.some(item => item.id === accountId))
      if (!known.length) throw new Error('所选账号都不存在：请先在账号矩阵接入账号')
      plan.accountIds = [...new Set([...plan.accountIds, ...known])]
      return { id, accountIds: plan.accountIds }
    })
  }
  if (action === 'matrix-plan/unbind') {
    const id = Number(body.id || 0)
    const accountId = Number(body.accountId || 0)
    return deps.store.mutate((db) => {
      const plan = planOf(db, id)
      plan.accountIds = plan.accountIds.filter(item => item !== accountId)
      return { id, accountIds: plan.accountIds }
    })
  }
  if (action === 'matrix-plan/validate') {
    const id = Number(body.id || 0)
    const db = deps.store.snapshot()
    const plan = planOf(db, id)
    const rows = plan.accountIds.map((accountId) => {
      const account = db.accounts.find(item => item.id === accountId)
      return {
        accountId,
        exists: Boolean(account),
        name: account?.name ?? '',
        platform: account?.platform ?? '',
        status: account?.status ?? 'MISSING',
        available: Boolean(account && account.status === 'ACTIVE'),
        reason: !account ? '账号不存在' : account.status === 'ACTIVE' ? '' : `账号状态为 ${account.status}，请重新登录后再用`,
      }
    })
    return { id, ok: rows.every(row => row.available), rows }
  }
  if (action === 'matrix-plan/draft-supply') return supplyDrafts(deps, body)
  throw new Error('接口不存在')
}

export function createMatrixPlanModule (): HubModule {
  return {
    name: 'matrix-plan',
    actions: ['matrix-plan'],
    read: (deps, action, query) => readMatrixPlan(deps, action, query),
    write: (deps, action, body) => writeMatrixPlan(deps, action, body),
  }
}
