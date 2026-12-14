/**
 * Product-name projection of an AWBotDSH client build.
 *
 * The build profile selects release metadata (commit, version, official or
 * local channel), never the product name: signed, unsigned, and
 * `--profile local` builds all title themselves AWBotDSH. The local-build
 * marker stays a secondary identifier — the version badge beside the name —
 * and the explicit `DSH_CLIENT_TITLE` override remains available for a
 * differently branded artifact (the official DSH release).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_CLIENT_TITLE, documentTitleHtml, resolveClientTitle } from '../scripts/client-title.ts'

const sourceDocument = readFileSync(new URL('../index.html', import.meta.url), 'utf8')

describe('AWBotDSH build title', () => {
  it('names the AWBotDSH product for release, unsigned, and local builds', () => {
    expect(DEFAULT_CLIENT_TITLE).toBe('AWBotDSH')
    expect(resolveClientTitle({})).toBe('AWBotDSH')
    expect(resolveClientTitle({ DSH_CLIENT_BUILD_PROFILE: 'local' })).toBe('AWBotDSH')
    expect(resolveClientTitle({ DSH_CLIENT_BUILD_PROFILE: 'local', DSH_CLIENT_GIT_DIRTY: 'true' })).toBe('AWBotDSH')
    expect(resolveClientTitle({ DSH_CLIENT_BUILD_PROFILE: 'official' })).toBe('AWBotDSH')
  })

  it('keeps an explicit title override for a differently branded artifact', () => {
    expect(resolveClientTitle({ DSH_CLIENT_TITLE: 'DeepSeek Harness' })).toBe('DeepSeek Harness')
    expect(resolveClientTitle({ DSH_CLIENT_BUILD_PROFILE: 'official', DSH_CLIENT_TITLE: 'DeepSeek Harness' }))
      .toBe('DeepSeek Harness')
  })

  it('ships the product name in the source document', () => {
    expect(sourceDocument).toContain('<title>AWBotDSH</title>')
  })

  it('projects the resolved title into the document title element', () => {
    expect(documentTitleHtml(sourceDocument, resolveClientTitle({}))).toContain('<title>AWBotDSH</title>')
    expect(documentTitleHtml(sourceDocument, 'DeepSeek Harness')).toContain('<title>DeepSeek Harness</title>')
    expect(documentTitleHtml(sourceDocument, 'A & B <c>')).toContain('<title>A &amp; B &lt;c&gt;</title>')
    expect(() => documentTitleHtml('<html></html>', 'AWBotDSH')).toThrow(/title element/u)
  })
})

describe('local-build badge copy', () => {
  it('keeps the product name in the local-build label of every shipped locale', () => {
    for (const locale of ['en', 'zh', 'ja', 'de', 'es', 'fr', 'pt', 'ru']) {
      const source = readFileSync(
        new URL(`../../../packages/client/locale/src/locales/${locale}.ts`, import.meta.url), 'utf8')
      const copy = source.match(/'brand\.localBuild': '([^']*)'/u)?.[1]
      expect(copy, locale).toBeDefined()
      expect(copy, locale).toContain('AWBotDSH')
    }
  })
})
