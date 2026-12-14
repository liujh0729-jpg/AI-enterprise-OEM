import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  describeAiModel,
  fetchHostModelCatalog,
  NO_MODEL_DEFAULTS,
  type HostModelCatalog,
  type ImageModelCatalog,
} from '../src/client/editor/ai.ts'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

const IMAGE_CATALOG: ImageModelCatalog = {
  image: [
    { id: 'flux-1.1', name: 'Flux 1.1' },
    { id: 'seedream-3', name: 'Seedream 3' },
  ],
  defaults: { image: 'seedream-3' },
}

const HOST_CATALOG: HostModelCatalog = {
  providers: [
    { id: 'aipdd', name: 'AIPDD 网关', models: [{ id: 'flux-1.1', name: 'Flux 1.1' }] },
    { id: 'volc', name: '火山方舟', models: [{ id: 'seedream-3', name: 'Seedream 3' }] },
  ],
  defaultSelection: { provider: 'aipdd', model: 'flux-1.1' },
}

describe('editor AI model reporting', () => {
  it('reports an explicit pick with the channel that serves it', () => {
    const info = describeAiModel({
      explicit: 'seedream-3',
      imageCatalog: IMAGE_CATALOG,
      defaults: { creation: 'flux-1.1', host: '' },
      hostCatalog: HOST_CATALOG,
    })
    expect(info).toEqual({
      model: 'seedream-3', modelName: 'Seedream 3', provider: '火山方舟', source: 'picked',
    })
  })

  it('falls back creation → host → catalog default', () => {
    const creation = describeAiModel({
      explicit: '',
      imageCatalog: IMAGE_CATALOG,
      defaults: { creation: 'flux-1.1', host: 'seedream-3' },
      hostCatalog: HOST_CATALOG,
    })
    expect(creation.source).toBe('creation')
    expect(creation.provider).toBe('AIPDD 网关')

    const host = describeAiModel({
      explicit: '',
      imageCatalog: IMAGE_CATALOG,
      defaults: { creation: '', host: 'seedream-3' },
      hostCatalog: HOST_CATALOG,
    })
    expect(host.source).toBe('host')

    const catalog = describeAiModel({
      explicit: '',
      imageCatalog: IMAGE_CATALOG,
      defaults: NO_MODEL_DEFAULTS,
      hostCatalog: null,
    })
    expect(catalog).toEqual({ model: 'seedream-3', modelName: 'Seedream 3', provider: '', source: 'catalog' })
  })

  it('skips a stale default the catalog no longer lists', () => {
    const info = describeAiModel({
      explicit: '',
      imageCatalog: IMAGE_CATALOG,
      defaults: { creation: 'retired-model', host: '' },
      hostCatalog: HOST_CATALOG,
    })
    expect(info.source).toBe('catalog')
    expect(info.model).toBe('seedream-3')
  })

  it('reports nothing selected when no model can be resolved', () => {
    const info = describeAiModel({
      explicit: '',
      imageCatalog: {},
      defaults: NO_MODEL_DEFAULTS,
      hostCatalog: { providers: [], defaultSelection: { provider: 'aipdd', model: 'flux-1.1' } },
    })
    // 没有显式默认时不猜目录首项，也不套用默认渠道名：面板改为提示去设置。
    expect(info).toEqual({ model: '', modelName: '', provider: '', source: 'auto' })
  })

  it('never picks the first catalog entry for the user', () => {
    const info = describeAiModel({
      explicit: '',
      imageCatalog: IMAGE_CATALOG,
      defaults: NO_MODEL_DEFAULTS,
      hostCatalog: HOST_CATALOG,
    })
    // IMAGE_CATALOG 自带 defaults.image，这仍是显式默认；去掉它则必须为空。
    expect(info.source).toBe('catalog')
    const bare = describeAiModel({
      explicit: '',
      imageCatalog: { image: [{ id: 'flux-1.1', name: 'Flux 1.1' }, { id: 'seedream-3', name: 'Seedream 3' }] },
      defaults: NO_MODEL_DEFAULTS,
      hostCatalog: HOST_CATALOG,
    })
    expect(bare).toEqual({ model: '', modelName: '', provider: '', source: 'auto' })
  })

  it('reads the host model directory', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse({
      providers: [{ id: 'volc', name: '火山方舟', models: [{ id: 'seedream-3' }, { id: '', name: 'bad' }] }],
      defaultSelection: { provider: 'volc', model: 'seedream-3' },
    }))
    const catalog = await fetchHostModelCatalog()
    expect(catalog).toEqual({
      providers: [{ id: 'volc', name: '火山方舟', models: [{ id: 'seedream-3', name: 'seedream-3' }] }],
      defaultSelection: { provider: 'volc', model: 'seedream-3' },
    })
  })

  it('reads an unreachable catalog as null so the panel keeps the settings default', async () => {
    vi.stubGlobal('fetch', async () => jsonResponse({ error: '仅宿主所有者可访问' }, 403))
    expect(await fetchHostModelCatalog()).toBeNull()
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch') })
    expect(await fetchHostModelCatalog()).toBeNull()
  })
})
