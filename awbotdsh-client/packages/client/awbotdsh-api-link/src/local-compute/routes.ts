/**
 * `/api/local-compute` 控制面：给「本地算力」设置卡读取快照、起停运行时，
 * 并转发 CLI 登录、环境准备、试单、接单、日志与收益动作。
 *
 * 只有同源的 POST 被接受；动作名是白名单，参数逐项校验，
 * 不接受调用方传入任意命令以外的 URL。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { clearCaches, dataRoot, listWatchedPorts, storageUsage } from './runtime/diagnose.js'
import { controlContainer, dockerInfo, listContainers, listImages } from './runtime/docker.js'
import { readLogTail } from './runtime/logs.js'
import { MODEL_P2P_PIECE_PREFIX } from './runtime/model-p2p.js'
import type { LocalComputeService } from './service.js'

/** 路由前缀。 */
export const LOCAL_COMPUTE_ROUTE = '/api/local-compute'

/** 请求体上限：只有动作名与短参数。 */
const MAX_BODY_BYTES = 64 * 1024

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    const bytes = chunk as Buffer
    size += bytes.length
    if (size > MAX_BODY_BYTES) throw new Error('请求体过大')
    chunks.push(bytes)
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString() || '{}')
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

/** 同源检查：浏览器带 Origin 时必须与 Host 一致。 */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

/**
 * 注册控制面路由。
 * @param ctx - 带 webServer 服务的宿主上下文。
 * @param service - 本地算力服务。
 */
