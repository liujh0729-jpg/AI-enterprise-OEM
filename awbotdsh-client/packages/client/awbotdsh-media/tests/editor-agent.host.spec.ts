import { describe, expect, it } from 'vitest'
import { addClip, createDocument, seek } from '../panel/editor-core.ts'
import { applyAgentOps } from '../panel/editor-agent.ts'

function base() {
  return addClip(createDocument(), {
    trackId: 'video-1', name: '镜头', path: '/tmp/a.mp4', kind: 'video' as const,
    startUs: 0, durationUs: 4_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '',
  }).document
}

describe('AI Agent 操作语义', () => {
  it('按顺序应用合法操作', () => {
    const document = base()
    const id = document.clips[0]!.id
    const result = applyAgentOps(document, [
      { action: 'trim', clipId: id, durationUs: 2_000_000 },
      { action: 'speed', clipId: id, speed: 1.5 },
      { action: 'seek', positionUs: 1_000_000 },
    ])
    expect(result.results.every(item => item.ok)).toBe(true)
    expect(result.document.clips[0]?.durationUs).toBe(2_000_000)
    expect(result.document.clips[0]?.speed).toBe(1.5)
    expect(result.document.playheadUs).toBe(1_000_000)
  })

  it('未知操作与失败操作被记录，其余照常执行', () => {
    const document = base()
    const id = document.clips[0]!.id
    const result = applyAgentOps(document, [
      { action: 'hack' },
      { action: 'trim', clipId: 'missing', durationUs: 1_000_000 },
      { action: 'rename', clipId: id, name: '新名字' },
    ])
    expect(result.results.map(item => item.ok)).toEqual([false, false, true])
    expect(result.document.clips[0]?.name).toBe('新名字')
  })

  it('不凭空造素材：没有 addClip 这类操作', () => {
    const result = applyAgentOps(base(), [{ action: 'addClip', path: '/tmp/x.mp4' }])
    expect(result.results[0]?.ok).toBe(false)
    expect(result.document.clips).toHaveLength(1)
  })

  it('seek 先于 split 时切在当前播放头', () => {
    let document = base()
    const id = document.clips[0]!.id
    const result = applyAgentOps(seek(document, 1_500_000), [{ action: 'split', clipId: id }])
    expect(result.document.clips).toHaveLength(2)
    expect(result.document.clips[1]?.startUs).toBe(1_500_000)
  })

  it('move 到类型不匹配的轨道被拒绝并记录原因，片段留在原轨', () => {
    const document = base()
    const id = document.clips[0]!.id
    const result = applyAgentOps(document, [{ action: 'move', clipId: id, trackId: 'audio-1', startUs: 0 }])
    expect(result.results[0]?.ok).toBe(false)
    expect(result.results[0]?.reason).toContain('视频片段不能放到音频轨道')
    expect(result.document.clips[0]?.trackId).toBe('video-1')
    // 文字轨同样不接受视频片段
    const toText = applyAgentOps(document, [{ action: 'move', clipId: id, trackId: 'text-1', startUs: 0 }])
    expect(toText.results[0]?.ok).toBe(false)
    expect(toText.results[0]?.reason).toContain('视频片段不能放到文字轨道')
  })
})
