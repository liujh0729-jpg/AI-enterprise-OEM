/**
 * Platform assembly: account, phone channel, environments, assets, tasks and
 * the unified host routes. Product implementations live in their capability
 * domains; this module only wires them into one Cordis fiber and hands the
 * route tables their dependencies.
 */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-credentials'
import { loadP2PEnvSettings } from '@deepseek-ai/dsh-p2p-core'
import { acceptHostClaim } from './account/claim.ts'
import { PlatformCommands } from './account/commands.ts'
import { LinkStore } from './account/facade.ts'
import { createLinkService } from './account/link-service.ts'
import { createP2PAssetOps } from './assets/p2p.ts'
import type { PlatformAssetService } from './assets/platform.ts'
import { AssetsService, type DigitalAssetsConfig } from './assets/service.ts'
import { runAsJob } from './core/jobs.ts'
import { recordOf, strOf } from './core/json.ts'
import { EnvironmentMonitor } from './environment/monitor.ts'
import { prependInstalledTools } from './environment/probe.ts'
import { envCheckTools } from './environment/tools.ts'
import type { AWBotDSHEnvironmentService } from './environment/types.ts'
import { pairingTextOf, remoteControlOf } from './integrations/remote-control.ts'
import { readAipddKeyRaw } from './keys/aipdd-key.ts'
import { PhoneMessageBridge } from './mobile/bridge.ts'
import { repairDefaultModel } from './models/channels.ts'
import { registerMediaKitProvider } from './models/mediakit.ts'
import { CommandRunner, boardStatusOf, type PhoneTaskReport } from './mobile/command-runner.ts'
import { DirectLink, iceServersFromEnv } from './mobile/direct-link.ts'
import { DirectTunnel } from './mobile/direct-tunnel.ts'
import { loadWeriftFactory } from './mobile/webrtc.ts'
import { WorkspaceBrowser } from './mobile/workspace-browser.ts'
import type { ModelDefaultRef, ModelDefaultsService, PlatformModelService } from './models/types.ts'
import { MODEL_DEFAULT_KINDS } from './models/types.ts'
import { createPluginPackageService } from './network/plugin-packages.ts'
import { P2PEnvService } from './network/p2p.ts'
import { registerLinkRoutes } from './routes/index.ts'
import type { RouteDeps } from './routes/types.ts'
import { TaskBoard } from './tasks/board.ts'
import { PlatformTaskSync, PLATFORM_TASK_PREFIX } from './tasks/platform-sync.ts'
import { bridgeSystemExecutions } from './tasks/system-executions.ts'
import { taskBoardTools } from './tasks/tools.ts'
import { platformActionTools } from './tools/platform-actions.ts'

/** Internal sub-module identity kept for existing tests and imports. */
export const name = 'awbotdsh-link'
export const inject = ['webServer', 'settings', 'credentials']

/** 手机命令用的默认模型：读 `agentDefaultModel`，服务不在场或未选模型时当作未选择。 */
function defaultModelOptions(ctx: Context): { provider: string; model: string } | undefined {
  try {
    const defaults: unknown = ctx.get('agentDefaultModel')
    const current = typeof defaults === 'object' && defaults !== null
      ? (defaults as { currentSelection?: () => unknown }).currentSelection?.()
      : undefined
    const row = typeof current === 'object' && current !== null ? current as Record<string, unknown> : {}
    const provider = strOf(row.provider)
    const model = strOf(row.model)
    if (provider && model) return { provider, model }
  } catch {
    /* Default model service unavailable: treat as unselected. */
  }
  return undefined
}

