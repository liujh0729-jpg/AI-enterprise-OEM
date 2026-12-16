import { describe, expect, it } from 'vitest'
import { CuaProgramDesktopBackend, type CuaProgramInvoker } from '../src/browser/rpa/desktop-program.ts'
import type { RpaObservation } from '../src/browser/rpa/contracts.ts'

const signal = new AbortController().signal

function invoker(): CuaProgramInvoker & { code: string[] } {
  const state = {
    code: [] as string[],
    available: () => true,
    run: async (code: string) => {
      state.code.push(code)
      if (code.includes('cua.listApps()')) return JSON.stringify([{ app: 'Chrome' }])
      if (code.includes('getWindows()') && !code.includes('getScreenshot()')) return JSON.stringify([{ windowId: 'win-1' }])
      return JSON.stringify({
        appHandle: 'app-1',
        windowId: 'win-1',
        windows: [{ windowId: 'win-1' }],
        tree: 'button Search',
        screenshot: { path: '/tmp/desktop.png', width: 1280, height: 720 },
      })
    },
  }
  return state
}

describe('program-mode desktop CUA', () => {
  it('resolves the app and window, reads state, and returns a screenshot', async () => {
    const fake = invoker()
    const backend = new CuaProgramDesktopBackend(fake)
    const observation = await backend.observe({ app: 'Chrome', screenshot: true }, { signal })
    expect(observation.channel).toBe('visual')
    expect(observation.target).toEqual({ kind: 'desktop', app: 'Chrome', windowId: 'win-1', appHandle: 'app-1' })
    expect(observation.screenshot).toMatchObject({ path: '/tmp/desktop.png', width: 1280, height: 720 })
    expect(fake.code[0]).toContain('cua.getApp("Chrome")')
    expect(fake.code[0]).toContain('win.getAccessibilityTree()')
  })

  it('generates a bounded coordinate click with relative coordinates', async () => {
    const fake = invoker()
    const backend = new CuaProgramDesktopBackend(fake)
    const observation: RpaObservation = {
      channel: 'visual',
      target: { kind: 'desktop', app: 'Chrome', windowId: 'win-1', appHandle: 'app-1' },
      snapshotId: 'desktop-1',
      appHandle: 'app-1',
      windowId: 'win-1',
      screenshot: { path: '/tmp/desktop.png', mediaType: 'image/png', bytes: 1, width: 1280, height: 720 },
    }
    await backend.act({ name: 'click', x: 500, y: 600, relative: true }, observation, { signal })
    expect(fake.code[0]).toContain('win.click([500, 600], { relative: true })')
  })

  it('does not let a non-desktop observation reach code generation', async () => {
    const backend = new CuaProgramDesktopBackend(invoker())
    await expect(backend.act({ name: 'click', x: 1, y: 2 }, {
      channel: 'dom',
      target: { kind: 'browser', browser: 'managed' },
      snapshotId: 'dom-1',
    }, { signal })).rejects.toMatchObject({ code: 'RPA_TARGET_INVALID' })
  })
})
