/**
 * ComfyUI 自定义节点（扩展）安装与移除。
 *
 * - 安装：`git clone` 到 `<comfyuiDir>/custom_nodes/<name>`；仓库地址必须是
 *   无凭据的 https 地址，名称按白名单校验。
 * - 移除：只删 `custom_nodes` 之下、名称合法的目录，并校验路径不逃逸。
 * - 需要用户先配置 ComfyUI 安装目录；未配置时给出可执行的提示。
 */
import { lstat, mkdir, rm } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'

/** 节点名：目录名与展示名。 */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

/** 克隆超时：扩展仓库通常很小，但网络差时留足时间。 */
const CLONE_TIMEOUT_MS = 5 * 60_000

/**
 * 校验扩展仓库地址。
 * @param raw - 用户输入的地址。
 * @returns 规范化后的 https 地址。
 * @throws 非 https 或带凭据时。
 */
export function normalizeRepoUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error('仓库地址不是合法 URL')
  }
  if (url.protocol !== 'https:') throw new Error('只支持 https 仓库地址')
  if (url.username || url.password) throw new Error('仓库地址不能包含账号或令牌')
  return url.toString()
}

/** 校验节点名。 */
export function normalizeNodeName(raw: string): string {
  const name = raw.trim()
  if (!NAME.test(name)) throw new Error('节点名只能包含字母、数字与 . _ -，且以字母或数字开头')
  return name
}

/** custom_nodes 目录；未配置 ComfyUI 目录时抛错。 */
function customNodesDir(comfyuiDir: string): string {
  const root = comfyuiDir.trim()
  if (!root) throw new Error('请先在设置中填写 ComfyUI 安装目录（comfyuiDir）')
  return join(resolve(root), 'custom_nodes')
}

/**
 * 安装一个自定义节点。
 * @param ctx - 宿主上下文（需要 subprocess）。
 * @param comfyuiDir - ComfyUI 安装目录。
 * @param repoUrl - 扩展仓库 https 地址。
 * @param rawName - 目标目录名。
 * @returns 安装路径。
 */
export async function installCustomNode(ctx: Context, comfyuiDir: string, repoUrl: string, rawName: string): Promise<{ path: string }> {
  const url = normalizeRepoUrl(repoUrl)
  const name = normalizeNodeName(rawName)
  const dir = customNodesDir(comfyuiDir)
  await mkdir(dir, { recursive: true })
  const target = join(dir, name)
  try {
    await lstat(target)
    throw new Error(`节点目录已存在：${name}`)
  } catch (error) {
    if (error instanceof Error && !('code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT')) throw error
  }
  const subprocess = ctx.get('subprocess')
  if (!subprocess || typeof subprocess.spawn !== 'function') throw new Error('宿主未提供 subprocess 服务')
  const git = await subprocess.resolveExecutable('git')
  const handle = subprocess.spawn({
    argv: [git, 'clone', '--depth', '1', url, target],
    cwd: dir,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 64 * 1024 }, stderr: { maxBytes: 64 * 1024 } },
    graceMs: 5_000,
  })
  const timer = AbortSignal.timeout(CLONE_TIMEOUT_MS)
  const outcome = await Promise.race([
    handle.done,
    new Promise<never>((_, reject) => {
      timer.addEventListener('abort', () => {
        handle.terminate()
        reject(new Error('克隆超时，已终止'))
      }, { once: true })
    }),
  ])
  if (outcome.exitCode !== 0) {
    const stderr = handle.collected.stderr?.readFrom(0)?.text ?? ''
    await rm(target, { recursive: true, force: true })
    throw new Error(`克隆失败（退出码 ${outcome.exitCode}）：${stderr.slice(0, 300)}`)
  }
  return { path: target }
}

/**
 * 移除一个自定义节点目录。
 * @param comfyuiDir - ComfyUI 安装目录。
 * @param rawName - 目录名。
 */
export async function removeCustomNode(comfyuiDir: string, rawName: string): Promise<void> {
  const name = normalizeNodeName(rawName)
  const dir = resolve(customNodesDir(comfyuiDir))
  const target = resolve(dir, name)
  // 防逃逸：目标必须是 custom_nodes 的直接子目录。
  if (!target.startsWith(dir + sep) || target === dir) throw new Error('节点路径不合法')
  await rm(target, { recursive: true, force: true })
}
