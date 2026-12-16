import { describe, expect, it } from 'vitest'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { browserTools, mediaRouting } from '../src/browser/browser-tools.ts'

/** capabilities 回执里本用例读取的成员。 */
interface CapabilitiesResult {
  mediaApi: { available: boolean }
}

/** 解析工具回执的 JSON 文本。 */
function capabilities(text: string): CapabilitiesResult {
  return JSON.parse(text) as CapabilitiesResult
}

function runContext(signal: AbortSignal): ToolRunContext {
  return {
    callId: 'call-capabilities' as ToolCallId,
    rootCallId: 'call-capabilities' as ToolCallId,
    name: 'awbotdsh_browser_capabilities',
    arguments: {},
    signal,
    token: Symbol('capabilities') as ToolExecutionToken,
    deferContext() {},
    concludeTurn() {},
  }
}

describe('browser media routing hint', () => {
  it('describes both routing states', () => {
    expect(mediaRouting(true)).toMatchObject({
      available: true,
      platforms: ['xhs', 'dy', 'wx'],
      readFirst: ['xhs', 'dy', 'wx'],
    })
    expect(String(mediaRouting(true).guidance)).toContain('media_*')
    expect(String(mediaRouting(false).guidance)).toContain('fall back to RPA')
  })

  it('adds the hint to capabilities without failing when the media plugin is absent', async () => {
    const service = { capabilities: () => ({ service: 'awbotdsh-browser' }) } as never
    const exec = runContext(new AbortController().signal)
    const available = browserTools(service, undefined, () => ({ call: () => undefined }))
      .find(tool => tool.name === 'awbotdsh_browser_capabilities')
    const absent = browserTools(service)
      .find(tool => tool.name === 'awbotdsh_browser_capabilities')
    const broken = browserTools(service, undefined, () => { throw new Error('not mounted') })
      .find(tool => tool.name === 'awbotdsh_browser_capabilities')
    if (!available || !absent || !broken) throw new Error('capabilities tool missing')
    expect(capabilities(await available.execute({}, exec) as string).mediaApi.available).toBe(true)
    expect(capabilities(await absent.execute({}, exec) as string).mediaApi.available).toBe(false)
    expect(capabilities(await broken.execute({}, exec) as string).mediaApi.available).toBe(false)
  })
})
