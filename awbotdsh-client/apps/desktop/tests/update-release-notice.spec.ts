import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { MessageBoxOptions } from 'electron'

const native = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const notices: TestNotice[] = []
  class TestNotice extends EventEmitter {
    static isSupported = vi.fn(() => true)
    show = vi.fn()
    constructor(readonly options: unknown) { super(); notices.push(this) }
  }
  return { notices, TestNotice, version: '0.2.3', copied: [] as string[], shellOpened: [] as string[] }
})

vi.mock('electron', () => ({
  app: { getVersion: () => native.version },
  clipboard: { writeText: (text: string) => { native.copied.push(text) } },
  dialog: { showMessageBox: async () => ({ response: 0, checkboxChecked: false }) },
  shell: { openExternal: async (url: string) => { native.shellOpened.push(url) } },
  Notification: native.TestNotice,
}))

const { RELEASE_NOTICE_INTERVAL_MS, DesktopReleaseNotice } = await import('../src/update-release-notice.ts')
const { resolveDesktopLocale } = await import('../src/locale.ts')

const repository = 'liujh0729-jpg/AI-enterprise-OEM'
const apiUrl = `https://api.github.com/repos/${repository}/releases/latest`
const pageUrl = `https://github.com/${repository}/releases/tag/v1.8.0`
const assetUrl = (name: string) => `https://github.com/${repository}/releases/download/v1.8.0/${name}`

/** The address the check asked for, whatever form fetch received it in. */
function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

function releaseBody(names: readonly string[], notes?: string): string {
  return JSON.stringify({ tag_name: 'v1.8.0', html_url: pageUrl,
    ...(notes === undefined ? {} : { body: notes }),
    assets: names.map(name => ({ name, size: 4_096, browser_download_url: assetUrl(name) })) })
}

