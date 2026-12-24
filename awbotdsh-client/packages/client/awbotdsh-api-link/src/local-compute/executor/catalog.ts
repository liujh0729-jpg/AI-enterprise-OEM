/**
 * 能力目录：本插件能生产什么，以及它与平台任务类型的对应关系。
 *
 * 平台侧的任务类型命名以 `shared-tasks/types` 为准；这里只维护
 * 插件自己的能力键、可读描述、模型依赖与运行策略，不复制平台的完整清单。
 * 模型依赖与 FunASR / LightX2V 预设对照 AIPDD 桌面端 `CapabilityCenterPage.helpers.ts`
 * 与 `lightx2v-runtime.ts` 的常量。
 */
import type { ProbeResult } from '../environment/probe.js'
import type { TaskKind } from './types.js'

/** 能力依赖的本机运行时。 */
export type RuntimeKind = 'ollama' | 'comfyui' | 'funasr' | 'lightx2v' | 'aipddcut'

/** 模型来源：仓库根（HF / ModelScope）或直链。 */
export interface CapabilityModelSource {
  /** 来源地址；仓库根时按 requiredFiles 逐文件拼接下载地址。 */
  readonly url: string
  /** 来源类型（huggingface / modelscope）。 */
  readonly provider?: string
  /** 仓库 revision；缺省用来源默认分支。 */
  readonly revision?: string
}

/** 一条模型依赖：名称、类型与格式；本地是否满足由运行时检查。 */
export interface CapabilityModel {
  /** 稳定标识（与 AIPDD modelId 对齐）。 */
  readonly id: string
  /** 展示名。 */
  readonly name: string
  /** 模型类型：checkpoint / asr_model / vad_model / speaker_model / translator / tool_model。 */
  readonly type: string
  /** 模型格式：file / directory。 */
  readonly format: string
  /** 文件名或目录名；缺省用 id 的安全文件名。 */
  readonly fileName?: string
  /** 本地判定已安装所需的文件（相对模型目录）；缺省用 fileName。 */
  readonly requiredFiles?: readonly string[]
  /** 安装目录（相对本插件的 `models/store`）。 */
  readonly targetDir?: string
  /** 已知模型大小（字节）；用于展示与下载进度估算。 */
  readonly sizeBytes?: number
  /** 可用的下载来源；按顺序尝试。 */
  readonly sources?: readonly CapabilityModelSource[]
  /** 最近一次本地检查的状态。 */
  readonly status?: 'satisfied' | 'missing' | 'downloading' | 'failed'
  /** 本地是否缺失。 */
  readonly missing?: boolean
}

/** 运行策略：重试次数、租约与执行超时（秒）。 */
export interface CapabilityRetryPolicy {
  readonly maxRetries: number
  readonly leaseSeconds: number
  readonly executionTimeoutSecs: number
}

/** 一类能力：插件内名称、平台任务类型码、描述、模型依赖与是否可用。 */
export interface Capability {
  /** 插件内能力键（上报给平台的能力名）。 */
  readonly key: string
  /** 可读名称。 */
  readonly label: string
  /** 能力说明。 */
  readonly description: string
  /** 平台 taskTypeCode；平台未确认时为空串，只做本地能力。 */
  readonly platformTaskType: string
  /** 支持的任务类别。 */
  readonly kinds: readonly TaskKind[]
  /** 依赖的本机运行时。 */
  readonly runtime: RuntimeKind
  /** 模型依赖列表：离线也列出，缺失状态由运行时检查补充。 */
  readonly models: readonly CapabilityModel[]
  /** 运行策略；未声明时为 undefined。 */
  readonly retryPolicy?: CapabilityRetryPolicy
}

