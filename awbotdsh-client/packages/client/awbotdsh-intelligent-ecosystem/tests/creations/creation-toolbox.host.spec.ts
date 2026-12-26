/**
 * 创作域·原生工具箱：目录、6 个文本类工具执行器、动作分发与 Agent 工具。
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreationService } from '../../src/creations/service.ts'
import { CreationToolbox } from '../../src/creations/toolbox/service.ts'
import { TOOLS, TOOL_NAV, isToolKind, toolByKind } from '../../src/creations/toolbox/spec.ts'
import { TEXT_TOOL_EXECUTORS, toSpanLeafHtml } from '../../src/creations/toolbox/text-tools.ts'
import { creationToolboxAction } from '../../src/creations/toolbox/actions.ts'
import { creationToolboxTools } from '../../src/creations/toolbox/tools.ts'
import { removeTreeTolerant } from '../helpers/cleanup.host.ts'

const exec = { signal: new AbortController().signal } as never
const TEXT_KINDS = [
  'short-video-plan', 'oral-script', 'media-copywrite', 'article-video', 'novel-evaluate', 'publish-review',
] as const

let home = ''
let originHome: string | undefined

beforeEach(() => {
  originHome = process.env.DSH_HOME
  home = mkdtempSync(join(tmpdir(), 'awb-creation-toolbox-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (originHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originHome
  await removeTreeTolerant(home)
})

function fakeLlm (reply = '模型输出结果') {
  const complete = vi.fn(async (_input: unknown) => reply)
  return { llm: { complete, json: vi.fn() } as never, complete }
}

function toolOf (tools: ToolDefinition[], name: string): ToolDefinition {
  const found = tools.find(tool => tool.name === name)
  if (!found) throw new Error(`tool missing: ${name}`)
  return found
}

describe('creation toolbox catalog', () => {
  it('lists the six text tools as available and keeps the full kind roster', () => {
    const catalog = new CreationToolbox(CreationService.empty()).catalog()
    for (const kind of TEXT_KINDS) {
      const item = catalog.tools.find(tool => tool.kind === kind)
      expect(item).toBeDefined()
      expect(item?.available).toBe(true)
      expect(item?.fields.length).toBeGreaterThan(0)
    }
    // 目录里还有未接入执行器的工具，available 为 false。
    expect(catalog.tools.some(tool => !tool.available)).toBe(true)
    expect(TOOLS.length).toBeGreaterThan(6)
    expect(TOOL_NAV.length).toBeGreaterThan(0)
    expect(TOOL_NAV.some(entry => entry.type === 'group')).toBe(true)
    expect(isToolKind('oral-script')).toBe(true)
    expect(isToolKind('not-a-tool')).toBe(false)
    expect(toolByKind('oral-script').title).toBe('口播稿')
    expect(() => toolByKind('nope' as never)).toThrow('未知工具：nope')
  })

  it('reports unknown kinds and unavailable executors with actionable errors', async () => {
    const { llm } = fakeLlm()
    const toolbox = new CreationToolbox(CreationService.empty({ llm }))
    expect(() => toolbox.get('nope')).toThrow('未知工具：nope')
    await expect(toolbox.run('nope', {})).rejects.toThrow('未知工具：nope')
    // video-idea 在目录里但没有执行器。
    await expect(toolbox.run('video-idea', { topic: '主题' })).rejects.toThrow('工具「短视频选题」尚未接入执行器')
    // 没有 llm 时给出可行动错误。
    const noLlm = new CreationToolbox(CreationService.empty())
    await expect(noLlm.run('oral-script', { topic: '主题' })).rejects.toThrow('尚未接入宿主模型网关')
  })

  it('builds span-leaf HTML and escapes special characters', () => {
    expect(toSpanLeafHtml(['第一段', '', '第二段 <b>'])).toBe(
      '<p><span leaf="">第一段</span></p>\n<p><span leaf="">第二段 &lt;b&gt;</span></p>',
    )
  })
})

describe('creation toolbox text executors', () => {
  it('runs every text tool through the injected llm with the user input in the prompt', async () => {
    for (const kind of TEXT_KINDS) {
      const executor = TEXT_TOOL_EXECUTORS[kind]
      if (!executor) throw new Error(`executor missing: ${kind}`)
      const { llm, complete } = fakeLlm(kind === 'article-video' ? JSON.stringify({ markdown: '# 标题\n\n正文' }) : `结果：${kind}`)
      const result = await executor({ topic: '测试主题', requirement: '更口语' }, { llm })
      expect(result.kind).toBe(kind)
      expect(result.title).toContain('测试主题')
      expect(result.content).toContain(kind === 'article-video' ? '# 标题' : `结果：${kind}`)
      expect(complete).toHaveBeenCalledTimes(1)
      const input = complete.mock.calls[0]?.[0] as { system: string; user: string; maxTokens: number }
      expect(input.system.length).toBeGreaterThan(10)
      expect(input.user).toContain('测试主题')
      expect(input.user).toContain('更口语')
      expect(input.maxTokens).toBeGreaterThan(0)
    }
  })

  it('generates span-leaf html for article-video and rejects empty topics', async () => {
    const { llm } = fakeLlm('第一行\n第二行')
    const toolbox = new CreationToolbox(CreationService.empty({ llm }))
    const result = await toolbox.run('article-video', { topic: '公众号主题' })
    expect(result.format).toBe('markdown')
    expect(result.meta?.html).toContain('<span leaf="">第一行</span>')
    await expect(toolbox.run('oral-script', {})).rejects.toThrow('请填写主题或素材')
    await expect(toolbox.run('oral-script', { topic: '   ' })).rejects.toThrow('请填写主题或素材')
  })
})

describe('creation toolbox actions and tools', () => {
  it('dispatches toolbox/catalog, toolbox/tool and toolbox/run', async () => {
    const { llm } = fakeLlm()
    const service = CreationService.empty({ llm })
    const ctx = (method: 'GET' | 'POST', action: string, body: Record<string, unknown> = {}, query = new URLSearchParams()) =>
      ({ service, method, action, body, query })
    const catalog = await creationToolboxAction(ctx('GET', 'toolbox/catalog')) as { tools: unknown[] }
    expect(catalog.tools.length).toBe(TOOLS.length)
    const item = await creationToolboxAction(ctx('GET', 'toolbox/tool', {}, new URLSearchParams('kind=oral-script'))) as { kind: string; available: boolean }
    expect(item).toMatchObject({ kind: 'oral-script', available: true })
    const run = await creationToolboxAction(ctx('POST', 'toolbox/run', { kind: 'oral-script', input: { topic: '主题' } })) as { kind: string; content: string }
    expect(run.kind).toBe('oral-script')
    expect(run.content).toBe('模型输出结果')
    expect(await creationToolboxAction(ctx('GET', 'toolbox/not-exists'))).toBeUndefined()
    expect(await creationToolboxAction(ctx('POST', 'toolbox/not-exists', {}))).toBeUndefined()
  })

  it('exposes the catalog and run tools as deferred tools', async () => {
    const { llm } = fakeLlm()
    const tools = creationToolboxTools(CreationService.empty({ llm }))
    const catalog = toolOf(tools, 'daily_creation_toolbox_catalog')
    const run = toolOf(tools, 'daily_creation_toolbox_run')
    expect(catalog.deferLoading).toBe(true)
    expect(run.deferLoading).toBe(true)
    expect(catalog.description).toMatch(/[\u4e00-\u9fff]/)
    expect(catalog.description).toMatch(/英文：/)
    expect(run.description).toMatch(/英文：/)
    const listed = await catalog.execute({}, exec) as { tools: unknown[] }
    expect(listed.tools.length).toBe(TOOLS.length)
    const result = await run.execute({ kind: 'oral-script', topic: '主题' }, exec) as { kind: string }
    expect(result.kind).toBe('oral-script')
  })
})
