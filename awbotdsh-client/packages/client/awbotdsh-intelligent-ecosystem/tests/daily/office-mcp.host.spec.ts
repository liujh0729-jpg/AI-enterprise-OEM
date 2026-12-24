import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_MCP_TOOLS, callBuiltinMcpTool } from '../../src/mcp-builtin.ts'
import { OFFICE_MCP_BRIDGE_PATH, OFFICE_MCP_TOOLS, callOfficeMcpTool, registerOfficeMcpBridge } from '../../src/office-mcp.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.AWBOT_ECOSYSTEM_BRIDGE_URL
  delete process.env.AWBOT_ECOSYSTEM_BRIDGE_TOKEN
})

describe('office MCP tools', () => {
  it('declares unique tools for all melted Office, PDF, convert and Superpowers capabilities', () => {
    const names = OFFICE_MCP_TOOLS.map(tool => tool.name)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toEqual(expect.arrayContaining([
      'office_word_format', 'office_word_less_ai_tone', 'office_word_toc', 'office_word_comment',
      'office_word_revisions', 'office_word_properties', 'office_word_mail_merge',
      'office_excel_validation', 'office_excel_filter', 'office_excel_chart', 'office_excel_pivot', 'office_excel_comment',
      'office_ppt_check', 'office_ppt_fix', 'office_ppt_master', 'office_ppt_chart', 'office_ppt_animation',
      'office_pdf_convert', 'office_pdf_manage', 'office_convert_file', 'office_search', 'office_ask', 'office_code_superpowers',
    ]))
    expect(BUILTIN_MCP_TOOLS.map(tool => tool.name)).toEqual(expect.arrayContaining(names))
  })

  it('dispatches calls to the live DailyService', async () => {
    const calls: string[] = []
    const daily = {
      word: {
        list: () => { calls.push('word.list'); return [{ id: 1, title: '文档' }] },
        format: async (id: number, options: unknown) => { calls.push(`word.format:${id}`); return { doc: { id }, options } },
        rewriteAiTone: async (id: number, options: unknown) => { calls.push(`word.aiTone:${id}`); return { doc: { id }, options } },
      },
      excel: { check: (id: number) => { calls.push(`excel.check:${id}`); return { issues: [], counts: { error: 0, warning: 0, info: 0 } } } },
      pdf: { createBlank: async (input: { name?: string }) => { calls.push('pdf.createBlank'); return { id: 2, name: input.name ?? '' } } },
      convert: { convert: async (job: unknown) => { calls.push('convert'); return { ok: true, job } } },
      code: { superpowersSkills: () => { calls.push('code.skills'); return [{ id: 'test-driven-development' }] } },
      searchOffice: async (options: { query: string }) => { calls.push(`search:${options.query}`); return { query: options.query, total: 0, items: [] } },
      askOffice: async (options: { question: string }) => { calls.push(`ask:${options.question}`); return { question: options.question, answer: 'a', citations: [], sources: [], matched: 0 } },
    } as never

    expect(await callOfficeMcpTool(daily, 'office_word_list', {})).toEqual([{ id: 1, title: '文档' }])
    await callOfficeMcpTool(daily, 'office_word_format', { id: 1, preset: 'report' })
    await callOfficeMcpTool(daily, 'office_word_less_ai_tone', { id: 1, action: 'rewrite' })
    expect(await callOfficeMcpTool(daily, 'office_excel_check', { id: 3 })).toMatchObject({ issues: [] })
    expect(await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'create_blank', name: '空白.pdf' })).toEqual({ id: 2, name: '空白.pdf' })
    await callOfficeMcpTool(daily, 'office_convert_file', { name: 'a.md', to: 'docx', base64: 'YQ==' })
    expect(await callOfficeMcpTool(daily, 'office_code_superpowers', { action: 'skills' })).toHaveLength(1)
    expect(await callOfficeMcpTool(daily, 'office_search', { query: '年度经营' })).toMatchObject({ total: 0 })
    expect(await callOfficeMcpTool(daily, 'office_ask', { question: '营业收入多少' })).toMatchObject({ answer: 'a' })
    expect(calls).toEqual(expect.arrayContaining([
      'word.list', 'word.format:1', 'word.aiTone:1', 'excel.check:3', 'pdf.createBlank', 'convert', 'code.skills',
      'search:年度经营', 'ask:营业收入多少',
    ]))
  })

  it('dispatches the advanced PDF actions added by the PdfCraft / Stirling-PDF melt', async () => {
    const calls: string[] = []
    const daily = {
      pdf: {
        flatten: async (id: number) => { calls.push(`flatten:${id}`); return { id, fields: 1 } },
        removeAnnotations: async (id: number) => { calls.push(`annots:${id}`); return { id, removed: 2 } },
        repair: async (id: number) => { calls.push(`repair:${id}`); return { id, repaired: true } },
        removeBlankPages: async (id: number) => { calls.push(`blank:${id}`); return { id, removed: 1 } },
        booklet: async (id: number) => { calls.push(`booklet:${id}`); return { id } },
        toSinglePage: async (id: number) => { calls.push(`single:${id}`); return { id } },
        bookmarks: async (id: number) => { calls.push(`bookmarks:${id}`); return [] },
        exportImages: async (id: number, page: number) => { calls.push(`images:${id}:${page}`); return [] },
      },
    } as never
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'flatten', id: 5 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'remove_annotations', id: 5 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'repair', id: 5 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'remove_blank_pages', id: 5 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'booklet', id: 5 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'single_page', id: 5 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'bookmarks', id: 5 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'export_images', id: 5, page: 2 })
    expect(calls).toEqual(['flatten:5', 'annots:5', 'repair:5', 'blank:5', 'booklet:5', 'single:5', 'bookmarks:5', 'images:5:1'])
  })

  it('dispatches the search, export and range PDF actions', async () => {
    const calls: string[] = []
    const daily = {
      pdf: {
        find: async (id: number, query: string) => { calls.push(`find:${id}:${query}`); return [] },
        compare: async (id: number, other: number) => { calls.push(`compare:${id}:${other}`); return { sameText: true } },
        splitRanges: async (id: number, ranges: string) => { calls.push(`ranges:${id}:${ranges}`); return [] },
        toMarkdown: async (id: number) => { calls.push(`md:${id}`); return { markdown: '' } },
        toTsv: async (id: number) => { calls.push(`tsv:${id}`); return { tsv: '' } },
        toJsonl: async (id: number) => { calls.push(`jsonl:${id}`); return { jsonl: '' } },
        insertPages: async (id: number, other: number, options: { at: number }) => { calls.push(`insert:${id}:${other}:${options.at}`); return { id } },
        splitByText: async (id: number, marker: string) => { calls.push(`bytext:${id}:${marker}`); return [] },
      },
    } as never
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'find', id: 7, query: 'total' })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'compare', id: 7, otherId: 8 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'split_ranges', id: 7, ranges: '1-2' })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'to_markdown', id: 7 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'to_tsv', id: 7 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'to_jsonl', id: 7 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'insert_pages', id: 7, otherId: 9, at: 1 })
    await callOfficeMcpTool(daily, 'office_pdf_manage', { action: 'split_by_text', id: 7, marker: 'Chapter' })
    expect(calls).toEqual(['find:7:total', 'compare:7:8', 'ranges:7:1-2', 'md:7', 'tsv:7', 'jsonl:7', 'insert:7:9:1', 'bytext:7:Chapter'])
  })

  it('dispatches PPT style import/list/remove and master theme colors through MCP', async () => {
    const calls: string[] = []
    const daily = {
      ppt: {
        styles: () => { calls.push('ppt.styles'); return [{ id: 'custom-demo' }] },
        importStyleFromPptx: async (input: { bytes: Uint8Array; name?: unknown }) => {
          calls.push(`ppt.importStyle:${Buffer.from(input.bytes).toString('utf8')}:${String(input.name ?? '')}`)
          return { style: { id: 'custom-demo' } }
        },
        removeStyle: async (id: string) => { calls.push(`ppt.removeStyle:${id}`) },
        updateMaster: async (id: number, patch: Record<string, unknown>) => { calls.push(`ppt.master:${id}:${JSON.stringify(patch)}`); return { id } },
      },
    } as never
    expect(await callOfficeMcpTool(daily, 'office_ppt_style', { action: 'list' })).toEqual([{ id: 'custom-demo' }])
    await callOfficeMcpTool(daily, 'office_ppt_style', { action: 'import', base64: Buffer.from('zip-bytes').toString('base64'), name: '模板' })
    await callOfficeMcpTool(daily, 'office_ppt_style', { action: 'remove', id: 'custom-demo' })
    await callOfficeMcpTool(daily, 'office_ppt_master', { id: 3, primaryColor: '#123456', textColor: '#abcdef' })
    expect(calls).toEqual([
      'ppt.styles',
      'ppt.importStyle:zip-bytes:模板',
      'ppt.removeStyle:custom-demo',
      'ppt.master:3:{"primaryColor":"#123456","textColor":"#abcdef"}',
    ])
    await expect(callOfficeMcpTool(daily, 'office_ppt_style', { action: 'import' })).rejects.toThrow('base64')
  })

  it('registers a loopback token-protected bridge route for the builtin MCP worker', () => {
    const routes: Array<Record<string, unknown>> = []
    const effects: Array<() => void> = []
    const ctx = {
      webServer: {
        protocol: 'http:',
        host: '127.0.0.1',
        port: 1690,
        register: (route: Record<string, unknown>) => { routes.push(route); return () => undefined },
      },
      effect: (fn: () => void) => { effects.push(fn); return () => undefined },
    } as never
    const env = registerOfficeMcpBridge(ctx, {} as never)
    expect(env.AWBOT_ECOSYSTEM_BRIDGE_URL).toBe(`http://127.0.0.1:1690${OFFICE_MCP_BRIDGE_PATH}`)
    expect(env.AWBOT_ECOSYSTEM_BRIDGE_TOKEN).toMatch(/^[0-9a-f]{64}$/)
    expect(routes[0]).toMatchObject({ kind: 'exact', path: OFFICE_MCP_BRIDGE_PATH, auth: 'anonymous' })
    expect(effects).toHaveLength(1)
  })

  it('forwards office_* worker calls through the authenticated bridge', async () => {
    process.env.AWBOT_ECOSYSTEM_BRIDGE_URL = 'http://127.0.0.1:1690/api/intelligent-work/mcp-office'
    process.env.AWBOT_ECOSYSTEM_BRIDGE_TOKEN = 'secret-token'
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { tools: ['x'] } }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await callBuiltinMcpTool({} as never, 'office_word_list', {})
    expect(result).toEqual({ tools: ['x'] })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const call = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string>; body: string }]
    expect(call[0]).toContain('/api/intelligent-work/mcp-office')
    expect(call[1].headers['x-awbotdsh-mcp-token']).toBe('secret-token')
    expect(JSON.parse(call[1].body)).toEqual({ tool: 'office_word_list', args: {} })
  })
})
