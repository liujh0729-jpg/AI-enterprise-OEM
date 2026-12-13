/**
 * 浏览器设置（Host 半）：指纹窗口、Chrome 插件与 RPA 任务。
 *
 * 数据：$DSH_HOME/awbotdsh-browser
 *   profiles.json / settings.json / extensions.json / fp-secret.key / fp-profiles/<id> / chrome-extensions
 * 内核：随安装包内置（resourcesPath/kernels 等），无需用户配置；环境变量 AWBOTDSH_KERNEL_DIR 仅供开发覆盖。
 * 安全：CDP 只连 127.0.0.1；代理密码 AES-256-GCM 加密；RPA 只在本机窗口执行。
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BrowserAutomationService, type BrowserServiceDeps } from './browser-service.ts'
import { browserTools } from './browser-tools.ts'
import { CuaToolDesktopBackend, RpaService } from './rpa/service.ts'
import { AdaptiveDesktopBackend, CuaProgramDesktopBackend, type CuaProgramInvoker } from './rpa/desktop-program.ts'
import { RpaError, RPA_ERROR_CODES } from './rpa/contracts.ts'
import type { CuaToolInvoker, RpaExecutionContext } from './rpa/desktop.ts'
import { vendorRequire, type VendorLaunch, type VendorProfiles, type VendorWsClient } from './vendor-loader.ts'

const config = vendorRequire<Vendor>('config.cjs')
const profiles = vendorRequire<VendorProfiles>('profiles.cjs')
const extensions = vendorRequire<Vendor>('chrome-extensions.cjs')
const launch = vendorRequire<VendorLaunch>('launch.cjs')
const kernels = vendorRequire<Vendor>('kernels.cjs')
const rpa = vendorRequire<Vendor>('rpa-runner.cjs')
const wsClient = vendorRequire<VendorWsClient>('ws-client.cjs')

export const name = 'awbotdsh-browser'
export const inject = ['webServer', 'tools']

// vendor 层是无标注 CJS，保持与改造前一致的宽松取值；真正的类型收口在 vendor-loader 侧。
type Vendor = Record<string, any>

interface RpaState {
  last: any
  busy: boolean
  tasks: any[]
}

function resolveBundledExtensions(importMetaUrl: string): string {
  const env = (process.env.AWBOTDSH_BUILTIN_EXTENSIONS || '').trim()
  if (env && existsSync(env)) return env
  for (const relative of ['../bundled-extensions', './bundled-extensions']) {
    const dir = fileURLToPath(new URL(relative, importMetaUrl))
    if (!existsSync(dir)) continue
    // 打包后路径在 app.asar 内；扩展被 asarUnpack 到 app.asar.unpacked，
    // Chromium 的 --load-extension 只认真实目录。
    const external = dir.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2')
    return external !== dir && existsSync(external) ? external : dir
  }
  return fileURLToPath(new URL('../bundled-extensions', importMetaUrl))
}

function projectProfile(profile: any) {
  const proxy = Object.assign({}, profile.proxy || {})
  delete proxy.passwordCipher
  return Object.assign({}, profile, {
    proxyEnabled: proxy.mode === 'proxy',
    proxy: Object.assign(proxy, { username: proxy.user || '' }),
  })
}

function profileInput(input: Record<string, any>): Record<string, any> {
  const proxy = Object.assign({}, input.proxy || {})
  if (input.proxyEnabled !== undefined) proxy.mode = input.proxyEnabled ? 'proxy' : 'direct'
  if (proxy.username !== undefined && proxy.user === undefined) proxy.user = proxy.username
  return Object.assign({}, input, { proxy })
}

function serviceProfile(profile: any): ReturnType<BrowserServiceDeps['profiles']['list']>[number] {
  return {
    id: String(profile?.id || ''),
    name: String(profile?.name || ''),
    platform: String(profile?.platform || ''),
    proxy: {
      mode: String(profile?.proxy?.mode || 'direct'),
      host: String(profile?.proxy?.host || ''),
      hasPassword: profile?.proxy?.hasPassword === true,
    },
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function browserServiceDeps(kernelReady: () => boolean): BrowserServiceDeps {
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
          profileId: String(opened?.profileId || id),
          cdpPort: Number(opened?.cdpPort) || 0,
        }
        if (opened?.name !== undefined) result.name = String(opened.name)
        if (opened?.pid !== undefined) result.pid = Number(opened.pid) || 0
        if (opened?.openedAt !== undefined) result.openedAt = String(opened.openedAt)
        return result
      },
      close: async (id: string) => ({ closed: (await launch.close(id))?.closed === true }),
      closeAll: async () => ({ closed: (await launch.closeAll())?.closed === true }),
      listOpen: () => launch.listOpen().map((item: any) => {
        const result: ReturnType<BrowserServiceDeps['launch']['listOpen']>[number] = {
          profileId: String(item?.profileId || ''),
          pid: Number(item?.pid) || 0,
        }
        if (item?.name !== undefined) result.name = String(item.name)
        if (item?.openedAt !== undefined) result.openedAt = String(item.openedAt)
        if (item?.cdpPort !== undefined) result.cdpPort = Number(item.cdpPort) || 0
        return result
      }),
      pages: async () => {
        const items = await launch.pages()
        if (!Array.isArray(items)) return []
        return items.map((page: any) => ({
          id: String(page?.id || ''),
          ...(page?.targetId === undefined ? {} : { targetId: String(page.targetId) }),
          url: String(page?.url || ''),
          ...(page?.title === undefined ? {} : { title: String(page.title) }),
          ...(page?.profileId === undefined ? {} : { profileId: String(page.profileId) }),
          ...(page?.profileName === undefined ? {} : { profileName: String(page.profileName) }),
        }))
      },
      shutdown: async () => { await launch.shutdown() },
    },
    wsClient: {
      listPages: async (port: number, signal?: AbortSignal) => (await wsClient.listPages(port, signal)).map((page: any) => ({
        id: String(page?.id || ''),
        ...(page?.targetId === undefined ? {} : { targetId: String(page.targetId) }),
        url: String(page?.url || ''),
        ...(page?.title === undefined ? {} : { title: String(page.title) }),
        ...(page?.profileId === undefined ? {} : { profileId: String(page.profileId) }),
        ...(page?.profileName === undefined ? {} : { profileName: String(page.profileName) }),
      })),
      browserSession: async (port: number, timeoutMs?: number, targetId?: string, signal?: AbortSignal) => {
        const session = await wsClient.browserSession(port, timeoutMs, targetId, signal)
        return {
          page: session.page === null ? null : {
            targetId: String(session.page.targetId ?? ''),
            ...(session.page.url === undefined ? {} : { url: String(session.page.url) }),
            ...(session.page.title === undefined ? {} : { title: String(session.page.title) }),
          },
          sessionId: session.sessionId,
          call: (method: string, params?: Record<string, unknown>, ms?: number, sig?: AbortSignal) => session.call(method, params, ms, sig),
          browserCall: (method: string, params?: Record<string, unknown>, ms?: number, sig?: AbortSignal) => session.browserCall(method, params, ms, sig),
          onEvent: (handler: (message: Record<string, unknown>) => void) => session.onEvent(handler),
          close: () => session.close(),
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
      list: () => extensions.list().map((item: any) => ({
        id: String(item?.id || ''),
        name: String(item?.name || ''),
        version: String(item?.version || ''),
        builtin: item?.builtin === true,
        disabled: item?.disabled === true,
      })),
      setEnabled: (id: string, enabled: boolean) => extensions.setEnabled(id, enabled),
      runtimeId: (id: string) => String(extensions.runtimeId(id) || ''),
    },
    kernelReady,
  }
}

function projectKernels(items: any[], currentKernel: string) {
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

async function readJson(file: string, fallback: any): Promise<any> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

async function writeJson(file: string, value: any): Promise<void> {
  await mkdir(dirname(file), { recursive: true }).catch(() => undefined)
  await writeFile(file, JSON.stringify(value, null, 2))
}

function settingsFile(): string {
  return join(dataDir(), 'settings.json')
}

async function settings(): Promise<Record<string, any>> {
  return readJson(settingsFile(), { maxOpen: 20, kernelDir: '', rpaAutoRun: true })
}

async function linkState(): Promise<{ baseUrl: string; token: string } | null> {
  const value = await readJson(join(dshHome(), 'awbotdsh-link', 'link.json'), null)
  if (!value || !value.baseUrl || !value.token) return null
  return { baseUrl: String(value.baseUrl), token: String(value.token) }
}

async function platformRpa(pathname: string, init: RequestInit = {}): Promise<any> {
  const link = await linkState()
  if (!link) throw new Error('平台未配对：先在「设置 → 账号与余额」完成设备绑定')
  const res = await fetch(`${link.baseUrl}/api/public/awbotdsh${pathname}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'x-bot-token': link.token,
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(30000),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data || data.ok === false) {
    throw new Error((data && data.message) || `平台返回 HTTP ${res.status}`)
  }
  return data
}

async function runRpaTask(task: any, runtime: RpaState, signal?: AbortSignal): Promise<any> {
  if (runtime.busy) throw new Error('本机正在执行另一条 RPA 任务')
  runtime.busy = true
  try {
    const outcome = await rpa.run(task, { signal })
    runtime.last = { taskId: task.taskId || 0, status: outcome.status, message: outcome.message || '', at: new Date().toISOString() }
    return outcome
  } finally {
    runtime.busy = false
  }
}

async function refreshRpa(runtime: RpaState): Promise<void> {
  const list = await platformRpa('/rpa/tasks')
  runtime.tasks = (Array.isArray(list.list) ? list.list : []).map((task: any) => ({
    ...task,
    id: task.taskId ?? task.id,
    title: task.title || task.name || task.taskId || task.id || '',
    done: ['done', 'completed', 'finished', 'success'].includes(String(task.status || '').toLowerCase()),
    running: runtime.busy && (task.taskId ?? task.id) === runtime.last?.taskId,
  }))
}

async function executeRpaClaim(task: any, runtime: RpaState): Promise<any> {
  let outcome: any
  try {
    outcome = await runRpaTask(task, runtime, AbortSignal.timeout(3_700_000))
  } catch (error: any) {
    outcome = { status: 'failed', message: error.message || '执行失败', output: {} }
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
    const items = Array.isArray(list.list) ? list.list : []
    if (!items.length) return
    const claimed = await platformRpa('/rpa/claim', { method: 'POST', body: JSON.stringify({}) })
    const task = claimed.task || claimed
    if (!task || !task.taskId) return
    await executeRpaClaim(task, runtime)
  } catch {
    /* 平台不可达/暂无任务：下一轮再试 */
  }
}

