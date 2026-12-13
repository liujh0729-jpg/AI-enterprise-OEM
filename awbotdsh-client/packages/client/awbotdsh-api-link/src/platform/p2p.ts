import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import {
  loadP2PEnvSettings,
  saveP2PEnvSettings,
  type P2PEnvSettings,
} from '@deepseek-ai/dsh-p2p-core'

declare module '@deepseek-ai/cordis' {
  interface Context {
    p2pEnv: P2PEnvService
  }
}

/**
 * 环境级 P2P 配置的共享服务。持有当前快照并提供合并写入，
 * 供功能插件与技能通过 `ctx.p2pEnv` 统一访问；普通用户不需要直接编辑这些参数。
 */
export class P2PEnvService extends Service {
  private value: P2PEnvSettings

  constructor(ctx: Context, initial: P2PEnvSettings) {
    super(ctx, 'p2pEnv')
    this.value = initial
  }

  /** 当前配置快照。 */
  get(): P2PEnvSettings {
    return { ...this.value, bootstrap: [...this.value.bootstrap] }
  }

  /** 合并并持久化，返回写入后的配置。 */
  async update(patch: Partial<P2PEnvSettings>): Promise<P2PEnvSettings> {
    this.value = await saveP2PEnvSettings({ ...this.value, ...patch })
    return this.get()
  }

  /** 外部（如大数据插件）直接改了共享文件后重新载入。 */
  async reload(): Promise<P2PEnvSettings> {
    this.value = await loadP2PEnvSettings()
    return this.get()
  }
}
