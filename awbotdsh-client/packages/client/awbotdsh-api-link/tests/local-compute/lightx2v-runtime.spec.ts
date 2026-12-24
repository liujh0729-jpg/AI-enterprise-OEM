import { describe, expect, it } from 'vitest'
import {
  expandSpecPath, LIGHTX2V_BASE_URL, LIGHTX2V_CAPABILITY_CODES, LIGHTX2V_DEFAULT_TOOL,
  LIGHTX2V_REQUIRED_FILES, LIGHTX2V_TOOL_SPECS, lightx2vToolForCapability,
} from '../../src/local-compute/runtime/lightx2v-runtime.js'

describe('LightX2V 运行时目录（移植自参考实现）', () => {
  it('默认工具是 SeedVR2 720p，端口 18752', () => {
    expect(LIGHTX2V_DEFAULT_TOOL).toBe('seedvr23bSr720p')
    expect(LIGHTX2V_BASE_URL).toBe('http://127.0.0.1:18752')
  })

  it('SeedVR2 需要四个模型文件，且模型目录一致', () => {
    expect(LIGHTX2V_REQUIRED_FILES.seedvr23bSr720p).toEqual(['seedvr2_ema_3b.pth', 'ema_vae.pth', 'pos_emb.pt', 'neg_emb.pt'])
    expect(LIGHTX2V_TOOL_SPECS.seedvr23bSr720p.modelPath).toBe(LIGHTX2V_TOOL_SPECS.seedvr23bSr.modelPath)
  })

  it('能力码与工具一一对应', () => {
    for (const [tool, code] of Object.entries(LIGHTX2V_CAPABILITY_CODES)) {
      expect(lightx2vToolForCapability(code)).toBe(tool)
    }
    expect(lightx2vToolForCapability('unknown')).toBeUndefined()
  })

  it('展开路径占位符', () => {
    expect(expandSpecPath('{dataRoot}/models/x', { dataRoot: 'D:/d', workDir: 'D:/w' })).toBe('D:/d/models/x')
  })
})
