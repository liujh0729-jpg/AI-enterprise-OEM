import { describe, expect, it } from 'vitest'
import {
  assertDependencies,
  describeDependencies,
  OPTIONAL_DEPENDENCIES,
  probeDependencies,
  probeDependency,
  type DependencyStatus,
} from '../src/pipeline/dependencies.ts'
import type { runProcess } from '../src/reverse/process.ts'

/** 假的可执行探测：只有 given 集合里的命令存在。 */
function fakeRun(given: Record<string, { code: number; stdout?: string }>): typeof runProcess {
  return (async (command: string) => {
    const result = given[command]
    if (result === undefined) throw new Error(`未找到 ${command}`)
    return { code: result.code, stdout: result.stdout ?? '', stderr: '' }
  }) as unknown as typeof runProcess
}

describe('依赖探测', () => {
  it('登记了 ffmpeg 与 ffprobe 且都是核心依赖', () => {
    expect(OPTIONAL_DEPENDENCIES.map(dep => dep.id)).toEqual(['ffmpeg', 'ffprobe'])
    expect(OPTIONAL_DEPENDENCIES.every(dep => dep.required)).toBe(true)
  })

  it('可执行文件返回 0 时可用并记录版本', async () => {
    const status = await probeDependency(OPTIONAL_DEPENDENCIES[0]!, fakeRun({ ffmpeg: { code: 0, stdout: 'ffmpeg version 7.1' } }))
    expect(status).toMatchObject({ available: true, version: 'ffmpeg version 7.1' })
  })

  it('找不到可执行文件时不可用', async () => {
    expect((await probeDependency(OPTIONAL_DEPENDENCIES[0]!, fakeRun({}))).available).toBe(false)
    expect((await probeDependency(OPTIONAL_DEPENDENCIES[1]!, fakeRun({ ffprobe: { code: 1 } }))).available).toBe(false)
  })

  it('批量探测全部依赖', async () => {
    const statuses = await probeDependencies(fakeRun({ ffmpeg: { code: 0 }, ffprobe: { code: 0 } }))
    expect(statuses.every(status => status.available)).toBe(true)
  })
})

describe('执行前检查', () => {
  const missing: DependencyStatus[] = [
    { ...OPTIONAL_DEPENDENCIES[0]!, available: false },
    { ...OPTIONAL_DEPENDENCIES[1]!, available: true },
  ]

  it('缺核心依赖时报错并带安装建议', () => {
    expect(() => assertDependencies(missing, ['ffmpeg'])).toThrow(/缺少必要依赖：FFmpeg.*环境监测/u)
  })

  it('只检查本次需要的依赖', () => {
    expect(() => assertDependencies(missing, ['ffprobe'])).not.toThrow()
    expect(() => assertDependencies(missing, [])).not.toThrow()
  })

  it('汇总文本标出可用与不可用', () => {
    const text = describeDependencies(missing)
    expect(text.split('\n')[0]).toMatch(/^✗ FFmpeg/u)
    expect(text.split('\n')[1]).toMatch(/^✓ FFprobe/u)
  })
})
