import { build } from 'esbuild'

// 内置 MCP 的 stdio 入口：与 lib/index.js 同目录，由 mcpManager 以 node 启动。
// 依赖留作外部导入（与主产物一致），运行时从真实安装解析；只把本包源码打进来，
// 避免把第三方渲染器（及其相对路径语言包）内联后按错误的位置去找资源。
await build({
  entryPoints: ['src/mcp-builtin-worker.ts'],
  outfile: 'lib/mcp-builtin-worker.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  sourcemap: true,
})
console.log('mcp worker built: lib/mcp-builtin-worker.js')
