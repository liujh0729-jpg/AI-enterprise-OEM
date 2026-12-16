/**
 * vendor 层（CJS 内核封装）的加载入口。
 *
 * 源码里写 `./vendor/x.cjs` 是按各自文件位置成立的，但 tsdown 会把多个模块并进同一个
 * `lib/index.js`：并完之后 `./vendor` 与 `../vendor` 都可能指错地方，插件就会在**加载阶段**
 * 直接抛 `Cannot find module`——插件装机后在加载阶段即失败，界面上只会表现为
 * 「浏览器设置」里看不到窗口与 RPA 能力，而且没有任何报错入口。
 * 所以这里按候选位置逐个探测，并在失败时给出可行动说明。
 *
 * 打包产物里 vendor 固定在 `lib/vendor/`（见 scripts/copy-vendor.mjs）；开发态跑源码时是 `src/browser/vendor/`，
 * 单独编译的 `lib/types/` 入口也要能回溯到源码目录。
 */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const bases = [
  join(here, 'vendor'),
  join(here, '..', 'vendor'),
  join(here, '..', '..', 'vendor'),
  join(here, '..', '..', 'src', 'vendor'),
  join(here, '..', '..', 'src', 'browser', 'vendor'),
  join(here, '..', '..', '..', 'src', 'browser', 'vendor'),
]

/** 内核配置（config.cjs）：进程内单例，configure 合并写入。 */
export interface VendorConfig {
  readonly configure: (value: Record<string, unknown>) => void
  readonly get: () => { dataDir: string; kernelDir: string; extensionsDir: string }
}

/** 指纹档案的对外视图（profiles.cjs 的 view()）。 */
export interface VendorProfile {
  id: string
  name: string
  platform: string
  groupName?: string
  seed?: number
  timezone?: string
  languages?: string[]
  hardwareConcurrency?: number
  canvasNoise?: string
  audioNoise?: string
  webrtcMode?: string
  proxy?: {
    mode?: string
    type?: string
    host?: string
    port?: number
    authMode?: string
    user?: string
    passwordCipher?: string
    hasPassword?: boolean
  }
  extensionIds?: string[]
  createdAt?: string
  updatedAt?: string
  lastOpenAt?: string | null
}

/** 指纹档案读写（profiles.cjs）。 */
export interface VendorProfiles {
  readonly MAX_PROFILES: number
  list(): VendorProfile[]
  get(id: string): VendorProfile | null
  create(input: Record<string, unknown>): VendorProfile | null
  update(id: string, input: Record<string, unknown>): VendorProfile | null
  remove(id: string): { ok: boolean }
  agentProfileId(): string
  agentProfile(): VendorProfile | null
  setAgentProfile(id: string): { ok: boolean; agentProfileId: string }
  markOpened(id: string): void
  proxyCredentials(profile: VendorProfile): {
    type?: string
    host?: string
    port?: number
    user?: string
    password: string
  } | null
  view(item: unknown): VendorProfile | null
  encrypt(value: string): string
  decrypt(value: string): string
}

/** 已打开的指纹窗口（launch.cjs 的内存记录去掉子进程与代理句柄）。 */
export interface VendorOpenWindow {
  profileId: string
  name: string
  cdpPort?: number
  pid?: number
  openedAt: string
}

/** 由内核列出的标签页（ws-client.cjs 的 /json/list 条目）。 */
export interface VendorPage {
  id: string
  targetId?: string
  type?: string
  url?: string
  title?: string
  profileId?: string
  profileName?: string
}

/** CDP 会话（ws-client.cjs 的 browserSession 返回值）。 */
export interface VendorCdpSession {
  readonly page: VendorPage | null
  readonly sessionId: string
  call(method: string, params?: object, timeoutMs?: number, signal?: AbortSignal): Promise<Record<string, unknown>>
  browserCall(method: string, params?: object, timeoutMs?: number, signal?: AbortSignal): Promise<Record<string, unknown>>
  onEvent(handler: (message: Record<string, unknown>) => void): () => boolean
  close(): void
}

