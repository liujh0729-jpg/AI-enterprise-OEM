/**
 * 本地算力的设置项：合并进 `awbotdsh-api-link` 命名空间，由根 `src/config.ts` 统一注册。
 *
 * 全部 volatile：运行时地址与 ComfyUI 来源都可以在设置页即时修改，
 * 不需要重启内核；读取时必须 `.get()` 取当前值。
 */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** 本地算力服务读取的配置面。 */
export interface LocalComputeConfig {
  /** Ollama 服务地址，只允许回环主机。 */
  ollamaUrl: Volatile<string>
  /** ComfyUI 服务地址，只允许回环主机。 */
  comfyuiUrl: Volatile<string>
  /** ComfyUI 来源：内置（本插件随包源码）或 external（使用用户已有 ComfyUI）。 */
  comfyuiMode: Volatile<'bundled' | 'external'>
  /** 本地推理任务的默认模型名。 */
  defaultModel: Volatile<string>
  /** FunASR 语音识别服务地址（回环）。 */
  funasrUrl: Volatile<string>
  /** LightX2V 视频生成服务地址（回环）。 */
  lightx2vUrl: Volatile<string>
  /** AIPDDCutAPI 剪辑服务地址（回环）。 */
  aipddcutUrl: Volatile<string>
  /** ComfyUI 安装目录：external 模式下使用用户已有目录；空串表示自动探测。 */
  comfyuiDir: Volatile<string>
}

/** 合并进根 Config schema 的本地算力字段。 */
export const localComputeConfigFields = {
  ollamaUrl: z.string().default('http://127.0.0.1:11434').volatile(),
  comfyuiUrl: z.string().default('http://127.0.0.1:8188').volatile(),
  comfyuiMode: z.union([z.const('bundled'), z.const('external')]).default('bundled').volatile(),
  defaultModel: z.string().default('qwen2.5:0.5b').volatile(),
  funasrUrl: z.string().default('http://127.0.0.1:8741').volatile(),
  lightx2vUrl: z.string().default('http://127.0.0.1:8100').volatile(),
  aipddcutUrl: z.string().default('http://127.0.0.1:9000').volatile(),
  comfyuiDir: z.string().default('').volatile(),
}
