/**
 * append-only Job 事件日志：id 单调、落盘顺序、Last-Event-ID 重放与保留上限。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  JOB_EVENT_MAX_AGE_MS,
  JOB_EVENT_MAX_PER_JOB,
  JobEventLog,
  type JobEventLogPayload,
} from '../src/jobs/event-log.js'

function payload(progress: string, status: JobEventLogPayload['status'] = 'running'): JobEventLogPayload {
  return { jobId: 'job_1', status, progress }
}

describe('JobEventLog', () => {
  let dir: string
  let log: JobEventLog

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-media-log-'))
    log = new JobEventLog({ dir })
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    delete process.env.DSH_HOME
  })

  it('appends monotonic ids and persists them in order', () => {
    expect(log.append('job_1', 'job.progressed', payload('1/3')).id).toBe('1')
    expect(log.append('job_1', 'job.progressed', payload('2/3')).id).toBe('2')
    expect(log.append('job_1', 'job.succeeded', payload('', 'succeeded')).id).toBe('3')

    const file = log.fileOf('job_1')
    expect(file).toBe(join(dir, 'job_1.jsonl'))
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as { id: string; name: string })
    expect(lines.map((line: { id: string }) => line.id)).toEqual(['1', '2', '3'])
    expect(lines.map((line: { name: string }) => line.name)).toEqual([
      'job.progressed',
      'job.progressed',
      'job.succeeded',
    ])

    // 重新构造实例从磁盘读回，id 继续往后排。
    const reopened = new JobEventLog({ dir })
    const entries = reopened.read('job_1')
    expect(entries.map(entry => entry.id)).toEqual(['1', '2', '3'])
    expect(entries[2]?.payload.status).toBe('succeeded')
    expect(reopened.append('job_1', 'job.progressed', payload('3/3')).id).toBe('4')
  })

  it('replays only events after Last-Event-ID', () => {
    log.append('job_1', 'job.progressed', payload('1/3'))
    log.append('job_1', 'job.progressed', payload('2/3'))
    log.append('job_1', 'job.failed', payload('', 'failed'))

    expect(log.eventsSince('job_1', '0').map(entry => entry.name)).toEqual([
      'job.progressed',
      'job.progressed',
      'job.failed',
    ])
    expect(log.eventsSince('job_1', '1').map(entry => entry.id)).toEqual(['2', '3'])
    expect(log.eventsSince('job_1', '3')).toEqual([])
    // 不认识/缺失的 id 不丢历史：宁可重放。
    expect(log.eventsSince('job_1', 'not-an-id')).toHaveLength(3)
    expect(log.eventsSince('job_1', null)).toHaveLength(3)
    expect(log.latest('job_1')?.id).toBe('3')
    expect(log.latest('job_missing')).toBeUndefined()
  })

  it('caps each job at the newest events and keeps ids monotonic', () => {
    const tiny = new JobEventLog({ dir, maxEventsPerJob: 3 })
    for (let index = 1; index <= 5; index += 1) {
      tiny.append('job_1', 'job.progressed', payload(`${index}/5`))
    }
    expect(tiny.read('job_1').map(entry => entry.id)).toEqual(['3', '4', '5'])
    const lines = readFileSync(tiny.fileOf('job_1'), 'utf8').split('\n').filter(Boolean)
    expect(lines).toHaveLength(3)
    expect(tiny.append('job_1', 'job.succeeded', payload('', 'succeeded')).id).toBe('6')
    expect(JOB_EVENT_MAX_PER_JOB).toBe(500)
  })

  it('drops events older than the retention window', () => {
    let now = Date.parse('2026-01-31T00:00:00.000Z')
    const clocked = new JobEventLog({ dir, now: () => now })
    clocked.append('job_1', 'job.progressed', payload('1/2'))
    now += 2 * JOB_EVENT_MAX_AGE_MS
    clocked.append('job_1', 'job.succeeded', payload('', 'succeeded'))

    // 新写入时旧事件已过期：连同文件一起收敛为最新一条。
    expect(clocked.read('job_1').map(entry => entry.name)).toEqual(['job.succeeded'])
    expect(clocked.eventsSince('job_1', '0').map(entry => entry.name)).toEqual(['job.succeeded'])
  })

  it('skips corrupt lines instead of failing replay', () => {
    log.append('job_1', 'job.progressed', payload('1/2'))
    const file = log.fileOf('job_1')
    writeFileSync(file, `${readFileSync(file, 'utf8')}not-json\n{"id":"x"}\n`, 'utf8')

    const reopened = new JobEventLog({ dir })
    expect(reopened.read('job_1').map(entry => entry.id)).toEqual(['1'])
  })

  it('defaults to $DSH_HOME/awbotdsh-media/jobs/events and prunes empty files', () => {
    process.env.DSH_HOME = dir
    const clocked = new JobEventLog({ now: () => Date.parse('2026-01-01T00:00:00.000Z') })
    expect(clocked.dir()).toBe(join(dir, 'awbotdsh-media', 'jobs', 'events'))
    clocked.append('job_1', 'job.progressed', payload('1/1'))
    expect(existsSync(clocked.fileOf('job_1'))).toBe(true)

    // 时钟越过保留期后，pruneAll 会把文件裁成空并删除。
    const later = new JobEventLog({ now: () => Date.parse('2026-03-01T00:00:00.000Z') })
    later.pruneAll()
    expect(existsSync(later.fileOf('job_1'))).toBe(false)
  })
})
