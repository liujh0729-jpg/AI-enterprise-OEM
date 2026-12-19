import { describe, expect, it } from 'vitest'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'
import { audioEnhanceExecutor } from '../src/toolbox/impl/audio-enhance.ts'
import { videoCloneExecutor } from '../src/toolbox/impl/video-clone.ts'

/** 最小 ToolRun 桩：只实现被测执行器用到的成员，其余按调用即失败。 */
function fakeRun(overrides: Partial<Record<keyof ToolRun, unknown>>): ToolRun {
  let saved = 0
  const file = (name: string): ToolFile => ({ relative: name, url: `/media/${name}`, path: `C:/work/${name}`, bytes: 1 })
  const base = {
    progress: () => undefined,
    log: () => undefined,
    asset: async (name: string) => file(name),
    save: async (name: string) => { saved += 1; return file(`${saved}-${name}`) },
    read: async () => Buffer.from('data'),
    absolute: (relative: string) => `C:/work/${relative}`,
    probe: async () => ({ durationSec: 3, width: 1080, height: 1920 }),
    probeStrict: async () => ({ durationSec: 10, width: 1080, height: 1920 }),
    ffmpeg: async () => undefined,
  }
  return { ...base, ...overrides } as unknown as ToolRun
}

const upload = (name: string) => ({ relative: `uploads/${name}`, name, url: `/media/uploads/${name}` })

describe('audio-enhance executor', () => {
  it('builds the filter chain from mode and strength and keeps video streams', async () => {
    const calls: string[][] = []
    const run = fakeRun({
      ffmpeg: async (args: string[]) => { calls.push(args) },
    })
    const result = await audioEnhanceExecutor.run({ files: [upload('a.mp4')], mode: 'denoise', strength: '3', normalize: false }, run) as { filters: string[]; count: number }
    expect(result.count).toBe(1)
    expect(result.filters[0]).toContain('afftdn=nf=-20')
    expect(calls[0]).toContain('-af')
    expect(calls[0]).toContain('afftdn=nf=-20:tn=1,highpass=f=80')
    expect(calls[0]).toContain('-c:v')
  })

  it('drops video for audio-only input and always adds loudnorm when normalizing', async () => {
    const calls: string[][] = []
    const run = fakeRun({ ffmpeg: async (args: string[]) => { calls.push(args) } })
    await audioEnhanceExecutor.run({ files: [upload('a.mp3')], mode: 'voice', strength: '1', normalize: true, targetLufs: -14 }, run)
    const args = calls[0] ?? []
    expect(args).toContain('-vn')
    expect(args.join(' ')).toContain('loudnorm=I=-14')
    expect(args.join(' ')).toContain('acompressor')
  })

  it('rejects an empty upload and clamps the target loudness', async () => {
    await expect(audioEnhanceExecutor.run({ files: [] }, fakeRun({}))).rejects.toThrow(/上传/)
    const calls: string[][] = []
    await audioEnhanceExecutor.run({ files: [upload('a.wav')], mode: 'loudness', targetLufs: 99 }, fakeRun({ ffmpeg: async (args: string[]) => { calls.push(args) } }))
    expect(calls[0]?.join(' ')).toContain('loudnorm=I=-9')
  })
})

describe('video-clone executor', () => {
  function pipelineRun(overrides: Partial<Record<keyof ToolRun, unknown>> = {}): ToolRun {
    return fakeRun({
      transcribe: async () => ({ text: '', raw: { segments: [{ start: 1, end: 2, text: '台词' }] } }),
      vision: async () => '{"title":"T","shots":[{"index":1,"visual":"v","prompt":"p"}]}',
      video: async () => ({ relative: 'clips/1.mp4', url: '', path: 'C:/work/clips/1.mp4', bytes: 1 }),
      speech: async () => ({ relative: 'voice/1.mp3', url: '', path: 'C:/work/voice/1.mp3', bytes: 1 }),
      ...overrides,
    })
  }

  it('converts the reference and returns a timeline record', async () => {
    const result = await videoCloneExecutor.run({ videos: [upload('ref.mp4')], language: 'zh' }, pipelineRun()) as {
      count: number
      edits: Array<{ final: ToolFile; timeline: ToolFile }>
    }
    expect(result.count).toBe(1)
    // 成片与时间轴记录都落盘为文件（save 桩会加序号前缀）。
    expect(result.edits[0]?.final.relative).toMatch(/remake-.*\.mp4$/u)
    expect(result.edits[0]?.timeline.relative).toMatch(/timeline-.*\.json$/u)
  })

  it('does not pass the literal "auto" language to speech recognition', async () => {
    const seen: Array<string | undefined> = []
    await videoCloneExecutor.run(
      { videos: [upload('ref.mp4')], language: 'auto' },
      pipelineRun({ transcribe: async (input: { language?: string }) => { seen.push(input.language); return { text: '' } } }),
    )
    expect(seen).toEqual([undefined])
  })

  it('keeps going and logs when music recreation fails', async () => {
    const logs: string[] = []
    const result = await videoCloneExecutor.run(
      { videos: [upload('ref.mp4')], keep_music: true, music_model: 'm1' },
      pipelineRun({
        log: (line: string) => { logs.push(line) },
        music: async () => { throw new Error('音乐服务不可用') },
      }),
    ) as { count: number }
    expect(result.count).toBe(1)
    expect(logs.some(line => line.includes('音乐复刻失败') && line.includes('音乐服务不可用'))).toBe(true)
  })

  it('requires a reference video', async () => {
    await expect(videoCloneExecutor.run({ videos: [] }, pipelineRun())).rejects.toThrow(/参考视频/)
  })
})
