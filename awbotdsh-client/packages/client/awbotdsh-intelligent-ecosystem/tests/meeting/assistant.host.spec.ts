import { describe, expect, it } from 'vitest'
import { clipTranscript, MeetingAssistant, MinutesError, TRANSCRIPT_MAX_CHARS } from '../../src/meeting/assistant.ts'

function assistant (reply = '# 会议纪要\n\n## 概要\n讨论了周会安排。\n'): MeetingAssistant {
  return new MeetingAssistant({
    llm: { complete: async () => reply },
    now: () => 1_000_000,
    newId: () => 'm-1',
  })
}

describe('会议 AI 助手', () => {
  it('空转写被拒绝，提示可行动', async () => {
    await expect(assistant().generate({ transcript: '  ' })).rejects.toThrow('转写为空')
  })

  it('生成纪要并可按 id 读取、列表摘要、删除', async () => {
    const svc = assistant()
    const minutes = await svc.generate({ transcript: '主持人：今天讨论上线时间。', title: '周会', meetingId: 'r1' })
    expect(minutes.markdown).toContain('会议纪要')
    expect(minutes.transcriptChars).toBeGreaterThan(0)
    expect(svc.get('m-1')?.title).toBe('周会')
    expect(svc.list()[0]?.summary).toContain('讨论了周会安排')
    expect(svc.remove('m-1')).toEqual({ ok: true })
    expect(svc.get('m-1')).toBeNull()
    expect(() => svc.remove('m-1')).toThrow(MinutesError)
  })

  it('模型返回空内容时报错而不是保存空纪要', async () => {
    await expect(assistant('   ').generate({ transcript: '有内容' })).rejects.toThrow('模型没有返回内容')
  })

  it('Word 导出返回 DOCX 字节与安全文件名', async () => {
    const svc = assistant()
    await svc.generate({ transcript: '记录', title: '周会: 2026/12' })
    const exported = svc.exportWord('m-1')
    expect(exported.filename).toBe('周会_ 2026_12-1970-01-01.docx')
    // DOCX 是 ZIP 容器，以 PK 头开始。
    expect(exported.bytes.subarray(0, 2).toString('latin1')).toBe('PK')
    expect(() => svc.exportWord('missing')).toThrow('纪要不存在')
  })

  it('超长转写保留首尾并标注省略', () => {
    const text = 'A'.repeat(TRANSCRIPT_MAX_CHARS) + 'B'.repeat(1000)
    const clipped = clipTranscript(text)
    expect(clipped.length).toBeLessThanOrEqual(TRANSCRIPT_MAX_CHARS + 100)
    expect(clipped).toContain('中间省略')
    expect(clipped.startsWith('AAAA')).toBe(true)
    expect(clipped.endsWith('BBBB')).toBe(true)
  })
})
