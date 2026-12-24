/**
 * 自愈：把客户端错误上报到平台管理员（/api/backend/enterprise/client-errors），
 * 未绑定或上报失败时先暂存在本机队列，绑定后按到达顺序补发；
 * 同时汇总本机的运行失败、环境缺失与待上报数量，给出可执行的诊断摘要。
 */
import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { platformCall as defaultPlatformCall } from '../platform-account.ts'
import { pluginRoot } from '../../settings.ts'
import { readJsonFile, writeJsonFile } from '../../shared/json-store.ts'
import { isBound, readDeviceBinding, type DeviceBinding } from '../../shared/device-binding.ts'
import { record, records, text } from '../../shared/narrow.ts'
import { UB_MODE_PRINCIPLES, UX_IXD_PRINCIPLES } from './coding-principles.ts'
import type { CodeService } from './service.ts'

/** 平台客户端错误上报接口：与 cloud-tables 等 platformCall 调用方一致，带 /api/backend 前缀。 */
export const ERROR_ENDPOINT = '/api/backend/enterprise/client-errors'

const MAX_PENDING = 50
const MODULE_MAX = 80
const CONTENT_MAX = 500
const DETAIL_MAX = 16000
const PENDING_FILE = 'self-heal-pending.json'
const PACKAGE_DIR = 'awbotdsh-intelligent-ecosystem'
const MODULE_FALLBACK = '客户端'
const VERSION_FALLBACK = '0.0.0'

export interface SelfHealInput {
  module?: string
  error: string
  detail?: string
  projectId?: number
}

/** 诊断只依赖 CodeService 的只读面，便于测试注入结构对等的假实现。 */
export type SelfHealCode = Pick<CodeService, 'capabilities' | 'state'>

export interface SelfHealDeps {
  code: SelfHealCode
  /** 可选注入：平台接口调用（测试用）；默认使用 platformCall。 */
  platformCall?: (pathname: string, init?: RequestInit) => Promise<unknown>
  /** 待上报队列文件所在目录；默认 pluginRoot()。 */
  dataDir?: string
  /** 可选注入：读取设备绑定（测试用）；默认 readDeviceBinding。 */
  binding?: () => Promise<DeviceBinding>
}

export interface SelfHealReportResult {
  reported: boolean
  queued: boolean
  message: string
  endpoint: string
}

export type SelfHealDiagnostics = {
  capabilities: ReturnType<CodeService['capabilities']>
  failedRuns: Awaited<ReturnType<CodeService['state']>>['runs']
  envProblems: Array<{ id: string; status: Awaited<ReturnType<CodeService['state']>>['env'][number]['status']; version: string }>
  pendingReports: number
}

export interface SelfHealDiagnoseResult {
  summary: string
  module: string
  error: string
  diagnostics: SelfHealDiagnostics
}

/** 发起自动修复所需的最小输入：模块、错误内容与可选详情。 */
export interface RepairPromptInput {
  module: string
  content: string
  detail?: string
}

/**
 * 构造只限客户端插件修复的提示词。
 * @param input - 模块、错误内容与可选详情。
 * @param diagnosis - diagnose 返回的中文诊断摘要。
 * @param pluginPackages - 可修复的 awbotdsh-* 插件包目录。
 * @returns 中文修复提示词。
 */
