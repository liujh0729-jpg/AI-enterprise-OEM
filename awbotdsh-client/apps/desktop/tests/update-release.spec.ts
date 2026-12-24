import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RELEASE_REPOSITORY,
  checkLatestRelease,
  parseLatestRelease,
  releaseApiUrl,
  releaseNotesSummary,
  releaseRepository,
  releaseUpdates,
} from '../src/update-release.ts'

const repository = DEFAULT_RELEASE_REPOSITORY

function asset(name: string, size = 1_024) {
  return { name, size, browser_download_url: `https://github.com/${repository}/releases/download/v1.8.0/${name}`,
    label: 'AWBotDSH Windows installer' }
}

const document = {
  tag_name: 'v1.8.0',
  html_url: `https://github.com/${repository}/releases/tag/v1.8.0`,
  assets: [
    asset('AWBotDSH-0.2.3-win-x64.exe'),
    asset('AWBotDSH-0.2.2-rc.5-win-x64-unsigned.exe'),
    asset('aipdd-enterprise-v1.7.0.zip'),
    asset('AWBot-1.1.0-arm64.apk'),
    asset('SHA256SUMS'),
  ],
}

describe('release repository', () => {
  it('keeps the AWBotDSH repository when the manifest sealed none', () => {
    expect(releaseRepository({ name: 'dsh-desktop' })).toBe(DEFAULT_RELEASE_REPOSITORY)
  })

  it('honors the repository sealed into the packaged manifest', () => {
    expect(releaseRepository({ awbotdshReleaseRepository: 'acme/awbotdsh-releases' })).toBe('acme/awbotdsh-releases')
  })

  it.each(['', 'acme', 'acme/two/parts', 7, {}])('rejects an invalid packaged repository: %s', (value) => {
    expect(() => releaseRepository({ awbotdshReleaseRepository: value })).toThrow(/invalid packaged release repository/u)
  })

  it('builds the public metadata address and rejects an invalid repository', () => {
    expect(releaseApiUrl(repository)).toBe(`https://api.github.com/repos/${repository}/releases/latest`)
    expect(() => releaseApiUrl('../escape')).toThrow(/invalid release repository/u)
  })
})

describe('latest release parsing', () => {
  it('reduces a GitHub release document to tag, page, and assets', () => {
    const release = parseLatestRelease(document)
    expect(release).toBeDefined()
    expect(release?.tag).toBe('v1.8.0')
    expect(release?.pageUrl).toBe(`https://github.com/${repository}/releases/tag/v1.8.0`)
    expect(release?.assets.map(item => item.name)).toEqual([
      'AWBotDSH-0.2.3-win-x64.exe', 'AWBotDSH-0.2.2-rc.5-win-x64-unsigned.exe',
      'aipdd-enterprise-v1.7.0.zip', 'AWBot-1.1.0-arm64.apk', 'SHA256SUMS',
    ])
    expect(release?.assets[0]?.downloadUrl).toBe(`https://github.com/${repository}/releases/download/v1.8.0/AWBotDSH-0.2.3-win-x64.exe`)
  })

  it('keeps the published release-note body and ignores an empty or non-string body', () => {
    expect(parseLatestRelease({ ...document, body: '  Fixed startup.\r\nImproved updates.  ' })?.releaseNotes)
      .toBe('Fixed startup.\nImproved updates.')
    expect(parseLatestRelease({ ...document, body: '' })?.releaseNotes).toBeUndefined()
    expect(parseLatestRelease({ ...document, body: null })?.releaseNotes).toBeUndefined()
    expect(parseLatestRelease({ ...document, body: ['not', 'text'] })?.releaseNotes).toBeUndefined()
  })

  it('summarizes long release notes without breaking the dialog budget', () => {
    expect(releaseNotesSummary(undefined)).toBeUndefined()
    expect(releaseNotesSummary('  ')).toBeUndefined()
    expect(releaseNotesSummary('Short notes')).toBe('Short notes')
    expect(releaseNotesSummary('x'.repeat(1_000), 100)).toBe(`${'x'.repeat(100)}…`)
  })

  it('treats a missing or non-numeric size as unknown', () => {
    const release = parseLatestRelease({ ...document, assets: [{ name: 'AWBotDSH-0.2.3-win-x64.exe',
      browser_download_url: `https://github.com/${repository}/releases/download/v1.8.0/AWBotDSH-0.2.3-win-x64.exe`, size: -1 }] })
    expect(release?.assets[0]?.size).toBe(0)
  })

  it.each([
    undefined,
    null,
    'v1.8.0',
    [],
    { tag_name: '', html_url: `https://github.com/${repository}/releases/tag/v1.8.0`, assets: [] },
    { tag_name: 'v1.8.0', html_url: 'http://github.com/x/y/releases/tag/v1.8.0', assets: [] },
    { tag_name: 'v1.8.0', html_url: `https://example.com/${repository}/releases/tag/v1.8.0`, assets: [] },
    { tag_name: 'v1.8.0', html_url: `https://github.com/${repository}/releases/tag/v1.8.0` },
    { tag_name: 'v1.8.0', html_url: `https://github.com/${repository}/releases/tag/v1.8.0`, assets: [{ name: '../escape',
      browser_download_url: `https://github.com/${repository}/releases/download/v1.8.0/x.zip` }] },
    { tag_name: 'v1.8.0', html_url: `https://github.com/${repository}/releases/tag/v1.8.0`, assets: [{ name: 'x.zip',
      browser_download_url: 'https://objects.example.com/x.zip' }] },
    { tag_name: 'v1.8.0', html_url: `https://github.com/${repository}/releases/tag/v1.8.0`,
      assets: Array.from({ length: 101 }, () => asset('AWBotDSH-0.2.3-win-x64.exe')) },
  ])('rejects a document that is not a usable release: %s', (value) => {
    expect(parseLatestRelease(value)).toBeUndefined()
  })
})

