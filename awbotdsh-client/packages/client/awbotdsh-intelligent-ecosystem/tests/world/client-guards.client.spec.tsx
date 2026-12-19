// @vitest-environment jsdom
/**
 * 小世界浏览器侧的两道输入闸：访客页地址策略（world-shell）与 Bot 清单解析（social）。
 * 都不渲染组件，只验证纯函数行为。
 */
import { describe, expect, it } from 'vitest'
import { browsableWorldUrl } from '../../src/client/world/world-shell.tsx'
import { parseManifest } from '../../src/client/world/social.tsx'

describe('browsableWorldUrl', () => {
  it.each([
    'https://world.example.com/',
    'https://127.0.0.1:17630/',
    'http://127.0.0.1:17630/',
    'http://localhost:17630/',
    'http://192.168.1.5:17630/',
    'http://10.0.0.8/',
    'http://172.20.1.1/',
    'http://[::1]:17630/',
    'http://[fd12::1]/',
    'http://[::ffff:192.168.0.2]/',
  ])('allows %s', (value) => {
    expect(browsableWorldUrl(new URL(value))).toBe(true)
  })

  it.each([
    'http://world.example.com/',
    'http://[2001:db8::1]/',
    'http://[2001:4860:4860::8888]/',
    'ftp://127.0.0.1/',
    'javascript:alert(1)',
    'https://user:pass@world.example.com/',
  ])('refuses %s', (value) => {
    // javascript: 这类非层级地址也能被 new URL 解析，策略必须照样拒绝。
    expect(browsableWorldUrl(new URL(value))).toBe(false)
  })
})

describe('parseManifest', () => {
  it('reads capabilities, knowledge scope and budget', () => {
    expect(parseManifest(JSON.stringify({ capabilities: ['chat.draft'], knowledgeScope: ['kb:1'], tokenBudget: 500 })))
      .toEqual({ capabilities: ['chat.draft'], knowledgeScope: ['kb:1'], tokenBudget: 500, error: '' })
  })

  it('falls back to defaults on invalid JSON instead of throwing', () => {
    const parsed = parseManifest('{not json')
    expect(parsed.capabilities).toEqual([])
    expect(parsed.knowledgeScope).toEqual([])
    expect(parsed.tokenBudget).toBe(10000)
    expect(parsed.error).not.toBe('')
  })

  it.each(['null', '[]', '"text"', '123'])('rejects the non-object manifest %s', (raw) => {
    const parsed = parseManifest(raw)
    expect(parsed.capabilities).toEqual([])
    expect(parsed.error).not.toBe('')
  })

  it('drops malformed fields and keeps a positive budget only', () => {
    const parsed = parseManifest(JSON.stringify({ capabilities: ['chat.draft', 7, null], knowledgeScope: 'kb', tokenBudget: -5 }))
    expect(parsed.capabilities).toEqual(['chat.draft'])
    expect(parsed.knowledgeScope).toEqual([])
    expect(parsed.tokenBudget).toBe(10000)
    expect(parsed.error).toBe('')
  })
})