/** FunASR 模型预设（对照 AIPDD `FUNASR_MODEL_PRESETS`）。 */
const FUNASR_MODELS: readonly CapabilityModel[] = [
  {
    id: 'funasr-sensevoice-small', name: 'SenseVoiceSmall', type: 'asr_model', format: 'directory',
    fileName: 'sensevoice-small', targetDir: 'funasr/sensevoice-small',
    requiredFiles: ['am.mvn', 'chn_jpn_yue_eng_ko_spectok.bpe.model', 'config.yaml', 'configuration.json', 'model.pt', 'tokens.json'],
    sources: [{ provider: 'modelscope', url: 'https://modelscope.cn/models/iic/SenseVoiceSmall', revision: 'master' }],
  },
  {
    id: 'funasr-fsmn-vad', name: 'FSMN VAD', type: 'vad_model', format: 'directory',
    fileName: 'fsmn-vad', targetDir: 'funasr/fsmn-vad',
    requiredFiles: ['am.mvn', 'config.yaml', 'configuration.json', 'model.pt'],
    sources: [{ provider: 'modelscope', url: 'https://modelscope.cn/models/iic/speech_fsmn_vad_zh-cn-16k-common-pytorch', revision: 'master' }],
  },
  {
    id: 'funasr-campplus-speaker', name: 'CAM++ Speaker', type: 'speaker_model', format: 'directory',
    fileName: 'campplus', targetDir: 'funasr/campplus',
    requiredFiles: ['campplus_cn_common.bin', 'config.yaml', 'configuration.json'],
    sources: [{ provider: 'modelscope', url: 'https://modelscope.cn/models/iic/speech_campplus_sv_zh-cn_16k-common', revision: 'master' }],
  },
  {
    id: 'Liujh123/aipdd-kkTranslator', name: 'aipdd-kkTranslator', type: 'translator', format: 'directory',
    fileName: 'opus-mt-zh-en', targetDir: 'kkTranslator/opus-mt-zh-en',
    requiredFiles: [
      'config.json', 'configuration.json', 'generation_config.json', 'metadata.json',
      'pytorch_model.bin', 'tokenizer_config.json', 'source.spm', 'target.spm', 'vocab.json',
    ],
    sources: [{ provider: 'modelscope', url: 'https://modelscope.cn/models/Liujh123/aipdd-kkTranslator', revision: 'master' }],
  },
]

/** LightX2V 工具模型（对照 AIPDD `LIGHTX2V_TOOL_SPECS`）。 */
const LIGHTX2V_MODELS: readonly CapabilityModel[] = [
  {
    id: 'seedvr2_3b_sr_720p', name: 'SeedVR2 3B 超分（720p）', type: 'tool_model', format: 'directory',
    fileName: 'SeedVR2-3B', targetDir: 'lightx2v/seedvr2/seedvr2-3b',
    requiredFiles: ['seedvr2_ema_3b.pth', 'ema_vae.pth', 'pos_emb.pt', 'neg_emb.pt'],
    sources: [{ provider: 'huggingface', url: 'https://huggingface.co/ByteDance-Seed/SeedVR2-3B', revision: '37255ff8cccfb01071b87f635a5948ca8d53117c' }],
  },
  {
    id: 'seedvr2_3b_sr', name: 'SeedVR2 3B 超分（1080p）', type: 'tool_model', format: 'directory',
    fileName: 'SeedVR2-3B', targetDir: 'lightx2v/seedvr2/seedvr2-3b',
    requiredFiles: ['seedvr2_ema_3b.pth', 'ema_vae.pth', 'pos_emb.pt', 'neg_emb.pt'],
    sources: [{ provider: 'huggingface', url: 'https://huggingface.co/ByteDance-Seed/SeedVR2-3B', revision: '37255ff8cccfb01071b87f635a5948ca8d53117c' }],
  },
  {
    id: 'ltx23_distilled_fp8_i2av', name: 'LTX 2.3 Distilled FP8（图音视频）', type: 'tool_model', format: 'directory',
    fileName: 'ltx2.3-distilled-fp8', targetDir: 'lightx2v/ltx2.3/distilled-fp8',
    requiredFiles: ['ltx-2.3-22b-distilled-fp8.safetensors'],
    sources: [{ provider: 'huggingface', url: 'https://huggingface.co/Lightricks/LTX-2.3', revision: 'main' }],
  },
  {
    id: 'wan22_i2v_a14b_4step', name: 'Wan 2.2 I2V A14B 4-step', type: 'tool_model', format: 'directory',
    fileName: 'wan2.2-i2v-a14b-4step', targetDir: 'lightx2v/wan2.2/i2v-a14b-4step',
    requiredFiles: [],
  },
]

/** ComfyUI 工作流模型依赖（按原项目工作流中的主模型预设）。 */
const COMFYUI_IMAGE_MODELS: readonly CapabilityModel[] = [
  {
    id: 'flux1-dev-fp8', name: 'FLUX.1-dev FP8', type: 'checkpoint', format: 'safetensors',
    fileName: 'flux1-dev-fp8.safetensors', targetDir: 'comfyui/checkpoints',
    requiredFiles: ['flux1-dev-fp8.safetensors'], sizeBytes: 17246524772,
    sources: [{ provider: 'modelscope', url: 'https://modelscope.cn/models/Comfy-Org/flux1-dev', revision: 'master' }],
  },
]