describe('release updates', () => {
  const release = parseLatestRelease(document)!

  it('reports the newest Windows installer above the installed prerelease', () => {
    const updates = releaseUpdates(release, { client: '0.2.2-rc.5' }, 'win32')
    expect(updates).toEqual([{ id: 'client', version: '0.2.3',
      downloadUrl: `https://github.com/${repository}/releases/download/v1.8.0/AWBotDSH-0.2.3-win-x64.exe`,
      pageUrl: `https://github.com/${repository}/releases/tag/v1.8.0`, size: 1_024 }])
  })

  it('reports nothing once the installed installer matches the newest asset', () => {
    expect(releaseUpdates(release, { client: '0.2.3' }, 'win32')).toEqual([])
  })

  it('lists an extension package newer than its bundled manifest version', () => {
    const updates = releaseUpdates(release, { client: '0.2.3', enterprise: '1.6.0' }, 'win32')
    expect(updates.map(update => [update.id, update.version])).toEqual([['enterprise', '1.7.0']])
  })

  it('accepts a four-part Chrome manifest version', () => {
    const withAutoma = parseLatestRelease({ ...document,
      assets: [...document.assets, asset('aipdd-enterprise-v1.31.0.zip')] })!
    expect(releaseUpdates(withAutoma, { enterprise: '1.30.02' }, 'win32')
      .map(update => [update.id, update.version])).toEqual([['enterprise', '1.31.0']])
  })

  it('skips a surface whose installed version is unknown', () => {
    expect(releaseUpdates(release, {}, 'win32')).toEqual([])
    expect(releaseUpdates(release, { client: undefined, enterprise: 'not a version' }, 'win32')).toEqual([])
  })

  it('matches a macOS disk image without an architecture suffix', () => {
    const mac = parseLatestRelease({ ...document, assets: [asset('AWBotDSH-0.2.3.dmg')] })!
    expect(releaseUpdates(mac, { client: '0.2.2' }, 'darwin').map(update => update.version)).toEqual(['0.2.3'])
  })

  it('ignores releases with no installer for the running platform', () => {
    const windowsOnly = parseLatestRelease({ ...document, assets: [asset('AWBotDSH-0.2.3-win-x64.exe')] })!
    expect(releaseUpdates(windowsOnly, { client: '0.2.2' }, 'darwin')).toEqual([])
  })
})

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/vnd.github+json' } })
}

/** The address the check asked for, whatever form fetch received it in. */
function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

describe('release check', () => {
  it('returns the release the repository answers with', async () => {
    const requests: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      requests.push(requestUrl(input))
      return answer(200, document)
    }
    expect(await checkLatestRelease(repository, fetchImpl)).toEqual({ kind: 'release',
      release: parseLatestRelease(document) })
    expect(requests).toEqual([`https://api.github.com/repos/${repository}/releases/latest`])
  })

  it('distinguishes an unpublished repository from a rejected or unusable answer', async () => {
    const cases = [
      [404, { message: 'Not Found' }, 'no-release'],
      [403, { message: 'rate limit' }, 'response'],
      [500, { message: 'boom' }, 'response'],
      [200, { tag_name: 'v1.8.0' }, 'response'],
    ] as const
    for (const [status, body, reason] of cases) {
      expect(await checkLatestRelease(repository, async () => answer(status, body))).toEqual({ kind: 'failure', reason })
    }
  })

  it('reports an unreachable repository as a network failure', async () => {
    expect(await checkLatestRelease(repository, async () => { throw new Error('ENOTFOUND') }))
      .toEqual({ kind: 'failure', reason: 'network' })
  })
})
