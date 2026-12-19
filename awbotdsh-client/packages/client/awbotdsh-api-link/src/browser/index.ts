/**
 * 浏览器设置（Host 半）：指纹窗口、Chrome 插件与 RPA 任务。
 * 已并入 `awbotdsh-api-link`，由 api-link 入口装配；路由前缀与数据目录保持原样。
 *
 * 数据：$DSH_HOME/awbotdsh-browser
 *   profiles.json / settings.json / extensions.json / fp-secret.key / fp-profiles/<id> / chrome-extensions
 * 内核：随安装包内置（resourcesPath/kernels 等），无需用户配置；环境变量 AWBOTDSH_KERNEL_DIR 仅供开发覆盖。
 * 安全：CDP 只连 127.0.0.1；代理密码 AES-256-GCM 加密；RPA 只在本机窗口执行。
 * 来源与许可：合并自原独立 Browser & RPA 插件（原包 AGPL-3.0-only），详见包 README。
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-tools'
import { BrowserAutomationService, type BrowserServiceDeps } from './browser-service.ts'
import type { TaskBoard } from '../tasks/board.ts'
import { browserTools } from './browser-tools.ts'
import { record, records, strOf } from './narrow.ts'
import { CuaToolDesktopBackend, RpaService, type RpaImageStore } from './rpa/service.ts'
import { AdaptiveDesktopBackend, CuaProgramDesktopBackend, type CuaProgramInvoker } from './rpa/desktop-program.ts'
import { RpaError, RPA_ERROR_CODES } from './rpa/contracts.ts'
import type { ThrottleOptions } from './throttle.ts'
import type { CuaToolInvoker, RpaExecutionContext } from './rpa/desktop.ts'
import {
  vendorRequire,
  type VendorConfig,
  type VendorExtensions,
  type VendorKernels,
  type VendorLaunch,
  type VendorProfile,
  type VendorProfiles,
  type VendorRpa,
  type VendorWsClient,
} from './vendor-loader.ts'

const config = vendorRequire<VendorConfig>('config.cjs')
const profiles = vendorRequire<VendorProfiles>('profiles.cjs')
const extensions = vendorRequire<VendorExtensions>('chrome-extensions.cjs')
const launch = vendorRequire<VendorLaunch>('launch.cjs')
const kernels = vendorRequire<VendorKernels>('kernels.cjs')
const rpa = vendorRequire<VendorRpa>('rpa-runner.cjs')
const wsClient = vendorRequire<VendorWsClient>('ws-client.cjs')

/** 本模块并入 `awbotdsh-api-link` 后需要宿主提供的服务。 */
export const browserInject = ['webServer', 'tools']

/** RPA 轮询与执行共用的进程内状态。 */
interface RpaState {
  last: Record<string, unknown> | null
  busy: boolean
  tasks: Array<Record<string, unknown>>
}

function resolveBundledExtensions(importMetaUrl: string): string {
  const env = (process.env.AWBOTDSH_BUILTIN_EXTENSIONS || '').trim()
  if (env && existsSync(env)) return env
  // 源码态在 src/browser/ 下，多一级 ../.. 才回到包根；打包态 lib/index.js 命中前两项。
  for (const relative of ['../bundled-extensions', './bundled-extensions', '../../bundled-extensions']) {
    const dir = fileURLToPath(new URL(relative, importMetaUrl))
    if (!existsSync(dir)) continue
    // 打包后路径在 app.asar 内；扩展被 asarUnpack 到 app.asar.unpacked，
    // Chromium 的 --load-extension 只认真实目录。
    const external = dir.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2')
    return external !== dir && existsSync(external) ? external : dir
  }
  return fileURLToPath(new URL('../bundled-extensions', importMetaUrl))
}

function projectProfile(profile: VendorProfile): Record<string, unknown> {
  const base = record(profile)
  const proxy = record(profile.proxy)
  delete proxy.passwordCipher
  return { ...base, proxyEnabled: proxy.mode === 'proxy', proxy: { ...proxy, username: textOf(proxy.user) ?? '' } }
}

function profileInput(input: Record<string, unknown>): Record<string, unknown> {
  const proxy: Record<string, unknown> = record(input.proxy)
  if (input.proxyEnabled !== undefined) proxy.mode = input.proxyEnabled === true ? 'proxy' : 'direct'
  if (proxy.username !== undefined && proxy.user === undefined) proxy.user = proxy.username
  return { ...input, proxy }
}

