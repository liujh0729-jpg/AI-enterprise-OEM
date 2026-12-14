/**
 * Environment actions: runtime probing, IPv6 gate, component install and the
 * local Ollama provider bridge.
 *
 * Installs run as host jobs so "My Tasks" shows progress and can cancel them;
 * connecting Ollama writes the `llm-pi-ai` provider profile, whose helpers are
 * pure functions of the models domain.
 */
import { strOf } from '../core/json.ts'
import { OLLAMA_PROVIDER_ID, normalizeOllamaModels, ollamaProviderProfile, writeOllamaManifest } from '../models/ollama.ts'
import type { RouteDeps, RouteTable } from './types.ts'

/** `/api/platform/link` env/* and env/ollama* actions. */
export function environmentRoutes(deps: RouteDeps): RouteTable {
  const { ctx, envMonitor, runAsJob, servicesCtx } = deps
  return {
    'env/state': () => envMonitor.scan(false),
    'env/scan': () => envMonitor.scan(true),
    'env/ports': () => envMonitor.ports(),
    'env/ipv6': ({ url }) => envMonitor.ipv6(url.searchParams.get('fresh') === '1'),
    'env/ipv6-gate': ({ url }) => envMonitor.ipv6Gate(url.searchParams.get('fresh') === '1'),
    'env/ipv6-enable': () => envMonitor.enableIpv6(),
    'env/install': async ({ body }) => {
      const id = strOf(body.id).trim()
      if (!id) throw new Error('缺少安装项 id')
      return {
        ok: true,
        ...(await runAsJob(ctx, {
          kind: 'env', label: `安装环境组件 ${id}`,
          run: async ({ signal }) => await envMonitor.install(id, AbortSignal.any([signal, AbortSignal.timeout(45 * 60_000)])),
        })),
      }
    },
    'env/ollama': () => envMonitor.ollama(),
    'env/ollama/start': () => envMonitor.startOllama(),
    'env/ollama/pull': ({ body }) => {
      const model = strOf(body.model).trim()
      if (!model) throw new Error('请填写要拉取的模型名，例如 qwen2.5:7b')
      return envMonitor.pullOllama(model)
    },
    'env/ollama/connect': async ({ body }) => {
      const opsCtx = servicesCtx()
      if (!opsCtx) throw new Error('本地模型配置服务未就绪')
      const models = normalizeOllamaModels(body.models ?? body.model)
      if (!models.length) throw new Error('至少选择一个已下载的本地模型')
      await opsCtx.settings.mutate('llm-pi-ai', [{
        op: 'set',
        path: ['providers', OLLAMA_PROVIDER_ID],
        value: ollamaProviderProfile(models),
      }])
      await writeOllamaManifest(models)
      return { ok: true, state: await envMonitor.ollama() }
    },
    'env/ollama/disconnect': async () => {
      const opsCtx = servicesCtx()
      if (opsCtx) {
        await opsCtx.settings.mutate('llm-pi-ai', [{
          op: 'unset',
          path: ['providers', OLLAMA_PROVIDER_ID],
        }]).catch(() => undefined)
      }
      await writeOllamaManifest([])
      return { ok: true, state: await envMonitor.ollama() }
    },
  }
}
