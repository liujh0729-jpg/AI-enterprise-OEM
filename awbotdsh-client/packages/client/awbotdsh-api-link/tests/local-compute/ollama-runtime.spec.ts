import { describe, expect, it } from 'vitest'
import { normalizeOllamaName, OllamaRuntime, pathIsWithin } from '../../src/local-compute/runtime/ollama-runtime.js'

describe('Ollama 运行时（移植自参考实现）', () => {
  it('模型名缺标签时补 :latest，大小写归一', () => {
    expect(normalizeOllamaName('Qwen2.5')).toBe('qwen2.5:latest')
    expect(normalizeOllamaName(' qwen2.5:0.5b ')).toBe('qwen2.5:0.5b')
  })

  it('路径包含校验不把同前缀兄弟目录算进去', () => {
    expect(pathIsWithin('C:/AIPDDData/runtimes/ollama/ollama.exe', 'C:/AIPDDData')).toBe(true)
    expect(pathIsWithin('C:/AIPDDData-old/runtimes/ollama/ollama.exe', 'C:/AIPDDData')).toBe(false)
  })

  it('未安装时状态为 not_installed', async () => {
    const runtime = new OllamaRuntime({ apiVersion: async () => undefined, findExecutable: async () => undefined })
    const status = await runtime.status()
    expect(status.state).toBe('not_installed')
    expect(status.modelsDir).toContain('ollama')
  })

  it('外部实例占用端口时为 external，且不强行接管', async () => {
    const runtime = new OllamaRuntime({ apiVersion: async () => '0.99.0', findExecutable: async () => 'C:/Ollama/ollama.exe' })
    const status = await runtime.status()
    expect(status.state).toBe('external')
    await expect(runtime.start()).rejects.toThrow('非托管')
  })

  it('已安装但未运行时为 stopped，无 subprocess 时启动报错', async () => {
    const runtime = new OllamaRuntime({ apiVersion: async () => undefined, findExecutable: async () => 'C:/Ollama/ollama.exe' })
    expect((await runtime.status()).state).toBe('stopped')
    await expect(runtime.start()).rejects.toThrow('subprocess')
  })
})
