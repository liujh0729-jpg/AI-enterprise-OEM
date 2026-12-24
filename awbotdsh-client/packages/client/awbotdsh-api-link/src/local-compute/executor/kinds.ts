/**
 * 任务类别归一：平台派单的 `taskTypeCode` 是细粒度的（例如
 * `aipdd_funasr_transcribe`、`FLUX-GGUF-T2I-V2`、`aipdd_ltx_2_5_i2v_test`），
 * 执行器只按引擎大类工作（llm / comfyui / funasr / lightx2v / vectcut）。
 *
 * 规则来源：AIPDD 桌面端各 adapter 挂接的任务类型与测试脚本
 * `scripts/submit-shared-task-test.ps1` 中的 taskTypeCode。
 */
import type { TaskKind } from './types.js'

/** 一类引擎族及其全部任务类型码。 */
export interface KindFamily {
  /** 执行器使用的类别。 */
  readonly kind: TaskKind
  /** 可读名称。 */
  readonly label: string
  /** 该族覆盖的任务类型码（小写比较）。 */
  readonly taskTypes: readonly string[]
}

/**
 * 任务类型族。顺序即匹配顺序；未命中任何族的任务码不会被接单，
 * 避免把不认识的任务交给错误的执行器。
 */
export const KIND_FAMILIES: readonly KindFamily[] = [
  {
    kind: 'llm',
    label: '本地大模型（Ollama）',
    taskTypes: ['llm', 'chat', 'text_generation', 'ollama'],
  },
  {
    kind: 'funasr',
    label: '语音识别（FunASR）',
    taskTypes: ['aipdd_funasr_transcribe', 'aipdd_funasr_subtitle', 'funasr'],
  },
  {
    kind: 'lightx2v-video',
    label: '视频合成（LightX2V）',
    taskTypes: [
      'aipdd_ltx_2.3 (首尾帧)'.toLowerCase(),
      'aipdd_minimax_h3_t2v_speed_test',
      'aipdd_minimax_h3_ref2va_test',
      'aipdd_minimax_h3_first_last_frame_speed_test',
      'aipdd_ltx_2_5_i2v_test',
      'aipdd_ltx_2_5_t2v_test',
    ],
  },
  {
    kind: 'vectcut',
    label: '剪辑（VectCutAPI）',
    taskTypes: ['vectcut', 'aipdd_vectcut'],
  },
  {
    kind: 'comfyui-image',
    label: '图像生成（ComfyUI）',
    taskTypes: [
      'flux-gguf-t2i-v2', 'flux-gguf-v2',
      'aipdd_qwen_image_edit_dual_reference', 'aipdd_qwen_image_edit_triple_reference',
      // IndexTTS 是 ComfyUI 工作流（voice_clone 模板），不是独立引擎。
      'aipdd_indextts',
    ],
  },
  {
    kind: 'comfyui-video',
    label: '视频生成（ComfyUI）',
    taskTypes: [
      'aipdd_wan2.2_wanx', 'aipdd_wan2.2-animater', 'aipdd_latentsync1.5', 'aipdd_mimic_motion',
    ],
  },
]

/**
 * 把平台任务类型码归一成执行器类别。
 * @param taskTypeCode - 平台派单里的任务类型码。
 * @returns 匹配到的族；未知类型码为 null（不接单）。
 */
export function familyOf(taskTypeCode: string): KindFamily | null {
  const code = taskTypeCode.trim().toLowerCase()
  if (!code) return null
  return KIND_FAMILIES.find((family) => family.taskTypes.includes(code)) ?? null
}

/**
 * 一个任务类型是否可以由本机当前可用能力接单。
 * @param taskTypeCode - 平台任务类型码。
 * @param availableKeys - 当前可用的能力键。
 * @param capabilityOfKind - 类别到能力键的查询函数。
 * @returns 可接单时返回族，否则 null。
 */
export function acceptableFamily(
  taskTypeCode: string,
  availableKeys: readonly string[],
  capabilityOfKind: (kind: TaskKind) => string | undefined,
): KindFamily | null {
  const family = familyOf(taskTypeCode)
  if (!family) return null
  const key = capabilityOfKind(family.kind)
  return key && availableKeys.includes(key) ? family : null
}
