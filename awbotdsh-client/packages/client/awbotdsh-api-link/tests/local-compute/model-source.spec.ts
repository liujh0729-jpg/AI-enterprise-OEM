import { describe, expect, it } from 'vitest'
import { globMatch, modelscopeRepoFromBase, redactUrl, remoteDirectoryFileUrl, remoteFileUrl, safeFilename, safeRelativePath, sourceRevision, truncateLog } from '../../src/local-compute/runtime/model-source.js'

describe('模型来源解析（移植自参考实现）', () => {
  it('相对路径拒绝绝对路径与 ..', () => {
    expect(safeRelativePath('diffusion_models/a.safetensors')).toBe('diffusion_models/a.safetensors')
    expect(safeRelativePath('../etc/passwd')).toBeNull()
    expect(safeRelativePath('/abs/file')).toBeNull()
    expect(safeRelativePath('C:/x')).toBeNull()
    expect(safeRelativePath('')).toBeNull()
  })

  it('文件名清洗', () => {
    expect(safeFilename('qwen 2.5:0.5b')).toBe('qwen_2.5_0.5b')
    expect(safeFilename('...')).toBe('model')
  })

  it('glob 支持 * 与 ?', () => {
    expect(globMatch('*.safetensors', 'a.safetensors')).toBe(true)
    expect(globMatch('diffusion_models/*/x.pt', 'diffusion_models/a/x.pt')).toBe(true)
    expect(globMatch('?.bin', 'a.bin')).toBe(true)
    expect(globMatch('?.bin', 'ab.bin')).toBe(false)
    expect(globMatch('*.json', 'a.safetensors')).toBe(false)
  })

  it('ModelScope 仓库根解析', () => {
    expect(modelscopeRepoFromBase('ms://org/name')).toBe('org/name')
    expect(modelscopeRepoFromBase('https://modelscope.cn/models/org/name')).toBe('org/name')
    expect(modelscopeRepoFromBase('https://www.modelscope.cn/models/org/name/files')).toBe('org/name')
    expect(modelscopeRepoFromBase('https://example.com/x')).toBeUndefined()
  })

  it('revision 默认：ModelScope master，其余 main', () => {
    expect(sourceRevision({ url: 'https://modelscope.cn/models/a/b' })).toBe('master')
    expect(sourceRevision({ url: 'https://huggingface.co/a/b' })).toBe('main')
    expect(sourceRevision({ url: 'https://huggingface.co/a/b', revision: 'repo@v1' })).toBe('v1')
  })

  it('HF 仓库根展开成 resolve 地址', () => {
    expect(remoteDirectoryFileUrl({ url: 'hf://org/name', revision: 'abc' }, 'w/x.safetensors'))
      .toBe('https://huggingface.co/org/name/resolve/abc/w/x.safetensors')
    expect(remoteFileUrl({ url: 'https://huggingface.co/org/name', includePatterns: ['w/y.safetensors'] }, 'fallback.bin'))
      .toBe('https://huggingface.co/org/name/resolve/main/w/y.safetensors')
  })

  it('非仓库根原样返回', () => {
    expect(remoteFileUrl({ url: 'https://example.com/a.bin' }, 'x')).toBe('https://example.com/a.bin')
  })

  it('URL 脱敏与日志截断', () => {
    expect(redactUrl('https://user:pass@host/x')).toBe('https://***@host/x')
    expect(redactUrl('https://host/x')).toBe('https://host/x')
    expect(truncateLog('abcdef', 3)).toBe('abc...')
    expect(truncateLog('abc', 3)).toBe('abc')
  })
})
