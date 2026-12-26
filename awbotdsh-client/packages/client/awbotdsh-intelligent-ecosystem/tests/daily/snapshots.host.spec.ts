/**
 * 文档快照与回退：PDF / 思维导图 / 流程图 / 原型各自的 snapshot / snapshots / restoreSnapshot，
 * 包括修改前自动备份、回退前自动备份、最多保留 10 份与缺失快照的可行动错误。
 * 全部落在隔离的临时 DSH_HOME 下。
 */
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FlowchartService } from '../../src/daily/flowchart/service.ts'
import { MindMapService } from '../../src/daily/mindmap/service.ts'
import { PdfService } from '../../src/daily/pdf/service.ts'
import { PrototypeService } from '../../src/daily/prototype/service.ts'
import { pdfFromTextLines, type PdfTextLine } from '../../src/shared/pdf.ts'
import { cleanSnapshotId, saveSnapshot } from '../../src/daily/snapshot-store.ts'
import { removeTreeTolerant } from '../helpers/cleanup.host.ts'

const profile = { error: (code: string, message: string) => Object.assign(new Error(message), { code }), producer: 'test', defaultTitle: 'test' }

/** 生成一份带文字的测试 PDF：每页一行标题。 */
function makePdf (pageCount: number): Uint8Array {
  const pages: PdfTextLine[][] = []
  for (let index = 0; index < pageCount; index += 1) {
    pages.push([{ text: `Test page number ${index + 1}`, x: 50, y: 780, size: 18 }])
  }
  return pdfFromTextLines(pages, {}, profile)
}

let dir = ''
let previousHome: string | undefined

beforeEach(async () => {
  previousHome = process.env.DSH_HOME
  dir = await mkdtemp(join(tmpdir(), 'awb-snapshots-'))
  process.env.DSH_HOME = dir
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await removeTreeTolerant(dir)
})

