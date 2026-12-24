import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkDirectoryDependency, checkFileDependency, directoryFingerprint, normalizeSha, resolveTargetDir } from '../../src/local-compute/runtime/model-binding.js'

let dir = ''
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'lc-binding-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

const sha = (text: string) => createHash('sha256').update(text).digest('hex')

describe('模型依赖校验（移植自参考实现）', () => {
  it('摘要规范化：去前缀、忽略大小写', () => {
    expect(normalizeSha('sha256:ABC123')).toBe('abc123')
    expect(normalizeSha('SHA256:abc')).toBe('abc')
    expect(normalizeSha(null)).toBe('')
  })

  it('单文件：大小与摘要都要对上', async () => {
    const file = join(dir, 'm.bin')
    await writeFile(file, 'hello')
    expect(await checkFileDependency(file, { modelId: 'm', sizeBytes: 5, sha256: sha('hello') })).toMatchObject({ status: 'satisfied' })
    expect(await checkFileDependency(file, { modelId: 'm', sizeBytes: 6 })).toMatchObject({ status: 'invalid' })
    // 64 位十六进制但内容不符 → 摘要不匹配。
    expect(await checkFileDependency(file, { modelId: 'm', sha256: 'deadbeef'.repeat(8) })).toMatchObject({ status: 'invalid' })
  })

  it('单文件：没有身份信息时为 present_unverified，不存在为 missing', async () => {
    const file = join(dir, 'm.bin')
    await writeFile(file, 'x')
    expect((await checkFileDependency(file, { modelId: 'm' })).status).toBe('present_unverified')
    expect((await checkFileDependency(join(dir, 'none.bin'), { modelId: 'm' })).status).toBe('missing')
  })

  it('目录：requiredFiles 缺失为 invalid', async () => {
    const sub = join(dir, 'bundle')
    await mkdir(sub)
    await writeFile(join(sub, 'a.pth'), 'a')
    expect(await checkDirectoryDependency(sub, { modelId: 'm', requiredFiles: ['a.pth'] })).toMatchObject({ status: 'satisfied' })
    expect(await checkDirectoryDependency(sub, { modelId: 'm', requiredFiles: ['missing.pth'] })).toMatchObject({ status: 'invalid' })
  })

  it('目录：通用类型目录为空无效', async () => {
    const checkpoints = join(dir, 'checkpoints')
    await mkdir(checkpoints)
    expect((await checkDirectoryDependency(checkpoints, { modelId: 'm' })).status).toBe('invalid')
  })

  it('目录指纹对内容与路径都敏感', async () => {
    const a = join(dir, 'a')
    const b = join(dir, 'b')
    await mkdir(join(a, 'x'), { recursive: true })
    await mkdir(join(b, 'x'), { recursive: true })
    await writeFile(join(a, 'x', 'f.bin'), 'same')
    await writeFile(join(b, 'x', 'f.bin'), 'same')
    expect((await directoryFingerprint(a)).sha256).toBe((await directoryFingerprint(b)).sha256)
    await writeFile(join(b, 'x', 'g.bin'), 'extra')
    expect((await directoryFingerprint(a)).sha256).not.toBe((await directoryFingerprint(b)).sha256)
  })

  it('模型类型映射到 ComfyUI 标准目录', () => {
    expect(resolveTargetDir('/comfy', 'checkpoints')).toBe(join('/comfy', 'checkpoints'))
    expect(resolveTargetDir('/comfy', 'lora')).toBe(join('/comfy', 'loras'))
    expect(resolveTargetDir('/comfy', 'unknown-type')).toBe(join('/comfy', 'models'))
  })
})
