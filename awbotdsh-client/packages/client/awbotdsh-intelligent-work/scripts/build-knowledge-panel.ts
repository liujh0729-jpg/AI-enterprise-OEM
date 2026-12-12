import { copyFile, mkdir } from 'node:fs/promises'
import { build } from 'esbuild'

// 知识库代码打进 lib/index.js，import.meta.url 解析到 lib/；资源必须与它同层。
const out = 'lib'
await mkdir(out, { recursive: true })
await build({
  entryPoints: ['src/knowledge/panel/panel.ts'],
  outfile: `${out}/panel.js`,
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  sourcemap: true,
})
for (const file of ['panel.html', 'style.css']) {
  await copyFile(`src/knowledge/panel/${file}`, `${out}/${file}`)
}
for (const file of ['center.html', 'center-page.css']) {
  await copyFile(`src/knowledge/${file}`, `${out}/${file}`)
}
await build({
  entryPoints: ['src/knowledge/center-page.ts'],
  outfile: `${out}/center-page.js`,
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  sourcemap: true,
})
await build({
  entryPoints: ['src/knowledge/recall-process.ts'],
  outfile: `${out}/recall-process.js`,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['sql.js'],
  sourcemap: true,
})
await copyFile('node_modules/sql.js/dist/sql-wasm.wasm', `${out}/sql-wasm.wasm`)
console.log('knowledge panel built:', out)
