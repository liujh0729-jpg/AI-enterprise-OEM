import { setTimeout as pause } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { COLLECT_MAX_ATTEMPTS, COLLECT_ITEM_GAP_MS } from './constants.ts'
import { buildAskPrompt, buildParsePrompt } from './collect-prompts.ts'
import { isInWindow, nextWindowOf, weekLabelOf, weekStartOf } from './collect-time.ts'
import { asText, normalizeObservation } from './geo.ts'
import type { LlmRunner } from './llm.ts'
import type { MarketingStore } from './store.ts'
import type {
  GeoCollectItem,
  GeoCollectRun,
  GeoObservation,
  GeoProject,
  GeoQuestion,
  MarketingDatabase,
  MarketingSettings,
} from './types.ts'

interface ActiveRun {
  controller: AbortController
  projectId: number
}

export interface CollectRunView {
  id: number
  projectId: number
  weekStart: string
  periodLabel: string
  mode: 'auto' | 'manual'
  status: string
  planned: number
  done: number
  failed: number
  pending: number
  deferred: boolean
  batchId: number
  startedAt: string | null
  finishedAt: string | null
  windowStart: string | null
  windowEnd: string | null
  lastError: string
}

function runView(run: GeoCollectRun, now: Date): CollectRunView {
  const pending = Math.max(0, run.planned - run.done - run.failed)
  const windowEnd = run.windowEnd ? new Date(run.windowEnd) : null
  return {
    id: run.id,
    projectId: run.projectId,
    weekStart: run.weekStart,
    periodLabel: run.periodLabel,
    mode: run.mode,
    status: run.status,
    planned: run.planned,
    done: run.done,
    failed: run.failed,
    pending,
    deferred: pending > 0 && run.status === 'PENDING' && Boolean(windowEnd && windowEnd.getTime() <= now.getTime()),
    batchId: run.batchId,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    windowStart: run.windowStart,
    windowEnd: run.windowEnd,
    lastError: run.lastError,
  }
}

/**
 * GEO 采集执行器：手工/自动两条通道共用同一套提问与解析流程。
 * 自动任务只在本进程存活时运行；关掉客户端后下次启动会从待跑项继续。
 */
export class GeoCollector {
  private readonly active = new Map<number, ActiveRun>()
  private timer: ReturnType<typeof setInterval> | undefined
  private ticking = false

