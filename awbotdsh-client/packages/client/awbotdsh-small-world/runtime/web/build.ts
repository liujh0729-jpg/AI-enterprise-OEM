/**
 * 访客网页脚本构建：把 TS 源码编译成 HTML 里按原名加载的 .js 产物。
 * 产物目录是 runtime/web/dist（随插件发布），HTML 与 runtime/lib/http.js 的文件名保持不变。
 *
 * 运行：node --import tsx/esm runtime/web/build.ts
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import ts from 'typescript'
import { fileURLToPath } from 'node:url'

/** 源码名 → 产物名：app.web.ts 与 app.ts（已迁移的宿主端源码）共用 app.js 产物名。 */
const ENTRIES: Array<{ source: string; output: string }> = [
  { source: 'app.web.ts', output: 'app.js' },
  { source: 'admin.ts', output: 'admin.js' },
  { source: 'locales.ts', output: 'locales.js' },
  { source: 'call.ts', output: 'call.js' },
  { source: 'chat.ts', output: 'chat.js' },
  { source: 'live.ts', output: 'live.js' },
  { source: 'mail.ts', output: 'mail.js' },
]

const here = fileURLToPath(new URL('.', import.meta.url))
const out = join(here, 'dist')
await mkdir(out, { recursive: true })
for (const entry of ENTRIES) {
  const source = await readFile(join(here, entry.source), 'utf8')
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    fileName: entry.source,
  })
  await writeFile(join(out, entry.output), result.outputText)
  console.log('built', entry.source, '->', `dist/${entry.output}`)
}
