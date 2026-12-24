/**
 * 随包模板资产解析回归：模板目录必须同时能在源码态（src/tools/aipddcut/draft.ts）
 * 与打包态（lib/index.js，可能位于 app.asar 的 dsh/node_modules/@aipdd/dsh-awbotdsh-media/）
 * 找到 `<pkg>/assets/templates/<templateDir>/`，且不依赖 asar 不支持的 `fs.cp`。
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findPackageResource, findPackageRoot, packageResource, packageRoot } from '../src/package-root.js'
import { loadTemplateContent, templateRoot } from '../src/tools/aipddcut/draft.js'
import { assistPrompt } from '../src/toolbox/prompt-assist.js'
import type { CompleteInput, LlmRunner } from '../src/llm.js'

let work = ''

const PACKAGE_DIR = join(import.meta.dirname, '..')

async function copyFixture(source: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true })
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isDirectory()) await copyFixture(from, to)
    else await writeFile(to, await readFile(from))
  }
}

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'awbotdsh-template-assets-'))
})

afterEach(async () => {
  await rm(work, { recursive: true, force: true })
})

describe('随包模板资产解析', () => {
  it('源码态下 templateRoot 指向包内 assets/templates/<templateDir>', () => {
    expect(templateRoot('jianying_pro_10')).toBe(join(PACKAGE_DIR, 'assets', 'templates', 'template_jianying_10_2'))
    expect(templateRoot('jianying_legacy')).toBe(join(PACKAGE_DIR, 'assets', 'templates', 'template_jianying'))
    expect(templateRoot('capcut_legacy')).toBe(join(PACKAGE_DIR, 'assets', 'templates', 'template'))
  })

  it('源码态下 loadTemplateContent 能读到剪映 10.2 模板', async () => {
    const content = await loadTemplateContent('jianying_pro_10')
    expect(content.canvas_config).toEqual({ width: 1920, height: 1080, ratio: 'original' })
    expect(Array.isArray(content.tracks)).toBe(true)
    expect(typeof content.materials).toBe('object')
  })

  it('打包后的 lib 布局（<pkg>/lib/index.js）也能解析到 <pkg>/assets/templates', async () => {
    // 模拟 asar 内或解包后的包布局：<pkg>/lib/index.js + <pkg>/assets/templates/...
    const pkg = join(work, 'dsh', 'node_modules', '@aipdd', 'dsh-awbotdsh-media')
    const libDir = join(pkg, 'lib')
    await mkdir(libDir, { recursive: true })
    await writeFile(join(libDir, 'index.js'), '// built entry\n', 'utf8')
    await copyFixture(join(PACKAGE_DIR, 'assets', 'templates', 'template_jianying_10_2'),
      join(pkg, 'assets', 'templates', 'template_jianying_10_2'))

    // lib/index.js 里 import.meta.url 指向 lib/ 目录：资源在包根 assets/templates/ 下。
    expect(findPackageResource(['assets', 'templates', 'template_jianying_10_2'], libDir))
      .toBe(join(pkg, 'assets', 'templates', 'template_jianying_10_2'))
    expect(packageResource(['assets', 'templates', 'template_jianying_10_2'], libDir))
      .toBe(join(pkg, 'assets', 'templates', 'template_jianying_10_2'))
    expect(existsSync(join(packageResource(['assets', 'templates', 'template_jianying_10_2'], libDir), 'draft_content.json'))).toBe(true)

    // 源码态的深层目录（src/tools/aipddcut/）同样解析到同一包根。
    const srcDeep = join(pkg, 'src', 'tools', 'aipddcut')
    await mkdir(srcDeep, { recursive: true })
    expect(findPackageResource(['assets', 'templates', 'template_jianying_10_2'], srcDeep))
      .toBe(join(pkg, 'assets', 'templates', 'template_jianying_10_2'))
  })

  it('包根查找优先选择同时含 assets 与 skill-assets 的目录', async () => {
    const pkg = join(work, 'pkg')
    await mkdir(join(pkg, 'assets'), { recursive: true })
    await mkdir(join(pkg, 'skill-assets'), { recursive: true })
    const deep = join(pkg, 'src', 'toolbox')
    await mkdir(deep, { recursive: true })
    expect(findPackageRoot([['assets'], ['skill-assets']], deep)).toBe(pkg)
    expect(packageRoot(deep)).toBe(pkg)
  })

  it('资源缺失时错误信息列出尝试过的路径', () => {
    const missing = join(work, 'nothing', 'here')
    expect(() => packageResource(['assets', 'templates', 'template_missing'], missing))
      .toThrow(/找不到随包资源 assets\/templates\/template_missing/)
  })

  it('打包后的 lib 布局也能解析 skill-assets 与 assets/comfyui', async () => {
    const pkg = join(work, 'dsh', 'node_modules', '@aipdd', 'dsh-awbotdsh-media')
    const libDir = join(pkg, 'lib')
    await mkdir(libDir, { recursive: true })
    await mkdir(join(pkg, 'skill-assets', 'prompt-master', 'references'), { recursive: true })
    await mkdir(join(pkg, 'assets', 'comfyui'), { recursive: true })
    expect(packageResource(['skill-assets', 'prompt-master', 'references'], libDir))
      .toBe(join(pkg, 'skill-assets', 'prompt-master', 'references'))
    expect(packageResource(['assets', 'comfyui'], libDir)).toBe(join(pkg, 'assets', 'comfyui'))
  })
})

describe('提示词助手规则手册解析', () => {
  it('从随包 skill-assets/prompt-master/references 读取规则并注入 system', async () => {
    const captured: CompleteInput[] = []
    const llm: LlmRunner = {
      selection: () => ({ provider: 'mock', model: 'mock-text' }),
      complete: async (input) => {
        captured.push(input)
        return '{"prompt":"优化后的正向词","negative":"反向词"}'
      },
      json: async <T>(input: CompleteInput): Promise<T> => JSON.parse(await llm.complete(input)) as T,
    }
    const result = await assistPrompt(llm, { action: 'optimize', text: '海边日落' })
    expect(result).toEqual({ prompt: '优化后的正向词', negative: '反向词' })
    expect(captured).toHaveLength(1)
    expect(captured[0]?.system).toContain('正向提示词构建规则')
    expect(captured[0]?.system).toContain('反向提示词生成规则')
  })
})
