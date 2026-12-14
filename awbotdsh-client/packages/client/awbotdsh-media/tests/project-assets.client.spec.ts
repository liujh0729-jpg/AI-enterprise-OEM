import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assetMediaUrl,
  assetUploadRequest,
  fetchProjectAssetImages,
  fetchProjectOptions,
  parseProjectAssetImages,
  parseProjectOptions,
  saveProjectAsset,
} from '../src/client/editor/project-assets.ts'

/** JSON response both the helper and `readJson` accept. */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RecordedCall {
  url: string
  init: RequestInit | undefined
}

function stubFetch(responder: (url: string, init?: RequestInit) => Response): RecordedCall[] {
  const calls: RecordedCall[] = []
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init })
    return responder(input, init)
  })
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('editor project asset upload request', () => {
  it('builds a raw-body request for the existing asset upload endpoint', () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })
    const request = assetUploadRequest(blob, '封面 1.png', 'proj-1')
    const url = new URL(request.url, 'http://local')
    expect(url.pathname).toBe('/api/drama/asset-upload')
    expect(url.searchParams.get('projectId')).toBe('proj-1')
    expect(url.searchParams.has('folder')).toBe(false)
    expect(request.init.method).toBe('POST')
    expect(request.init.credentials).toBe('same-origin')
    expect(request.init.body).toBe(blob)
    const headers = request.init.headers as Record<string, string>
    expect(headers['content-type']).toBe('application/octet-stream')
    // The route decodes the header back to the display name.
    expect(decodeURIComponent(headers['x-file-name'] ?? '')).toBe('封面 1.png')
  })

  it('carries the optional folder id', () => {
    const request = assetUploadRequest(new Blob(['x']), 'a.png', ' proj-2 ', 'folder-9')
    const url = new URL(request.url, 'http://local')
    expect(url.searchParams.get('projectId')).toBe('proj-2')
    expect(url.searchParams.get('folder')).toBe('folder-9')
  })

  it('refuses a missing project or file name', () => {
    expect(() => assetUploadRequest(new Blob(['x']), 'a.png', ' ')).toThrow(/选择项目/)
    expect(() => assetUploadRequest(new Blob(['x']), '  ', 'proj')).toThrow(/文件名/)
  })
})

describe('editor project list', () => {
  it('reads ids and titles from the state payload', () => {
    const options = parseProjectOptions({
      projects: [
        { id: 'p1', title: '剧一' },
        { id: 'p2', title: '' },
        { id: 'p1', title: 'duplicate' },
        { title: 'no id' },
        'junk',
        null,
      ],
    })
    expect(options).toEqual([
      { id: 'p1', title: '剧一' },
      { id: 'p2', title: 'p2' },
    ])
  })

  it('reads an empty list for an empty or malformed payload', () => {
    expect(parseProjectOptions({ projects: [] })).toEqual([])
    expect(parseProjectOptions({})).toEqual([])
    expect(parseProjectOptions(null)).toEqual([])
  })

  it('loads the list from /api/drama/state and keeps the host error text', async () => {
    const calls = stubFetch(() => jsonResponse({ projects: [{ id: 'p1', title: 'T' }] }))
    await expect(fetchProjectOptions()).resolves.toEqual([{ id: 'p1', title: 'T' }])
    expect(calls[0]?.url).toBe('/api/drama/state')

    stubFetch(() => jsonResponse({ error: '仅宿主所有者可访问「创作」' }, 403))
    await expect(fetchProjectOptions()).rejects.toThrow(/仅宿主所有者/)
  })
})

describe('editor project image assets', () => {
  const payload = {
    library: {
      entries: [
        { id: 'u1', name: '封面', relative: 'assets/uploads/a.png', kind: 'uploads' },
        { id: 'u2', name: '文档', relative: 'assets/uploads/notes.txt', kind: 'uploads' },
        { id: 'u3', name: 'again', relative: 'assets/uploads/a.png', kind: 'uploads' },
        { id: 'u4', name: '', relative: 'references\\b.JPG', kind: 'references' },
      ],
    },
    media: {
      portraits: [{ name: '角色', relative: 'portraits/c.webp' }],
      scenes: [{ name: '场景', relative: 'scenes/s.mp4' }],
      frames: [{ name: '', relative: 'frames/f.gif' }],
      videos: [{ name: '视频', relative: 'videos/v.mp4' }],
    },
  }

  it('keeps image rows, normalizes separators and de-duplicates paths', () => {
    const images = parseProjectAssetImages(payload)
    expect(images.map(row => row.relative)).toEqual([
      'assets/uploads/a.png',
      'references/b.JPG',
      'portraits/c.webp',
      'frames/f.gif',
    ])
    expect(images[1]).toEqual({
      id: 'u4', name: 'b.JPG', relative: 'references/b.JPG', kind: 'references',
    })
    expect(images[3]?.name).toBe('f.gif')
  })

  it('returns an empty list for an empty project view', () => {
    expect(parseProjectAssetImages({ library: { entries: [] }, media: {} })).toEqual([])
    expect(parseProjectAssetImages(null)).toEqual([])
  })

  it('reads the list from /api/drama/assets with the encoded project id', async () => {
    const calls = stubFetch(() => jsonResponse(payload))
    const images = await fetchProjectAssetImages('剧 1')
    expect(calls[0]?.url).toBe(`/api/drama/assets?id=${encodeURIComponent('剧 1')}`)
    expect(images).toHaveLength(4)
    expect(await fetchProjectAssetImages(' ')).toEqual([])
  })

  it('builds same-origin media URLs for stored assets', () => {
    expect(assetMediaUrl('p 1', '/assets/uploads\\a.png')).toBe(
      `/drama-media/${encodeURIComponent('p 1')}/assets/uploads/a.png`,
    )
  })
})

describe('editor save to project assets', () => {
  it('posts the encoded blob and returns the stored asset path', async () => {
    const calls = stubFetch(() => jsonResponse({
      entry: { id: 'e1', name: '封面.png', relative: 'assets/uploads/abc.png', kind: 'uploads' },
      bytes: 42,
      channel: 'local',
    }))
    const blob = new Blob([new Uint8Array([9])], { type: 'image/png' })
    const saved = await saveProjectAsset(blob, '封面.png', 'proj-1')
    expect(calls[0]?.url).toContain('/api/drama/asset-upload?projectId=proj-1')
    expect(calls[0]?.init?.body).toBe(blob)
    expect(saved).toEqual({
      id: 'e1', name: '封面.png', relative: 'assets/uploads/abc.png', bytes: 42, channel: 'local',
    })
  })

  it('reports the host error reason when the upload fails', async () => {
    stubFetch(() => jsonResponse({ error: '请先选择项目' }, 400))
    await expect(saveProjectAsset(new Blob(['x']), 'a.png', 'proj-1')).rejects.toThrow(/请先选择项目/)
  })

  it('fails when the host response carries no asset path', async () => {
    stubFetch(() => jsonResponse({ entry: { id: 'e1' } }))
    await expect(saveProjectAsset(new Blob(['x']), 'a.png', 'proj-1')).rejects.toThrow(/资产路径/)
  })
})
