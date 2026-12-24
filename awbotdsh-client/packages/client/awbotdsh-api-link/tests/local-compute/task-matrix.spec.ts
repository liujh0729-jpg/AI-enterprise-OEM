import { describe, expect, it } from 'vitest'
import { familyOf } from '../../src/local-compute/executor/kinds.js'

/**
 * 任务矩阵：与 AIPDD 测试脚本 `submit-shared-task-test.ps1` 的 19 个任务码一一对照，
 * 每个任务码都必须能路由到执行器类别；新增任务码时这里会先失败。
 */
const SCRIPT_TASK_TYPES = [
  'aipdd_funasr_transcribe',
  'aipdd_funasr_subtitle',
  'aipdd_IndexTTS',
  'FLUX-GGUF-T2I-V2',
  'FLUX-GGUF-V2',
  'aipdd_qwen_image_edit_dual_reference',
  'aipdd_qwen_image_edit_triple_reference',
  'aipdd_wan2.2_wanx',
  'aipdd_Wan2.2-Animater',
  'aipdd_latentsync1.5',
  'aipdd_mimic_motion',
  'aipdd_ltx_2.3 (首尾帧)',
  'aipdd_minimax_h3_t2v_speed_test',
  'aipdd_minimax_h3_ref2va_test',
  'aipdd_minimax_h3_first_last_frame_speed_test',
  'aipdd_ltx_2_5_i2v_test',
  'aipdd_ltx_2_5_t2v_test',
  'llm',
] as const

describe('任务矩阵（对照测试脚本）', () => {
  for (const code of SCRIPT_TASK_TYPES) {
    it(`${code} 有对应的执行器类别`, () => {
      expect(familyOf(code)).not.toBeNull()
    })
  }

  it('IndexTTS 归入 ComfyUI（它是 voice_clone 工作流，不是独立引擎）', () => {
    expect(familyOf('aipdd_IndexTTS')?.kind).toBe('comfyui-image')
  })
})
