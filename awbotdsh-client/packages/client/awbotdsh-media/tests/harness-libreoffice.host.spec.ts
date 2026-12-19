/** LibreOffice 适配器：规划是纯函数，执行只在探测到 soffice 时发生。 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildConvertPlan, CONVERT_FORMATS, executeConvert, formatList } from '../src/harness/adapters/libreoffice.ts'

let root: string | undefined
afterEach(async () => { if (root !== undefined) await rm(root, { recursive: true, force: true }); root = undefined })

describe('buildConvertPlan', () => {
  it('plans a docx to pdf conversion and names the expected output', async () => {
    root = await mkdtemp(join(tmpdir(), 'lo-plan-'))
    const plan = buildConvertPlan({ input: 'docs/a.docx', outputDir: 'out', format: 'pdf' }, root)
    expect(plan.args.slice(0, 4)).toEqual(['--headless', '--norestore', '--convert-to', 'pdf'])
    expect(plan.args[4]).toBe('--outdir')
    expect(plan.args[6]?.replace(/\\/g, '/').endsWith('/docs/a.docx')).toBe(true)
    expect(plan.expectedOutput.replace(/\\/g, '/').endsWith('/out/a.pdf')).toBe(true)
    expect(plan.warnings).toEqual([])
  })

  it('warns before overwriting an existing target', async () => {
    root = await mkdtemp(join(tmpdir(), 'lo-plan-'))
    await mkdir(join(root, 'out'), { recursive: true })
    await writeFile(join(root, 'out', 'a.pdf'), 'x')
    const warned = buildConvertPlan({ input: 'a.docx', outputDir: 'out', format: 'pdf' }, root)
    expect(warned.warnings.join(' ')).toMatch(/已存在/)
    const quiet = buildConvertPlan({ input: 'a.docx', outputDir: 'out', format: 'pdf', overwrite: true }, root)
    expect(quiet.warnings).toEqual([])
  })

  it('notes that CSV exports only the first sheet', async () => {
    root = await mkdtemp(join(tmpdir(), 'lo-plan-'))
    expect(buildConvertPlan({ input: 'a.xlsx', outputDir: 'out', format: 'csv' }, root).warnings.join(' ')).toMatch(/第一个工作表/)
  })

  it('rejects unsupported formats and escaping paths', async () => {
    const planRoot = await mkdtemp(join(tmpdir(), 'lo-plan-'))
    root = planRoot
    expect(() => buildConvertPlan({ input: 'a.docx', outputDir: 'out', format: 'exe' }, planRoot)).toThrow(/format/)
    expect(() => buildConvertPlan({ input: '../a.docx', outputDir: 'out', format: 'pdf' }, planRoot)).toThrow(/越出允许的根目录/)
    expect(() => buildConvertPlan({ input: 'C:/a.docx', outputDir: 'out', format: 'pdf' }, planRoot)).toThrow(/必须是相对路径/)
  })

  it('keeps the format list honest about what it lists', () => {
    expect(Object.keys(CONVERT_FORMATS)).toContain('pdf')
    expect(formatList()).toContain('pdf：PDF 文档')
  })
})

describe('executeConvert', () => {
  it('reports produced=false when the tool exits 0 but writes nothing', async () => {
    root = await mkdtemp(join(tmpdir(), 'lo-run-'))
    // 用 `node -e "0"` 代替 soffice：退出码 0，但不产生文件（参数里的 --outdir 被 node 忽略前先换成空数组）。
    const plan = { args: ['-e', '0'], expectedOutput: join(root, 'out', 'a.pdf'), warnings: [] }
    const result = await executeConvert(plan, process.execPath)
    expect(result.produced).toBe(false)
  })

  it('turns a non-zero exit into a readable backend error', async () => {
    root = await mkdtemp(join(tmpdir(), 'lo-run-'))
    const plan = buildConvertPlan({ input: 'a.docx', outputDir: 'out', format: 'pdf' }, root)
    // node 带 LibreOffice 参数会以非零码退出。
    await expect(executeConvert(plan, process.execPath)).rejects.toThrow(/LibreOffice 转换失败/)
  })
})
