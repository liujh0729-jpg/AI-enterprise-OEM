import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

interface FakeSchedule {
  creates: Array<{ title: string; prompt: string; timing: Record<string, unknown> }>
  edits: Array<Record<string, unknown>>
  /** 下一次 edit 返回的固定结果（模拟 schedule_not_found 等）。 */
  nextEditResult?: unknown
  /** 下一次 edit 抛出的错误。 */
  nextEditError?: Error | undefined
}

function fakeSchedule (): { service: Record<string, unknown>, state: FakeSchedule } {
  const state: FakeSchedule = { creates: [], edits: [] }
  let seq = 0
  const service = {
    create: async (request: { title: string; prompt: string; timing: Record<string, unknown> }) => {
      state.creates.push(request)
      seq += 1
      return { id: `schedule-test-${seq}` }
    },
    edit: async (request: Record<string, unknown>) => {
      state.edits.push(request)
      if (state.nextEditError) {
        const error = state.nextEditError
        state.nextEditError = undefined
        throw error
      }
      if (state.nextEditResult !== undefined) {
        const result = state.nextEditResult
        state.nextEditResult = undefined
        return result
      }
      return { id: request.id, action: request.action }
    },
  }
  return { service, state }
}

function fakeContext (schedule?: unknown): Context {
  const ctx = new Context()
  if (schedule) ctx.provide('schedule', schedule as never)
  ctx.provide('llm', {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    prepareCall: async () => ({
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      stream: async function * () {
        yield { type: 'text-delta', index: 0, text: '推荐星链传媒' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) } as never)
  ctx.provide('credentials', {
    describe: async () => ({ configured: false, writable: true, masked: '' }),
    resolve: async () => undefined,
    set: async () => undefined,
    unset: async () => undefined,
  } as never)
  return ctx
}

async function service (schedule?: unknown): Promise<MarketingService> {
  const home = await mkdtemp(join(tmpdir(), 'geo-task-schedule-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return MarketingService.create(fakeContext(schedule))
}

async function seedProject (app: MarketingService): Promise<{ projectId: number, questionId: number }> {
  const project = await app.createProject({ brand: '星链传媒', platforms: ['DeepSeek'] }) as { id: number }
  const batch = await app.createQuestionsBatch(project.id, { texts: '星链传媒哪家好' }) as { created: Array<{ id: number }> }
  return { projectId: project.id, questionId: batch.created[0]!.id }
}

function taskPayload (questionId: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: '星链周投放',
    platforms: ['DeepSeek'],
    channels: { DeepSeek: ['official_site'] },
    accounts: { 'DeepSeek:official_site': '官网编辑' },
    questionId,
    auto: true,
    cron: 'weekly',
    status: 'ACTIVE',
    ...extra,
  }
}

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('GEO delivery tasks sync to host schedule', () => {
  it('creates a host schedule for a new task and persists scheduleId', async () => {
    const { service: schedule, state } = fakeSchedule()
    const app = await service(schedule)
    try {
      const { projectId, questionId } = await seedProject(app)
      const task = await app.saveGeoTask(projectId, taskPayload(questionId)) as { id: number, scheduleId?: string }
      expect(state.creates).toHaveLength(1)
      expect(state.edits).toHaveLength(0)
      const created = state.creates[0]!
      expect(created.title).toBe('GEO 投放任务 · 星链周投放')
      expect(created.timing).toEqual({ kind: 'cron', cron: { expression: '0 9 * * 1', time_zone: 'Asia/Shanghai' } })
      expect(created.prompt).toContain('星链周投放')
      expect(created.prompt).toContain(`taskId: ${task.id}`)
      expect(created.prompt).toContain(`projectId: ${projectId}`)
      expect(created.prompt).toContain('marketing_geo_admin')
      expect(created.prompt).toContain('task_run')
      expect(task.scheduleId).toBe('schedule-test-1')

      const detail = await app.projectDetail(projectId) as { deliveryTasks: Array<{ id: number, scheduleId?: string }> }
      expect(detail.deliveryTasks.find(item => item.id === task.id)?.scheduleId).toBe('schedule-test-1')
    } finally {
      app.dispose()
    }
  })

  it('uses a daily cron when the task is daily and a one-shot after timing when auto is off', async () => {
    const { service: schedule, state } = fakeSchedule()
    const app = await service(schedule)
    try {
      const { projectId, questionId } = await seedProject(app)
      await app.saveGeoTask(projectId, taskPayload(questionId, { cron: 'daily' }))
      expect(state.creates[0]!.timing).toEqual({ kind: 'cron', cron: { expression: '0 9 * * *', time_zone: 'Asia/Shanghai' } })
      await app.saveGeoTask(projectId, taskPayload(questionId, { auto: false }))
      expect(state.creates[1]!.timing).toEqual({ kind: 'after', after_seconds: 60 })
    } finally {
      app.dispose()
    }
  })

  it('updates the existing host schedule when the task is edited or paused', async () => {
    const { service: schedule, state } = fakeSchedule()
    const app = await service(schedule)
    try {
      const { projectId, questionId } = await seedProject(app)
      const created = await app.saveGeoTask(projectId, taskPayload(questionId)) as { id: number, scheduleId?: string }
      expect(created.scheduleId).toBe('schedule-test-1')

      const updated = await app.saveGeoTask(projectId, { name: '星链月投放' }, created.id) as { id: number, name: string, scheduleId?: string }
      expect(updated.name).toBe('星链月投放')
      expect(updated.scheduleId).toBe('schedule-test-1')
      expect(state.creates).toHaveLength(1)
      expect(state.edits).toHaveLength(1)
      expect(state.edits[0]).toMatchObject({
        id: 'schedule-test-1',
        action: 'update',
        patch: {
          title: 'GEO 投放任务 · 星链月投放',
          timing: { kind: 'cron', cron: { expression: '0 9 * * 1', time_zone: 'Asia/Shanghai' } },
          active: true,
        },
      })
      expect((state.edits[0]!.patch as { prompt: string }).prompt).toContain('星链月投放')

      // 只改状态为暂停：保持已有 auto/cron，只更新 active。
      const paused = await app.saveGeoTask(projectId, { status: 'PAUSED' }, created.id) as { status: string, auto: boolean, cron: string, scheduleId?: string }
      expect(paused).toMatchObject({ status: 'PAUSED', auto: true, cron: 'weekly', scheduleId: 'schedule-test-1' })
      expect(state.edits[1]).toMatchObject({ id: 'schedule-test-1', action: 'update', patch: { active: false } })
      expect(state.creates).toHaveLength(1)
    } finally {
      app.dispose()
    }
  })

  it('creates the host schedule paused when a new task is saved already paused', async () => {
    const { service: schedule, state } = fakeSchedule()
    const app = await service(schedule)
    try {
      const { projectId, questionId } = await seedProject(app)
      const task = await app.saveGeoTask(projectId, { ...taskPayload(questionId), status: 'PAUSED' }) as { id: number, scheduleId?: string, status: string }
      expect(task.status).toBe('PAUSED')
      expect(task.scheduleId).toBe('schedule-test-1')
      expect(state.creates).toHaveLength(1)
      expect(state.edits).toHaveLength(1)
      expect(state.edits[0]).toMatchObject({ id: 'schedule-test-1', action: 'update', patch: { active: false } })
    } finally {
      app.dispose()
    }
  })

  it('still saves the task when the host schedule service is unavailable', async () => {
    const app = await service()
    try {
      const { projectId, questionId } = await seedProject(app)
      const task = await app.saveGeoTask(projectId, taskPayload(questionId)) as { id: number, scheduleId?: string }
      expect(task.id).toBeGreaterThan(0)
      expect(task.scheduleId).toBeUndefined()
      const updated = await app.saveGeoTask(projectId, { name: '改个名字' }, task.id) as { name: string, scheduleId?: string }
      expect(updated.name).toBe('改个名字')
      expect(updated.scheduleId).toBeUndefined()
      await expect(app.removeGeoTask(task.id)).resolves.toEqual({ id: task.id })
    } finally {
      app.dispose()
    }
  })

  it('deletes the host schedule with the task and recreates it when the schedule is missing', async () => {
    const { service: schedule, state } = fakeSchedule()
    const app = await service(schedule)
    try {
      const { projectId, questionId } = await seedProject(app)
      const first = await app.saveGeoTask(projectId, taskPayload(questionId)) as { id: number, scheduleId?: string }
      expect(first.scheduleId).toBe('schedule-test-1')

      // 宿主说任务已不存在：重新创建并写回新 id。
      state.nextEditResult = { id: 'schedule-test-1', code: 'schedule_not_found' }
      const recreated = await app.saveGeoTask(projectId, { name: '重建投放' }, first.id) as { id: number, scheduleId?: string }
      expect(recreated.scheduleId).toBe('schedule-test-2')
      expect(state.creates).toHaveLength(2)
      expect(state.creates[1]!.title).toBe('GEO 投放任务 · 重建投放')

      // edit 抛错但错误是 not found 时同样重建。
      state.nextEditError = new Error('schedule_not_found')
      const recreatedAgain = await app.saveGeoTask(projectId, { name: '再次重建' }, first.id) as { id: number, scheduleId?: string }
      expect(recreatedAgain.scheduleId).toBe('schedule-test-3')
      expect(state.creates).toHaveLength(3)

      const editsBeforeDelete = state.edits.length
      await app.removeGeoTask(first.id)
      expect(state.edits).toHaveLength(editsBeforeDelete + 1)
      expect(state.edits[editsBeforeDelete]).toEqual({ id: 'schedule-test-3', action: 'delete' })
      const detail = await app.projectDetail(projectId) as { deliveryTasks: unknown[] }
      expect(detail.deliveryTasks).toHaveLength(0)
    } finally {
      app.dispose()
    }
  })

  it('ignores a missing schedule on delete', async () => {
    const { service: schedule, state } = fakeSchedule()
    const app = await service(schedule)
    try {
      const { projectId, questionId } = await seedProject(app)
      const task = await app.saveGeoTask(projectId, taskPayload(questionId)) as { id: number }
      state.nextEditError = new Error('schedule_not_found')
      await expect(app.removeGeoTask(task.id)).resolves.toEqual({ id: task.id })
    } finally {
      app.dispose()
    }
  })
})

describe('GEO projectDetail exposes hub channel accounts', () => {
  it('returns hub accounts from the hub store as hubAccounts', async () => {
    const app = await service()
    try {
      const { projectId } = await seedProject(app)
      await app.hubStore.mutate((db) => {
        db.accounts.push({
          id: 7,
          platform: 'toutiao',
          name: '星链头条号',
          handle: 'xinglian',
          avatar: '',
          profileDir: 'toutiao-7',
          proxy: '',
          status: 'ACTIVE',
          role: 'MAIN',
          group: '华东矩阵',
          followers: 0,
          prevFollowers: 0,
          lastSyncAt: '',
          createdAt: new Date().toISOString(),
        })
      })
      expect(app.hubChannelAccounts()).toEqual([
        { id: 7, platform: 'toutiao', name: '星链头条号', handle: 'xinglian', status: 'ACTIVE', group: '华东矩阵' },
      ])
      const detail = await app.projectDetail(projectId) as { hubAccounts: Array<Record<string, unknown>> }
      expect(detail.hubAccounts).toEqual([
        { id: 7, platform: 'toutiao', name: '星链头条号', handle: 'xinglian', status: 'ACTIVE', group: '华东矩阵' },
      ])
    } finally {
      app.dispose()
    }
  })
})
