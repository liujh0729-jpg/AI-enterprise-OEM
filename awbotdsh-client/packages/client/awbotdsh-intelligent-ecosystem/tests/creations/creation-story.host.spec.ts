/**
 * 创作域·故事与提示词：提示词预设读写、故事 / 分镜提示词、经宿主模型网关生成故事稿（未注入模型时给可行动错误），
 * 以及 daily_creation_prompts / daily_creation_story_prompt 两个工具。
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreationService } from '../../src/creations/service.ts'
import {
  PROMPT_PRESETS, buildImagePrompt, buildVideoPrompt, imageSizeFor, orientationOf, promptPresetPayload,
  promptPresetValue, withPromptPreset, withoutPromptPreset,
} from '../../src/creations/prompts.ts'
import { scriptPromptFor, storyPromptFor } from '../../src/creations/story.ts'
import { creationTools } from '../../src/creations/tools.ts'
import { dailyAction } from '../../src/daily/routes.ts'
import type { DailyService } from '../../src/daily/service.ts'
import { removeTreeTolerant } from '../helpers/cleanup.host.ts'

let home = ''
let originHome: string | undefined

beforeEach(() => {
  originHome = process.env.DSH_HOME
  home = mkdtempSync(join(tmpdir(), 'awb-creation-story-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (originHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originHome
  await removeTreeTolerant(home)
})

function serviceWith (creation: CreationService): DailyService {
  return { creation } as unknown as DailyService
}

function toolOf (tools: ToolDefinition[], name: string): ToolDefinition {
  const found = tools.find(tool => tool.name === name)
  if (!found) throw new Error(`tool missing: ${name}`)
  return found
}

const exec = { signal: new AbortController().signal } as never

describe('creation prompt presets', () => {
  it('resolves defaults and overrides without mutating input', () => {
    const project = { id: 'p', prompts: {} as Record<string, string> }
    expect(promptPresetValue(project, 'story.style')).toBe(PROMPT_PRESETS.find(item => item.key === 'story.style')?.default)
    expect(promptPresetValue(project, 'unknown')).toBe('')
    const payload = promptPresetPayload(project)
    expect(payload.projectId).toBe('p')
    expect(payload.items.map(item => item.key)).toEqual(PROMPT_PRESETS.map(item => item.key))
    expect(payload.items.every(item => !item.isOverridden)).toBe(true)

    const overridden = withPromptPreset(project.prompts, 'story.style', '自定义风格')
    expect(overridden).toEqual({ 'story.style': '自定义风格' })
    expect(project.prompts).toEqual({})
    expect(promptPresetValue({ ...project, prompts: overridden ?? {} }, 'story.style')).toBe('自定义风格')

    // 与默认值相同则删除覆盖项。
    const defaultText = PROMPT_PRESETS.find(item => item.key === 'story.style')?.default ?? ''
    expect(withPromptPreset(overridden, 'story.style', defaultText)).toBeUndefined()
    expect(withoutPromptPreset(overridden, 'story.style')).toBeUndefined()
    expect(() => withoutPromptPreset(overridden, 'unknown')).toThrow('未知提示词预设')

    expect(() => withPromptPreset({}, 'unknown', 'x')).toThrow('未知提示词预设')
    expect(() => withPromptPreset({}, 'story.style', '   ')).toThrow('提示词预设不能为空')
    expect(() => withPromptPreset({}, 'story.style', 'x'.repeat(4001))).toThrow('不能超过 4000 字')
  })

  it('builds orientation, image size and media prompts', () => {
    expect(orientationOf('16:9')).toBe('横屏 16:9')
    expect(orientationOf('9:16')).toBe('竖屏 9:16')
    expect(orientationOf('')).toBe('竖屏 9:16')
    expect(imageSizeFor('16:9')).toBe('1536x1024')
    expect(imageSizeFor('1:1')).toBe('1024x1024')
    expect(imageSizeFor('9:16')).toBe('1024x1536')
    const project = {
      id: 'p', title: '项目',
      style: { aspectRatio: '9:16', targetEpisodes: 12, targetBeats: 18, genre: '', tone: '' },
      prompts: { 'firstFrame.style': '自定义首帧', 'video.style': '自定义视频' },
    } as never
    const image = buildImagePrompt(project, { scene: '雨夜街道', action: '奔跑', characters: ['甲'] })
    expect(image).toContain('雨夜街道')
    expect(image).toContain('奔跑')
    expect(image).toContain('自定义首帧')
    const video = buildVideoPrompt(project, { action: '镜头推进' })
    expect(video).toContain('镜头推进')
    expect(video).toContain('自定义视频')
  })
})

describe('creation story prompts and actions', () => {
  it('builds story and script prompts and reads episodes by index', async () => {
    const creation = await CreationService.create()
    const project = await creation.createProject({ title: '故事', source: '第一章 雨夜\n内容' })
    expect(storyPromptFor(project, 1).user).toContain('第 1 集')
    expect(storyPromptFor(project, 1).system).toContain('影视总编剧')
    expect(scriptPromptFor(project, 1).user).toContain('请写 18 个 beat')
    expect(scriptPromptFor(project, 1).system).toContain('分镜编剧')
  })

  it('reads and saves prompt presets through dailyAction and saves overrides to the project', async () => {
    const creation = await CreationService.create()
    const service = serviceWith(creation)
    await creation.createProject({ title: '预设项目' })

    const listed = await dailyAction(service, 'GET', 'creation/prompts', {}, new URLSearchParams('id=预设项目')) as {
      items: Array<{ key: string; value: string; isOverridden: boolean }>
    }
    expect(listed.items.find(item => item.key === 'script.style')?.isOverridden).toBe(false)

    const saved = await dailyAction(service, 'POST', 'creation/prompts/save', {
      id: '预设项目', key: 'script.style', value: '只写对白',
    }, new URLSearchParams()) as { items: Array<{ key: string; value: string; isOverridden: boolean }> }
    expect(saved.items.find(item => item.key === 'script.style')).toMatchObject({ value: '只写对白', isOverridden: true })

    const detail = await creation.getProject('预设项目')
    expect(detail.detail.prompts).toEqual({ 'script.style': '只写对白' })

    // reset 恢复默认。
    const reset = await dailyAction(service, 'POST', 'creation/prompts/save', {
      id: '预设项目', key: 'script.style', reset: true,
    }, new URLSearchParams()) as { items: Array<{ key: string; isOverridden: boolean }> }
    expect(reset.items.find(item => item.key === 'script.style')?.isOverridden).toBe(false)
    expect((await creation.getProject('预设项目')).detail.prompts).toBeUndefined()
  })

  it('returns story and script prompts via dailyAction', async () => {
    const creation = await CreationService.create()
    const service = serviceWith(creation)
    await creation.createProject({ title: '提示词项目', source: '第一章 起\n正文' })
    const story = await dailyAction(service, 'GET', 'creation/story/prompt', {}, new URLSearchParams('id=提示词项目&episode=1')) as {
      prompt: { system: string; user: string }
      episode: { index: number; title: string }
    }
    expect(story.episode.index).toBe(1)
    expect(story.prompt.user).toContain('第 1 集')
    const script = await dailyAction(service, 'GET', 'creation/script/prompt', {}, new URLSearchParams('id=提示词项目&episode=1')) as {
      prompt: { user: string }
    }
    expect(script.prompt.user).toContain('请写 18 个 beat')
  })

  it('generates a story through the injected host model gateway and reports when none is injected', async () => {
    const complete = vi.fn(async (_input: unknown) => '{"story":"雨夜里，他终于推开了门。","hook":"门外是谁？","notes":""}')
    const llm = { complete, json: vi.fn() } as never
    const creation = await CreationService.create({ llm })
    const service = serviceWith(creation)
    await creation.createProject({ title: '生成项目' })

    const result = await dailyAction(service, 'POST', 'creation/story/write', { id: '生成项目', episode: 1 }, new URLSearchParams()) as {
      raw: string
      prompt: { system: string; user: string }
    }
    expect(result.raw).toContain('他终于推开了门')
    const calledWith = complete.mock.calls[0]?.[0] as { system: string; maxTokens: number }
    expect(calledWith.system).toContain('影视总编剧')
    expect(calledWith.maxTokens).toBe(2000)

    const noLlm = await CreationService.create()
    await expect(dailyAction(serviceWith(noLlm), 'POST', 'creation/story/write', { id: '生成项目', episode: 1 }, new URLSearchParams()))
      .rejects.toThrow('尚未接入宿主模型网关')
  })

  it('returns unknown creation actions as undefined so dailyAction reports 接口不存在', async () => {
    const creation = await CreationService.create()
    const service = serviceWith(creation)
    await expect(dailyAction(service, 'GET', 'creation/not-exists', {}, new URLSearchParams())).rejects.toThrow('接口不存在')
    await expect(dailyAction(service, 'POST', 'creation/not-exists', {}, new URLSearchParams())).rejects.toThrow('接口不存在')
  })
})

describe('creation prompt tools', () => {
  it('lists prompts and builds story prompts through tools', async () => {
    const creation = await CreationService.create()
    await creation.createProject({ title: '工具故事', source: '第一章 起\n正文' })
    const tools = creationTools(creation)
    const prompts = toolOf(tools, 'daily_creation_prompts')
    const storyPrompt = toolOf(tools, 'daily_creation_story_prompt')
    expect(prompts.deferLoading).toBe(true)
    expect(storyPrompt.deferLoading).toBe(true)
    const listed = await prompts.execute({ id: '工具故事' }, exec) as { items: unknown[] }
    expect(listed.items.length).toBeGreaterThanOrEqual(6)
    const built = await storyPrompt.execute({ id: '工具故事', episode: 1 }, exec) as {
      storyPrompt: { system: string }
      scriptPrompt: { system: string }
    }
    expect(built.storyPrompt.system).toContain('影视总编剧')
    expect(built.scriptPrompt.system).toContain('分镜编剧')
  })
})
