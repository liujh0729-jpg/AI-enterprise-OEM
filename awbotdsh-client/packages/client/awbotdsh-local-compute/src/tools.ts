/**
 * 本地算力工具：让 Agent 直接使用本机算力（状态查询、本地推理与诊断运维）。
 *
 * 工具结果只含产物与用量证据，不含任何积分、价格或余额。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { clearCaches, dataRoot, listWatchedPorts, storageUsage } from './runtime/diagnose.js'
import { controlContainer, dockerInfo, listContainers, listImages } from './runtime/docker.js'
import { readLogTail } from './runtime/logs.js'
import type { LocalComputeService } from './service.js'

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** 转义后截断：工具结果进入对话记录，必须是有界的纯文本。 */
function bounded(value: unknown, max = 24_000): string {
  return JSON.stringify(value)
    .replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
    .slice(0, max)
}

/** 本地推理超时：与执行器内部上限一致。 */
const RUN_TIMEOUT_MS = 10 * 60_000

/**
 * 生成本地算力工具集。
 * @param service - 本地算力服务。
 * @returns 工具定义列表。
 */
export function localComputeTools(service: LocalComputeService): ToolDefinition[] {
  return [
    defineTool({
      name: 'awbotdsh_local_compute_status',
      description: 'Report this machine\'s local compute: whether the AIPDD API key is configured (masked), Ollama and ComfyUI online state, the shared-compute acceptance state, and the available capabilities. Read-only; never returns secret values or points. 中文：查看本机算力状态：AIPDD API Key 是否已配置（掩码）、Ollama 与 ComfyUI 是否在线、共享算力接单状态与可用能力；只读，不返回密钥值或积分。',
      parameters: {
        refresh: { type: 'boolean' as const, description: 'Force a fresh probe instead of the 10-second cache.' },
      },
      output,
      timeoutMs: 30_000,
      execute: async (args: Record<string, unknown>) => bounded(await service.snapshot(args.refresh === true)),
    }),
    defineTool({
      name: 'awbotdsh_local_infer',
      description: 'Run one text inference on the local Ollama model and return the answer plus usage evidence (token counts, elapsed time). Use the status tool first to confirm Ollama is online. This tool never reports points or cost. 中文：用本机 Ollama 模型做一次文本推理，返回回答与用量证据（token 数、耗时）；先调用状态工具确认 Ollama 在线；本工具不返回积分或费用。',
      parameters: {
        prompt: { type: 'string' as const, required: true, description: 'User prompt. At most 32k characters.' },
        model: { type: 'string' as const, description: 'Model name; the plugin default when omitted.' },
        system: { type: 'string' as const, description: 'Optional system instruction.' },
      },
      output,
      timeoutMs: RUN_TIMEOUT_MS,
      execute: async (args: Record<string, unknown>, context?: { signal?: AbortSignal }) => {
        const prompt = typeof args.prompt === 'string' ? args.prompt : ''
        if (!prompt.trim()) throw new Error('请提供 prompt')
        // executorFor 从不返回 undefined：未知类别也给出说明原因的兜底执行器，失败经 result.error 呈现。
        const executor = service.executorFor('llm')
        const messages = [
          ...(typeof args.system === 'string' && args.system.trim() ? [{ role: 'system', content: args.system }] : []),
          { role: 'user', content: prompt },
        ]
        const result = await executor.run(
          { id: `tool-${Date.now()}`, kind: 'llm', payload: { messages, ...(typeof args.model === 'string' && args.model.trim() ? { model: args.model } : {}) } },
          context?.signal ?? AbortSignal.timeout(RUN_TIMEOUT_MS),
        )
        if (!result.ok) throw new Error(result.error || '本地推理失败')
        return bounded({ output: result.output, usage: result.usage })
      },
    }),
    defineTool({
      name: 'awbotdsh_local_compute_control',
      description: "Manage this machine's local compute through one action parameter; call awbotdsh_local_compute_status first to learn what is installed. Actions and their parameters: accepting{accepting}; runtime_start{runtime, executable}; runtime_stop{runtime}; models_list; model_pull{model, may take minutes}; model_remove{model}; download_progress; component_install{id}; node_install{repoUrl, name}; node_remove{name}; sidecar_status|sidecar_start|sidecar_stop; capability_check{capability}; model_download{modelId}; comfyui_update_check{force}; comfyui_install|comfyui_update|comfyui_start|comfyui_progress; comfyui_settings{dir?}; comfyui_settings_save{mode, url, dir}. Results are service output or progress, never points or secret values. 中文：用一个 action 参数管理本机算力，先调 awbotdsh_local_compute_status 看已安装内容；动作与参数：accepting{accepting}、runtime_start{runtime, executable}、runtime_stop{runtime}、models_list、model_pull{model}、model_remove{model}、download_progress、component_install{id}、node_install{repoUrl, name}、node_remove{name}、sidecar_status/start/stop、capability_check{capability}、model_download{modelId}、comfyui_update_check{force}、comfyui_install/update/start/progress、comfyui_settings{dir}、comfyui_settings_save{mode, url, dir}；只返回服务结果或进度，不含积分与密钥。",
      parameters: {
        action: {
          type: 'string' as const,
          required: true,
          enum: [
            'accepting', 'runtime_start', 'runtime_stop', 'models_list', 'model_pull', 'model_remove', 'download_progress',
            'component_install', 'node_install', 'node_remove', 'sidecar_status', 'sidecar_start', 'sidecar_stop',
            'capability_check', 'model_download', 'comfyui_update_check', 'comfyui_install', 'comfyui_update',
            'comfyui_start', 'comfyui_progress', 'comfyui_settings', 'comfyui_settings_save',
            'aipdd_cli_status', 'aipdd_cli_login', 'aipdd_cli_test', 'aipdd_cli_start', 'aipdd_cli_stop',
            'aipdd_cli_earnings', 'aipdd_cli_logs',
          ],
          description: '要执行的操作。',
        },
        accepting: { type: 'boolean' as const, description: 'accepting：是否接单。' },
        runtime: { type: 'string' as const, enum: ['ollama', 'comfyui'], description: 'runtime_start / runtime_stop 的运行时。' },
        executable: { type: 'string' as const, description: 'runtime_start 的可执行文件路径。' },
        model: { type: 'string' as const, description: 'model_pull / model_remove 的模型名。' },
        id: { type: 'string' as const, description: 'component_install 的组件 id。' },
        repoUrl: { type: 'string' as const, description: 'node_install 的仓库地址。' },
        name: { type: 'string' as const, description: 'node_install / node_remove 的节点名。' },
        capability: { type: 'string' as const, description: 'capability_check 的能力键；aipdd_cli_test / aipdd_cli_start 的能力代码。' },
        orderId: { type: 'string' as const, description: 'aipdd_cli_logs 的订单 id（可选）。' },
        apiKey: { type: 'string' as const, description: 'aipdd_cli_login 的 AIPDD API Key（可选；填写后会写入统一凭据）。' },
        modelId: { type: 'string' as const, description: 'model_download 的模型 id。' },
        force: { type: 'boolean' as const, description: 'comfyui_update_check：强制重新检查。' },
        mode: { type: 'string' as const, enum: ['bundled', 'external'], description: 'comfyui_settings_save 的来源模式。' },
        url: { type: 'string' as const, description: 'comfyui_settings_save 的服务地址。' },
        dir: { type: 'string' as const, description: 'comfyui_settings(_save) 的已有安装目录（预览检测可只传它）。' },
      },
      output,
      timeoutMs: RUN_TIMEOUT_MS,
      execute: async (args: Record<string, unknown>, context?: { signal?: AbortSignal }) => {
        const action = typeof args.action === 'string' ? args.action : ''
        const need = (key: string): string => {
          const value = typeof args[key] === 'string' ? (args[key]).trim() : ''
          if (!value) throw new Error(`${action} 需要 ${key}`)
          return value
        }
        switch (action) {
          case 'accepting':
            if (typeof args.accepting !== 'boolean') throw new Error('accepting 需要布尔值 accepting')
            return bounded(await service.setAccepting(args.accepting))
          case 'runtime_start': {
            const runtime = args.runtime === 'comfyui' ? 'comfyui' : args.runtime === 'ollama' ? 'ollama' : null
            if (runtime === null) throw new Error('runtime_start 需要 runtime=ollama|comfyui')
            return bounded(await service.startRuntime(runtime, { executable: need('executable') }))
          }
          case 'runtime_stop': {
            const runtime = args.runtime === 'comfyui' ? 'comfyui' : args.runtime === 'ollama' ? 'ollama' : null
            if (runtime === null) throw new Error('runtime_stop 需要 runtime=ollama|comfyui')
            return bounded(await service.stopRuntime(runtime))
          }
          case 'models_list': return bounded(await service.models())
          case 'model_pull': return bounded(await service.pullModel(need('model'), context?.signal))
          case 'model_remove': {
            const model = need('model')
            await service.removeModel(model)
            return bounded({ removed: model })
          }
          case 'download_progress': return bounded({ pull: service.pullProgress(), models: service.modelDownloadStatus() })
          case 'component_install': return bounded(await service.installComponent(need('id'), context?.signal))
          case 'node_install': return bounded(await service.installNode(need('repoUrl'), need('name')))
          case 'node_remove': {
            const name = need('name')
            await service.removeNode(name)
            return bounded({ removed: name })
          }
          case 'sidecar_status': return bounded(service.sidecarStatus())
          case 'sidecar_start': return bounded(await service.sidecarStart())
          case 'sidecar_stop': return bounded(await service.sidecarStop())
          case 'capability_check': return bounded(await service.checkCapability(need('capability')))
          case 'model_download': return bounded(service.startModelDownload(need('modelId')))
          case 'comfyui_update_check': return bounded(await service.comfyuiUpdateCheck(args.force === true))
          case 'comfyui_install': return bounded(await service.installComfyUI())
          case 'comfyui_update': return bounded(await service.updateComfyUI())
          case 'comfyui_start': return bounded(await service.startManagedComfyUI())
          case 'comfyui_progress': return bounded(service.comfyuiUpdateStatus())
          case 'comfyui_settings': return bounded(await service.comfyuiSettings(typeof args.dir === 'string' && args.dir ? args.dir : undefined))
          case 'comfyui_settings_save': return bounded(await service.saveComfyUISettings({
            mode: args.mode === 'external' ? 'external' : 'bundled',
            url: typeof args.url === 'string' ? args.url : '',
            dir: typeof args.dir === 'string' ? args.dir : '',
          }))
          case 'aipdd_cli_status': return bounded(await service.aipddCliStatus(args.force === true))
          case 'aipdd_cli_login': return bounded(await service.aipddCliLogin(typeof args.apiKey === 'string' && args.apiKey.trim() ? { key: args.apiKey.trim() } : undefined))
          case 'aipdd_cli_test': return bounded(await service.aipddCliTest(need('capability')))
          case 'aipdd_cli_start': return bounded(await service.aipddCliStart(need('capability')))
          case 'aipdd_cli_stop': return bounded(await service.aipddCliStop())
          case 'aipdd_cli_earnings': return bounded({ earnings: await service.aipddCliEarnings() })
          case 'aipdd_cli_logs': return bounded({ logs: await service.aipddCliLogs(typeof args.orderId === 'string' ? args.orderId : undefined) })
          default: throw new Error(`未知 action：${action}`)
        }
      },
    }),
    defineTool({
      name: 'awbotdsh_local_compute_diagnostics',
      description: "Diagnose this machine's local compute through one action parameter: read this plugin's log tail, list watched ports, measure data-directory storage, inspect or control Docker, clear the plugin cache, or report the data directory. Actions and their parameters: logs{lines, default 200, max 2000}; ports; storage; docker{dockerAction=info|containers|images|start|stop|restart, containerId required for start|stop|restart}; clear_cache (DESTRUCTIVE: requires confirm=true after the user explicitly authorizes it; without confirm the call is refused and nothing is deleted); data_dir (read-only). Results are bounded plain text. 中文：用一个 action 参数诊断本机算力：读取本插件日志尾部、列出被监视端口、统计数据目录占用、查看或控制 Docker、清理插件缓存、返回数据目录。动作与参数：logs{lines，默认 200，上限 2000}、ports、storage、docker{dockerAction=info|containers|images|start|stop|restart，start|stop|restart 需要 containerId}、clear_cache（破坏性：必须在用户明确授权后传 confirm=true，否则拒绝且不删除任何文件）、data_dir（只读）。结果是有界的纯文本。",
      parameters: {
        action: {
          type: 'string' as const,
          required: true,
          enum: ['logs', 'ports', 'storage', 'docker', 'clear_cache', 'data_dir'],
          description: '要执行的操作：logs / ports / storage / docker / clear_cache / data_dir。',
        },
        lines: { type: 'integer' as const, description: 'logs：返回的日志尾行数（默认 200，上限 2000）。' },
        dockerAction: { type: 'string' as const, enum: ['info', 'containers', 'images', 'start', 'stop', 'restart'], description: 'docker：要执行的 Docker 操作。' },
        containerId: { type: 'string' as const, description: 'docker：容器名或短 id（start / stop / restart 必填）。' },
        confirm: { type: 'boolean' as const, description: 'clear_cache：用户已明确授权的确认标记，必须为 true 才执行。' },
      },
      output,
      timeoutMs: 120_000,
      execute: async (args: Record<string, unknown>) => {
        const action = typeof args.action === 'string' ? args.action : ''
        switch (action) {
          case 'logs': {
            const requested = typeof args.lines === 'number' && Number.isFinite(args.lines) ? Math.floor(args.lines) : 200
            const lines = Math.max(1, Math.min(requested, 2_000))
            return bounded({ lines: await readLogTail(lines) })
          }
          case 'ports': return bounded({ watched: await listWatchedPorts() })
          case 'storage': return bounded(await storageUsage())
          case 'docker': {
            const dockerAction = typeof args.dockerAction === 'string' ? args.dockerAction : 'info'
            if (dockerAction === 'info') return bounded(await dockerInfo())
            if (dockerAction === 'containers') return bounded({ rows: await listContainers() })
            if (dockerAction === 'images') return bounded({ rows: await listImages() })
            const containerId = typeof args.containerId === 'string' ? args.containerId.trim() : ''
            if (dockerAction !== 'start' && dockerAction !== 'stop' && dockerAction !== 'restart') {
              throw new Error(`未知 dockerAction：${dockerAction}`)
            }
            if (!containerId) throw new Error(`docker ${dockerAction} 需要 containerId`)
            // docker.ts 只提供 start / stop：restart 先 stop 再 start，stop 失败则不再 start。
            if (dockerAction === 'restart') {
              await controlContainer(containerId, 'stop')
              return bounded({ output: await controlContainer(containerId, 'start') })
            }
            return bounded({ output: await controlContainer(containerId, dockerAction) })
          }
          case 'clear_cache':
            if (args.confirm !== true) {
              return bounded({ ok: false, requiresConfirm: true, error: 'clear_cache 会删除缓存目录，必须由用户在明确授权后确认（confirm=true）才执行' })
            }
            return bounded({ ok: true, ...(await clearCaches()) })
          case 'data_dir': return bounded({ path: dataRoot() })
          default: throw new Error(`未知 action：${action}`)
        }
      },
    }),
  ]
}