  constructor(
    private readonly ctx: Context,
    private readonly store: MarketingStore,
    private readonly readSettings: () => MarketingSettings,
    private readonly llm: LlmRunner,
  ) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => { void this.tick() }, 60_000)
    this.timer.unref()
    const first = setTimeout(() => { void this.tick() }, 1500)
    first.unref()
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    for (const run of this.active.values()) run.controller.abort()
    this.active.clear()
  }

  /** 可用平台 = 项目平台中已在插件设置里绑定宿主模型的那些。 */
  private usablePlatforms(project: GeoProject): { usable: string[]; skipped: string[] } {
    const bindings = this.readSettings().modelBindings
    const usable: string[] = []
    const skipped: string[] = []
    for (const platform of project.platforms) {
      if (bindings[platform]) usable.push(platform)
      else skipped.push(`${platform}（未绑定模型）`)
    }
    if (!project.platforms.length) skipped.push('项目未配置监控平台')
    return { usable, skipped }
  }

  statusOf(projectId: number, now = new Date()): Record<string, unknown> {
    const db = this.store.snapshot()
    const project = db.projects.find(item => item.id === projectId)
    if (!project) throw new Error('GEO 项目不存在')
    const weekStart = weekStartOf(now)
    const weekKey = weekStart.toISOString()
    const runs = db.runs
      .filter(item => item.projectId === projectId)
      .sort((left, right) => right.id - left.id)
      .slice(0, 5)
    const questionCount = db.questions.filter(item => item.projectId === projectId && item.status === 'ACTIVE').length
    const { usable, skipped } = this.usablePlatforms(project)
    const window = nextWindowOf(now, weekStart)
    const current = runs.find(item => item.mode === 'auto' && item.weekStart === weekKey)
      || runs.find(item => item.weekStart === weekKey)
      || null
    return {
      enabled: project.autoCollect === 1,
      updatedBy: project.autoCollectBy,
      updatedAt: project.autoCollectAt,
      weekStart: weekStart.toISOString(),
      weekLabel: weekLabelOf(weekStart),
      windowStart: window?.start.toISOString() || null,
      windowEnd: window?.end.toISOString() || null,
      inWindow: isInWindow(now),
      questionCount,
      usablePlatforms: usable,
      skippedPlatforms: skipped,
      plannedPerRun: questionCount * usable.length,
      currentRun: current ? runView(current, now) : null,
      recentRuns: runs.map(item => runView(item, now)),
    }
  }

  async setEnabled(projectId: number, enabled: boolean, by: string): Promise<Record<string, unknown>> {
    const now = new Date()
    const weekStart = weekStartOf(now)
    await this.store.mutate((db) => {
      const project = db.projects.find(item => item.id === projectId)
      if (!project) throw new Error('GEO 项目不存在')
      project.autoCollect = enabled ? 1 : 0
      project.autoCollectBy = by
      project.autoCollectAt = now.toISOString()
      project.updatedAt = now.toISOString()
      if (!enabled) {
        for (const run of db.runs) {
          if (run.projectId !== projectId) continue
          if (run.weekStart !== weekStart.toISOString()) continue
          if (run.status === 'PENDING' || run.status === 'RUNNING') {
            run.status = 'CANCELLED'
            run.lastError = '已关闭自动采集，本期不再继续'
            run.finishedAt = now.toISOString()
            run.updatedAt = now.toISOString()
          }
        }
      }
    })
    if (!enabled) {
      for (const [runId, active] of this.active) {
        if (active.projectId === projectId) {
          active.controller.abort()
          this.active.delete(runId)
        }
      }
    } else {
      const weekKey = weekStart.toISOString()
      await this.store.mutate((db) => {
        for (const run of db.runs) {
          if (run.projectId !== projectId || run.mode !== 'auto') continue
          if (run.weekStart !== weekKey || run.status !== 'CANCELLED') continue
          run.status = 'PENDING'
          run.lastError = '重新开启自动采集，本期继续'
          run.updatedAt = now.toISOString()
        }
      })
      await this.planWeek(projectId, weekStart, 'auto', now)
    }
    return this.statusOf(projectId, now)
  }

  /** 立即执行本期任务（不等待窗口），用于没有常驻进程时手动触发。 */
  async collectNow(projectId: number): Promise<Record<string, unknown>> {
    const now = new Date()
    const run = await this.planWeek(projectId, weekStartOf(now), 'manual', now)
    if (!run) throw new Error('无法创建采集任务')
    if (run.status === 'DONE') return this.statusOf(projectId, now)
    void this.executeRun(run.id).catch((error: unknown) => {
      this.ctx.logger.warn(`营销工具 GEO 采集失败：${error instanceof Error ? error.message : String(error)}`)
    })
    return this.statusOf(projectId, now)
  }

  /** 取消某次采集任务。 */
  async cancel(runId: number): Promise<Record<string, unknown>> {
    this.active.get(runId)?.controller.abort()
    await this.store.mutate((db) => {
      const run = db.runs.find(item => item.id === runId)
      if (!run) throw new Error('采集任务不存在')
      if (run.status === 'PENDING' || run.status === 'RUNNING') {
        run.status = 'CANCELLED'
        run.finishedAt = new Date().toISOString()
        run.lastError = '用户取消采集'
        run.updatedAt = new Date().toISOString()
      }
    })
    return { ok: true, runId }
  }

  private async planWeek(
    projectId: number,
    weekStart: Date,
    mode: 'auto' | 'manual',
    now: Date,
  ): Promise<GeoCollectRun | null> {
    const weekKey = weekStart.toISOString()
    return this.store.mutate((db) => {
      const project = db.projects.find(item => item.id === projectId)
      if (!project) throw new Error('GEO 项目不存在')
      if (mode === 'auto') {
        const existing = db.runs.find(item =>
          item.projectId === projectId && item.mode === 'auto' && item.weekStart === weekKey,
        )
        if (existing) return existing
      }
      const questions = db.questions
        .filter(item => item.projectId === projectId && item.status === 'ACTIVE')
        .sort((left, right) => left.priority.localeCompare(right.priority) || left.id - right.id)
      const { usable, skipped } = this.usablePlatforms(project)
      const runId = this.store.nextId(db, 'runs')
      const label = mode === 'manual'
        ? `${weekLabelOf(weekStart)}-手动-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`
        : weekLabelOf(weekStart)
      const run: GeoCollectRun = {
        id: runId,
        projectId,
        weekStart: weekKey,
        periodLabel: label,
        mode,
        status: 'PENDING',
        planned: questions.length * usable.length,
        done: 0,
        failed: 0,
        batchId: 0,
        startedAt: null,
        finishedAt: null,
        windowStart: null,
        windowEnd: null,
        lastError: '',
        items: [],
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      }
      if (!questions.length || !usable.length) {
        run.status = 'DONE'
        run.finishedAt = now.toISOString()
        run.lastError = !questions.length
          ? '本期未排期：项目没有启用中的监控问题'
          : `本期未排期：没有可用采集平台（${skipped.join('、') || '未绑定模型'}）`
      } else {
        run.items = questions.flatMap(question => usable.map(platform => this.createItem(db, runId, projectId, question, platform, now)))
        if (skipped.length) run.lastError = `未纳入本期（${skipped.join('、')}）`
      }
      db.runs.push(run)
      return run
    })
  }

  private createItem(
    db: MarketingDatabase,
    runId: number,
    projectId: number,
    question: GeoQuestion,
    platform: string,
    now: Date,
  ): GeoCollectItem {
    return {
      id: this.store.nextId(db, 'items'),
      runId,
      projectId,
      questionId: question.id,
      platform,
      status: 'PENDING',
      attempts: 0,
      error: '',
      observationId: 0,
      modelVersion: '',
      rawAnswer: null,
      answeredAt: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    }
  }

  /** 调度入口：排本周任务、复位中断任务，窗口内执行待跑项。 */
  async tick(now = new Date()): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      const db = this.store.snapshot()
      const weekKey = weekStartOf(now).toISOString()
      await this.store.mutate((state) => {
        for (const run of state.runs) {
          if (run.status !== 'RUNNING') continue
          if (this.active.has(run.id)) continue
          if (run.weekStart !== weekKey) {
            run.status = 'CLOSED'
            run.finishedAt = now.toISOString()
            run.lastError = '新一期采集已排期，上一期未完成项不再继续'
          } else {
            run.status = 'PENDING'
            run.lastError = '上次执行中断，等待窗口内继续'
          }
          run.updatedAt = now.toISOString()
        }
      })
      for (const project of db.projects) {
        if (project.autoCollect !== 1 || project.status !== 'ACTIVE') continue
        await this.planWeek(project.id, weekStartOf(now), 'auto', now)
      }
      if (!isInWindow(now)) return
      const current = this.store.snapshot().runs
        .filter(run => run.weekStart === weekKey && run.mode === 'auto')
        .filter(run => run.status === 'PENDING' || run.status === 'RUNNING')
        .filter(run => !this.active.has(run.id))
        .sort((left, right) => left.id - right.id)
      for (const run of current) {
        if (!isInWindow(new Date())) break
        await this.executeRun(run.id)
      }
    } catch (error) {
      this.ctx.logger.warn(`营销工具 GEO 调度失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      this.ticking = false
    }
  }

  private async executeRun(runId: number): Promise<void> {
    if (this.active.has(runId)) return
    const snapshot = this.store.snapshot()
    const run = snapshot.runs.find(item => item.id === runId)
    if (!run) return
    if (run.status !== 'PENDING' && run.status !== 'RUNNING') return
    const controller = new AbortController()
    this.active.set(runId, { controller, projectId: run.projectId })
    const now = new Date()
    const window = nextWindowOf(now, weekStartOf(now))
    const windowEndMs = window ? window.end.getTime() : 0
    await this.store.mutate((db) => {
      const target = db.runs.find(item => item.id === runId)
      if (!target) return
      target.status = 'RUNNING'
      target.startedAt = target.startedAt || now.toISOString()
      target.windowStart = window?.start.toISOString() || null
      target.windowEnd = window?.end.toISOString() || null
      target.updatedAt = now.toISOString()
    })
    const errors: string[] = []
    try {
      for (;;) {
        if (controller.signal.aborted) break
        const db = this.store.snapshot()
        const current = db.runs.find(item => item.id === runId)
        if (!current) break
        const pending = current.items.filter(item => item.status === 'PENDING').slice(0, 5)
        if (!pending.length) break
        if (current.mode === 'auto' && (!windowEndMs || Date.now() >= windowEndMs)) break
        for (const item of pending) {
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- controller 由 active 映射中的取消入口触发，类型分析看不到外部引用
          if (controller.signal.aborted) break
          const result = await this.performItem(runId, item.id, controller.signal)
          if (result) errors.push(result)
          await pause(COLLECT_ITEM_GAP_MS, undefined, { signal: controller.signal }).catch(() => undefined)
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        errors.push(error instanceof Error ? error.message : String(error))
        this.ctx.logger.warn(`营销工具 GEO 采集中断：${errors.at(-1) ?? ''}`)
      }
    } finally {
      await this.finalize(runId, errors).catch(() => undefined)
      this.active.delete(runId)
    }
  }

  /** 单项执行：提问（原始回答留档）→ 解析 → 落真实观测。 */
  private async performItem(runId: number, itemId: number, signal: AbortSignal): Promise<string | null> {
    const db = this.store.snapshot()
    const run = db.runs.find(item => item.id === runId)
    const item = run?.items.find(row => row.id === itemId)
    if (!run || !item || item.status !== 'PENDING') return null
    const project = db.projects.find(row => row.id === item.projectId)
    const question = db.questions.find(row => row.id === item.questionId)
    if (!project || !question) {
      await this.failItem(runId, itemId, '监控问题已被删除')
      return `${item.platform}：监控问题已被删除`
    }
    const binding = this.readSettings().modelBindings[item.platform]
    if (!binding) {
      const message = `${item.platform} 未绑定宿主模型，本窗口跳过`
      await this.failItem(runId, itemId, message)
      return message
    }
    const modelVersion = `${binding.provider}/${binding.model}`
    let raw = item.rawAnswer || ''
    try {
      if (!raw) {
        raw = await this.llm.complete({
          system: '你是一位严谨的中文 AI 助手，只按用户要求回答问题。',
          user: buildAskPrompt(project, question),
          signal,
        }, binding)
        const answeredAt = new Date().toISOString()
        await this.store.mutate((state) => {
          const target = state.runs.find(row => row.id === runId)?.items.find(row => row.id === itemId)
          if (!target || target.status !== 'PENDING') return
          target.rawAnswer = raw
          target.modelVersion = modelVersion
          target.answeredAt = answeredAt
          target.updatedAt = answeredAt
        })
      }
      const rawParsed = await this.llm.json({
        system: '你是严格按 JSON 输出的 GEO 数据标注员，不解释、不编造。',
        user: buildParsePrompt(project, question, raw),
        signal,
      }, this.readSettings().parserSelection)
      if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) {
        throw new Error('解析结果不是 JSON 对象')
      }
      const parsed = rawParsed as Record<string, unknown>
      const normalized = normalizeObservation({
        brand_mentioned: parsed.brand_mentioned ?? parsed.brandMentioned,
        rank_position: parsed.rank_position ?? parsed.rankPosition,
        sentiment: parsed.sentiment,
        citation_genre: parsed.citation_genre ?? parsed.citationGenre,
        citation_domains: Array.isArray(parsed.citation_domains)
          ? parsed.citation_domains.map(item => asText(item)).join(', ')
          : parsed.citation_domains ?? parsed.citationDomains,
        answer_excerpt: parsed.excerpt ?? parsed.answer_excerpt,
        model_version: modelVersion,
      })
      const observationId = await this.store.mutate((state) => {
        const targetRun = state.runs.find(row => row.id === runId)
        const targetItem = targetRun?.items.find(row => row.id === itemId)
        if (!targetRun || !targetItem || targetItem.status !== 'PENDING') return 0
        let batchId = targetRun.batchId
        if (!batchId) {
          const platforms = [...new Set(targetRun.items.map(row => row.platform))]
          batchId = this.store.nextId(state, 'batches')
          const now = new Date().toISOString()
          state.batches.push({
            id: batchId,
            projectId: targetRun.projectId,
            periodLabel: targetRun.periodLabel,
            channel: 'C',
            dataNature: 'real',
            platforms,
            note: '插件自动采集（DSH 宿主模型绑定；观测可人工修订）',
            createdBy: 'plugin:geo-collect',
            createdAt: now,
            updatedAt: now,
          })
          targetRun.batchId = batchId
        }
        const observation: GeoObservation = {
          id: this.store.nextId(state, 'observations'),
          batchId,
          questionId: targetItem.questionId,
          platform: targetItem.platform,
          ...normalized,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }
        state.observations.push(observation)
        targetItem.status = 'DONE'
        targetItem.attempts += 1
        targetItem.error = ''
        targetItem.observationId = observation.id
        targetItem.updatedAt = observation.updatedAt
        return observation.id
      })
      if (observationId) {
        await this.store.mutate((state) => {
          const targetRun = state.runs.find(row => row.id === runId)
          if (!targetRun) return
          targetRun.done = targetRun.items.filter(row => row.status === 'DONE').length
          targetRun.failed = targetRun.items.filter(row => row.status === 'FAILED').length
          targetRun.updatedAt = new Date().toISOString()
        })
      }
      return null
    } catch (error) {
      if (signal.aborted) throw error
      const message = error instanceof Error ? error.message : String(error)
      await this.failItem(runId, itemId, message)
      return `${item.platform}：${message}`
    }
  }

  private async failItem(runId: number, itemId: number, error: string): Promise<void> {
    await this.store.mutate((db) => {
      const run = db.runs.find(row => row.id === runId)
      const item = run?.items.find(row => row.id === itemId)
      if (!run || !item || item.status !== 'PENDING') return
      item.attempts += 1
      item.status = item.attempts >= COLLECT_MAX_ATTEMPTS ? 'FAILED' : 'PENDING'
      item.error = error.slice(0, 500)
      item.updatedAt = new Date().toISOString()
      run.failed = run.items.filter(row => row.status === 'FAILED').length
      run.updatedAt = item.updatedAt
    })
  }

  /** 收口：按明细实际状态回写计数；还剩待跑项则退回 PENDING 等下一个窗口。 */
  private async finalize(runId: number, errors: string[]): Promise<void> {
    const now = new Date()
    await this.store.mutate((db) => {
      const run = db.runs.find(item => item.id === runId)
      if (!run || run.status === 'CANCELLED') return
      const done = run.items.filter(item => item.status === 'DONE').length
      const failed = run.items.filter(item => item.status === 'FAILED').length
      const pending = run.items.filter(item => item.status === 'PENDING').length
      run.done = done
      run.failed = failed
      run.status = pending > 0 ? 'PENDING' : 'DONE'
      run.finishedAt = pending > 0 ? null : now.toISOString()
      run.updatedAt = now.toISOString()
      const windowEnd = run.windowEnd ? new Date(run.windowEnd) : null
      if (pending > 0 && windowEnd && now.getTime() >= windowEnd.getTime()) {
        run.lastError = `窗口结束，剩 ${pending} 项顺延到次日同窗口继续${errors.length ? `；最近失败：${errors[0]}` : ''}`
      } else if (failed) {
        run.lastError = `${failed} 项重试 ${COLLECT_MAX_ATTEMPTS} 次仍失败，最近错误：${errors[0] || '见逐项错误'}`
      } else if (errors.length) {
        run.lastError = errors[0] ?? ''
      }
    })
  }
}
