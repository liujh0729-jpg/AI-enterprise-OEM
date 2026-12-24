import { describe, expect, it } from 'vitest'
import { createAutomationRecord, normalizeAutomationInput, normalizePlan } from '../src/tools/aipddcut/automation.js'
import type { AutomationRecord } from '../src/tools/aipddcut/automation-types.js'
import {
  AUTOMATION_CANCELLED_ERROR,
  applyJobTerminal,
  deriveJobTerminal,
} from '../src/tools/aipddcut/job-state.js'

/** One text-only record with a plan, so non-status fields can be checked for preservation. */
function recordFixture(): AutomationRecord {
  const input = normalizeAutomationInput({ brief: '测试主题', targetDurationSec: 10, generatePreview: false })
  const record = createAutomationRecord('vcauto-jobstate01', input)
  const plan = normalizePlan({ title: '成片', segments: [{ narration: '第一段', durationSec: 2 }] }, input, [])
  return Object.assign(record, {
    plan,
    projectId: 'proj-1',
    draftDir: '/drafts/成片',
    previewPath: '/preview/preview.mp4',
    log: ['已保存'],
    progress: { done: 1, total: 4, label: '生成草稿' },
  })
}

describe('AIPDDCut job 单一真相：终态派生', () => {
  it('queued/running/stopping 仍是运行中，不宣告终态', () => {
    for (const status of ['queued', 'running', 'stopping', 'RUNNING', 'unknown', '']) {
      const derived = deriveJobTerminal({ status })
      expect(derived.status).toBe('running')
      expect(derived.phase).toBeUndefined()
      expect(derived.terminal).toBe(false)
    }
    expect(deriveJobTerminal(null).terminal).toBe(false)
    expect(deriveJobTerminal(undefined).status).toBe('running')
  })

  it('completed/done/succeeded 记为完成，killed/cancelled 记为取消，failed 记为失败', () => {
    for (const status of ['completed', 'done', 'succeeded']) {
      expect(deriveJobTerminal({ status })).toMatchObject({ status: 'done', phase: 'done', terminal: true })
    }
    for (const status of ['killed', 'cancelled']) {
      expect(deriveJobTerminal({ status })).toMatchObject({ status: 'cancelled', phase: 'cancelled', terminal: true })
    }
    expect(deriveJobTerminal({ status: 'failed', detail: '编码器崩溃' }))
      .toMatchObject({ status: 'failed', phase: 'failed', terminal: true, detail: '编码器崩溃' })
  })

  it('job 未落终态时记录逐字段保持原样（同一引用）', () => {
    const record = recordFixture()
    expect(applyJobTerminal(record, { status: 'running' })).toBe(record)
    expect(applyJobTerminal(record, null)).toBe(record)
  })

  it('终态回填 status/phase，其余 panel 字段原样保留', () => {
    const record = recordFixture()
    const done = applyJobTerminal(record, { status: 'completed' })
    expect(done.status).toBe('done')
    expect(done.phase).toBe('done')
    expect(done.projectId).toBe(record.projectId)
    expect(done.draftDir).toBe(record.draftDir)
    expect(done.previewPath).toBe(record.previewPath)
    expect(done.plan).toBe(record.plan)
    expect(done.log).toEqual(record.log)
    expect(done.progress).toEqual(record.progress)
    // 记录已是该终态时不再生成新对象，读接口据此跳过落盘。
    expect(applyJobTerminal(done, { status: 'done' })).toBe(done)

    const cancelled = applyJobTerminal(done, { status: 'killed' })
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.phase).toBe('cancelled')
    expect(applyJobTerminal(cancelled, { status: 'cancelled' })).toBe(cancelled)
  })

  it('失败/取消只在记录没有错误说明时补 job 原因或统一文案', () => {
    const failed = applyJobTerminal(recordFixture(), { status: 'failed', detail: 'ffmpeg 退出码 1' })
    expect(failed.error).toBe('ffmpeg 退出码 1')
    const kept = applyJobTerminal({ ...recordFixture(), error: '保留原错误' }, { status: 'failed', detail: '丢弃我' })
    expect(kept.error).toBe('保留原错误')
    const cancelled = applyJobTerminal(recordFixture(), { status: 'killed', detail: '用户取消' })
    expect(cancelled.error).toBe(AUTOMATION_CANCELLED_ERROR)
  })
})