describe('document snapshots', () => {
  it('PdfService auto-snapshots before edits, restores original bytes, auto-backs up, prunes to 10, and rejects missing snapshots', async () => {
    const service = new PdfService(join(dir, 'pdf-index.json'))
    await service.init()
    const original = makePdf(1)
    const imported = await service.import({ name: 'a.pdf', bytes: original })
    expect(await service.snapshots(imported.id)).toEqual([])

    // 第一次修改前自动备份原始正文。
    await service.rotate(imported.id, 90)
    const rotated = (await service.bytes(imported.id)).bytes
    expect(Buffer.from(rotated).equals(Buffer.from(original))).toBe(false)
    let list = await service.snapshots(imported.id)
    expect(list).toHaveLength(1)
    expect(list[0]?.bytes).toBe(original.length)
    expect(list[0]?.label).toBe('修改前自动备份')
    const autoId = list[0]?.id ?? ''

    // 显式快照当前（已旋转）版本。
    const snap = await service.snapshot(imported.id, 'v1')
    expect(snap.label).toBe('v1')
    expect(snap.bytes).toBe(rotated.length)

    // 回退到自动备份（原始正文）：回退前先把当前旋转版备份一份。
    const restored = await service.restoreSnapshot(imported.id, autoId)
    expect(restored.id).toBe(imported.id)
    const afterRestore = (await service.bytes(imported.id)).bytes
    expect(Buffer.from(afterRestore).equals(Buffer.from(original))).toBe(true)

    list = await service.snapshots(imported.id)
    expect(list).toHaveLength(3)
    expect(list[0]?.label).toBe('回退前自动备份')
    const backup = list.find(item => item.bytes === rotated.length && item.id !== snap.id)
    if (!backup) throw new Error('auto backup snapshot missing')
    const backupBytes = await readFile(join(dir, 'awbotdsh-ecosystem', 'pdf', 'history', String(imported.id), `${backup.id}.pdf`))
    expect(backupBytes.equals(Buffer.from(rotated))).toBe(true)

    // 超过 10 份时裁剪最旧的。
    for (let index = 0; index < 12; index += 1) await service.snapshot(imported.id, `extra-${index}`)
    list = await service.snapshots(imported.id)
    expect(list).toHaveLength(10)

    await expect(service.restoreSnapshot(imported.id, 'missing')).rejects.toThrow('快照不存在')
  })

  it('MindMapService snapshots before edits, restores a previous title and auto-backs up', async () => {
    const service = new MindMapService({ root: join(dir, 'mindmaps') })
    await service.init()
    const created = await service.create({ title: '测试' })
    expect(created.title).toBe('测试')

    await service.update(created.id, { title: '新标题' })
    // 修改前自动备份旧标题。
    let list = await service.snapshots(created.id)
    expect(list).toHaveLength(1)
    const firstAuto = list[0]?.id ?? ''
    const firstDoc = JSON.parse(await readFile(join(dir, 'mindmaps', 'history', created.id, `${firstAuto}.json`), 'utf8')) as { title: string }
    expect(firstDoc.title).toBe('测试')

    await service.update(created.id, { title: '再改' })
    list = await service.snapshots(created.id)
    expect(list).toHaveLength(2)

    const restored = await service.restoreSnapshot(created.id, firstAuto)
    expect(restored.title).toBe('测试')
    expect((await service.get(created.id)).title).toBe('测试')

    list = await service.snapshots(created.id)
    expect(list).toHaveLength(3)
    expect(list[0]?.label).toBe('回退前自动备份')
    const latestAuto = list[0]?.id ?? ''
    const latestDoc = JSON.parse(await readFile(join(dir, 'mindmaps', 'history', created.id, `${latestAuto}.json`), 'utf8')) as { title: string }
    expect(latestDoc.title).toBe('再改')

    await expect(service.restoreSnapshot(created.id, 'missing')).rejects.toThrow('快照不存在')
  })

  it('FlowchartService snapshots before edits, restores a previous title and auto-backs up', async () => {
    const service = new FlowchartService({ root: join(dir, 'flowcharts') })
    await service.init()
    const created = await service.create('测试')

    await service.update(created.id, { title: '新标题' })
    let list = await service.snapshots(created.id)
    expect(list).toHaveLength(1)
    const firstAuto = list[0]?.id ?? ''
    const firstDoc = JSON.parse(await readFile(join(dir, 'flowcharts', 'history', created.id, `${firstAuto}.json`), 'utf8')) as { title: string }
    expect(firstDoc.title).toBe('测试')

    await service.update(created.id, { title: '再改' })
    list = await service.snapshots(created.id)
    expect(list).toHaveLength(2)

    const restored = await service.restoreSnapshot(created.id, firstAuto)
    expect(restored.title).toBe('测试')
    expect((await service.get(created.id)).title).toBe('测试')

    list = await service.snapshots(created.id)
    expect(list).toHaveLength(3)
    expect(list[0]?.label).toBe('回退前自动备份')
    const latestAuto = list[0]?.id ?? ''
    const latestDoc = JSON.parse(await readFile(join(dir, 'flowcharts', 'history', created.id, `${latestAuto}.json`), 'utf8')) as { title: string }
    expect(latestDoc.title).toBe('再改')

    await expect(service.restoreSnapshot(created.id, 'missing')).rejects.toThrow('快照不存在')
  })

  it('PrototypeService snapshots before edits, restores a previous title and auto-backs up', async () => {
    const service = new PrototypeService({ root: join(dir, 'prototypes') })
    await service.init()
    const created = await service.create({ title: '测试' })

    await service.update(created.id, { title: '新标题' })
    let list = await service.snapshots(created.id)
    expect(list).toHaveLength(1)
    const firstAuto = list[0]?.id ?? ''
    const firstDoc = JSON.parse(await readFile(join(dir, 'prototypes', 'history', created.id, `${firstAuto}.json`), 'utf8')) as { title: string }
    expect(firstDoc.title).toBe('测试')

    await service.update(created.id, { title: '再改' })
    list = await service.snapshots(created.id)
    expect(list).toHaveLength(2)

    const restored = await service.restoreSnapshot(created.id, firstAuto)
    expect(restored.title).toBe('测试')
    expect((await service.get(created.id)).title).toBe('测试')

    list = await service.snapshots(created.id)
    expect(list).toHaveLength(3)
    expect(list[0]?.label).toBe('回退前自动备份')
    const latestAuto = list[0]?.id ?? ''
    const latestDoc = JSON.parse(await readFile(join(dir, 'prototypes', 'history', created.id, `${latestAuto}.json`), 'utf8')) as { title: string }
    expect(latestDoc.title).toBe('再改')

    await expect(service.restoreSnapshot(created.id, 'missing')).rejects.toThrow('快照不存在')
  })

  it('rejects reserved or malformed snapshot ids and non-document snapshot content without touching the document', async () => {
    expect(cleanSnapshotId('labels')).toBe('')
    expect(cleanSnapshotId('../evil')).toBe('')
    expect(cleanSnapshotId('a/b')).toBe('')
    expect(cleanSnapshotId('ok-id_1')).toBe('ok-id_1')

    const service = new PrototypeService({ root: join(dir, 'prototypes') })
    await service.init()
    const created = await service.create({ title: '安全原型' })
    await service.update(created.id, { title: '改一次' })
    const before = await service.get(created.id)
    // labels.json 不是快照：不能被当成快照恢复。
    await expect(service.restoreSnapshot(created.id, 'labels')).rejects.toThrow('快照不存在')
    expect((await service.get(created.id)).title).toBe('改一次')
    // 写入一份非文档 JSON 快照（伪造为快照文件）：恢复前必须校验结构并拒绝。
    const historyDir = join(dir, 'prototypes', 'history', created.id)
    const fakeId = 'fake-doc'
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(historyDir, { recursive: true })
    await writeFile(join(historyDir, `${fakeId}.json`), JSON.stringify({ not: 'a doc' }), 'utf8')
    await expect(service.restoreSnapshot(created.id, fakeId)).rejects.toThrow('不是有效的原型文档')
    const after = await service.get(created.id)
    expect(after.title).toBe('改一次')
    expect(after.revision).toBe(before.revision)
  })

  it('keeps labels when snapshots are saved concurrently', async () => {
    const snapshotDir = join(dir, 'snapshots-concurrent')
    const results = await Promise.all(Array.from({ length: 12 }, (_value, index) =>
      saveSnapshot(snapshotDir, '.json', JSON.stringify({ index }), `label-${index}`)))
    expect(results.every(item => item.label.startsWith('label-'))).toBe(true)
    const { listSnapshots } = await import('../../src/daily/snapshot-store.ts')
    const listed = await listSnapshots(snapshotDir, '.json')
    expect(listed).toHaveLength(10)
    expect(listed.every(item => item.label.startsWith('label-'))).toBe(true)
  })
})