function serviceProfile(profile: VendorProfile): ReturnType<BrowserServiceDeps['profiles']['list']>[number] {
  return {
    id: profile.id,
    name: profile.name,
    platform: profile.platform,
    proxy: {
      mode: profile.proxy?.mode ?? 'direct',
      host: profile.proxy?.host ?? '',
      hasPassword: profile.proxy?.hasPassword === true,
    },
  }
}

function browserServiceDeps(kernelReady: () => boolean, throttle?: ThrottleOptions): BrowserServiceDeps {
  return {
    dataDir: dataDir(),
    profiles: {
      list: () => profiles.list().map(serviceProfile),
      get: (id: string) => {
        const profile = profiles.get(id)
        return profile ? serviceProfile(profile) : null
      },
      agentProfile: () => {
        const profile = profiles.agentProfile()
        return profile ? serviceProfile(profile) : null
      },
      markOpened: (id: string) => { profiles.markOpened(id) },
    },
    launch: {
      open: async (id: string, signal?: AbortSignal) => {
        const opened = await launch.open(id, signal)
        const result: Awaited<ReturnType<BrowserServiceDeps['launch']['open']>> = {
          profileId: opened.profileId || id,
          cdpPort: opened.cdpPort || 0,
        }
        result.name = opened.name
        if (opened.pid !== undefined) result.pid = opened.pid || 0
        result.openedAt = opened.openedAt
        return result
      },
      close: async (id: string) => ({ closed:  (await launch.close(id)).closed }),
      closeAll: async () => ({ closed:  (await launch.closeAll()).closed }),
      listOpen: () => launch.listOpen().map((item) => {
        const result: ReturnType<BrowserServiceDeps['launch']['listOpen']>[number] = {
          profileId: item.profileId,
          pid: item.pid ?? 0,
        }
        result.name = item.name
        result.openedAt = item.openedAt
        if (item.cdpPort !== undefined) result.cdpPort = item.cdpPort || 0
        return result
      }),
      pages: async () => {
        const items = await launch.pages()
        if (!Array.isArray(items)) return []
        return items.map(page => ({
          id: page.id,
          ...(page.targetId === undefined ? {} : { targetId: page.targetId }),
          url: page.url ?? '',
          ...(page.title === undefined ? {} : { title: page.title }),
          ...(page.profileId === undefined ? {} : { profileId: page.profileId }),
          ...(page.profileName === undefined ? {} : { profileName: page.profileName }),
        }))
      },
      shutdown: async () => { await launch.shutdown() },
    },
    wsClient: {
      listPages: async (port: number, signal?: AbortSignal) => (await wsClient.listPages(port, signal)).map(page => ({
        id: page.id,
        ...(page.targetId === undefined ? {} : { targetId: page.targetId }),
        url: page.url ?? '',
        ...(page.title === undefined ? {} : { title: page.title }),
        ...(page.profileId === undefined ? {} : { profileId: page.profileId }),
        ...(page.profileName === undefined ? {} : { profileName: page.profileName }),
      })),
      browserSession: async (port: number, timeoutMs?: number, targetId?: string, signal?: AbortSignal) => {
        const session = await wsClient.browserSession(port, timeoutMs, targetId, signal)
        return {
          page: session.page === null ? null : {
            targetId: session.page.targetId ?? '',
            ...(session.page.url === undefined ? {} : { url: session.page.url }),
            ...(session.page.title === undefined ? {} : { title: session.page.title }),
          },
          sessionId: session.sessionId,
          call: (method: string, params?: Record<string, unknown>, ms?: number, sig?: AbortSignal) =>
            session.call(method, params, ms, sig),
          browserCall: (method: string, params?: Record<string, unknown>, ms?: number, sig?: AbortSignal) =>
            session.browserCall(method, params, ms, sig),
          onEvent: (handler: (message: Record<string, unknown>) => void) => session.onEvent(handler),
          close: () =>{  session.close() },
        }
      },
    },
    rpa: {
      run: async (task: Record<string, unknown>, options?: { signal?: AbortSignal }) =>
        record(await rpa.run(task, options)),
      status: () => record(rpa.status()),
      catalog: async (profileId: string, options?: { signal?: AbortSignal }) => {
        const items = await rpa.catalog(profileId, options)
        return Array.isArray(items) ? items : []
      },
      get: async (profileId: string, workflowId: string, options?: { signal?: AbortSignal }) =>
        record(await rpa.get(profileId, workflowId, options)),
      stop: async (profileId: string, workflowId: string, options?: { signal?: AbortSignal }) =>
        record(await rpa.stop(profileId, workflowId, options)),
    },
    extensions: {
      list: () => extensions.list().map(item => ({
        id: item.id,
        name: item.name,
        version: item.version,
        builtin: item.builtin,
        disabled: item.disabled === true,
      })),
      setEnabled: (id: string, enabled: boolean) => extensions.setEnabled(id, enabled),
      runtimeId: (id: string) => extensions.runtimeId(id),
    },
    ...(throttle === undefined ? {} : { throttle }),
    kernelReady,
  }
}

