import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { RpaError, RPA_ERROR_CODES, type RpaObservation } from '../src/browser/rpa/contracts.ts'
import type { DesktopRpaBackend } from '../src/browser/rpa/desktop.ts'
import { RpaService, type RpaBrowserBackend } from '../src/browser/rpa/service.ts'

const signal = new AbortController().signal

function browserBackend(): RpaBrowserBackend & { reads: number; acts: number } {
  const state = {
    reads: 0,
    acts: 0,
    capabilities: () => ({ kernelReady: true, profiles: [{ id: 'agent' }] }),
    tabs: async () => ({ items: [] }),
    read: async () => {
      state.reads += 1
      return {
        profileId: 'agent',
        targetId: 'target-1',
        page: { url: 'https://example.com/', title: 'Example', text: 'Hello' },
        elements: [{ index: 0, tag: 'button', text: 'Search', selector: '#search' }],
      }
    },
    act: async () => {
      state.acts += 1
      return { ok: true }
    },
    screenshot: async () => ({ path: '/tmp/shot.png', bytes: 1, mediaType: 'image/png' }),
  }
  return state
}

function visualObservation(): RpaObservation {
  return {
    channel: 'visual',
    target: { kind: 'desktop', app: 'Chrome', windowId: 'win-1', appHandle: 'app-1' },
    snapshotId: 'visual-1',
    appHandle: 'app-1',
    windowId: 'win-1',
    text: 'desktop tree',
    visualReady: true,
    screenshot: { path: '/tmp/desktop.png', mediaType: 'image/png', bytes: 2 },
  }
}

function desktopBackend(): DesktopRpaBackend & { acts: number } {
  const state = {
    acts: 0,
    available: () => true,
    listApps: async () => [{ id: 'chrome', displayName: 'Chrome' }],
    listWindows: async () => [{ windowId: 'win-1', title: 'Example' }],
    observe: async () => visualObservation(),
    screenshot: async () => ({ path: '/tmp/desktop.png', mediaType: 'image/png' as const, bytes: 2 }),
    act: async () => {
      state.acts += 1
      return { dispatched: true }
    },
  }
  return state
}

describe('unified RPA service', () => {
  it('observes before acting and observes the result by default', async () => {
    const browser = browserBackend()
    const desktop = desktopBackend()
    const service = new RpaService({ browser, desktop, dataDir: '/tmp/rpa' })
    const result = await service.act({ action: 'click', selector: '#search', channel: 'dom' }, { signal })
    expect(browser.reads).toBe(2)
    expect(browser.acts).toBe(1)
    expect(result.channel).toBe('dom')
    expect(result.target).toEqual({ kind: 'browser', browser: 'managed', profileId: 'agent', targetId: 'target-1' })
    expect(desktop.acts).toBe(0)
  })

  it('rejects a stale snapshot instead of acting on a new page state', async () => {
    const browser = browserBackend()
    const service = new RpaService({ browser, desktop: desktopBackend(), dataDir: '/tmp/rpa' })
    const observed = await service.observe({ channel: 'dom' }, { signal })
    const snapshotId = (observed.observation as RpaObservation).snapshotId
    await expect(service.act({ action: 'click', selector: '#search', snapshotId: snapshotId + '-old', channel: 'dom' }, { signal }))
      .rejects.toMatchObject({ code: RPA_ERROR_CODES.snapshotStale })
  })

  it('switches to visual after an explicit DOM miss', async () => {
    const browser = browserBackend()
    browser.act = async () => {
      browser.acts += 1
      throw new RpaError('No matching element.', RPA_ERROR_CODES.noMatch)
    }
    const desktop = desktopBackend()
    const service = new RpaService({ browser, desktop, dataDir: '/tmp/rpa' })
    const result = await service.act({ action: 'click', selector: '#canvas', app: 'Chrome', windowId: 'win-1' }, { signal })
    expect(result.channel).toBe('visual')
    expect(result.fallback).toBeUndefined()
    expect(desktop.acts).toBe(1)
  })

  it('auto-selects the only Chrome window when visual fallback has no explicit app', async () => {
    const browser = browserBackend()
    browser.act = async () => {
      browser.acts += 1
      throw new RpaError('No matching element.', RPA_ERROR_CODES.noMatch)
    }
    const desktop = desktopBackend()
    const service = new RpaService({ browser, desktop, dataDir: '/tmp/rpa' })
    const result = await service.act({ action: 'click', selector: '#canvas' }, { signal })
    expect(result.channel).toBe('visual')
    expect(result.target).toEqual({ kind: 'desktop', app: 'Chrome', windowId: 'win-1', appHandle: 'app-1' })
    expect(desktop.acts).toBe(1)
  })

  it('does not switch to visual for a sensitive action', async () => {
    const browser = browserBackend()
    const service = new RpaService({
      browser,
      desktop: desktopBackend(),
      dataDir: '/tmp/rpa',
      confirmSensitive: async () => false,
    })
    await expect(service.act({ action: 'click', selector: '#pay', text: '支付' }, { signal }))
      .rejects.toMatchObject({ code: RPA_ERROR_CODES.confirmationRequired })
    expect(browser.acts).toBe(0)
  })

  it('admits a managed screenshot as an image attachment', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'awbotdsh-rpa-image-'))
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const path = join(directory, 'shot.png')
    await writeFile(path, bytes)
    const browser = browserBackend()
    browser.screenshot = async () => ({ path, bytes: bytes.length, mediaType: 'image/png' })
    let saved: Uint8Array | undefined
    try {
      const service = new RpaService({
        browser,
        desktop: desktopBackend(),
        dataDir: directory,
        imageStore: {
          saveImage: async (input) => {
            saved = input.data
            return { attachmentId: 'att-1', mediaType: 'image/png', bytes: input.data.length, width: 1, height: 1 }
          },
        },
      })
      const result = await service.observe({ channel: 'dom', screenshot: true }, { signal })
      const observation = result.observation as RpaObservation
      expect(saved).toEqual(bytes)
      expect(observation.screenshot?.attachment).toMatchObject({ attachmentId: 'att-1', bytes: bytes.length })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
