import { describe, expect, it } from 'vitest'
import { normalizeNodeName, normalizeRepoUrl } from '../../src/local-compute/runtime/custom-nodes.js'

describe('自定义节点输入校验', () => {
  it('只接受 https 仓库地址', () => {
    expect(normalizeRepoUrl('https://github.com/example/node')).toBe('https://github.com/example/node')
    expect(() => normalizeRepoUrl('http://github.com/example/node')).toThrow()
    expect(() => normalizeRepoUrl('git@github.com:example/node.git')).toThrow()
    expect(() => normalizeRepoUrl('https://user:token@github.com/example/node')).toThrow()
  })

  it('节点名按白名单校验，拒绝路径字符', () => {
    expect(normalizeNodeName('ComfyUI-Manager')).toBe('ComfyUI-Manager')
    expect(() => normalizeNodeName('../escape')).toThrow()
    expect(() => normalizeNodeName('bad name')).toThrow()
    expect(() => normalizeNodeName('')).toThrow()
  })
})