function projectKernels(items: ReturnType<VendorKernels['list']>, currentKernel: string) {
  return items.map(item => ({
    id: item.version,
    name: item.version,
    path: item.exe,
    current: item.exe === currentKernel,
  }))
}

function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function dataDir(): string {
  return join(dshHome(), 'awbotdsh-browser')
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true }).catch(() => undefined)
  await writeFile(file, JSON.stringify(value, null, 2))
}

function settingsFile(): string {
  return join(dataDir(), 'settings.json')
}

async function settings(): Promise<Record<string, unknown>> {
  return readJson(settingsFile(), { maxOpen: 20, kernelDir: '', rpaAutoRun: true })
}

/** 导航限速设置：settings.json 可覆盖，缺省时用 500ms 起步、60s 上限、单并发。 */
function throttleOptions(cfg: Record<string, unknown>): ThrottleOptions {
  const positive = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
  return {
    startDelayMs: positive(cfg.throttleStartDelayMs, 500),
    maxDelayMs: positive(cfg.throttleMaxDelayMs, 60_000),
    targetConcurrency: positive(cfg.throttleConcurrency, 1),
  }
}

async function linkState(): Promise<{ baseUrl: string; token: string } | null> {
  const value = await readJson<Record<string, unknown> | null>(join(dshHome(), 'awbotdsh-link', 'link.json'), null)
  const baseUrl = textOf(value?.baseUrl)
  const token = textOf(value?.token)
  if (baseUrl === undefined || token === undefined || baseUrl === '' || token === '') return null
  return { baseUrl, token }
}

