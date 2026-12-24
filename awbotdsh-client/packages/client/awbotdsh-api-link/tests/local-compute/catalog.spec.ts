import { describe, expect, it } from 'vitest'
import { availability, capabilityFor } from '../../src/local-compute/executor/catalog.js'
import type { ProbeResult } from '../../src/local-compute/environment/probe.js'

const online = (url: string): ProbeResult => ({ url, online: true })
const offline = (url: string): ProbeResult => ({ url, online: false })

describe('能力目录', () => {
  it('运行时在线才可用，离线给出原因', () => {
    const rows = availability({ ollama: online('http://127.0.0.1:11434'), comfyui: offline('http://127.0.0.1:8188') })
    const llm = rows.find(row => row.capability.key === 'local_llm')
    const comfy = rows.find(row => row.capability.key === 'local_comfy_image')
    expect(llm).toMatchObject({ available: true, reason: '' })
    expect(comfy).toMatchObject({ available: false })
    expect(comfy?.reason).toContain('ComfyUI')
  })

  it('未探测的运行时一律视为不可用', () => {
    const rows = availability({})
    expect(rows.every(row => !row.available)).toBe(true)
  })

  it('按任务类别找到对应能力', () => {
    expect(capabilityFor('llm')?.key).toBe('local_llm')
    expect(capabilityFor('aipddcut')?.key).toBe('local_aipddcut')
  })

  it('能力目录带描述、模型依赖与运行策略（对照 AIPDD 源码预设）', () => {
    const rows = availability({})
    const funasr = rows.find(row => row.capability.key === 'local_funasr')?.capability
    expect(funasr?.description).toContain('FunASR')
    expect(funasr?.models.map(model => model.name)).toEqual([
      'SenseVoiceSmall', 'FSMN VAD', 'CAM++ Speaker', 'aipdd-kkTranslator',
    ])
    expect(funasr?.models[0]).toMatchObject({ type: 'asr_model', format: 'directory' })

    const lightx2v = rows.find(row => row.capability.key === 'local_lightx2v')?.capability
    expect(lightx2v?.models.map(model => model.id)).toEqual([
      'seedvr2_3b_sr_720p', 'seedvr2_3b_sr', 'ltx23_distilled_fp8_i2av', 'wan22_i2v_a14b_4step',
    ])

    const aipddcut = rows.find(row => row.capability.key === 'local_aipddcut')?.capability
    expect(aipddcut?.retryPolicy).toEqual({ maxRetries: 3, leaseSeconds: 1800, executionTimeoutSecs: 1800 })
    expect(aipddcut?.models).toEqual([])
  })
})
