import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { OFFICE_MCP_TOOLS, callOfficeMcpTool } from '../../src/office-mcp.ts'

let home: string
let originHome: string | undefined

beforeAll(() => {
  originHome = process.env.DSH_HOME
  home = mkdtempSync(join(tmpdir(), 'awbotdsh-artifact-mcp-'))
  process.env.DSH_HOME = home
})

afterEach(() => {
  if (home) {
    rmSync(home, { recursive: true, force: true })
  }
})

afterAll(() => {
  if (originHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originHome
})

function fakeDaily (): unknown {
  return {
    word: {
      list: () => [{ id: 1, title: '年度总结', blockCount: 3, charCount: 120, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' }],
    },
  }
}

describe('office artifact MCP tools', () => {
  it('declares office_artifact_list and office_artifact_get tools', () => {
    expect(OFFICE_MCP_TOOLS.some(t => t.name === 'office_artifact_list')).toBe(true)
    expect(OFFICE_MCP_TOOLS.some(t => t.name === 'office_artifact_get')).toBe(true)
  })

  it('lists artifacts filtered by kind', async () => {
    const result = await callOfficeMcpTool(fakeDaily() as never, 'office_artifact_list', { kind: 'word' }) as { items: Array<{ id: string; title: string }>; total: number }
    expect(result.items.some(item => item.id === 'word:1')).toBe(true)
    expect(result.items.every(item => item.id.startsWith('word:'))).toBe(true)
    expect(result.total).toBeGreaterThanOrEqual(1)
  })

  it('gets one artifact summary by kind and id', async () => {
    const result = await callOfficeMcpTool(fakeDaily() as never, 'office_artifact_get', { kind: 'word', id: '1' }) as { id: string; title: string; kind: string }
    expect(result.id).toBe('word:1')
    expect(result.kind).toBe('word')
    expect(result.title).toBe('年度总结')
  })
})