/** One notice over a throwaway directory, with the dialog answer and the clock under test control. */
async function fixture(names: readonly string[], options: {
  readonly fetchImpl?: typeof fetch
  readonly markerDirectory?: string
  readonly notes?: string
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'desktop-release-notice-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const extensionRoot = join(root, 'bundled-extensions')
  const prompts: MessageBoxOptions[] = []
  const opened: string[] = []
  const requests: string[] = []
  let clock = 1_000_000
  // A dialog nobody answers keeps the notice inert: no index resolves to an action.
  let response = 99
  native.copied.length = 0
  native.shellOpened.length = 0
  native.notices.length = 0
  const notice = new DesktopReleaseNotice({
    enabled: () => true,
    locale: () => resolveDesktopLocale('en'),
    repository,
    extensionRoots: [extensionRoot],
    markerDirectory: options.markerDirectory ?? join(root, 'markers'),
    now: () => clock,
    fetchImpl: options.fetchImpl ?? (async (input) => {
      requests.push(requestUrl(input))
      return new Response(releaseBody(names, options.notes), { status: 200, headers: { 'content-type': 'application/json' } })
    }),
    show: async (dialogOptions) => {
      prompts.push(dialogOptions)
      return { response, checkboxChecked: false }
    },
    open: async (url) => { opened.push(url) },
  })
  /** Write one bundled extension's manifest; an omitted version leaves unusable JSON behind. */
  async function withExtension(directory: string, version: string | undefined): Promise<void> {
    await mkdir(join(extensionRoot, directory), { recursive: true })
    await writeFile(join(extensionRoot, directory, 'manifest.json'),
      version === undefined ? '{ not json' : JSON.stringify({ version }), 'utf8')
  }
  return { notice, prompts, opened, requests, extensionRoot, withExtension,
    answerWith: (value: number) => { response = value },
    advance: (ms: number) => { clock += ms },
    markFile: (version: string) => join(root, 'markers', `release-notice-${version}`) }
}

beforeEach(() => { native.version = '0.2.3' })
afterEach(() => { vi.clearAllMocks() })

it('asks nothing of the network when a packaged updater feed answers checks', async () => {
  const requests: string[] = []
  const notice = new DesktopReleaseNotice({
    enabled: () => false,
    locale: () => resolveDesktopLocale('en'),
    repository,
    extensionRoots: [],
    markerDirectory: 'unused',
    fetchImpl: async (input) => { requests.push(requestUrl(input)); return new Response('{}', { status: 200 }) },
    show: async () => ({ response: 0, checkboxChecked: false }),
  })
  await notice.checkManual()
  await notice.checkAutomatic()
  expect(requests).toEqual([])
})

it('offers the release page when the repository cannot be reached', async () => {
  const f = await fixture([], { fetchImpl: async () => { throw new Error('ENOTFOUND') } })
  f.answerWith(0)
  await f.notice.checkManual()
  expect(f.prompts[0]).toMatchObject({ type: 'warning', title: 'Check for Updates',
    message: 'Could not reach the release repository. Check your connection, then try again.',
    buttons: ['Open release page', 'Later'], cancelId: 1 })
  expect(f.opened).toEqual([`https://github.com/${repository}/releases`])
})

it('reports the installed version when no published asset is newer', async () => {
  const f = await fixture(['AWBotDSH-0.2.3-win-x64-unsigned.exe'])
  await f.notice.checkManual()
  expect(f.prompts[0]).toMatchObject({ message: 'You’re up to date!', detail: 'Current version: 0.2.3',
    buttons: ['OK'], cancelId: 0 })
  expect(f.opened).toEqual([])
})

it('lists every newer component and acts on the chosen button', async () => {
  native.version = '0.2.2-rc.5'
  const f = await fixture(['AWBotDSH-0.2.2-rc.5-win-x64.exe', 'AWBotDSH-0.3.0-win-x64.exe',
    'aipdd-enterprise-v1.6.0.zip', 'aipdd-enterprise-v1.7.0.zip'])
  await f.withExtension('aipdd-enterprise', '1.6.0')
  await f.notice.checkManual()
  expect(f.requests).toEqual([apiUrl])
  expect(f.prompts[0]).toMatchObject({ message: 'New versions are available to download',
    detail: 'AWBotDSH: 0.2.2-rc.5 → 0.3.0\nEnterprise browser plugin: 1.6.0 → 1.7.0\n\nRelease notes are not included in this update.',
    buttons: ['Download update', 'Copy download link', 'Open release page', 'Later'], defaultId: 0, cancelId: 3 })
  f.answerWith(0)
  await f.notice.checkManual()
  expect(f.opened.at(-1)).toBe(assetUrl('AWBotDSH-0.3.0-win-x64.exe'))
  f.answerWith(1)
  await f.notice.checkManual()
  expect(native.copied.at(-1)).toBe([assetUrl('AWBotDSH-0.3.0-win-x64.exe'),
    assetUrl('aipdd-enterprise-v1.7.0.zip')].join('\n'))
  f.answerWith(2)
  await f.notice.checkManual()
  expect(f.opened.at(-1)).toBe(pageUrl)
})

it('offers copying and the release page when only an extension is newer', async () => {
  const f = await fixture(['AWBotDSH-0.2.3-win-x64.exe', 'aipdd-enterprise-v1.2.0.zip'])
  await f.withExtension('aipdd-enterprise', '1.0.0')
  await f.notice.checkManual()
  expect(f.prompts[0]).toMatchObject({
    detail: 'Enterprise browser plugin: 1.0.0 → 1.2.0\n\nRelease notes are not included in this update.',
    buttons: ['Copy download link', 'Open release page', 'Later'], cancelId: 2 })
  f.answerWith(0)
  await f.notice.checkManual()
  expect(native.copied).toEqual([assetUrl('aipdd-enterprise-v1.2.0.zip')])
  expect(f.opened).toEqual([])
})

it('ignores an extension whose manifest cannot be read', async () => {
  const f = await fixture(['AWBotDSH-0.2.3-win-x64.exe', 'aipdd-enterprise-v1.7.0.zip'])
  await f.withExtension('aipdd-enterprise', undefined)
  await f.notice.checkManual()
  expect(f.prompts[0]).toMatchObject({ message: 'You’re up to date!' })
})

it('shows the published release-note summary alongside the release page link', async () => {
  const f = await fixture(['AWBotDSH-0.3.0-win-x64.exe'], { notes: '  Fixed startup crashes.\r\nImproved download recovery.' })
  f.answerWith(2)
  await f.notice.checkManual()
  expect(f.prompts[0]).toMatchObject({
    detail: 'AWBotDSH: 0.2.3 → 0.3.0\n\nWhat’s new\nFixed startup crashes.\nImproved download recovery.',
    buttons: ['Download update', 'Copy download link', 'Open release page', 'Later'],
  })
  expect(f.opened).toEqual([pageUrl])
})

it('truncates a long release-note summary and includes it in the update notification', async () => {
  const f = await fixture(['AWBotDSH-0.4.0-win-x64.exe'], { notes: 'x'.repeat(700) })
  await f.notice.checkAutomatic()
  expect(native.notices[0]?.options).toEqual({ title: 'AWBotDSH Update',
    body: `New version available: 0.4.0\n${'x'.repeat(600)}…`, silent: true })
})

it('reminds once per published client version and then waits out the interval', async () => {
  const f = await fixture(['AWBotDSH-0.4.0-win-x64.exe'])
  await f.notice.checkAutomatic()
  expect(f.requests).toEqual([apiUrl])
  expect(native.notices[0]?.options).toEqual({ title: 'AWBotDSH Update',
    body: 'New version available: 0.4.0', silent: true })
  expect(existsSync(f.markFile('0.4.0'))).toBe(true)
  await f.notice.checkAutomatic()
  expect(f.requests).toHaveLength(1)
  f.advance(RELEASE_NOTICE_INTERVAL_MS)
  await f.notice.checkAutomatic()
  expect(f.requests).toHaveLength(2)
  expect(native.notices).toHaveLength(1)
  native.notices[0]?.emit('click')
  expect(f.opened).toEqual([assetUrl('AWBotDSH-0.4.0-win-x64.exe')])
})

it('does not repeat a reminder that an earlier run already recorded', async () => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-release-marker-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const markerDirectory = join(root, 'markers')
  const names = ['AWBotDSH-0.4.0-win-x64.exe']
  const first = await fixture(names, { markerDirectory })
  await first.notice.checkAutomatic()
  expect(existsSync(join(markerDirectory, 'release-notice-0.4.0'))).toBe(true)
  const second = await fixture(names, { markerDirectory })
  await second.notice.checkAutomatic()
  expect(native.notices).toHaveLength(0)
})
