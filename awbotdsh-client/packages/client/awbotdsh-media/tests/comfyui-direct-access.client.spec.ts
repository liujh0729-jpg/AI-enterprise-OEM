import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 页面直连边界：`ARCHITECTURE.md` §7 要求 UI 只消费 SDK。
 * `src/client/http.ts` 是浏览器侧唯一 fetch 出口；ComfyUI 另有 `comfyui/api.ts`
 * 收口 `/dsh-comfyui/*`。`tasks.ts` 是通用的任务事件模块，保留自己的 EventSource。
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CLIENT = join(ROOT, 'src', 'client')

const FETCH_EXITS = new Set(['src/client/http.ts', 'src/client/comfyui/api.ts'])
const EVENT_SOURCE_EXITS = new Set(['src/client/comfyui/api.ts', 'src/client/tasks.ts'])
const COMFYUI_PATH_OWNER = 'src/client/comfyui/api.ts'

/** 列出 `src/client` 下的源码文件（相对包根，正斜杠）。 */
function clientSources(directory = CLIENT): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const full = join(directory, entry)
    if (statSync(full).isDirectory()) return clientSources(full)
    if (!/\.(ts|tsx|js|jsx)$/.test(entry)) return []
    if (entry.endsWith('.d.ts')) return []
    return [full.slice(ROOT.length).replace(/\\/g, '/')]
  })
}

/** 读取源码文本。 */
function read(file: string): string {
  return readFileSync(join(ROOT, file), 'utf8')
}

describe('客户端网络直连边界', () => {
  const sources = clientSources()

  it('除 http.ts 与 comfyui/api.ts 外没有直接 fetch', () => {
    const offenders = sources.filter(file => !FETCH_EXITS.has(file) && /(?<![.\w])fetch\s*\(/.test(read(file)))
    expect(offenders).toEqual([])
  })

  it('除 comfyui/api.ts 与 tasks.ts 外没有直接 new EventSource', () => {
    const offenders = sources.filter(file => !EVENT_SOURCE_EXITS.has(file) && /new\s+EventSource\s*\(/.test(read(file)))
    expect(offenders).toEqual([])
  })

  it('/dsh-comfyui/* 路径只在 comfyui/api.ts 出现', () => {
    const offenders = sources.filter(file => file !== COMFYUI_PATH_OWNER && /\/dsh-comfyui\//.test(read(file)))
    expect(offenders).toEqual([])
  })

  it('ComfyUI 页面模块通过专用 api 模块访问控制面', () => {
    const page = read('src/client/comfyui/client.js')
    expect(page).toMatch(/from '\.\/api\.js'/)
    expect(page).not.toMatch(/(?<![.\w])fetch\s*\(/)
    expect(page).not.toMatch(/new\s+EventSource\s*\(/)
  })
})
