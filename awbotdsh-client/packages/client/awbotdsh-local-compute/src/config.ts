/**
 * 插件入口配置：`awbotdsh-local-compute` 命名空间下的设置项。
 *
 * 全部 volatile：运行时地址与接单意图都可以在设置页即时修改，
 * 不需要重启内核；读取时必须 `.get()` 取当前值。
 */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** 与 Host Config 同形的设置面。 */
export interface Config {
  /** Ollama 服务地址，只允许回环主机。 */
  ollamaUrl: Volatile<string>
  /** ComfyUI 服务地址，只允许回环主机。 */
  comfyuiUrl: Volatile<string>
  /** ComfyUI 来源：内置（本插件随包源码）或 external（使用用户已有 ComfyUI）。 */
  comfyuiMode: Volatile<'bundled' | 'external'>
  /** 共享算力接单意图；真正上报可接单还要会话与能力健康通过。 */
  accepting: Volatile<boolean>
  /** 一次最多并发执行的任务数。 */
  maxConcurrency: Volatile<number>
  /** 本地推理任务的默认模型名。 */
  defaultModel: Volatile<string>
  /** FunASR 语音识别服务地址（回环）。 */
  funasrUrl: Volatile<string>
  /** LightX2V 视频生成服务地址（回环）。 */
  lightx2vUrl: Volatile<string>
  /** VectCutAPI 剪辑服务地址（回环）。 */
  vectcutUrl: Volatile<string>
  /** ComfyUI 安装目录：external 模式下使用用户已有目录；空串表示自动探测。 */
  comfyuiDir: Volatile<string>
  /** 上报给平台的设备名。 */
  deviceName: Volatile<string>
  /** 闭源证据签名 sidecar 的可执行文件路径；空串表示未配置（不产生签名证据）。 */
  sidecarExecutable: Volatile<string>
  /** 期望的 sidecar 二进制 SHA-256（64 位十六进制）；空串表示未配置。 */
  sidecarSha256: Volatile<string>
}

export const Config = z.object({
  ollamaUrl: z.string().default('http://127.0.0.1:11434').volatile(),
  comfyuiUrl: z.string().default('http://127.0.0.1:8188').volatile(),
  comfyuiMode: z.union([z.const('bundled'), z.const('external')]).default('bundled').volatile(),
  accepting: z.boolean().default(false).volatile(),
  maxConcurrency: z.number().min(1).max(8).default(1).volatile(),
  defaultModel: z.string().default('qwen2.5:0.5b').volatile(),
  funasrUrl: z.string().default('http://127.0.0.1:8741').volatile(),
  lightx2vUrl: z.string().default('http://127.0.0.1:8100').volatile(),
  vectcutUrl: z.string().default('http://127.0.0.1:9000').volatile(),
  comfyuiDir: z.string().default('').volatile(),
  deviceName: z.string().max(64).default('AWBotDSH Local Compute').volatile(),
  sidecarExecutable: z.string().default('').volatile(),
  sidecarSha256: z.string().default('').volatile(),
})
