/** 视频拆解工具：先测后推，实测判定随剧本一起返回，并作为参考写进视觉提示词。 */
import { describe, expect, it, vi } from 'vitest'
import { videoReverseScriptExecutor } from '../src/toolbox/impl/video-reverse-script.js'
import type { ToolRun } from '../src/toolbox/run.js'

/** 最小 ToolRun：只实现本工具用到的成员，其余断言未被调用。 */
function runStub (options: { width: number; height: number; vision?: ReturnType<typeof vi.fn> }) {
  const vision = options.vision ?? vi.fn(async (_input: { prompt: string }) => '【镜头 1】时长 3 秒｜景别：近景\n画面：一个人走进房间')
  const run = {
    progress: vi.fn(),
    probe: vi.fn(async () => ({ durationSec: 12, width: options.width, height: options.height })),
    frames: vi.fn(async () => [{ relative: 'frames/1.jpg' }, { relative: 'frames/2.jpg' }]),
    read: vi.fn(async () => Buffer.from('frame')),
    vision,
    save: vi.fn(async (name: string) => ({ relative: name, url: '/x/' + name })),
  }
  return { run: run as unknown as ToolRun, vision }
}

const input = { video: [{ relative: 'videos/ref.mp4', name: 'ref.mp4' }] }

describe('video-reverse-script executor', () => {
  it('measures before generating and returns the visual verdict with the script', async () => {
    const { run } = runStub({ width: 1920, height: 804 })
    const result = await videoReverseScriptExecutor.run(input, run) as Record<string, unknown>
    expect(result.frame_count).toBe(2)
    expect(result.visual_class).toBe('影视片段')
    expect(typeof result.visual_class_confidence).toBe('number')
    expect(String(result.txt_relative)).toMatch(/^script-reverse-/)
  })

  it('hands the measured hint to the vision model as reference, not as a requirement', async () => {
    const { run, vision } = runStub({ width: 1080, height: 1920 })
    await videoReverseScriptExecutor.run(input, run)
    const prompt = (vision.mock.calls[0]?.[0] as { prompt: string }).prompt
    expect(prompt).toContain('已由代码测得以下信号')
    expect(prompt).toContain('数值与画面冲突时以画面为准')
  })

  it('refuses without a source video', async () => {
    const { run } = runStub({ width: 1920, height: 1080 })
    await expect(videoReverseScriptExecutor.run({}, run)).rejects.toThrow(/请先上传/)
  })
})
