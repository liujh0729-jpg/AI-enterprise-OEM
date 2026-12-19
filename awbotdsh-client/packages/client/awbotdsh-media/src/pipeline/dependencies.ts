/**
 * 依赖探测：媒体工具需要的可选运行时是否就绪。
 *
 * 设计参考 OpenMontage（AGPLv3）工具的 dependencies / install_instructions 字段，
 * 独立实现。每个依赖给出「是否可用」与「缺失时怎么装」，供环境监测与工具执行前检查。
 * 探测只在本机进行，不联网、不安装任何东西。
 */
import { runProcess } from '../reverse/process.js'

/** 一个可选依赖。 */
export interface OptionalDependency {
  /** 稳定 id。 */
  readonly id: string
  /** 显示名。 */
  readonly title: string
  /** 用到它的能力。 */
  readonly usedBy: string
  /** 探测用的可执行文件。 */
  readonly executable: string
  /** 缺失时的中文安装建议。 */
  readonly installHint: string
  /** 是否核心（缺失会导致工具直接不可用，而不是降级）。 */
  readonly required: boolean
}

/** 探测结果。 */
export interface DependencyStatus extends OptionalDependency {
  readonly available: boolean
  readonly version?: string
}

/** 媒体工具登记的可选依赖。 */
export const OPTIONAL_DEPENDENCIES: readonly OptionalDependency[] = [
  { id: 'ffmpeg', title: 'FFmpeg', usedBy: '绝大多数音视频工具（合成、剪辑、抽帧）', executable: 'ffmpeg', installHint: '到「应用设置 → 环境监测」一键安装 FFmpeg。', required: true },
  { id: 'ffprobe', title: 'FFprobe', usedBy: '读取时长/分辨率、字幕对齐、画质体检', executable: 'ffprobe', installHint: '随 FFmpeg 一起安装；缺它时到「应用设置 → 环境监测」修复 FFmpeg。', required: true },
]

/**
 * 探测一个可执行文件是否可用。
 * @param dep - 依赖声明。
 * @param run - 可注入的进程执行（测试用）。
 * @returns 状态与版本行。
 */
export async function probeDependency(
  dep: OptionalDependency,
  run: typeof runProcess = runProcess,
): Promise<DependencyStatus> {
  for (const flag of ['-version', '--version']) {
    try {
      const result = await run(dep.executable, [flag], { timeoutMs: 10_000 })
      if (result.code === 0) {
        const line = (result.stdout || result.stderr).trim().split(/\r?\n/)[0] ?? ''
        return { ...dep, available: true, ...(line ? { version: line.slice(0, 120) } : {}) }
      }
    } catch {
      // 找不到可执行文件：换下一个探测方式没有意义，直接判不可用。
      break
    }
  }
  return { ...dep, available: false }
}

/**
 * 探测全部依赖。
 * @param run - 可注入的进程执行（测试用）。
 * @returns 每个依赖的状态。
 */
export async function probeDependencies(run: typeof runProcess = runProcess): Promise<DependencyStatus[]> {
  return Promise.all(OPTIONAL_DEPENDENCIES.map(dep => probeDependency(dep, run)))
}

/**
 * 执行前检查：核心依赖缺失时抛出带安装建议的错误。
 * @param statuses - 探测结果。
 * @param ids - 本次工具需要的依赖 id。
 */
export function assertDependencies(statuses: readonly DependencyStatus[], ids: readonly string[]): void {
  const missing = statuses.filter(status => ids.includes(status.id) && !status.available)
  if (missing.length === 0) return
  throw new Error(`缺少必要依赖：${missing.map(item => `${item.title}（${item.installHint}）`).join('；')}`)
}

/** 把状态汇总成给环境监测/工具结果用的中文文本。 */
export function describeDependencies(statuses: readonly DependencyStatus[]): string {
  return statuses.map(status =>
    `${status.available ? '✓' : '✗'} ${status.title}${status.version ? `：${status.version}` : ''}${status.available ? '' : `（${status.usedBy}；${status.installHint}）`}`,
  ).join('\n')
}