function send(res: any, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

async function body(req: any): Promise<Record<string, any>> {
  return new Promise((resolveBody) => {
    let raw = ''
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8')
      if (raw.length > 2 * 1024 * 1024) req.destroy()
    })
    req.on('end', () => {
      try {
        const value = JSON.parse(raw || '{}')
        resolveBody(value && typeof value === 'object' ? value : {})
      } catch {
        resolveBody({})
      }
    })
    req.on('error', () => resolveBody({}))
  })
}

function state(cfg: Record<string, any>, runtime: RpaState) {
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

function createCuaInvoker(ctx: any): CuaToolInvoker {
  return {
    available(exec: RpaExecutionContext): boolean {
      return Boolean(exec.agent && typeof ctx.tools?.get === 'function' && ctx.tools.get('cua', exec.agent))
    },
    async call(method: string, params: Record<string, unknown>, exec: RpaExecutionContext): Promise<unknown> {
      if (!exec.agent || typeof ctx.tools?.execute !== 'function') {
        throw new RpaError('Computer Use is not available for this Agent.', RPA_ERROR_CODES.channelUnavailable)
      }
      const batch = await ctx.tools.execute({
        calls: [{
          type: 'tool-call',
          id: 'rpa-cua-' + randomUUID(),
          name: 'cua',
          arguments: JSON.stringify({ method, params }),
        }],
        agent: exec.agent,
        signal: exec.signal,
      })
      const result = batch?.results?.[0]?.result
      if (!result || result.isError === true) {
        throw new RpaError('Computer Use rejected the native operation.', RPA_ERROR_CODES.actionFailed)
      }
      return result.value
    },
  }
}

function createCuaProgramInvoker(ctx: any): CuaProgramInvoker {
  return {
    available(exec: RpaExecutionContext): boolean {
      return Boolean(exec.agent && typeof ctx.tools?.get === 'function' && ctx.tools.get('cua_run_code', exec.agent))
    },
    async run(code: string, exec: RpaExecutionContext): Promise<unknown> {
      if (!exec.agent || typeof ctx.tools?.execute !== 'function') {
        throw new RpaError('Computer Use program mode is not available for this Agent.', RPA_ERROR_CODES.channelUnavailable)
      }
      const batch = await ctx.tools.execute({
        calls: [{
          type: 'tool-call',
          id: 'rpa-cua-program-' + randomUUID(),
          name: 'cua_run_code',
          arguments: JSON.stringify({ code, description: 'AWBotDSH RPA visual fallback' }),
        }],
        agent: exec.agent,
        signal: exec.signal,
      })
      const result = batch?.results?.[0]?.result
      if (!result || result.isError === true) {
        throw new RpaError('Computer Use rejected the visual fallback program.', RPA_ERROR_CODES.actionFailed)
      }
      return result.value
    },
  }
}

async function confirmSensitive(ctx: any, message: string, exec: RpaExecutionContext): Promise<boolean> {
  const questions = ctx.get?.('userQuestions') ?? ctx.userQuestions
  if (!questions || !exec.agent) return false
  const answer = await questions.ask({
    questions: [{
      id: 'rpa-confirm',
      header: 'Confirm RPA action',
      question: message,
      options: [{ label: 'Allow once' }, { label: 'Deny' }],
    }],
    agent: exec.agent,
    signal: exec.signal,
  })
  const selected = answer?.answers?.[0]?.selected
  return Array.isArray(selected) && (selected.includes('Allow once') || selected.includes('允许本次'))
}

async function cuaStatus(ctx: any): Promise<{
  installed: boolean
  enabled: boolean
  providerReady: boolean
  permissionReady: boolean
  error: string
}> {
  try {
    const manager = ctx.get?.('pluginManager') ?? ctx.pluginManager
    if (!manager) return { installed: false, enabled: false, providerReady: false, permissionReady: false, error: 'plugin manager unavailable' }
    const bundles: any[] = await manager.listBundles()
    const plugins: any[] = await manager.listPlugins()
    const bundle = bundles.find(item => item.name === '@deepseek-ai/dsh-cua-bundle')
    const providerReady = plugins.some(item => item.enabled === true
      && (item.moduleName === '@deepseek-ai/dsh-cua-windows'
        || item.moduleName === '@deepseek-ai/dsh-cua-macos'
        || item.name === '@deepseek-ai/dsh-cua-windows'
        || item.name === '@deepseek-ai/dsh-cua-macos'))
    let permissionReady = false
    if (bundle?.enabled === true) {
      try {
        const access = ctx.get?.('cuaAccess') ?? ctx.cuaAccess
        const permissions: Record<string, unknown> | null = access?.systemStatus === undefined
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
    return { installed: false, enabled: false, providerReady: false, permissionReady: false, error: error instanceof Error ? error.message : String(error) }
  }
}

async function enableCua(ctx: any): Promise<{ enabled: boolean; restartRequired: boolean }> {
  const manager = ctx.get?.('pluginManager') ?? ctx.pluginManager
  if (!manager) throw new Error('插件管理器尚未就绪')
  const result = await manager.setBundleEnabled('@deepseek-ai/dsh-cua-bundle', true)
  return { enabled: true, restartRequired: result?.application === 'restart-required' }
}

async function browserSettingsState(cfg: Record<string, any>, runtime: RpaState, ctx?: any) {
  let currentKernel = ''
  let kernelItems: any[] = []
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

export async function apply(ctx: any): Promise<void> {
  const cfg = await settings()
  config.configure({
    dataDir: dataDir(),
    kernelDir: String(cfg.kernelDir || process.env.AWBOTDSH_KERNEL_DIR || join(dataDir(), 'kernels')),
    extensionsDir: resolveBundledExtensions(import.meta.url),
  })
  const rpaRuntime: RpaState = { last: null, busy: false, tasks: [] }
  const service = new BrowserAutomationService(browserServiceDeps(() => {
    try { return Boolean(kernels.locate()) } catch { return false }
  }))

  const rpaService = new RpaService({
    browser: service,
    desktop: new AdaptiveDesktopBackend(
      new CuaToolDesktopBackend(createCuaInvoker(ctx)),
      new CuaProgramDesktopBackend(createCuaProgramInvoker(ctx)),
    ),
    dataDir: dataDir(),
    ...(ctx.get?.('attachments') === undefined ? {} : { imageStore: ctx.get('attachments') }),
    confirmSensitive: (message, exec) => confirmSensitive(ctx, message, exec),
  })
  for (const definition of browserTools(service, rpaService, () => ctx.get('awbotdshMediaApi'))) ctx.effect(() => ctx.tools.register(definition))

  ctx.inject(['webServer'], (child: any) => {
    child.effect(() => child.webServer.register({
      kind: 'prefix',
      path: '/api/awbotdsh-browser',
      auth: 'required',
      handler: async (req: any, res: any, peer?: any) => {
        if (peer?.principal?.kind !== 'owner') return send(res, 403, { error: '仅宿主所有者可访问浏览器控制接口' })
        try {
          const url = new URL(req.url || '/', 'http://local')
          const action = url.pathname.slice('/api/awbotdsh-browser/'.length)
          if (action === 'state' && req.method === 'GET') {
            return send(res, 200, await browserSettingsState(await settings(), rpaRuntime, ctx))
          }
          if (req.method !== 'POST') return send(res, 405, { error: '请使用 POST 请求' })
          const data = await body(req)
          const current = await settings()
          if (action === 'profiles') return send(res, 200, projectProfile(profiles.create(profileInput(data))))
          const profileMatch = action.match(/^profiles\/([^/]+)$/)
          if (profileMatch) {
            const id = decodeURIComponent(profileMatch[1] || '')
            if (data.remove === true) return send(res, 200, profiles.remove(id))
            return send(res, 200, projectProfile(profiles.update(id, profileInput(data))))
          }
          if (action === 'open') {
            return send(res, 200, await service.manage({ action: 'open', profileId: data.profileId }, AbortSignal.timeout(120_000)))
          }
          if (action === 'default') {
            const id = String(data.profileId || '')
            if (!profiles.get(id)) throw new Error('窗口不存在')
            return send(res, 200, profiles.setAgentProfile(id))
          }
          if (action === 'navigate') {
            return send(res, 200, await service.manage({ action: 'navigate', profileId: data.profileId, url: data.url }, AbortSignal.timeout(120_000)))
          }
          const extensionMatch = action.match(/^extensions\/([^/]+)$/)
          if (extensionMatch) {
            extensions.setEnabled(decodeURIComponent(extensionMatch[1] || ''), data.enabled !== false)
            return send(res, 200, { ok: true })
          }
          if (action === 'kernels') {
            const target = String(data.path || '').trim()
            if (!target) throw new Error('请填写内核 ZIP 或内核目录的完整路径')
            const installed = /\.zip$/i.test(target)
              ? kernels.installFromZip(target, { version: data.version })
              : kernels.installFromDir(target, { version: data.version })
            return send(res, 200, installed)
          }
          const kernelMatch = action.match(/^kernels\/([^/]+)$/)
          if (kernelMatch) return send(res, 200, kernels.remove(decodeURIComponent(kernelMatch[1] || '')))
          if (action === 'kernel-root') {
            current.kernelDir = String(data.path || '').trim()
            await writeJson(settingsFile(), current)
            config.configure({ kernelDir: current.kernelDir || join(dataDir(), 'kernels') })
            return send(res, 200, { ok: true })
          }
          if (action === 'rpa') {
            if (data.auto !== undefined) {
              current.rpaAutoRun = !!data.auto
              await writeJson(settingsFile(), current)
            }
            if (data.taskId) {
              const claimed = await platformRpa('/rpa/claim', { method: 'POST', body: JSON.stringify({ taskId: data.taskId }) })
              const task = claimed.task || claimed
              if (!task?.taskId) throw new Error('没有领取到可执行的 RPA 任务')
              const outcome = await executeRpaClaim(task, rpaRuntime)
              await refreshRpa(rpaRuntime).catch(() => undefined)
              return send(res, 200, outcome)
            }
            await refreshRpa(rpaRuntime)
            return send(res, 200, { ok: true })
          }
          if (action === 'cua/enable') {
            const result = await enableCua(ctx)
            return send(res, 200, { ...result, cua: await cuaStatus(ctx) })
          }
          return send(res, 404, { error: '接口不存在' })
        } catch (error: any) {
          return send(res, 400, { error: error.message || '请求失败', ...(error.code ? { code: String(error.code) } : {}) })
        }
      },
    }))
    child.effect(() => child.webServer.register({
      kind: 'prefix',
      path: '/api/browser',
      auth: 'required',
      handler: async (req: any, res: any, peer?: any) => {
        if (peer?.principal?.kind !== 'owner') return send(res, 403, { error: '仅宿主所有者可访问浏览器控制接口' })
        try {
          const url = new URL(req.url || '/', 'http://local')
          const action = url.pathname.slice('/api/browser/'.length)
          const data = req.method === 'POST' ? await body(req) : {}
          const current = await settings()
          if (action === 'state') return send(res, 200, state(current, rpaRuntime))
          if (action === 'profile/create') return send(res, 200, profiles.create(data))
          if (action === 'profile/update') return send(res, 200, profiles.update(data.id, data))
          if (action === 'profile/remove') return send(res, 200, profiles.remove(data.id))
          if (action === 'profile/setAgent') return send(res, 200, profiles.setAgentProfile(data.id))
          if (action === 'open') return send(res, 200, await service.manage({ action: 'open', profileId: data.id }, AbortSignal.timeout(120_000)))
          if (action === 'close') return send(res, 200, await service.manage({ action: 'close', profileId: data.id }, AbortSignal.timeout(120_000)))
          if (action === 'closeAll') return send(res, 200, await service.manage({ action: 'close_all' }, AbortSignal.timeout(120_000)))
          if (action === 'navigate') return send(res, 200, await service.manage({ action: 'navigate', profileId: data.id, url: data.url }, AbortSignal.timeout(120_000)))
          if (action === 'pages') return send(res, 200, { items: await launch.pages() })
          if (action === 'settings/save') {
            current.kernelDir = String(data.kernelDir || current.kernelDir || '')
            current.rpaAutoRun = data.rpaAutoRun === undefined ? current.rpaAutoRun : !!data.rpaAutoRun
            await writeJson(settingsFile(), current)
            config.configure({ kernelDir: current.kernelDir || join(dataDir(), 'kernels') })
            return send(res, 200, state(current, rpaRuntime))
          }
          if (action === 'kernel/list') {
            return send(res, 200, { items: kernels.list(), located: kernels.locate(), root: kernels.kernelsRoot() })
          }
          if (action === 'kernel/import') {
            const target = String(data.path || '').trim()
            if (!target) return send(res, 400, { error: '请填写内核 ZIP 或内核目录的完整路径' })
            const installed = /\.zip$/i.test(target)
              ? kernels.installFromZip(target, { version: data.version })
              : kernels.installFromDir(target, { version: data.version })
            return send(res, 200, installed)
          }
          if (action === 'kernel/remove') {
            return send(res, 200, kernels.remove(String(data.version || '')))
          }
          if (action === 'ext/list') return send(res, 200, { items: extensions.list() })
          if (action === 'ext/setEnabled') {
            extensions.setEnabled(String(data.id || ''), !!data.enabled)
            return send(res, 200, { items: extensions.list() })
          }
          if (action === 'rpa/tasks') {
            const list = await platformRpa('/rpa/tasks')
            return send(res, 200, { items: Array.isArray(list.list) ? list.list : [], last: rpaRuntime.last })
          }
          if (action === 'rpa/runNow') {
            const claimed = await platformRpa('/rpa/claim', { method: 'POST', body: JSON.stringify({ taskId: data.taskId || undefined }) })
            const task = claimed.task || claimed
            const outcome = await runRpaTask(task, rpaRuntime, AbortSignal.timeout(3_700_000))
            await platformRpa('/rpa/finish', {
              method: 'POST',
              body: JSON.stringify({ executionId: task.executionId, status: outcome.status, errorMessage: outcome.message || '', output: outcome.output || {}, logText: outcome.logText || '' }),
            }).catch(() => undefined)
            return send(res, 200, outcome)
          }
          return send(res, 404, { error: '接口不存在' })
        } catch (error: any) {
          return send(res, 400, { error: error.message || '请求失败', ...(error.code ? { code: String(error.code) } : {}) })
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
