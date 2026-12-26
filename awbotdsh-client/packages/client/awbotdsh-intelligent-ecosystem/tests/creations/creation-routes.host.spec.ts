/**
 * 创作域接入：`dailyAction` 的 creation/status、creation/settings、creation/save 三个动作，
 * 以及 Agent 工具 `daily_creation_settings` 的读取与保存。
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CreationService } from '../../src/creations/service.ts'
import { dailyAction } from '../../src/daily/routes.ts'
import type { DailyService } from '../../src/daily/service.ts'
import { dailyTools } from '../../src/daily/tools.ts'
import { removeTreeTolerant } from '../helpers/cleanup.host.ts'

const exec = { signal: new AbortController().signal } as never

let home = ''
let originHome: string | undefined

beforeEach(() => {
  originHome = process.env.DSH_HOME
  home = mkdtempSync(join(tmpdir(), 'awb-creation-routes-'))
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

describe('creation daily actions', () => {
  it('returns status with data root, warnings and legacy import flag', async () => {
    const creation = await CreationService.create()
    const service = serviceWith(creation)
    const status = await dailyAction(service, 'GET', 'creation/status', {}, new URLSearchParams()) as {
      root: string
      settingsFile: string
      projectsDir: string
      settings: { aspectRatio: string }
      warnings: string[]
      importedFromLegacy: boolean
    }
    expect(status.root).toBe(join(home, 'awbotdsh-ecosystem', 'creations'))
    expect(status.settingsFile).toBe(join(status.root, 'settings.json'))
    expect(status.projectsDir).toBe(join(status.root, 'projects'))
    expect(status.settings.aspectRatio).toBe('9:16')
    expect(status.warnings).toEqual([])
    expect(status.importedFromLegacy).toBe(false)
  })

  it('reads current settings and persists a saved patch', async () => {
    const creation = await CreationService.create()
    const service = serviceWith(creation)
    const before = await dailyAction(service, 'GET', 'creation/settings', {}, new URLSearchParams()) as { targetEpisodes: number }
    expect(before.targetEpisodes).toBe(12)
    const saved = await dailyAction(service, 'POST', 'creation/save', { aspectRatio: '16:9', targetEpisodes: 24 }, new URLSearchParams()) as {
      aspectRatio: string
      targetEpisodes: number
    }
    expect(saved).toMatchObject({ aspectRatio: '16:9', targetEpisodes: 24 })
    const after = await dailyAction(service, 'GET', 'creation/settings', {}, new URLSearchParams()) as { aspectRatio: string }
    expect(after.aspectRatio).toBe('16:9')
    // 重新加载（新实例）也能读到已保存的值。
    const reloaded = await CreationService.create()
    expect(reloaded.settings().aspectRatio).toBe('16:9')
  })

  it('ignores unknown fields and clamps out-of-range values', async () => {
    const creation = await CreationService.create()
    const service = serviceWith(creation)
    const saved = await dailyAction(service, 'POST', 'creation/save', {
      unknownField: 'drop-me', mediaConcurrency: 99, aspectRatio: 'nope',
    }, new URLSearchParams()) as Record<string, unknown>
    expect(saved).not.toHaveProperty('unknownField')
    expect(saved.mediaConcurrency).toBe(8)
    expect(saved.aspectRatio).toBe('9:16')
  })
})

describe('daily_creation_settings tool', () => {
  it('reads settings without arguments and saves a JSON patch', async () => {
    const creation = await CreationService.create()
    const tools = dailyTools(serviceWith(creation))
    const tool = toolOf(tools, 'daily_creation_settings')
    expect(tool.deferLoading).toBe(true)

    const current = await tool.execute({}, exec) as { aspectRatio: string }
    expect(current.aspectRatio).toBe('9:16')

    const saved = await tool.execute({ patch: JSON.stringify({ aspectRatio: '1:1', imageModel: 'img-x' }) }, exec) as {
      aspectRatio: string
      imageModel: string
    }
    expect(saved).toMatchObject({ aspectRatio: '1:1', imageModel: 'img-x' })

    const second = await tool.execute({ patch: JSON.stringify({ videoResolution: '1080p' }) }, exec) as { videoResolution: string }
    expect(second.videoResolution).toBe('1080p')
  })

  it('rejects an invalid patch string', async () => {
    const creation = await CreationService.create()
    const tools = dailyTools(serviceWith(creation))
    const tool = toolOf(tools, 'daily_creation_settings')
    await expect(tool.execute({ patch: '{bad json' }, exec)).rejects.toThrow('patch 必须是合法的 JSON 对象字符串')
    await expect(tool.execute({ patch: '[1,2]' }, exec)).rejects.toThrow('patch 必须是 JSON 对象')
  })
})

describe('daily_creation_* project tools', () => {
  it('creates, lists and reads creation projects through tools', async () => {
    const creation = await CreationService.create()
    const tools = dailyTools(serviceWith(creation))
    const create = toolOf(tools, 'daily_creation_create')
    const list = toolOf(tools, 'daily_creation_projects')
    const get = toolOf(tools, 'daily_creation_project')
    for (const tool of [create, list, get]) expect(tool.deferLoading).toBe(true)

    const created = await create.execute({ title: '工具项目', source: '第一章 起\n正文' }, exec) as { id: string; chapters: unknown[] }
    expect(created.id).toBe('工具项目')
    expect(created.chapters).toHaveLength(1)

    const listed = await list.execute({}, exec) as { projects: Array<{ id: string }>; warnings: string[] }
    expect(listed.projects.map(item => item.id)).toEqual(['工具项目'])
    expect(listed.warnings).toEqual([])

    const detail = await get.execute({ id: '工具项目' }, exec) as { detail: { id: string }; source: string }
    expect(detail.detail.id).toBe('工具项目')
    expect(detail.source).toContain('正文')
  })
})

describe('DailyService creation fallback', () => {
  it('uses an in-memory empty CreationService when no creation is injected', () => {
    const empty = CreationService.empty()
    expect(empty.settings().aspectRatio).toBe('9:16')
    expect(empty.importedFromLegacy()).toBe(false)
    expect(empty.warnings()).toEqual([])
  })
})

