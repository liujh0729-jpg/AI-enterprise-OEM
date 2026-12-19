import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FlowchartService } from '../src/daily/flowchart/service.ts'
import { isNativeDiagramType, NATIVE_DIAGRAM_TYPES } from '../src/daily/flowchart/layout/native.ts'
import { FlowError } from '../src/daily/flowchart/types.ts'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function service(): Promise<FlowchartService> {
  const dir = await mkdtemp(join(tmpdir(), 'flow-native-'))
  tempDirs.push(dir)
  const instance = new FlowchartService({ root: dir })
  await instance.init()
  return instance
}

/** 最小的树形图文档：单根 + 两个子节点。 */
function treeDocument(): Record<string, unknown> {
  return {
    schema_version: 1,
    diagram_type: 'tree',
    meta: { title: '模块树', output: 'module-tree.html' },
    nodes: [
      { id: 'root', label: '插件' },
      { id: 'daily', label: '日常工作', parent: 'root' },
      { id: 'market', label: '营销工具', parent: 'root' },
    ],
  }
}

describe('native diagram rendering', () => {
  it('lists exactly the ten vendored diagram types', () => {
    expect(NATIVE_DIAGRAM_TYPES).toHaveLength(10)
    expect(isNativeDiagramType('erd')).toBe(true)
    expect(isNativeDiagramType('nope')).toBe(false)
  })

  it('renders a native tree document to viewer HTML on disk', async () => {
    const svc = await service()
    const result = await svc.renderNative('tree', treeDocument())
    expect(result.filename).toBe('模块树.html')
    expect(result.bytes).toBeGreaterThan(50_000)
    expect(result.downloadUrl).toContain('native-download')
  })

  it('rejects unknown types and non-object documents', async () => {
    const svc = await service()
    await expect(svc.renderNative('dashboard', {})).rejects.toMatchObject({ code: 'unsupported_type' })
    await expect(svc.renderNative('tree', [1, 2])).rejects.toBeInstanceOf(FlowError)
  })

  it('surfaces schema failures as render_failed with diagnostics', async () => {
    const svc = await service()
    await expect(svc.renderNative('tree', {
      schema_version: 2,
      diagram_type: 'tree',
      meta: { title: '坏文档', output: 'bad.html' },
      nodes: [],
    })).rejects.toMatchObject({ code: 'render_failed' })
  }, 90_000)
})