export function buildRepairPrompt(
  input: RepairPromptInput,
  diagnosis: string,
  pluginPackages: readonly string[],
): string {
  const pkgLines = pluginPackages.length > 0 ? pluginPackages.map(pkg => `- ${pkg}`) : ['- 未找到可修复的插件包']
  return [
    '【AWBotDSH 客户端自愈】请修复以下客户端插件问题：',
    `模块：${moduleValue(input.module)}`,
    `错误：${input.content}`,
    `详情：${input.detail || '无'}`,
    '诊断：',
    diagnosis,
    '可修复的客户端插件包（仅限这些目录）：',
    ...pkgLines,
    '要求：',
    '1. 只允许修改上面列出的 AWBotDSH 客户端插件（awbotdsh-*）中的代码；禁止修改 harness 内核、vendor/、native/ 以及平台后端（backend/、frontend/、packages/contracts/）。',
    '2. 先定位根因，再修复，并为该插件包补充或更新测试，运行该包的 typecheck 与测试确认通过。',
    '3. 修复完成后，用中文简要说明问题原因、修改的文件和验证结果。',
    '',
    '修复时遵循下面的编程原则（ub-mode 工程原则 + UX/IxD 设计规范），减少屎山代码、优化客户体验：',
    '',
    UB_MODE_PRINCIPLES,
    '',
    UX_IXD_PRINCIPLES,
  ].join('\n')
}

type ReportBody = {
  module: string
  content: string
  clientRequestId: string
  clientVersion: string
  platform: string
  detail?: string
}

function moduleValue(module: string | undefined): string {
  return (module ?? '').trim().slice(0, MODULE_MAX) || MODULE_FALLBACK
}

/** 从起始目录逐级向上查找本插件包目录（目录名为 awbotdsh-intelligent-ecosystem）。 */
function packageDirFrom(start: string): string | null {
  let dir = start
  for (let level = 0; level < 12; level += 1) {
    if (basename(dir) === PACKAGE_DIR) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

function findPackageDir(): string | null {
  return packageDirFrom(dirname(fileURLToPath(import.meta.url))) ?? packageDirFrom(pluginRoot())
}

/** 读取本插件 package.json 的 version；找不到时用占位版本，不让上报因读文件失败。 */
async function pluginVersion(): Promise<string> {
  const root = findPackageDir()
  if (!root) return VERSION_FALLBACK
  const manifest = record(await readJsonFile(join(root, 'package.json')))
  return text(manifest.version) || VERSION_FALLBACK
}

/**
 * 列出与本插件同目录（.../packages/client）的 awbotdsh 插件包绝对路径。
 * @returns 按路径排序的包目录；定位不到本包或目录不可读时返回空数组。
 */
export async function repairablePluginPackages(): Promise<string[]> {
  const root = findPackageDir()
  if (!root) return []
  const parent = dirname(root)
  let entries
  try {
    entries = await readdir(parent, { withFileTypes: true })
  } catch {
    // 目录不可读时视为没有可修复的插件包。
    return []
  }
  const packages: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('awbotdsh-')) continue
    const dir = join(parent, entry.name)
    const manifest = await readJsonFile(join(dir, 'package.json'))
    if (manifest === null) continue
    packages.push(dir)
  }
  return packages.sort()
}

export class CodeSelfHealService {
  private readonly code: SelfHealCode
  private readonly call: (pathname: string, init?: RequestInit) => Promise<unknown>
  private readonly dataDir: string
  private readonly readBinding: () => Promise<DeviceBinding>
  /** 串行化队列读写：并发上报不互相覆盖 pending 文件。 */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(deps: SelfHealDeps) {
    this.code = deps.code
    this.call = deps.platformCall ?? defaultPlatformCall
    this.dataDir = deps.dataDir ?? pluginRoot()
    this.readBinding = deps.binding ?? readDeviceBinding
  }