export function registerLocalComputeRoutes(ctx: Context, service: LocalComputeService): void {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: LOCAL_COMPUTE_ROUTE,
    handler: async (req, res) => {
      try {
        if (!sameOrigin(req)) {
          send(res, 403, { error: '来源不匹配' })
          return
        }
        if (req.method === 'GET') {
          send(res, 200, await service.snapshot())
          return
        }
        if (req.method !== 'POST') {
          send(res, 405, { error: '只支持 GET / POST' })
          return
        }
        const body = await readJson(req)
        const action = typeof body.action === 'string' ? body.action : ''
        if (action === 'refresh') {
          send(res, 200, await service.snapshot(true))
          return
        }
        if (action === 'downloadModel') {
          const modelId = typeof body.modelId === 'string' ? body.modelId.trim() : ''
          if (!modelId) {
            send(res, 400, { error: '模型 id 必填' })
            return
          }
          send(res, 202, { started: true, progress: service.startModelDownload(modelId) })
          return
        }
        if (action === 'modelDownloadStatus') {
          send(res, 200, { downloads: service.modelDownloadStatus() })
          return
        }
        if (action === 'comfyuiUpdateCheck') {
          send(res, 200, await service.comfyuiUpdateCheck(body.force === true))
          return
        }
        if (action === 'comfyuiInstall') {
          send(res, 202, await service.installComfyUI())
          return
        }
        if (action === 'comfyuiUpdate') {
          send(res, 202, await service.updateComfyUI())
          return
        }
        if (action === 'comfyuiUpdateStatus') {
          send(res, 200, service.comfyuiUpdateStatus())
          return
        }
        if (action === 'startComfyUI') {
          send(res, 200, await service.startManagedComfyUI())
          return
        }
        if (action === 'comfyuiSettings') {
          send(res, 200, await service.comfyuiSettings())
          return
        }
        if (action === 'comfyuiDetect') {
          const dir = typeof body.dir === 'string' ? body.dir.trim() : undefined
          send(res, 200, await service.comfyuiSettings(dir))
          return
        }
        if (action === 'comfyuiAutoDetect') {
          send(res, 200, await service.autoDetectComfyUI())
          return
        }
        if (action === 'saveComfyuiSettings') {
          const mode = body.mode === 'bundled' || body.mode === 'external' ? body.mode : null
          const url = typeof body.url === 'string' ? body.url.trim() : ''
          const dir = typeof body.dir === 'string' ? body.dir.trim() : ''
          if (!mode) {
            send(res, 400, { error: 'ComfyUI 来源只能是内置（bundled）或已有（external）' })
            return
          }
          if (!url) {
            send(res, 400, { error: '请填写 ComfyUI 服务地址' })
            return
          }
          send(res, 200, await service.saveComfyUISettings({ mode, url, dir }))
          return
        }
        if (action === 'startRuntime' || action === 'stopRuntime') {
          const runtime = body.runtime === 'ollama' || body.runtime === 'comfyui' ? body.runtime : null
          if (!runtime) {
            send(res, 400, { error: 'runtime 只能是 ollama 或 comfyui' })
            return
          }
          if (action === 'stopRuntime') {
            send(res, 200, await service.stopRuntime(runtime))
            return
          }
          const executable = typeof body.executable === 'string' ? body.executable.trim() : ''
          if (!executable) {
            send(res, 400, { error: '请填写可执行文件路径' })
            return
          }
          const args = Array.isArray(body.args) ? body.args.filter((item): item is string => typeof item === 'string') : undefined
          send(res, 200, await service.startRuntime(runtime, { executable, ...(args ? { args } : {}) }))
          return
        }
        if (action === 'listModels') {
          send(res, 200, { models: await service.models() })
          return
        }
        if (action === 'pullModel') {
          const model = typeof body.model === 'string' ? body.model : ''
          if (!model.trim()) {
            send(res, 400, { error: '请填写模型名' })
            return
          }
          // 长任务：立即返回，进度由 pullProgress 轮询；失败写进进度状态。
          void service.pullModel(model).catch((error: unknown) => {
            ctx.logger.warn(`本地算力：模型下载失败（${error instanceof Error ? error.message : String(error)}）`)
          })
          send(res, 202, { started: true })
          return
        }
        if (action === 'pullProgress') {
          send(res, 200, { progress: service.pullProgress() })
          return
        }
        if (action === 'removeModel') {
          const model = typeof body.model === 'string' ? body.model : ''
          if (!model.trim()) {
            send(res, 400, { error: '请填写模型名' })
            return
          }
          await service.removeModel(model)
          send(res, 200, { removed: true })
          return
        }
        if (action === 'ports') {
          send(res, 200, { ports: await listWatchedPorts() })
          return
        }
        if (action === 'storage') {
          send(res, 200, await storageUsage())
          return
        }
        if (action === 'clearCache') {
          send(res, 200, await clearCaches())
          return
        }
        if (action === 'logs') {
          const maxLines = typeof body.maxLines === 'number' ? body.maxLines : 200
          send(res, 200, { lines: await readLogTail(maxLines) })
          return
        }
        if (action === 'dockerInfo') {
          send(res, 200, await dockerInfo())
          return
        }
        if (action === 'dockerContainers') {
          send(res, 200, { rows: await listContainers() })
          return
        }
        if (action === 'dockerImages') {
          send(res, 200, { rows: await listImages() })
          return
        }
        if (action === 'dockerControl') {
          const id = typeof body.id === 'string' ? body.id : ''
          const op = body.op === 'start' || body.op === 'stop' ? body.op : null
          if (!id || !op) {
            send(res, 400, { error: 'id 与 op（start/stop）必填' })
            return
          }
          send(res, 200, { output: await controlContainer(id, op) })
          return
        }
        if (action === 'comfyuiDir') {
          send(res, 200, { dir: service.comfyuiDir() })
          return
        }
        if (action === 'aipddCliStatus') {
          send(res, 200, await service.aipddCliStatus(body.force === true))
          return
        }
        if (action === 'aipddCliLogin') {
          send(res, 200, await service.aipddCliLogin(typeof body.key === 'string' && body.key.trim() ? { key: body.key.trim() } : undefined))
          return
        }
        if (action === 'aipddCliTest') {
          const capability = typeof body.capability === 'string' ? body.capability.trim() : ''
          if (!capability) { send(res, 400, { error: '能力代码必填' }); return }
          send(res, 200, await service.aipddCliTest(capability))
          return
        }
        if (action === 'aipddCliSetup') {
          const capability = typeof body.capability === 'string' ? body.capability.trim() : ''
          if (!capability) { send(res, 400, { error: '能力代码必填' }); return }
          send(res, 200, await service.aipddCliSetup(capability))
          return
        }
        if (action === 'aipddCliStart') {
          const capability = typeof body.capability === 'string' ? body.capability.trim() : ''
          if (!capability) { send(res, 400, { error: '能力代码必填' }); return }
          send(res, 200, await service.aipddCliStart(capability))
          return
        }
        if (action === 'aipddCliStop') {
          send(res, 200, await service.aipddCliStop())
          return
        }
        if (action === 'aipddCliEarnings') {
          send(res, 200, { earnings: await service.aipddCliEarnings() })
          return
        }
        if (action === 'aipddCliLogs') {
          const orderId = typeof body.orderId === 'string' && body.orderId.trim() ? body.orderId.trim() : undefined
          send(res, 200, { logs: await service.aipddCliLogs(orderId) })
          return
        }
        if (action === 'installNode') {
          const repoUrl = typeof body.repoUrl === 'string' ? body.repoUrl : ''
          const nodeName = typeof body.name === 'string' ? body.name : ''
          if (!repoUrl.trim() || !nodeName.trim()) {
            send(res, 400, { error: '仓库地址与节点名必填' })
            return
          }
          send(res, 200, await service.installNode(repoUrl, nodeName))
          return
        }
        if (action === 'removeNode') {
          const nodeName = typeof body.name === 'string' ? body.name : ''
          if (!nodeName.trim()) {
            send(res, 400, { error: '节点名必填' })
            return
          }
          await service.removeNode(nodeName)
          send(res, 200, { removed: true })
          return
        }
        if (action === 'installComponent') {
          const id = typeof body.id === 'string' ? body.id.trim() : ''
          if (!/^[a-z][a-z0-9-]{1,40}$/.test(id)) {
            send(res, 400, { error: '组件 id 不合法' })
            return
          }
          send(res, 200, await service.installComponent(id))
          return
        }
        if (action === 'openDataDir') {
          const desktopFiles = ctx.get('desktopFiles') as { canOpen?: () => boolean; open?: (request: { path: string; action: 'open' | 'reveal' }, signal: AbortSignal) => Promise<unknown> } | undefined
          if (!desktopFiles?.canOpen?.() || !desktopFiles.open) {
            send(res, 503, { error: '当前宿主无法打开本机目录' })
            return
          }
          await desktopFiles.open({ path: dataRoot(), action: 'open' }, AbortSignal.timeout(10_000))
          send(res, 200, { opened: true })
          return
        }
        send(res, 400, { error: '未知动作' })
        return
      } catch (error) {
        send(res, 500, { error: error instanceof Error ? error.message : String(error) })
      }
    },
  }))
  // 模型 P2P 分片做种：匿名只读，只服务当前接单模型的文件，不暴露目录列表。
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: MODEL_P2P_PIECE_PREFIX,
    auth: 'anonymous',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        await service.serveModelPiece(req, res)
      } catch (error) {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
        } else {
          res.destroy()
        }
      }
    },
  }))
}
