/**
 * 创作域·ComfyUI 与 AIPDDCut：配置读写、连通性探测、只读草稿列表与动作分发。
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreationService } from '../../src/creations/service.ts'
import {
  comfyuiSettingsFile, creationComfyuiAction, defaultComfyuiSettings, loadComfyuiSettings,
  normalizeComfyuiSettings, probeComfyui, saveComfyuiSettings,
} from '../../src/creations/comfyui.ts'
import {
  aipddcutRoot, creationAipddcutAction, listAipddcutDrafts,
} from '../../src/creations/aipddcut.ts'
import { defaultCreationSettings } from '../../src/creations/settings.ts'
import { removeTreeTolerant } from '../helpers/cleanup.host.ts'

let home = ''
let originHome: string | undefined

beforeEach(() => {
  originHome = process.env.DSH_HOME
  home = mkdtempSync(join(tmpdir(), 'awb-creation-studio-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (originHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originHome
  vi.unstubAllGlobals()
  await removeTreeTolerant(home)
})

const ctxOf = (service: CreationService, method: 'GET' | 'POST', action: string, body: Record<string, unknown> = {}) =>
  ({ service, method, action, body, query: new URLSearchParams() })

describe('creation ComfyUI settings', () => {
  it('writes defaults on first load and normalizes invalid values', async () => {
    const loaded = await loadComfyuiSettings()
    expect(loaded).toEqual(defaultComfyuiSettings())
    expect(comfyuiSettingsFile()).toBe(join(home, 'awbotdsh-ecosystem', 'creations', 'comfyui', 'settings.json'))

    const base = defaultComfyuiSettings()
    const normalized = normalizeComfyuiSettings({
      serverUrl: 'ftp://bad', autoConnect: 'yes', timeoutMs: 999999,
    }, base)
    expect(normalized.serverUrl).toBe(base.serverUrl)
    expect(normalized.autoConnect).toBe(base.autoConnect)
    expect(normalized.timeoutMs).toBe(120000)
    expect(normalizeComfyuiSettings({ serverUrl: 'https://comfy.example.com/', timeoutMs: 1 }, base))
      .toEqual({ serverUrl: 'https://comfy.example.com', autoConnect: true, timeoutMs: 1000 })
  })

  it('saves known fields only and keeps other values', async () => {
    const saved = await saveComfyuiSettings({ serverUrl: 'http://10.0.0.2:9000', unknown: 'x' })
    expect(saved.serverUrl).toBe('http://10.0.0.2:9000')
    expect(saved.timeoutMs).toBe(30000)
    expect(saved).not.toHaveProperty('unknown')
    const again = await loadComfyuiSettings()
    expect(again.serverUrl).toBe('http://10.0.0.2:9000')
    const partial = await saveComfyuiSettings({ autoConnect: false })
    expect(partial).toMatchObject({ serverUrl: 'http://10.0.0.2:9000', autoConnect: false })
  })

  it('probes /system_stats with timeout and reports failure without throwing', async () => {
    const okFetch = vi.fn(async () => ({ ok: true, status: 200 }))
    vi.stubGlobal('fetch', okFetch)
    expect(await probeComfyui({ serverUrl: 'http://127.0.0.1:8188', autoConnect: true, timeoutMs: 5000 }))
      .toEqual({ ok: true, serverUrl: 'http://127.0.0.1:8188', detail: 'ComfyUI 已连接' })
    expect(okFetch).toHaveBeenCalledTimes(1)
    const fetchCall = okFetch.mock.calls[0] as unknown as [string, { signal?: unknown }]
    expect(fetchCall[0]).toBe('http://127.0.0.1:8188/system_stats')
    expect(fetchCall[1].signal).toBeDefined()

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 })))
    expect(await probeComfyui({ serverUrl: 'http://127.0.0.1:8188', autoConnect: true, timeoutMs: 5000 }))
      .toEqual({ ok: false, serverUrl: 'http://127.0.0.1:8188', detail: '无法连接 ComfyUI：HTTP 503' })

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED') }))
    expect(await probeComfyui({ serverUrl: 'http://127.0.0.1:8188', autoConnect: true, timeoutMs: 5000 }))
      .toEqual({ ok: false, serverUrl: 'http://127.0.0.1:8188', detail: '无法连接 ComfyUI：ECONNREFUSED' })
  })

  it('dispatches comfyui actions through creationComfyuiAction', async () => {
    const service = await CreationService.create()
    const loaded = await creationComfyuiAction(ctxOf(service, 'GET', 'comfyui/settings')) as {
      settings: { serverUrl: string }
      file: string
    }
    expect(loaded.settings.serverUrl).toBe('http://127.0.0.1:8188')
    expect(loaded.file).toBe(comfyuiSettingsFile())

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200 })))
    expect(await creationComfyuiAction(ctxOf(service, 'GET', 'comfyui/probe'))).toMatchObject({ ok: true })
    const saved = await creationComfyuiAction(ctxOf(service, 'POST', 'comfyui/save', { timeoutMs: 15000 })) as { timeoutMs: number }
    expect(saved.timeoutMs).toBe(15000)
    expect(await creationComfyuiAction(ctxOf(service, 'GET', 'comfyui/unknown'))).toBeUndefined()
  })
})

describe('creation AIPDDCut drafts', () => {
  it('uses settings.aipddcutDir and falls back to $DSH_HOME/awbotdsh-aipddcut', async () => {
    expect(aipddcutRoot({ aipddcutDir: '' })).toBe(join(home, 'awbotdsh-aipddcut'))
    expect(aipddcutRoot({ aipddcutDir: '  ' })).toBe(join(home, 'awbotdsh-aipddcut'))
    expect(aipddcutRoot({ aipddcutDir: join(home, 'custom-cut') })).toBe(join(home, 'custom-cut'))

    const missing = await listAipddcutDrafts({ aipddcutDir: '' })
    expect(missing).toEqual({ root: join(home, 'awbotdsh-aipddcut'), exists: false, drafts: [] })

    const root = join(home, 'awbotdsh-aipddcut')
    mkdirSync(join(root, '草稿A'), { recursive: true })
    writeFileSync(join(root, '草稿A', 'project.json'), '{"a":1}', 'utf8')
    writeFileSync(join(root, 'notes.txt'), 'hello', 'utf8')
    const listed = await listAipddcutDrafts({ aipddcutDir: '' })
    expect(listed.exists).toBe(true)
    expect(listed.drafts.map(item => item.name).sort()).toEqual(['notes.txt', '草稿A'])
    expect(listed.drafts.find(item => item.name === '草稿A')?.kind).toBe('dir')
    expect(listed.drafts.find(item => item.name === 'notes.txt')?.kind).toBe('file')
    for (let index = 1; index < listed.drafts.length; index += 1) {
      expect(listed.drafts[index - 1]!.updatedAt >= listed.drafts[index]!.updatedAt).toBe(true)
    }
  })

  it('dispatches aipddcut actions and reads a custom draft directory from settings', async () => {
    const service = await CreationService.create()
    const customDir = join(home, 'custom-cut')
    mkdirSync(customDir, { recursive: true })
    writeFileSync(join(customDir, 'draft-1.json'), '{}', 'utf8')
    await service.saveSettings({ aipddcutDir: customDir })

    const drafts = await creationAipddcutAction(ctxOf(service, 'GET', 'aipddcut/drafts')) as {
      root: string
      exists: boolean
      drafts: Array<{ name: string }>
    }
    expect(drafts.root).toBe(customDir)
    expect(drafts.exists).toBe(true)
    expect(drafts.drafts.map(item => item.name)).toEqual(['draft-1.json'])
    expect(await creationAipddcutAction(ctxOf(service, 'GET', 'aipddcut/status')))
      .toEqual({ root: customDir, exists: true, count: 1 })
    expect(await creationAipddcutAction(ctxOf(service, 'POST', 'aipddcut/drafts'))).toBeUndefined()
    expect(await creationAipddcutAction(ctxOf(service, 'GET', 'aipddcut/unknown'))).toBeUndefined()
    // 默认设置不写入自定义目录。
    expect(defaultCreationSettings().aipddcutDir).toBe('')
  })
})
