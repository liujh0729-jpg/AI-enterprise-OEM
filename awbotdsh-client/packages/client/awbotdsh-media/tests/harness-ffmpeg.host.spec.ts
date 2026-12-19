/** FFmpeg 适配器：纯规划可精确断言，执行一次可选（有 ffmpeg 时）。 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildConcatPlan, buildEdlPlan, buildExtractAudioPlan, buildThumbnailPlan, buildTranscodePlan, buildTrimPlan, executePlan, validateEdl } from '../src/harness/adapters/ffmpeg.js'
import { runProcess } from '../src/reverse/process.js'

const ROOT = 'E:/project'

describe('plan builders', () => {
  it('plans a frame-accurate trim by re-encoding, never stream-copy', () => {
    const plan = buildTrimPlan({ input: 'in/a.mp4', outputPath: 'out/a.mp4', start: 1.5, end: 4 }, ROOT)
    expect(plan.args.slice(0, 4)).toEqual(['-y', '-ss', '1.500', '-i'])
    expect(plan.args).toContain('-t')
    expect(plan.args[(plan.args.indexOf('-t')) + 1]).toBe('2.500')
    expect(plan.args.join(' ')).not.toContain('-c copy')
    expect(plan.outputPath).toBe('E:/project/out/a.mp4')
  })

  it('refuses an end not after the start and a negative time', () => {
    expect(() => buildTrimPlan({ input: 'in/a.mp4', outputPath: 'out/a.mp4', start: 5, end: 5 }, ROOT)).toThrow(/必须晚于 start/)
    expect(() => buildTrimPlan({ input: 'in/a.mp4', outputPath: 'out/a.mp4', start: -1 }, ROOT)).toThrow(/不得小于/)
  })

  it('refuses absolute paths and .. escapes', () => {
    expect(() => buildTrimPlan({ input: 'C:/Windows/system32/x.mp4', outputPath: 'out/a.mp4', start: 0 }, ROOT)).toThrow(/必须是相对路径/)
    expect(() => buildTrimPlan({ input: '../../x.mp4', outputPath: 'out/a.mp4', start: 0 }, ROOT)).toThrow(/越出允许的根目录/)
  })

  it('unifies codecs before concat and warns about the re-encode', () => {
    const plan = buildConcatPlan({ segments: [{ path: 'a.mp4' }, { path: 'b.mp4', start: 1, end: 3 }], outputPath: 'out/joined.mp4' }, ROOT)
    const filter = plan.args[plan.args.indexOf('-filter_complex') + 1] ?? ''
    expect(filter).toContain('scale=1280:720')
    expect(filter).toContain('fps=30')
    expect(filter).toContain('format=yuv420p')
    expect(filter).toContain('concat=n=2:v=1:a=1')
    expect(plan.warnings.length).toBe(1)
  })

  it('refuses an empty concat and unknown codecs', () => {
    expect(() => buildConcatPlan({ segments: [], outputPath: 'out/x.mp4' }, ROOT)).toThrow(/至少要有一段/)
    expect(() => buildTranscodePlan({ input: 'a.mp4', outputPath: 'b.mp4', videoCodec: 'evil' as never }, ROOT)).toThrow(/videoCodec/)
  })

  it('validates crf and preset ranges', () => {
    expect(() => buildTranscodePlan({ input: 'a.mp4', outputPath: 'b.mp4', crf: 99 }, ROOT)).toThrow(/crf/)
    expect(() => buildTranscodePlan({ input: 'a.mp4', outputPath: 'b.mp4', preset: 'turbo' as never }, ROOT)).toThrow(/preset/)
    expect(buildTranscodePlan({ input: 'a.mp4', outputPath: 'b.mp4', crf: 23 }, ROOT).args).toContain('23')
  })

  it('picks an audio codec from the output extension', () => {
    expect(buildExtractAudioPlan({ input: 'a.mp4', outputPath: 'a.mp3' }, ROOT).args).toContain('libmp3lame')
    expect(buildExtractAudioPlan({ input: 'a.mp4', outputPath: 'a.wav' }, ROOT).args).toContain('pcm_s16le')
  })

  it('plans one bounded thumbnail frame', () => {
    const plan = buildThumbnailPlan({ input: 'a.mp4', outputPath: 'thumb.jpg', at: 2, width: 320 }, ROOT)
    expect(plan.args).toContain('-frames:v')
    expect(plan.args.join(' ')).toContain('scale=320:-2')
  })
})

describe('edit decision list', () => {
  it('reports overlapping clips on one track and missing sources', () => {
    const problems = validateEdl([
      { source: 'a.mp4', in: 0, out: 5 },
      { source: 'a.mp4', in: 3, out: 8 },
      { source: 'missing.mp4', in: 0, out: 1, track: 1 },
    ], path => path !== 'missing.mp4')
    expect(problems.join('\n')).toMatch(/重叠/)
    expect(problems.join('\n')).toMatch(/源文件不存在 missing\.mp4/)
  })

  it('orders clips by track then start when planning', () => {
    const plan = buildEdlPlan([
      { source: 'b.mp4', in: 2, out: 4, track: 1 },
      { source: 'a.mp4', in: 0, out: 2 },
    ], 'out/final.mp4', ROOT)
    const inputs = plan.args.filter(arg => arg.startsWith('E:/project/'))
    expect(inputs[0]).toBe('E:/project/a.mp4')
  })
})

describe('executePlan (real ffmpeg, optional)', () => {
  let dir: string | undefined
  afterEach(async () => { if (dir !== undefined) await rm(dir, { recursive: true, force: true }); dir = undefined })

  it('trims a generated clip to the requested duration', async () => {
    const available = await runProcess('ffmpeg', ['-version'], { timeoutMs: 10_000 }).then(result => result.code === 0, () => false)
    if (!available) return
    dir = await mkdtemp(join(tmpdir(), 'harness-ffmpeg-'))
    const source = join(dir, 'source.mp4')
    await runProcess('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x240:rate=30', '-f', 'lavfi', '-i', 'sine=duration=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', source], { timeoutMs: 120_000 })
    await writeFile(join(dir, '.keep'), '')
    const plan = buildTrimPlan({ input: 'source.mp4', outputPath: 'cut.mp4', start: 1, end: 2.5 }, dir.replace(/\\/g, '/'))
    await executePlan(plan)
    const probe = await runProcess('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', join(dir, 'cut.mp4')], { timeoutMs: 30_000 })
    const duration = Number(probe.stdout.trim())
    expect(Math.abs(duration - 1.5)).toBeLessThan(0.15)
  }, 180_000)
})
