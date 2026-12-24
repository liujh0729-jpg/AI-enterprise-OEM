import { describe, expect, it } from 'vitest'
import { acceptableFamily, familyOf, KIND_FAMILIES } from '../../src/local-compute/executor/kinds.js'
import { capabilityFor } from '../../src/local-compute/executor/catalog.js'

describe('任务类型归一（与 AIPDD 测试脚本的任务码对照）', () => {
  it('每个任务码都归到唯一引擎族', () => {
    for (const family of KIND_FAMILIES) {
      for (const code of family.taskTypes) {
        expect(familyOf(code)?.kind).toBe(family.kind)
      }
    }
  })

  it('覆盖测试脚本里的真实任务码', () => {
    expect(familyOf('aipdd_funasr_transcribe')?.kind).toBe('funasr')
    expect(familyOf('aipdd_funasr_subtitle')?.kind).toBe('funasr')
    expect(familyOf('FLUX-GGUF-T2I-V2')?.kind).toBe('comfyui-image')
    expect(familyOf('aipdd_qwen_image_edit_triple_reference')?.kind).toBe('comfyui-image')
    expect(familyOf('aipdd_wan2.2_wanx')?.kind).toBe('comfyui-video')
    expect(familyOf('aipdd_latentsync1.5')?.kind).toBe('comfyui-video')
    expect(familyOf('aipdd_minimax_h3_t2v_speed_test')?.kind).toBe('lightx2v-video')
    expect(familyOf('aipdd_ltx_2_5_i2v_test')?.kind).toBe('lightx2v-video')
  })

  it('IndexTTS 是 ComfyUI 工作流', () => {
    expect(familyOf('aipdd_IndexTTS')?.kind).toBe('comfyui-image')
  })

  it('大小写不敏感', () => {
    expect(familyOf('AIPDD_FUNASR_TRANSCRIBE')?.kind).toBe('funasr')
  })

  it('未知任务码不接单', () => {
    expect(familyOf('aipdd_unknown_engine')).toBeNull()
    expect(familyOf('')).toBeNull()
    expect(acceptableFamily('aipdd_unknown_engine', ['local_llm'], () => 'local_llm')).toBeNull()
  })

  it('只有对应能力可用时才可接单', () => {
    const capabilityOfKind = (kind: 'llm' | 'funasr' | 'comfyui-image' | 'comfyui-video' | 'lightx2v-video' | 'lightx2v-image' | 'aipddcut') =>
      capabilityFor(kind)?.key
    expect(acceptableFamily('aipdd_funasr_transcribe', ['local_funasr'], capabilityOfKind)?.kind).toBe('funasr')
    expect(acceptableFamily('aipdd_funasr_transcribe', ['local_llm'], capabilityOfKind)).toBeNull()
  })
})