async function platformRpa(pathname: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const link = await linkState()
  if (!link) throw new Error('平台未配对：先在「设置 → 账号与余额」完成设备绑定')
  const headers = new Headers(init.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  if (!headers.has('x-bot-token')) headers.set('x-bot-token', link.token)
  const res = await fetch(`${link.baseUrl}/api/public/awbotdsh${pathname}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(30000),
  })
  const data: unknown = await res.json().catch(() => null)
  const payload = record(data)
  if (!res.ok || !data || payload.ok === false) {
    throw new Error(textOf(payload.message) || `平台返回 HTTP ${res.status}`)
  }
  return payload
}

async function runRpaTask(
  task: Record<string, unknown>, runtime: RpaState, signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  if (runtime.busy) throw new Error('本机正在执行另一条 RPA 任务')
  runtime.busy = true
  try {
    const outcome = await rpa.run(task, signal === undefined ? {} : { signal })
    runtime.last = { taskId: task.taskId || 0, status: outcome.status, message: outcome.message || '', at: new Date().toISOString() }
    return outcome
  } finally {
    runtime.busy = false
  }
}

async function refreshRpa(runtime: RpaState): Promise<void> {
  const list = await platformRpa('/rpa/tasks')
  runtime.tasks = records(list.list).map(task => ({
    ...task,
    id: task.taskId ?? task.id,
    title: task.title || task.name || task.taskId || task.id || '',
    done: ['done', 'completed', 'finished', 'success'].includes(strOf(task.status).toLowerCase()),
    running: runtime.busy && (task.taskId ?? task.id) === runtime.last?.taskId,
  }))
}

async function executeRpaClaim(task: Record<string, unknown>, runtime: RpaState): Promise<Record<string, unknown>> {
  let outcome: Record<string, unknown>
  try {
    outcome = await runRpaTask(task, runtime, AbortSignal.timeout(3_700_000))
  } catch (error: unknown) {
    outcome = { status: 'failed', message: error instanceof Error ? error.message : '执行失败', output: {} }
  }
  await platformRpa('/rpa/finish', {
    method: 'POST',
    body: JSON.stringify({
      executionId: task.executionId,
      status: outcome.status,
      errorMessage: outcome.message || '',
      output: outcome.output || {},
      logText: outcome.logText || '',
    }),
  }).catch(() => undefined)
  await platformRpa('/rpa/release', {
    method: 'POST',
    body: JSON.stringify({ taskId: task.taskId }),
  }).catch(() => undefined)
  return outcome
}

async function pollRpa(runtime: RpaState): Promise<void> {
  const cfg = await settings()
  if (cfg.rpaAutoRun === false || runtime.busy) return
  const link = await linkState()
  if (!link) return
  try {
    const list = await platformRpa('/rpa/tasks')
    const items = records(list.list)
    if (!items.length) return
    const claimed = await platformRpa('/rpa/claim', { method: 'POST', body: JSON.stringify({}) })
    const task = record(claimed.task ?? claimed)
    if (!task.taskId) return
    await executeRpaClaim(task, runtime)
  } catch {
    /* 平台不可达/暂无任务：下一轮再试 */
  }
}

/** 读取成交付文本的标量：非字符串得到 `undefined`。 */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** 错误消息：`Error` 取 `message`，其余结构按记录读取，缺失时用回退文本。 */
function errorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : record(error).message
  return typeof message === 'string' && message !== '' ? message : fallback
}

/** 断言 vendor 写操作返回值：null 表示目标不存在或写入失败。 */
function requireProfile(profile: VendorProfile | null): VendorProfile {
  if (profile === null) throw new Error('窗口不存在或写入失败')
  return profile
}

function send(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody) => {
    let raw = ''
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8')
      if (raw.length > 2 * 1024 * 1024) req.destroy()
    })
    req.on('end', () => {
      try {
        resolveBody(record(JSON.parse(raw || '{}')))
      } catch {
        resolveBody({})
      }
    })
    req.on('error', () =>{  resolveBody({}) })
  })
}

function state(cfg: Record<string, unknown>, runtime: RpaState) {
  return {
    profiles: profiles.list(),
    open: launch.listOpen(),
    maxOpen: launch.maxOpen(),
    agentProfileId: profiles.agentProfileId(),
    extensions: extensions.list(),
    kernelDir: cfg.kernelDir || '',
    kernelPath: (() => { try { return kernels.locate() } catch { return '' } })(),
    kernelReady: (() => { try { return Boolean(kernels.locate()) } catch { return false } })(),
    kernelItems: (() => { try { return kernels.list() } catch { return [] } })(),
    kernelsRoot: (() => { try { return kernels.kernelsRoot() } catch { return '' } })(),
    rpaAutoRun: cfg.rpaAutoRun !== false,
    rpaLast: runtime.last,
    dataDir: dataDir(),
  }
}

/** 本文件读取的工具批处理入参类型（`ctx.tools.execute`）。 */
type ToolBatchRequest = Parameters<Context['tools']['execute']>[0]
/** 批处理入参里的 Agent 作用域类型。 */
type BatchAgent = NonNullable<ToolBatchRequest['agent']>

/** 宿主 Web 服务器的路由面（`webServer`），只声明本文件注册用到的成员。 */
interface WebServerLike {
  register(route: {
    kind: 'prefix'
    path: string
    auth: 'required'
    handler: (req: IncomingMessage, res: ServerResponse, peer?: WebPeerLike) => void | Promise<void>
  }): () => void
}

/** 路由处理函数收到的对端身份。 */
interface WebPeerLike {
  readonly principal: { readonly kind: string }
}

/** 宿主侧的提问服务（`userQuestions`），只声明本文件读取的成员。 */
interface UserQuestionsService {
  ask(request: {
    questions: Array<{ id: string; header: string; question: string; options: Array<{ label: string }> }>
    agent: unknown
    signal?: AbortSignal
  }): Promise<{ answers?: Array<{ selected?: string[] }> }>
}

/** 宿主侧的插件管理器（`pluginManager`），只声明本文件读取的成员。 */
interface PluginManagerService {
  listBundles(): Promise<Array<Record<string, unknown>>>
  listPlugins(): Promise<Array<Record<string, unknown>>>
  setBundleEnabled(name: string, enabled: boolean): Promise<{ application?: unknown }>
}

/** 宿主侧的 CUA 权限面（`cuaAccess`），只声明本文件读取的成员。 */
interface CuaAccessService {
  systemStatus(): Promise<Record<string, unknown>>
}

/**
 * 读取一个未在该包类型面声明的宿主服务。
 * @param ctx - 宿主 Context。
 * @param name - 服务名。
 * @returns 服务实例；未提供时 `undefined`，类型由调用方断言。
 */
function hostService(ctx: Context, name: string): unknown {
  return ctx.get(name, false) as unknown
}

/** RPA 执行上下文里的 Agent 作用域。 */
function agentScope(exec: RpaExecutionContext): object | undefined {
  return typeof exec.agent === 'object' && exec.agent !== null ? exec.agent : undefined
}

function createCuaInvoker(ctx: Context): CuaToolInvoker {
  return {
    available(exec: RpaExecutionContext): boolean {
      const scope = agentScope(exec)
      return scope !== undefined && ctx.tools.get('cua', scope) !== undefined
    },
    async call(method: string, params: Record<string, unknown>, exec: RpaExecutionContext): Promise<unknown> {
      const agent = agentScope(exec)
      if (agent === undefined) {
        throw new RpaError('Computer Use is not available for this Agent.', RPA_ERROR_CODES.channelUnavailable)
      }
      const request: ToolBatchRequest = {
        calls: [{
          type: 'tool-call',
          id: ('rpa-cua-' + randomUUID()) as ToolCallId,
          name: 'cua',
          arguments: JSON.stringify({ method, params }),
        }],
        agent: agent as BatchAgent,
        signal: exec.signal,
      }
      const batch = await ctx.tools.execute(request)
      const result = batch.results[0]?.result
      if (result === undefined || result.isError) {
        throw new RpaError('Computer Use rejected the native operation.', RPA_ERROR_CODES.actionFailed)
      }
      return result.value
    },
  }
}

function createCuaProgramInvoker(ctx: Context): CuaProgramInvoker {
  return {
    available(exec: RpaExecutionContext): boolean {
      const scope = agentScope(exec)
      return scope !== undefined && ctx.tools.get('cua_run_code', scope) !== undefined
    },
    async run(code: string, exec: RpaExecutionContext): Promise<unknown> {
      const agent = agentScope(exec)
      if (agent === undefined) {
        throw new RpaError('Computer Use program mode is not available for this Agent.', RPA_ERROR_CODES.channelUnavailable)
      }
      const request: ToolBatchRequest = {
        calls: [{
          type: 'tool-call',
          id: ('rpa-cua-program-' + randomUUID()) as ToolCallId,
          name: 'cua_run_code',
          arguments: JSON.stringify({ code, description: 'AWBotDSH RPA visual fallback' }),
        }],
        agent: agent as BatchAgent,
        signal: exec.signal,
      }
      const batch = await ctx.tools.execute(request)
      const result = batch.results[0]?.result
      if (result === undefined || result.isError) {
        throw new RpaError('Computer Use rejected the visual fallback program.', RPA_ERROR_CODES.actionFailed)
      }
      return result.value
    },
  }
}

async function confirmSensitive(ctx: Context, message: string, exec: RpaExecutionContext): Promise<boolean> {
  const questions = hostService(ctx, 'userQuestions') as UserQuestionsService | undefined
  const agent = agentScope(exec)
  if (questions === undefined || agent === undefined) return false
  const answer = await questions.ask({
    questions: [{
      id: 'rpa-confirm',
      header: 'Confirm RPA action',
      question: message,
      options: [{ label: 'Allow once' }, { label: 'Deny' }],
    }],
    agent,
    signal: exec.signal,
  })
  const selected = answer.answers?.[0]?.selected
  return Array.isArray(selected) && (selected.includes('Allow once') || selected.includes('允许本次'))
}

async function cuaStatus(ctx: Context): Promise<{
  installed: boolean
  enabled: boolean
  providerReady: boolean
  permissionReady: boolean
  error: string
}> {
  try {
    const manager = hostService(ctx, 'pluginManager') as PluginManagerService | undefined
    if (manager === undefined) return { installed: false, enabled: false, providerReady: false, permissionReady: false, error: 'plugin manager unavailable' }
    const bundles = await manager.listBundles()
    const plugins = await manager.listPlugins()
    const bundle = bundles.find(item => item.name === '@deepseek-ai/dsh-cua-bundle')
    const providerReady = plugins.some(item => item.enabled === true
      && (item.moduleName === '@deepseek-ai/dsh-cua-windows'
        || item.moduleName === '@deepseek-ai/dsh-cua-macos'
        || item.name === '@deepseek-ai/dsh-cua-windows'
        || item.name === '@deepseek-ai/dsh-cua-macos'))
    let permissionReady = false
    if (bundle?.enabled === true) {
      try {
        const access = hostService(ctx, 'cuaAccess') as CuaAccessService | undefined
        const permissions: Record<string, unknown> | null = access === undefined
          ? null
          : await access.systemStatus()
        permissionReady = permissions?.platform === 'darwin'
          ? permissions.accessibility === true && permissions.screenRecording === true
          : permissions?.platform === 'windows'
            ? permissions.captureAvailable === true && permissions.sessionLocked !== true
            : false
      } catch {
        permissionReady = false
      }
    }
    return {
      installed: bundle !== undefined && bundle.installed === true,
      enabled: bundle?.enabled === true,
      providerReady,
      permissionReady,
      error: '',
    }
  } catch (error) {
    return { installed: false, enabled: false, providerReady: false, permissionReady: false, error: errorMessage(error, 'unknown error') }
  }
}

async function enableCua(ctx: Context): Promise<{ enabled: boolean; restartRequired: boolean }> {
  const manager = hostService(ctx, 'pluginManager') as PluginManagerService | undefined
  if (manager === undefined) throw new Error('插件管理器尚未就绪')
  const result = await manager.setBundleEnabled('@deepseek-ai/dsh-cua-bundle', true)
  return { enabled: true, restartRequired: result.application === 'restart-required' }
}

async function browserSettingsState(cfg: Record<string, unknown>, runtime: RpaState, ctx?: Context) {
  let currentKernel = ''
  let kernelItems: ReturnType<VendorKernels['list']> = []
  try {
    currentKernel = kernels.locate()
    kernelItems = kernels.list()
  } catch {
    currentKernel = ''
  }
  const cua = ctx === undefined
    ? { installed: false, enabled: false, providerReady: false, permissionReady: false, error: 'plugin manager unavailable' }
    : await cuaStatus(ctx)
  return {
    ...state(cfg, runtime),
    profiles: profiles.list().map(projectProfile),
    defaultProfileId: profiles.agentProfileId(),
    platform: process.platform,
    kernels: projectKernels(kernelItems, currentKernel),
    currentKernel,
    kernelRoot: kernels.kernelsRoot(),
    kernelError: '',
    rpa: {
      auto: cfg.rpaAutoRun !== false,
      last: runtime.last,
      tasks: runtime.tasks,
      channels: {
        managed: { ready: Boolean(currentKernel), profiles: profiles.list().length },
        desktop: { provider: 'Computer Use', ...cua },
      },
    },
  }
}

/**
 * 挂载浏览器与 RPA 能力：配置数据目录与随包扩展，注册工具、服务、宿主路由与平台 RPA 轮询。
 * @param ctx - 宿主 Context。
 */
export async function applyBrowser(ctx: Context): Promise<void> {
  const cfg = await settings()
  config.configure({
    dataDir: dataDir(),
    kernelDir: strOf(cfg.kernelDir) || process.env.AWBOTDSH_KERNEL_DIR || join(dataDir(), 'kernels'),
    extensionsDir: resolveBundledExtensions(import.meta.url),
  })
  const rpaRuntime: RpaState = { last: null, busy: false, tasks: [] }
  // 长操作（自动化工作流等）登记进「我的任务 → 系统任务」；任务板不在场时照常执行、不登记。
  const board = hostService(ctx, 'taskBoard') as TaskBoard | undefined
  const service = new BrowserAutomationService({
    ...browserServiceDeps(() => {
      try { return Boolean(kernels.locate()) } catch { return false }
    }, throttleOptions(cfg)),
    ...(board === undefined ? {} : { executions: { track: (spec, run) => board.trackExecution(spec, run) } }),
  })

  const imageStore = hostService(ctx, 'attachments') as RpaImageStore | undefined
  const rpaService = new RpaService({
    browser: service,
    desktop: new AdaptiveDesktopBackend(
      new CuaToolDesktopBackend(createCuaInvoker(ctx)),
      new CuaProgramDesktopBackend(createCuaProgramInvoker(ctx)),
    ),
    dataDir: dataDir(),
    ...(imageStore === undefined ? {} : { imageStore }),
    confirmSensitive: (message, exec) => confirmSensitive(ctx, message, exec),
  })
  for (const definition of browserTools(service, rpaService, () => hostService(ctx, 'awbotdshMediaApi'))) {
    ctx.effect(() => ctx.tools.register(definition))
  }
  // 供其它插件（如 AI Word 多平台发送）复用受管浏览器的扩展发布与 CDP 兜底。
  ctx.effect(() => ctx.provide('awbotdshBrowser', {
    distribute: (args: Record<string, unknown>, signal?: AbortSignal) => service.distribute(args, signal),
    cdpPublish: (args: Record<string, unknown>, signal?: AbortSignal) => service.cdpPublish(args, signal),
  }))

  ctx.inject(['webServer'], (child) => {
    const webServer = child.get('webServer', false) as WebServerLike
    child.effect(() => webServer.register({
      kind: 'prefix',
      path: '/api/awbotdsh-browser',
      auth: 'required',
      handler: async (req, res, peer) => {
        if (peer?.principal.kind !== 'owner') {  send(res, 403, { error: '仅宿主所有者可访问浏览器控制接口' }); return }
        try {
          const url = new URL(req.url || '/', 'http://local')
          const action = url.pathname.slice('/api/awbotdsh-browser/'.length)
          if (action === 'state' && req.method === 'GET') {
            send(res, 200, await browserSettingsState(await settings(), rpaRuntime, ctx)); return
          }
          if (req.method !== 'POST') {  send(res, 405, { error: '请使用 POST 请求' }); return }
          const data = await body(req)
          const current = await settings()
          if (action === 'profiles') {  send(res, 200, projectProfile(requireProfile(profiles.create(profileInput(data))))); return }
          const profileMatch = action.match(/^profiles\/([^/]+)$/)
          if (profileMatch) {
            const id = decodeURIComponent(profileMatch[1] || '')
            if (data.remove === true) {  send(res, 200, profiles.remove(id)); return }
            send(res, 200, projectProfile(requireProfile(profiles.update(id, profileInput(data))))); return
          }
          if (action === 'open') {
            send(res, 200, await service.manage({ action: 'open', profileId: data.profileId }, AbortSignal.timeout(120_000))); return
          }
          if (action === 'default') {
            const id = strOf(data.profileId)
            if (!profiles.get(id)) throw new Error('窗口不存在')
            send(res, 200, profiles.setAgentProfile(id)); return
          }
          if (action === 'navigate') {
            send(res, 200, await service.manage({ action: 'navigate', profileId: data.profileId, url: data.url }, AbortSignal.timeout(120_000))); return
          }
          const extensionMatch = action.match(/^extensions\/([^/]+)$/)
          if (extensionMatch) {
            extensions.setEnabled(decodeURIComponent(extensionMatch[1] || ''), data.enabled !== false)
            send(res, 200, { ok: true }); return
          }
          if (action === 'kernels') {
            const target = strOf(data.path).trim()
            if (!target) throw new Error('请填写内核 ZIP 或内核目录的完整路径')
            const installed = /\.zip$/i.test(target)
              ? kernels.installFromZip(target, { version: textOf(data.version) })
              : kernels.installFromDir(target, { version: textOf(data.version) })
            send(res, 200, installed); return
          }
          const kernelMatch = action.match(/^kernels\/([^/]+)$/)
          if (kernelMatch) {  send(res, 200, kernels.remove(decodeURIComponent(kernelMatch[1] || ''))); return }
          if (action === 'kernel-root') {
            current.kernelDir = strOf(data.path).trim()
            await writeJson(settingsFile(), current)
            config.configure({ kernelDir: current.kernelDir || join(dataDir(), 'kernels') })
            send(res, 200, { ok: true }); return
          }
          if (action === 'rpa') {
            if (data.auto !== undefined) {
              current.rpaAutoRun = !!data.auto
              await writeJson(settingsFile(), current)
            }
            if (data.taskId) {
              const claimed = await platformRpa('/rpa/claim', { method: 'POST', body: JSON.stringify({ taskId: data.taskId }) })
              const task = record(claimed.task ?? claimed)
              if (!task.taskId) throw new Error('没有领取到可执行的 RPA 任务')
              const outcome = await executeRpaClaim(task, rpaRuntime)
              await refreshRpa(rpaRuntime).catch(() => undefined)
              send(res, 200, outcome); return
            }
            await refreshRpa(rpaRuntime)
            send(res, 200, { ok: true }); return
          }
          if (action === 'cua/enable') {
            const result = await enableCua(ctx)
            send(res, 200, { ...result, cua: await cuaStatus(ctx) }); return
          }
          send(res, 404, { error: '接口不存在' }); return
        } catch (error: unknown) {
          const detail = record(error)
          send(res, 400, { error: errorMessage(error, '请求失败'), ...(detail.code ? { code: strOf(detail.code) } : {}) }); return
        }
      },
    }))
    child.effect(() => webServer.register({
      kind: 'prefix',
      path: '/api/browser',
      auth: 'required',
      handler: async (req, res, peer) => {
        if (peer?.principal.kind !== 'owner') {  send(res, 403, { error: '仅宿主所有者可访问浏览器控制接口' }); return }
        try {
          const url = new URL(req.url || '/', 'http://local')
          const action = url.pathname.slice('/api/browser/'.length)
          const data = req.method === 'POST' ? await body(req) : {}
          const current = await settings()
          if (action === 'state') {  send(res, 200, state(current, rpaRuntime)); return }
          if (action === 'profile/create') {  send(res, 200, profiles.create(data)); return }
          if (action === 'profile/update') {  send(res, 200, profiles.update(strOf(data.id), data)); return }
          if (action === 'profile/remove') {  send(res, 200, profiles.remove(strOf(data.id))); return }
          if (action === 'profile/setAgent') {  send(res, 200, profiles.setAgentProfile(strOf(data.id))); return }
          if (action === 'open') {  send(res, 200, await service.manage({ action: 'open', profileId: data.id }, AbortSignal.timeout(120_000))); return }
          if (action === 'close') {  send(res, 200, await service.manage({ action: 'close', profileId: data.id }, AbortSignal.timeout(120_000))); return }
          if (action === 'closeAll') {  send(res, 200, await service.manage({ action: 'close_all' }, AbortSignal.timeout(120_000))); return }
          if (action === 'navigate') {  send(res, 200, await service.manage({ action: 'navigate', profileId: data.id, url: data.url }, AbortSignal.timeout(120_000))); return }
          if (action === 'pages') {  send(res, 200, { items: await launch.pages() }); return }
          if (action === 'settings/save') {
            current.kernelDir = strOf(data.kernelDir) || strOf(current.kernelDir)
            current.rpaAutoRun = data.rpaAutoRun === undefined ? current.rpaAutoRun : !!data.rpaAutoRun
            await writeJson(settingsFile(), current)
            config.configure({ kernelDir: current.kernelDir || join(dataDir(), 'kernels') })
            send(res, 200, state(current, rpaRuntime)); return
          }
          if (action === 'kernel/list') {
            send(res, 200, { items: kernels.list(), located: kernels.locate(), root: kernels.kernelsRoot() }); return
          }
          if (action === 'kernel/import') {
            const target = strOf(data.path).trim()
            if (!target) {  send(res, 400, { error: '请填写内核 ZIP 或内核目录的完整路径' }); return }
            const installed = /\.zip$/i.test(target)
              ? kernels.installFromZip(target, { version: textOf(data.version) })
              : kernels.installFromDir(target, { version: textOf(data.version) })
            send(res, 200, installed); return
          }
          if (action === 'kernel/remove') {
            send(res, 200, kernels.remove(strOf(data.version))); return
          }
          if (action === 'ext/list') {  send(res, 200, { items: extensions.list() }); return }
          if (action === 'ext/setEnabled') {
            extensions.setEnabled(strOf(data.id), !!data.enabled)
            send(res, 200, { items: extensions.list() }); return
          }
          if (action === 'rpa/tasks') {
            const list = await platformRpa('/rpa/tasks')
            send(res, 200, { items: records(list.list), last: rpaRuntime.last }); return
          }
          if (action === 'rpa/runNow') {
            const claimed = await platformRpa('/rpa/claim', { method: 'POST', body: JSON.stringify({ taskId: data.taskId || undefined }) })
            const task = record(claimed.task ?? claimed)
            const outcome = await runRpaTask(task, rpaRuntime, AbortSignal.timeout(3_700_000))
            await platformRpa('/rpa/finish', {
              method: 'POST',
              body: JSON.stringify({ executionId: task.executionId, status: outcome.status, errorMessage: outcome.message || '', output: outcome.output || {}, logText: outcome.logText || '' }),
            }).catch(() => undefined)
            send(res, 200, outcome); return
          }
          send(res, 404, { error: '接口不存在' }); return
        } catch (error: unknown) {
          const detail = record(error)
          send(res, 400, { error: errorMessage(error, '请求失败'), ...(detail.code ? { code: strOf(detail.code) } : {}) }); return
        }
      },
    }))
  })

  // 平台任务轮询：仅当已配对且设置里开启时运行。
  const timer = setInterval(() => void pollRpa(rpaRuntime), 15000)
  ctx.effect(() => async () => {
    clearInterval(timer)
    await service.shutdown()
  })
}
