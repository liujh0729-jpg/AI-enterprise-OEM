/**
 * 面板浏览器脚本构建：把 panel/*.ts 编译成 panel/dist/*.js。
 *
 * 面板 HTML 只加载 dist 产物（浏览器不认 TS 源码），源文件保持 .ts 以便类型检查与测试。
 * 运行：node --import tsx/esm scripts/build-panel.ts
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import ts from 'typescript'
import { fileURLToPath } from 'node:url'

const SOURCES = ['locales.ts', 'ui-icons.ts', 'analysis-views.ts', 'word-editor.ts', 'excel-editor.ts', 'ppt-editor.ts', 'artifact-image.ts', 'artifact-preview.ts', 'creation-views.ts', 'daily-views.ts', 'prototype-canvas.ts', 'prototype-views.ts', 'meeting-views.ts', 'asset-views.ts', 'collect-views.ts', 'app.ts']

const here = fileURLToPath(new URL('../panel', import.meta.url))
const out = join(here, 'dist')
await mkdir(out, { recursive: true })
for (const source of SOURCES) {
  const raw = await readFile(join(here, source), 'utf8')
  // 面板脚本是浏览器 IIFE；先去掉纯类型导入，避免 TS 把它当模块并生成浏览器不认的 exports 包装。
  const text = raw.replace(/^import\s+type\b[^\n]*\r?\n/gm, '')
  const result = ts.transpileModule(text, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    fileName: source,
  })
  await writeFile(join(out, source.replace(/\.ts$/, '.js')), result.outputText)
  console.log('built', source, '->', 'panel/dist/' + source.replace(/\.ts$/, '.js'))
}
