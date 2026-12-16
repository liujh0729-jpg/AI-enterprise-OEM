/**
 * 协议单源生成：把 `src/client/protocol.ts` 的 PANEL_MESSAGES 写进
 * `panel/core.js` 的 `DP.PROTOCOL` 生成块（ES5 兼容的对象字面量）。
 *
 * 面板脚本由浏览器直接加载、不经过打包，所以消息名必须从宿主侧的 TypeScript
 * 常量生成，而不是在 panel 里再手写一份。生成块带「请勿手改」标记，重复运行
 * 结果一致（幂等）；`tests/protocol-panel.client.spec.ts` 校验生成块与源一致。
 *
 * 运行：node scripts/generate-panel-protocol.mjs [--check]
 * `--check` 只比较不写盘，生成块过期时以非零码退出（测试用）。
 */
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const CORE = new URL('../panel/core.js', import.meta.url)
const START = '  // @generated protocol:start（scripts/generate-panel-protocol.mjs 生成，请勿手改）'
const END = '  // @generated protocol:end'

/** 单引号字符串字面量，与面板脚本既有风格一致。 */
function quote(value) {
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"
}

/** 由 protocol.ts 渲染整个生成块（含起止标记）。 */
export async function renderProtocolBlock() {
  const { PANEL_MESSAGES } = await import('../src/client/protocol.ts')
  const entries = Object.entries(PANEL_MESSAGES).map(([key, value]) => `    ${key}: ${quote(value)}`)
  return [START, '  DP.PROTOCOL = {', entries.join(',\n'), '  }', END].join('\n')
}

/** 用源重新生成的块替换 core.js 里的旧块；标记缺失时抛错而不是静默追加。 */
export async function applyProtocolBlock(source) {
  const start = source.indexOf(START)
  const end = source.indexOf(END)
  if (start < 0 || end < start) throw new Error('panel/core.js 缺少生成块标记：先手工放好 @generated protocol:start/end')
  return source.slice(0, start) + (await renderProtocolBlock()) + source.slice(end + END.length)
}

async function current() {
  const source = await readFile(CORE, 'utf8')
  return { source, expected: await applyProtocolBlock(source) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { source, expected } = await current()
  if (process.argv.includes('--check')) {
    if (source === expected) console.log('panel/core.js protocol block is up to date')
    else {
      console.error('panel/core.js protocol block is stale: rerun node scripts/generate-panel-protocol.mjs')
      process.exitCode = 1
    }
  } else if (source === expected) {
    console.log('panel/core.js protocol block already up to date')
  } else {
    await writeFile(CORE, expected)
    console.log('updated panel/core.js protocol block')
  }
}
