import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  Config as jobsConfig,
  apply as jobsApply,
  inject as jobsInject,
  name as jobsName,
} from '@deepseek-ai/dsh-tool-jobs'

/** The plugin module a controller fiber installs; `default` is unwrapped when present. */
type JobPlugin = Parameters<Context['plugin']>[0]

/** One agent's in-flight controller installation, shared by every concurrent caller. */
type ControllerWork = Promise<unknown>

/**
 * The official background-job controller, reassembled from its named exports so this
 * package imports it statically. Importing only evaluates the module; the controller
 * attaches when its fiber installs it under an agent's context, below.
 */
const jobController = {
  name: jobsName,
  inject: jobsInject,
  Config: jobsConfig,
  apply: jobsApply,
} satisfies JobPlugin

/**
 * Build the per-agent installer of the official background-job controller.
 *
 * It installs only after admission confirms the controller is absent, and loading it
 * below `agent.ctx` keeps its tools and notifications in that session.
 * @param ctx - the Host context whose disposal unloads every installed controller.
 * @param loadPlugin - resolves the controller plugin to install; defaults to the statically imported one.
 * @returns the loader, which installs the controller once per agent and shares that work.
 */
export function createJobControllerLoader(ctx: Context, loadPlugin: () => unknown = () => jobController) {
  const loading = new WeakMap<Agent, ControllerWork>(), fibers = new Set<ReturnType<Context['plugin']>>()
  let stopped = false
  ctx.effect(() => async () => {
    stopped = true
    await Promise.allSettled([...fibers].map(fiber => fiber.dispose()))
    fibers.clear()
  })
  return (agent: Agent): ControllerWork => {
    const cached = loading.get(agent)
    if (cached) return cached
    const work = (async () => {
      if (stopped || typeof agent.ctx?.plugin !== 'function') throw new Error('当前 dsh 未提供会话内插件加载能力')
      const loaded = await loadPlugin()
      if (stopped) throw new Error('ComfyUI 插件已关闭')
      const plugin = (loaded as { default?: unknown }).default ?? loaded
      const fiber = agent.ctx.plugin(plugin as JobPlugin, { completionDelivery: 'wakeup' })
      fibers.add(fiber)
      try {
        await fiber.await()
        const missing = Object.keys(fiber.inject || {}).filter(name => fiber.ctx.get(name) === undefined)
        if (missing.length) throw new Error('后台任务控制器缺少服务：' + missing.join(', '))
        fiber.ctx.effect(() => () => { fibers.delete(fiber); loading.delete(agent) })
      } catch (error) {
        fibers.delete(fiber)
        await fiber.dispose()
        throw error
      }
    })()
    loading.set(agent, work)
    work.catch(() => { if (loading.get(agent) === work) loading.delete(agent) })
    return work
  }
}