  /**
   * 上报一条客户端错误：已绑定则直接 POST，成功后顺带补发暂存队列；
   * 未绑定或上报失败时暂存本机，不抛错。
   * @param input - 模块、错误摘要与可选详情。
   * @returns 是否已上报、是否暂存、提示文本与接口路径。
   */
  async report(input: SelfHealInput): Promise<SelfHealReportResult> {
    const content = input.error.trim().slice(0, CONTENT_MAX)
    if (!content) throw new Error('请填写错误内容')
    const body: ReportBody = {
      module: moduleValue(input.module),
      content,
      clientRequestId: randomUUID(),
      clientVersion: await pluginVersion(),
      platform: process.platform,
      ...(input.detail ? { detail: input.detail.slice(0, DETAIL_MAX) } : {}),
    }
    return await this.serial(async () => {
      const binding = await this.readBinding()
      if (!isBound(binding)) {
        await this.enqueue(body)
        return {
          reported: false,
          queued: true,
          message: '设备未绑定，错误已暂存在本机，绑定后再上报',
          endpoint: ERROR_ENDPOINT,
        }
      }
      // 先补发暂存队列，再上报本次内容：平台侧按到达顺序看到错误。
      await this.flush()
      try {
        await this.call(ERROR_ENDPOINT, { method: 'POST', body: JSON.stringify(body) })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        await this.enqueue(body)
        return { reported: false, queued: true, message: `上报失败：${reason}`, endpoint: ERROR_ENDPOINT }
      }
      return { reported: true, queued: false, message: '错误已上报到平台管理员', endpoint: ERROR_ENDPOINT }
    })
  }

  /**
   * 诊断一条错误：汇总最近失败/超时的运行、环境缺失项与待上报数量。
   * @param input - 模块与错误摘要。
   * @returns 中文多行摘要与结构化诊断数据。
   */
  async diagnose(input: SelfHealInput): Promise<SelfHealDiagnoseResult> {
    const module = moduleValue(input.module)
    const capabilities = this.code.capabilities()
    const state = await this.code.state()
    const failedRuns = state.runs.filter(run => run.status === 'failed' || run.status === 'timeout').slice(0, 5)
    const envProblems = state.env
      .filter(item => item.status === 'missing' || item.status === 'warn')
      .map(item => ({ id: item.id, status: item.status, version: item.version ?? '' }))
    const pendingReports = await this.pendingCount()
    const lines = [
      `问题：${module}：${input.error}`,
      `诊断：最近失败或超时的运行 ${failedRuns.length} 次；环境问题 ${envProblems.length} 项；待上报错误 ${pendingReports} 条`,
    ]
    const advice: string[] = []
    if (failedRuns.length > 0) advice.push('查看失败运行（' + failedRuns.map(run => `${run.kind}#${run.id}`).join('、') + '）的日志与退出码，修复后重跑')
    if (envProblems.length > 0) advice.push('补齐环境依赖：' + envProblems.map(item => `${item.id}(${item.status})`).join('、'))
    if (pendingReports > 0) advice.push('完成设备绑定后重新上报，以补发本机暂存的错误')
    if (advice.length === 0) advice.push('本机未发现失败运行或环境缺失，请复现问题后重新上报')
    lines.push(`建议：${advice.join('；')}`)
    return {
      summary: lines.join('\n'),
      module,
      error: input.error,
      diagnostics: { capabilities, failedRuns, envProblems, pendingReports },
    }
  }

  /** 本机待上报队列中的错误条数。 */
  async pendingCount(): Promise<number> {
    return await this.serial(async () => (await this.readQueue()).length)
  }

  /** 在队列锁内执行任务，前一个任务失败不阻塞后续任务。 */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task)
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  private pendingFile(): string {
    return join(this.dataDir, PENDING_FILE)
  }

  private async readQueue(): Promise<Record<string, unknown>[]> {
    return records(await readJsonFile(this.pendingFile()))
  }

  private async enqueue(body: ReportBody): Promise<void> {
    const queue: unknown[] = await this.readQueue()
    queue.push(body)
    while (queue.length > MAX_PENDING) queue.shift()
    await writeJsonFile(this.pendingFile(), queue)
  }

  /** 按顺序补发暂存队列；遇首个失败即停并保留剩余条目。 */
  private async flush(): Promise<void> {
    const queue = await this.readQueue()
    let sent = 0
    for (const item of queue) {
      try {
        await this.call(ERROR_ENDPOINT, { method: 'POST', body: JSON.stringify(item) })
      } catch {
        // 平台不可达或鉴权失败：保留本条及之后的条目，等下次上报再试。
        break
      }
      sent += 1
    }
    if (sent > 0) await writeJsonFile(this.pendingFile(), queue.slice(sent))
  }
}
