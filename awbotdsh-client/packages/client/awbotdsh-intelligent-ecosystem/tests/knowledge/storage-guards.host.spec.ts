import { describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../../src/knowledge/store.ts'
import { MarkdownRepo } from '../../src/knowledge/markdown-repo.ts'
import { transactionalFiles } from '../../src/knowledge/storage-transaction.ts'

describe('知识库存储路径与事务', () => {
  it('拒绝相对穿越、盘符和绝对路径', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'kb-root-'))
    const store = new Store(root)
    expect(store.local('notes', 'a.md')).toBe(path.join(root, 'notes', 'a.md'))
    expect(() => store.local('..', 'escape.md')).toThrow('路径超出知识目录')
    expect(() => store.local('notes', '..', '..', 'escape.md')).toThrow('路径超出知识目录')
    expect(() => store.local('C:', 'escape.md')).toThrow('路径超出知识目录')
    expect(() => store.local(path.dirname(root), 'escape.md')).toThrow('路径超出知识目录')
  })

  it('后续写入失败时回滚已写入的文件', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'kb-tx-'))
    await mkdir(path.join(root, 'notes'), { recursive: true })
    await writeFile(path.join(root, 'notes', 'a.md'), 'old-a')
    const repo = new MarkdownRepo(root)
    // 第三处越界：回滚必须恢复已覆盖的 a.md，并删除新建的 b.md。
    await expect(transactionalFiles(repo, { 'notes/a.md': 'new-a', 'notes/b.md': 'new-b', '../escape/c.md': 'bad' }, '测试回滚')).rejects.toThrow('路径超出知识目录')
    expect(await readFile(path.join(root, 'notes', 'a.md'), 'utf8')).toBe('old-a')
    await expect(readFile(path.join(root, 'notes', 'b.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