/** Build the platform fiber and the unified `/api/platform/link` routes. */
export async function apply(ctx: Context, digitalAssets?: Volatile<DigitalAssetsConfig>): Promise<void> {
  let pluginCtx: Context | null = null
  const servicesCtx = (): Context | null => {
    if (pluginCtx) return pluginCtx
    return ctx.get('settings') !== undefined && ctx.get('credentials') !== undefined ? ctx : null
  }
  const remote = () => remoteControlOf(ctx)

  const board = new TaskBoard()
  await board.load()
  ctx.effect(() => ctx.provide('taskBoard', board))
  // 系统任务页签：把 Agent 运行、后台作业、子代理、工作流与目标的执行面镜像进同一张表。
  ctx.effect(() => bridgeSystemExecutions(ctx, board), 'awbotdsh-api-link: system executions')

  const store = new LinkStore(board, { remote, services: servicesCtx, logger: ctx.logger })
  await store.init()
  ctx.effect(() => ctx.provide('awbotdshLink', createLinkService(store)))
  // 平台任务同步：绑定平台后把流转给我的任务拉到「个人任务」，本地办结回写平台。
  const platformTasks = new PlatformTaskSync({
    call: (pathname, init) => store.account.call(pathname, init),
    board,
    paired: () => store.paired,
    logger: { info: (message: string) => { ctx.logger.info(message) }, warn: (message: string) => { ctx.logger.warn(message) } },
  })
  ctx.effect(() => {
    platformTasks.start()
    return () => { platformTasks.stop() }
  }, 'awbotdsh-api-link: platform task sync')

  prependInstalledTools()
  const envMonitor = new EnvironmentMonitor(ctx)

  const readHostSettings = async (): Promise<{ aipddApiKey?: string }> => {
    const aipddApiKey = await readAipddKeyRaw(ctx)
    return { ...(aipddApiKey ? { aipddApiKey } : {}) }
  }

  const phoneTaskTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const settlePhoneTask = (messageId: string): void => {
    const timer = phoneTaskTimers.get(messageId)
    if (timer) clearTimeout(timer)
    phoneTaskTimers.delete(messageId)
  }
  const watchPhoneTask = (messageId: string, taskId: string): void => {
    settlePhoneTask(messageId)
    phoneTaskTimers.set(messageId, setTimeout(() => {
      phoneTaskTimers.delete(messageId)
      const task = board.get(taskId)
      if (!task || ['done', 'failed', 'canceled'].includes(task.status)) return
      board.update(taskId, { status: 'failed', detail: '手机长时间未回报，任务已收口' })
      ctx.logger.warn(`手机任务 ${messageId.slice(0, 40)} 超时未回报，已按失败收口`)
    }, 20 * 60_000))
  }
  ctx.effect(() => () => {
    for (const timer of phoneTaskTimers.values()) clearTimeout(timer)
    phoneTaskTimers.clear()
  }, 'awbotdsh-api-link: phone task timers')

  const reportPhoneTask = (report: PhoneTaskReport): void => {
    if (['done', 'failed', 'canceled'].includes(report.status)) settlePhoneTask(report.taskId)
    const task = board.list().find(row => row.commandCode !== '' && row.commandCode === report.taskId)
    if (!task) {
      ctx.logger.warn(`手机回报找不到对应任务：${report.taskId.slice(0, 40)}（${report.status}）`)
      return
    }
    const detail = report.status === 'blocked'
      ? '等待手机确认'
      : [strOf(report.text).trim(), strOf(report.progress).trim()].filter(Boolean).join('\n').slice(0, 500)
    board.update(task.id, { status: boardStatusOf(report.status), ...(detail ? { detail } : {}) })
  }

  const workspaceBrowser = new WorkspaceBrowser({ ctx })
  let directTunnel: DirectTunnel | undefined

  const directLink = new DirectLink({
    publicEndpoint: () => ctx.get('p2pEnv')?.get().advertiseEndpoint ?? '',
    rtc: () => loadWeriftFactory(),
    iceServers: iceServersFromEnv(),
    platformOffer: peer => store.proxyPhoneClaim(peer.peerId, peer.name, peer.platform),
    relayPairing: {
      available: () => typeof remote()?.hostPairing === 'function' && store.paired,
      start: async () => {
        const pairingText = pairingTextOf(await remote()?.hostPairing?.('start', {}))
        return pairingText ? { pairingText } : null
      },
      confirm: async ({ sessionId, verificationCode }) => {
        const control = remote()
        if (typeof control?.hostPairing !== 'function') throw new Error('Remote 插件未就绪，请重启客户端后重试')
        await control.hostPairing('confirm', { ...(sessionId ? { sessionId } : {}), verificationCode })
      },
    },
    relayPairingText: async () => {
      if (typeof remote()?.hostPairing !== 'function' || !store.paired) return null
      const view = await remote()?.hostPairing?.('start', {})
      const text = pairingTextOf(view)
      if (!text) return null
      const expiresAt = strOf(view?.expiresAt)
      return { text, ...(expiresAt ? { expiresAt } : {}) }
    },
    readSettings: readHostSettings,
    runCommand: request => commandRunner.submit(request),
    commandStatus: request => commandRunner.status(request.peerId, request.commandId),
    reportTask: reportPhoneTask,
    readWorkspaces: () => workspaceBrowser.listWorkspaces(),
    tunnel: () => directTunnel,
    logger: { info: (message: string) => { ctx.logger.info(message) }, warn: (message: string) => { ctx.logger.warn(message) } },
  })
  ctx.effect(() => {
    void directLink.start().catch((error: unknown) => { ctx.logger.warn(`手机直连未启动：${error instanceof Error ? error.message : String(error)}`) })
    return () => { void directLink.stop() }
  })

  ctx.inject(['connection'], (child: Context) => {
    const connection = child.connection
    const handler = connection.createSharedFetchHandler('/api')
    const tunnel = new DirectTunnel({
      fetch: (request, peer) => handler.fetch(request, peer),
      createPeer: () => connection.createPeer({ principal: { kind: 'owner' }, interactions: 'answer' }),
      authentication: connection.authentication,
      origin: () => ctx.webServer.getOrigin(),
      send: (peerId, text) => directLink.rtcSend(peerId, text),
      logger: { info: (message: string) => { ctx.logger.info(message) }, warn: (message: string) => { ctx.logger.warn(message) } },
    })
    directTunnel = tunnel
    child.effect(() => () => {
      tunnel.dispose()
      directTunnel = undefined
    }, 'awbotdsh-api-link: direct tunnel')
  })

  const phoneBridge = new PhoneMessageBridge({
    link: directLink,
    control: remote,
    warn: (message) => { ctx.logger.warn(message) },
    info: (message) => { ctx.logger.info(message) },
    readSettings: readHostSettings,
    command: {
      submit: request => commandRunner.submit(request),
      cancel: (peerId, commandId) => commandRunner.cancel(peerId, commandId),
      status: (peerId, commandId) => commandRunner.status(peerId, commandId),
    },
    outbox: {
      pull: (peerId, limit) => directLink.pullOutbox(peerId, limit),
      ack: (peerId, ids) => directLink.ackOutbox(peerId, ids),
    },
    reportTask: reportPhoneTask,
    browse: {
      workspaces: () => workspaceBrowser.listWorkspaces(),
    },
  })

  const commandRunner: CommandRunner = new CommandRunner({
    ctx,
    board,
    agentOptions: () => Promise.resolve(defaultModelOptions(ctx)),
    peerName: (peerId: string) => directLink.list().find(peer => peer.id === peerId)?.name ?? '',
    logger: { info: (message) => { ctx.logger.info(message) }, warn: (message) => { ctx.logger.warn(message) } },
    onProgress: (commandId, text) => { phoneBridge.publishCommandProgress(commandId, text) },
    onResult: (commandId, status, text, sessionId) => { phoneBridge.publishCommandResult(commandId, status, text, sessionId) },
  })
  ctx.effect(() => () => { commandRunner.dispose() }, 'awbotdsh-api-link: phone command lifecycle')

  const commands = new PlatformCommands({
    account: store.account,
    models: store.models,
    board,
    ctx: () => pluginCtx,
    logger: { info: (message) => { ctx.logger.info(message) }, warn: (message) => { ctx.logger.warn(message) } },
  })
  store.attachCommands(commands)

  ctx.inject(['dshRemoteControl'], (child: Context) => {
    child.effect(() => {
      phoneBridge.start()
      return () => { phoneBridge.stop() }
    }, 'awbotdsh-api-link: phone message bridge')
  })

  ctx.effect(() => ctx.provide('awbotdshEnv', {
    scan: (force = false) => envMonitor.scan(force),
    ipv6: (force = false) => envMonitor.ipv6(force),
    ipv6Gate: (force = false) => envMonitor.ipv6Gate(force),
    ports: () => envMonitor.ports(),
    install: (id: string, signal?: AbortSignal) => envMonitor.install(id, signal ?? new AbortController().signal),
  } satisfies AWBotDSHEnvironmentService))

  ctx.effect(() => ctx.provide('awbotdshPlatformModel', {
    sync: (force = true) => store.syncModelChannels(force),
    status: () => store.modelSyncStatus(),
    defaults: () => store.modelSyncStatus().defaults,
    platformComputeOnly: () => store.modelSyncStatus().platformComputeOnly,
  } satisfies PlatformModelService))

  // 分类默认：设置 → 模型写入本插件命名空间的 `modelDefaults`，awbotdsh-media 按此预选。
  // 命名空间是入口 id（`awbotdsh-api-link`），不是 compose 的内部模块名。
  const readModelDefaults = (): Record<string, ModelDefaultRef> => {
    const descriptor = ctx.get('settings')?.describe().find(row => row.ns === 'awbotdsh-api-link')
    const raw = recordOf(recordOf(descriptor?.value).modelDefaults)
    const out: Record<string, ModelDefaultRef> = {}
    for (const kind of MODEL_DEFAULT_KINDS) {
      const row = recordOf(raw[kind])
      const provider = strOf(row.provider)
      const model = strOf(row.model)
      if (provider && model) out[kind] = { provider, model }
    }
    return out
  }
  ctx.effect(() => ctx.provide('awbotdshModelDefaults', {
    get: (kind: string) => {
      if (!(MODEL_DEFAULT_KINDS as readonly string[]).includes(kind)) return null
      return readModelDefaults()[kind] ?? null
    },
    describe: () => readModelDefaults(),
  } satisfies ModelDefaultsService))

  ctx.inject(['settings', 'credentials'], (child: Context) => {
    pluginCtx = child
    void store.syncModelChannels(true)
  })

  // 启动时把停在 DeepSeek 账号或无效凭据路由上的默认模型迁到已绑定的渠道。
  ctx.inject(['agentDefaultModel', 'settings', 'credentials'], (child: Context) => {
    void repairDefaultModel(child).catch((error: unknown) => {
      ctx.logger.warn(`默认模型迁移失败：${error instanceof Error ? error.message : String(error)}`)
    })
  })

  // 火山引擎 AI MediaKit 是媒体处理提供商：在模型页作为可添加的第三方提供商出现，
  // 只持有凭据。注册可选（llm 不在拓扑里时模型页本身也不存在）。
  ctx.inject(['llm'], (child: Context) => {
    registerMediaKitProvider(child)
  })

  const assetsSource = digitalAssets
  const assetsService = assetsSource === undefined
    ? undefined
    : new AssetsService(ctx, {
      read: () => {
        const raw = assetsSource.get()
        return { ...raw, localRoot: raw.localRoot, p2pEnabled: raw.p2pEnabled }
      },
      write: async (path, value) => {
        const settings = ctx.get('settings')
        if (settings === undefined) throw new Error('设置服务不可用，无法保存数字资产配置')
        await settings.mutate('awbotdsh-api-link', [{ op: 'set', path: ['digitalAssets', ...path], value }])
      },
    }, {
      ready: () => store.paired,
      upload: input => store.uploadAsset(input),
      list: query => store.listAssets(query),
      remove: id => store.removeAsset(id),
    }, createP2PAssetOps(ctx), () => {
      const server = ctx.get('webServer')
      const port = server?.port
      return port ? `${server.protocol}//${server.host}:${String(port)}` : ''
    }, () => ctx.get('p2pEnv')?.get())
  if (assetsService) {
    assetsService.init()
    ctx.effect(() => () => { assetsService.dispose() })
  }

  ctx.effect(() => ctx.provide('awbotdshPlatformAssets', {
    upload: (input: { path: string; filename?: string; name?: string; type?: string }) => store.uploadAsset(input),
    status: () => store.assetStatus(),
    // 当前生效的云端资产来源（平台云资产或用户绑定的 OSS）：官方接口需要公网 URL 时统一从这里上传。
    uploadCloud: async (input: { path: string; filename?: string; name?: string; type?: string }) => {
      if (assetsService !== undefined) return await assetsService.uploadFile(input.path)
      const uploaded = await store.uploadAsset(input)
      return { source: 'platform', id: uploaded.id, url: uploaded.url }
    },
    cloudStatus: async () => {
      if (assetsService !== undefined) return await assetsService.cloudStatus()
      const status = await store.assetStatus()
      return { ready: status.storageReady, detail: status.detail, source: 'platform' }
    },
  } satisfies PlatformAssetService))

  const pluginPackages = createPluginPackageService(ctx, {
    p2pEnabled: () => assetsSource?.get().p2pEnabled === true,
    seedEndpoint: () => assetsService?.seedEndpoint() ?? '',
  })
  void pluginPackages.start().catch((error: unknown) => {
    ctx.logger.warn(`插件包 P2P 缓存目录不可用：${error instanceof Error ? error.message : String(error)}`)
  })
  ctx.effect(() => () => { pluginPackages.dispose() })
  ctx.effect(() => ctx.provide('awbotdshPluginPackages', {
    fetch: (input: { sha256: string; name: string; version: string }) => pluginPackages.fetch(input),
    seed: (input: { url: string; sha256?: string; name: string; version: string }) => pluginPackages.seed(input),
  }))

  void loadP2PEnvSettings().then((initial) => {
    ctx.plugin(P2PEnvService, initial)
  }).catch(() => undefined)

  const closeUserTask = (id: string): void => {
    const task = board.get(id)
    if (!task) throw new Error('任务不存在或已被删除')
    if (task.source === 'platform' && task.commandCode.includes(PLATFORM_TASK_PREFIX)) {
      // 平台流转给我的任务：关闭即回写平台。
      const platformId = task.commandCode.slice(task.commandCode.indexOf(PLATFORM_TASK_PREFIX) + PLATFORM_TASK_PREFIX.length)
      void platformTasks.report(platformId, 'done')
    } else if (task.source === 'platform' && task.commandCode && !['done', 'failed', 'canceled'].includes(task.status)) {
      store.cancelPlatform(task.commandCode)
    }
    board.close(task.id)
  }

  /** 本地面板把云端任务标记完成/失败：先回写平台结论，再更新本地镜像。 */
  const settleUserTask = (id: string, status: 'done' | 'failed', text = ''): void => {
    const task = board.get(id)
    if (!task) throw new Error('任务不存在或已被删除')
    if (task.source === 'platform' && task.commandCode.includes(PLATFORM_TASK_PREFIX)) {
      const platformId = task.commandCode.slice(task.commandCode.indexOf(PLATFORM_TASK_PREFIX) + PLATFORM_TASK_PREFIX.length)
      void platformTasks.report(platformId, status)
    } else if (task.source === 'platform' && task.commandCode) {
      void store.reportPlatformOutcome(task.commandCode, status, text)
    }
    board.update(task.id, { status, ...(text ? { detail: text } : {}) })
  }

  ctx.inject(['tools'], (child: Context) => {
    for (const definition of envCheckTools(envMonitor)) {
      child.effect(() => child.tools.register(definition))
    }
    for (const definition of taskBoardTools(board, closeUserTask)) {
      child.effect(() => child.tools.register(definition))
    }
    // 平台接入工具：账号/手机、消息中心、建议反馈、AIPDD Key、数字资产、手机直连与模型渠道（与平台路由同一 LinkStore）。
    for (const definition of platformActionTools(child, store, { assets: assetsService, directLink })) {
      child.effect(() => child.tools.register(definition))
    }
  })

  if (store.paired) commands.start()
  ctx.effect(() => () => { commands.stopHeartbeat() }, 'awbotdsh-api-link: heartbeat lifecycle')

  const routes: RouteDeps = {
    ctx,
    store,
    board,
    directLink,
    phoneBridge,
    envMonitor,
    assetsService,
    pluginPackages,
    commands,
    servicesCtx,
    closeUserTask,
    settleUserTask,
    watchPhoneTask,
    acceptHostClaim,
    runAsJob,
  }
  registerLinkRoutes(ctx, routes)

  ctx.effect(() => () => { commands.stopAll() }, 'awbotdsh-api-link: platform command lifecycle')
}