const COMFYUI_VIDEO_MODELS: readonly CapabilityModel[] = [
  {
    id: 'ltx-2-19b-distilled-fp8', name: 'LTX-2 19B Distilled FP8', type: 'diffusion_model', format: 'safetensors',
    fileName: 'ltx-2-19b-distilled-fp8.safetensors', targetDir: 'comfyui/checkpoints',
    requiredFiles: ['ltx-2-19b-distilled-fp8.safetensors'], sizeBytes: 27078716346,
    sources: [{ provider: 'modelscope', url: 'https://modelscope.cn/models/Lightricks/LTX-2', revision: 'master' }],
  },
]

/** 本插件首批能力。平台任务类型码留空表示待平台确认，不影响本地使用。 */
export const CAPABILITIES: readonly Capability[] = [
  {
    key: 'local_llm', label: '本地大模型',
    description: '通过本机 Ollama 提供在线推理',
    platformTaskType: '', kinds: ['llm'], runtime: 'ollama', models: [],
  },
  {
    key: 'local_comfy_image', label: '本地图像生成',
    description: '使用本机 ComfyUI 运行图像生成工作流（FLUX / Qwen 图像编辑 / IndexTTS 等）',
    platformTaskType: '', kinds: ['comfyui-image'], runtime: 'comfyui', models: COMFYUI_IMAGE_MODELS,
  },
  {
    key: 'local_comfy_video', label: '本地视频生成',
    description: '使用本机 ComfyUI 运行视频生成工作流（Wan 2.2 / LatentSync / Mimic Motion 等）',
    platformTaskType: '', kinds: ['comfyui-video'], runtime: 'comfyui', models: COMFYUI_VIDEO_MODELS,
  },
  {
    key: 'local_funasr', label: '本地语音识别',
    description: '使用本机 FunASR 服务进行语音转写与字幕转写',
    platformTaskType: '', kinds: ['funasr'], runtime: 'funasr', models: FUNASR_MODELS,
  },
  {
    key: 'local_lightx2v', label: '本地视频合成',
    description: '使用本机 LightX2V 服务进行视频超分、图生视频与音视频合成',
    platformTaskType: '', kinds: ['lightx2v-video', 'lightx2v-image'], runtime: 'lightx2v', models: LIGHTX2V_MODELS,
  },
  {
    key: 'local_aipddcut', label: '本地剪辑',
    description: '通过本地 AIPDDCutAPI 执行剪辑编排',
    platformTaskType: '', kinds: ['aipddcut'], runtime: 'aipddcut', models: [],
    retryPolicy: { maxRetries: 3, leaseSeconds: 1800, executionTimeoutSecs: 1800 },
  },
]

/**
 * 依据运行时探测结果计算当前可用能力。
 * @param probes - 运行时名到探测结果。
 * @returns 可用与不可用的能力及原因。
 */
export function availability(probes: Partial<Record<RuntimeKind, ProbeResult>>): Array<{ capability: Capability; available: boolean; reason: string }> {
  return CAPABILITIES.map((capability) => {
    const probe = probes[capability.runtime]
    const online = probe?.online === true
    const label = RUNTIME_LABELS[capability.runtime]
    return {
      capability,
      available: online,
      reason: online ? '' : `${label} 未运行`,
    }
  })
}

/** 运行时在提示文案里的名字。 */
export const RUNTIME_LABELS: Readonly<Record<RuntimeKind, string>> = {
  ollama: 'Ollama',
  comfyui: 'ComfyUI',
  funasr: 'FunASR',
  lightx2v: 'LightX2V',
  aipddcut: 'AIPDDCutAPI',
}

/**
 * 能力所属的适配器页签（与参考实现的 adapterFilter 取值一致）：
 * 一个运行时可能对应多个页签（如 ComfyUI 的图像与视频）。
 */
export function adapterOf(capability: Capability): RuntimeKind {
  return capability.runtime
}

/**
 * 按任务类别选能力。
 * @param kind - 任务类别。
 * @returns 对应的能力；未知类别为 undefined。
 */
export function capabilityFor(kind: TaskKind): Capability | undefined {
  return CAPABILITIES.find((capability) => capability.kinds.includes(kind))
}
