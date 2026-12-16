/**
 * Blender CLI 适配器：把 `.blend` 转成 GLB 后再交给 three.js 导入。
 *
 * Blender 可执行文件按与「环境检测」相同的顺序解析：显式参数 →
 * BLENDER_PATH / BLENDER_EXE → 各平台常见安装目录 → PATH 中的 `blender`。
 * 转换脚本作为 Python 内联传入，不依赖用户环境里的额外文件；失败时给出可操作指引，
 * 不静默回落。
 */

import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** 内联转换脚本：打开 blend、导出 GLB（含动画与骨架）。 */
const EXPORT_SCRIPT = String.raw`
import bpy, sys
argv = sys.argv[sys.argv.index('--') + 1:]
source, target = argv[0], argv[1]
bpy.ops.wm.open_mainfile(filepath=source)
bpy.ops.export_scene.gltf(
    filepath=target,
    export_format='GLB',
    export_animations=True,
    export_skins=True,
    export_apply=True,
)
`

export interface BlenderConvertResult {
  readonly glb: Uint8Array
  /** 转换用时（毫秒）。 */
  readonly elapsedMs: number
}

/** 候选 Blender 可执行文件：显式值 → 环境变量 → 平台常见安装目录（最新版本优先）→ PATH。 */
export async function blenderCandidates(explicit = '', env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const platform = process.platform
  const exe = platform === 'win32' ? 'blender.exe' : 'blender'
  const fromEnv = [explicit, env.BLENDER_PATH ?? '', env.BLENDER_EXE ?? ''].filter(Boolean)
  const roots = platform === 'win32'
    ? [join(env.ProgramFiles ?? 'C:\\Program Files', 'Blender Foundation'), join(env.LOCALAPPDATA ?? '', 'Programs', 'Blender Foundation')]
    : platform === 'darwin'
      ? ['/Applications']
      : ['/usr/bin', '/usr/local/bin', '/opt/blender']
  const found: string[] = []
  for (const root of roots) {
    if (!root) continue
    let entries: string[]
    try {
      entries = await readdir(root)
    } catch {
      continue
    }
    // 目录形如 Blender 4.2 / Blender.app / blender-4.2.x-linux-x64；版本号降序，最新优先。
    for (const entry of entries.filter(name => /blender/i.test(name)).sort().reverse()) {
      const candidate = platform === 'darwin' ? join(root, entry, 'Contents', 'MacOS', 'Blender') : join(root, entry, exe)
      if (await stat(candidate).then(info => info.isFile(), () => false)) found.push(candidate)
    }
  }
  return [...new Set([...fromEnv, ...found, exe])]
}

/**
 * 用 Blender 把 `.blend` 转成 GLB。
 *
 * @param blendPath - 本机 `.blend` 绝对路径。
 * @param blenderBin - 显式指定的 Blender 可执行文件；留空按 {@link blenderCandidates} 解析。
 * @param timeoutMs - 进程上限，默认 10 分钟。
 */
export async function convertBlendToGlb(blendPath: string, blenderBin = '', timeoutMs = 600_000): Promise<BlenderConvertResult> {
  const started = Date.now()
  const dir = await mkdtemp(join(tmpdir(), 'awbotdsh-stage-blend-'))
  const script = join(dir, 'export.py')
  const target = join(dir, 'scene.glb')
  const candidates = await blenderCandidates(blenderBin)
  try {
    await writeFile(script, EXPORT_SCRIPT)
    let lastError: unknown
    let ran = false
    for (const candidate of candidates) {
      try {
        await run(candidate, ['-b', '--factory-startup', '--python', script, '--', blendPath, target], {
          timeout: timeoutMs,
          windowsHide: true,
          maxBuffer: 16 * 1024 * 1024,
        })
        ran = true
        break
      } catch (error) {
        lastError = error
        // 只有“程序不存在”才换下一个候选；程序存在但转换失败直接报告。
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') break
      }
    }
    if (!ran) {
      if ((lastError as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        throw new Error('未找到 Blender：请安装 Blender，或在「设置 → 环境检测」中确认 BLENDER_PATH')
      }
      const detail = lastError instanceof Error ? lastError.message.slice(0, 400) : String(lastError)
      throw new Error(`Blender 转换失败：${detail}`)
    }
    const glb = new Uint8Array(await readFile(target))
    if (glb.byteLength === 0) throw new Error('Blender 没有导出任何内容：请确认 .blend 中有可导出的对象')
    return { glb, elapsedMs: Date.now() - started }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** 探测 Blender 是否可用；按 {@link blenderCandidates} 逐个尝试，返回首个版本行或 undefined。 */
export async function detectBlender(blenderBin = ''): Promise<string | undefined> {
  for (const candidate of await blenderCandidates(blenderBin)) {
    try {
      const { stdout } = await run(candidate, ['--version'], { timeout: 20_000, windowsHide: true })
      const line = stdout.split('\n').map(item => item.trim()).find(item => item.startsWith('Blender'))
      if (line) return line
    } catch {
      // 换下一个候选
    }
  }
  return undefined
}