/** WebSocket/CDP 工具（ws-client.cjs）。 */
export interface VendorWsClient {
  listPages(port: number, signal?: AbortSignal): Promise<VendorPage[]>
  browserSession(port: number, timeoutMs?: number, targetId?: string, signal?: AbortSignal): Promise<VendorCdpSession>
  browserWs(port: number, signal?: AbortSignal): Promise<string>
  closeBrowser(port: number, signal?: AbortSignal): Promise<boolean>
  waitReady(port: number, timeoutMs?: number, signal?: AbortSignal): Promise<VendorPage[] | null>
  cdpCall(wsUrl: string, method: string, params: object, timeoutMs?: number, signal?: AbortSignal): Promise<Record<string, unknown>>
  cdpEvaluate(wsUrl: string, expression: string, timeoutMs?: number, signal?: AbortSignal): Promise<unknown>
  pageNavigate(port: number, url: string, timeoutMs?: number): Promise<Record<string, unknown>>
  pageEvaluate(port: number, expression: string, timeoutMs?: number): Promise<unknown>
}

/** 内核启停与页面访问（launch.cjs）。 */
export interface VendorLaunch {
  open(id: string, signal?: AbortSignal): Promise<VendorOpenWindow>
  close(id: string): Promise<{ closed: boolean }>
  closeAll(): Promise<{ closed: boolean }>
  listOpen(): VendorOpenWindow[]
  pages(): Promise<VendorPage[]>
  navigateAgent(profileId: string, rawUrl: string, signal?: AbortSignal): Promise<{ profileId: string; url: string }>
  evaluateAgent(profileId: string, expression: string, timeoutMs?: number, signal?: AbortSignal): Promise<unknown>
  maxOpen(): number
  setMaxOpen(value: number): void
  shutdown(): Promise<void>
}

/** 扩展清单条目（chrome-extensions.cjs 的 scan()）。 */
export interface VendorExtension {
  id: string
  name: string
  version: string
  path: string
  builtin: boolean
  disabled?: boolean
}

/** 扩展管理（chrome-extensions.cjs）。 */
export interface VendorExtensions {
  list(): VendorExtension[]
  setEnabled(id: string, enabled: boolean): { ok: boolean }
  resolveDir(id: string): string
  runtimeId(id: string): string
  enabledDirs(profile: VendorProfile): string[]
  importZip(zipPath: string): { id: string; name: string; version: string }
  remove(id: string): { ok: boolean }
  userRoot(): string
}

/** 已安装的内核清单项（kernels.cjs 的 manifest）。 */
export interface VendorKernel {
  version: string
  exe: string
  source: string
  installedAt: string
  dir: string
}

/** 内核定位与导入（kernels.cjs）。 */
export interface VendorKernels {
  locate(): string
  list(): VendorKernel[]
  kernelsRoot(): string
  candidates(): string[]
  findIn(dir: string): string
  isExecutable(file: string): boolean
  installFromZip(zipPath: string, options?: { version?: string | undefined }): VendorKernel
  installFromDir(srcDir: string, options?: { version?: string | undefined }): VendorKernel
  remove(version: string): { ok: boolean; removed: string }
  resolve(): string
}

/** RPA 执行的终态回传（rpa-runner.cjs）。 */
export interface VendorRpaOutcome {
  status: string
  message?: string
  output?: Record<string, unknown>
  logText?: string
  [key: string]: unknown
}

/** RPA 执行端状态（rpa-runner.cjs 的 state）。 */
export interface VendorRpaStatus {
  active: boolean
  taskId: number
  executionId: number
  name: string
  profileId: string
  note: string
  startedAt: number
}

/** RPA 执行与 Automa 工作流查询（rpa-runner.cjs）。 */
export interface VendorRpa {
  isBusy(): boolean
  status(): VendorRpaStatus
  catalog(profileId: string, options?: { signal?: AbortSignal }): Promise<Record<string, unknown>[]>
  get(profileId: string, workflowId: string, options?: { signal?: AbortSignal }): Promise<Record<string, unknown>>
  stop(profileId: string, workflowId: string, options?: { signal?: AbortSignal }): Promise<{ stopped: boolean; workflowId: string }>
  run(task: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<VendorRpaOutcome>
  normalizeStartUrl(raw: string): string
}

/**
 * 取一个内置内核模块。
 * @param file - vendor 目录下的文件名，如 `ws-client.cjs`。
 * @returns 模块导出，类型由调用方声明。
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- 无标注的 vendor CJS 边界：泛型 T 是调用方声明模块类型的唯一入口
export function vendorRequire<T>(file: string): T {
  const req = createRequire(import.meta.url)
  const tried: string[] = []
  for (const base of bases) {
    const target = join(base, file)
    if (!existsSync(target)) {
      tried.push(target)
      continue
    }
    return req(target) as T
  }
  throw new Error('内置内核模块不可用：' + file + '（找过 ' + String(tried.length) + ' 个位置，随包应位于 lib/vendor/）')
}
