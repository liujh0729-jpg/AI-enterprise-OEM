import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { h264Args, markEncoderBroken, probeEncoderAvailability, probeHardwareEncoder, runWithFallback } from '../src/pipeline/encoder.ts'

const dirs: string[] = []
function cacheFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'encoder-test-'))
  dirs.push(dir)
  return join(dir, 'probe.json')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  delete process.env.AWBOTDSH_VIDEO_ENCODER
})

describe('硬件编码器探测', () => {
  it('按候选顺序选第一个可用的硬件编码器', async () => {
    const tried: string[] = []
    const result = await probeHardwareEncoder({
      cacheFile: cacheFile(),
      run: (args) => {
        const name = args.find(arg => arg.startsWith('h264_')) ?? ''
        tried.push(name)
        return { code: name === 'h264_qsv' ? 0 : 1 }
      },
    })
    expect(tried).toEqual(['h264_nvenc', 'h264_qsv'])
    expect(result).toMatchObject({ encoder: 'h264_qsv', source: 'probed' })
  })

  it('命中缓存时不再试编码', async () => {
    const file = cacheFile()
    let calls = 0
    const run = (): { code: number } => { calls += 1; return { code: 0 } }
    const first = await probeHardwareEncoder({ cacheFile: file, run })
    calls = 0
    const second = await probeHardwareEncoder({ cacheFile: file, run })
    expect(calls).toBe(0)
    expect(second).toMatchObject({ encoder: first.encoder, source: 'cache' })
  })

  it('主机指纹变化（ffmpeg 路径不同）时重新探测', async () => {
    const file = cacheFile()
    await probeHardwareEncoder({ cacheFile: file, ffmpegPath: 'ffmpeg-a', run: () => ({ code: 0 }) })
    let calls = 0
    await probeHardwareEncoder({ cacheFile: file, ffmpegPath: 'ffmpeg-b', run: () => { calls += 1; return { code: 0 } } })
    expect(calls).toBeGreaterThan(0)
  })

  it('缓存文件损坏时静默重探测', async () => {
    const file = cacheFile()
    const { writeFileSync } = await import('node:fs')
    writeFileSync(file, '{not json', 'utf8')
    const result = await probeHardwareEncoder({ cacheFile: file, run: () => ({ code: 1 }) })
    expect(result).toMatchObject({ encoder: 'libx264', source: 'probed' })
  })

  it('环境变量强制软件编码，不试任何硬件编码器', async () => {
    process.env.AWBOTDSH_VIDEO_ENCODER = 'x264'
    let calls = 0
    const result = await probeHardwareEncoder({ cacheFile: cacheFile(), run: () => { calls += 1; return { code: 0 } } })
    expect(calls).toBe(0)
    expect(result).toMatchObject({ encoder: 'libx264', source: 'env_override' })
  })

  it('硬件编码失败、软件编码成功时标记 broken 并回退', async () => {
    const file = cacheFile()
    await probeHardwareEncoder({ cacheFile: file, run: () => ({ code: 0 }) })
    const seen: string[] = []
    const result = await runWithFallback(
      (encoder) => {
        seen.push(encoder)
        return ['-c:v', encoder]
      },
      args => ({ code: args[1] === 'libx264' ? 0 : 1 }),
      { cacheFile: file },
    )
    expect(seen).toEqual(['h264_nvenc', 'libx264'])
    expect(result).toEqual({ code: 0, encoder: 'libx264' })
    markEncoderBroken('h264_nvenc')
    const cached = await probeHardwareEncoder({ cacheFile: file })
    expect(cached.broken).toContain('h264_nvenc')
  })
})

describe('环境监测：编码器可用性', () => {
  it('硬件可用时如实报告编码器名', async () => {
    const result = await probeEncoderAvailability({ cacheFile: cacheFile(), run: () => ({ code: 0 }) })
    expect(result.available).toBe(true)
    expect(result.encoder).not.toBe('libx264')
    expect(result.detail).toContain('硬件编码可用')
  })

  it('硬件不可用时说明会用软件编码', async () => {
    const result = await probeEncoderAvailability({ cacheFile: cacheFile(), run: () => ({ code: 1 }) })
    expect(result).toMatchObject({ available: true, encoder: 'libx264' })
    expect(result.detail).toContain('libx264')
  })

  it('环境变量强制软件编码', async () => {
    process.env.AWBOTDSH_VIDEO_ENCODER = 'x264'
    const result = await probeEncoderAvailability({ cacheFile: cacheFile(), run: () => ({ code: 0 }) })
    expect(result.encoder).toBe('libx264')
  })
})

describe('编码参数', () => {
  it('每个编码器给出自己的参数组', () => {
    expect(h264Args(1080, 1920, 'libx264')).toEqual(expect.arrayContaining(['-c:v', 'libx264', '-crf', '20']))
    expect(h264Args(1080, 1920, 'h264_nvenc')).toEqual(expect.arrayContaining(['-c:v', 'h264_nvenc', '-cq', '21']))
    expect(h264Args(1080, 1920, 'h264_qsv')).toEqual(expect.arrayContaining(['-global_quality', '21', '-pix_fmt', 'nv12']))
    expect(h264Args(1080, 1920, 'h264_amf')).toEqual(expect.arrayContaining(['-quality', 'balanced']))
    expect(h264Args(1080, 1920, 'h264_videotoolbox')).toEqual(expect.arrayContaining(['-profile:v', 'high']))
  })

  it('码率有 1.5 Mbps 下限，大画面按像素与帧率放大', () => {
    const small = h264Args(320, 568, 'h264_nvenc')
    expect(small[small.indexOf('-b:v') + 1]).toBe('1500000')
    const large = h264Args(1920, 1080, 'h264_nvenc', 60)
    expect(Number(large[large.indexOf('-b:v') + 1])).toBeGreaterThan(1_500_000)
  })
})
