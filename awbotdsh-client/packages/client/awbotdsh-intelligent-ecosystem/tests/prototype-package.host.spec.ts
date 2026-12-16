import { describe, expect, it } from 'vitest'
import { packPackage, readPackage, PACKAGE_DOC, PACKAGE_INDEX } from '../src/daily/prototype/package.ts'
import type { RenderAsset } from '../src/daily/prototype/render.ts'
import { newDoc } from '../src/daily/prototype/validate.ts'
import { readZip, writeZip } from '../src/daily/mindmap/xmind/zip.ts'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const assetName = `${'a'.repeat(64)}.png`

function sampleDoc(): ReturnType<typeof newDoc> {
  const doc = newDoc('Package')
  const page = doc.pages[0]!
  page.nodes.push({ id: 'n1', type: 'rect', x: 10, y: 20, w: 120, h: 40, text: 'Hello' })
  doc.assets[assetName] = { sha256: 'a'.repeat(64), ext: 'png', bytes: png.byteLength }
  return doc
}

const lookup = (id: string): RenderAsset | undefined =>
  id === assetName ? { bytes: png, mime: 'image/png' } : undefined

describe('HTML package round trip', () => {
  it('packs index.html, prototype.json, assets and reads the same document back', () => {
    const doc = sampleDoc()
    const zipBytes = packPackage(doc, lookup)
    const entries = readZip(zipBytes)
    expect(entries.names).toContain(PACKAGE_INDEX)
    expect(entries.names).toContain(PACKAGE_DOC)
    expect(entries.names).toContain(`assets/${assetName}`)
    expect(Buffer.from(entries.files.get(PACKAGE_INDEX)!).toString('utf8')).toContain('data-page-id')

    const result = readPackage(zipBytes, { id: 'restored' })
    expect(result.doc.id).toBe('restored')
    expect(result.doc.title).toBe('Package')
    expect(result.doc.pages[0]?.nodes[0]?.text).toBe('Hello')
    expect(result.assets.get(assetName)?.mime).toBe('image/png')
    expect(Array.from(result.assets.get(assetName)?.bytes ?? [])).toEqual(Array.from(png))
  })

  it('applies a title override and rejects packages without prototype.json', () => {
    const zipBytes = packPackage(sampleDoc(), lookup)
    expect(readPackage(zipBytes, { id: 'x', title: 'Renamed' }).doc.title).toBe('Renamed')

    const bare = writeZip([{ name: 'index.html', data: Buffer.from('<html></html>', 'utf8') }])
    expect(() => readPackage(bare, { id: 'y' })).toThrow(/prototype\.json/u)
  })
})
