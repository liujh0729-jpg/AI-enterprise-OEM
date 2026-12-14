/**
 * Ollama 本地大模型：探测安装、拉起服务、拉取模型，以及把模型接入 DSH 模型选择。
 *
 * Ollama 的接口是 OpenAI 兼容的（`http://127.0.0.1:11434/v1`），所以“接入”
 * 只是往 `llm-pi-ai` 的 providers 里写一条免密钥路由；模型发现走本机
 * `/api/tags`，不依赖 GitHub 或任何远程仓库。
 */
import { execFile, spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { dshHome, readJsonFile } from '../core/fs.js'
import { recordOf, strOf } from '../core/json.js'
import { existsFile } from '../environment/probe.js'


const exec = promisify(execFile)

/** Ollama 本机服务地址。 */
export const OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
/** 接入模型选择时使用的 provider id；与用户手写的 `ollama` 路由区分开。 */
export const OLLAMA_PROVIDER_ID = 'ollama-local'
/** 模型选择里显示的名称。 */
export const OLLAMA_PROVIDER_NAME = '本地 · Ollama'
/** Ollama 模型名允许的字符（含 `:tag`、`library/name` 与版本点号）。 */
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/:-]{0,199}$/u
const MAX_MODELS = 100

/** 本机 Ollama 状态与已接入的模型。 */
export interface OllamaState {
  installed: boolean
  version: string
  path: string
  running: boolean
  baseUrl: string
  models: string[]
  connected: string[]
}

/** provider 写入 `llm-pi-ai` 时的形状。 */
export interface OllamaProviderProfile {
  displayName: string
  api: string
  baseURL: string
  models: Array<{ id: string; name: string }>
}

/** 写入磁盘的接入记录，避免为了读回自己写的 provider 去解析用户档案。 */
export interface OllamaManifest {
  connectedAt: string
  models: string[]
}

type Runner = (command: string, args: string[], timeoutMs: number) => Promise<string>
type ProbeJson = (url: string, timeoutMs: number) => Promise<unknown>

/** 可替换依赖，测试不碰真实进程与网络。 */
export interface OllamaDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  home?: string
  root?: string
  run?: Runner
  hasFile?: (path: string) => Promise<boolean>
  fetchJson?: ProbeJson
  spawnServe?: (command: string) => void
  sleep?: (ms: number) => Promise<void>
  pull?: (command: string, args: string[], timeoutMs: number) => Promise<{ stdout?: string; stderr?: string }>
}

export function ollamaBinaryCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string[] {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    return [join(local, 'Programs', 'Ollama', 'ollama.exe')]
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Ollama.app/Contents/Resources/ollama',
      '/usr/local/bin/ollama',
      '/opt/homebrew/bin/ollama',
    ]
  }
  return ['/usr/local/bin/ollama', '/usr/bin/ollama']
}

const firstLine = (text: string): string => text.split(/\r?\n/).map(line => line.trim()).find(Boolean) || ''

async function defaultRun(command: string, args: string[], timeoutMs: number): Promise<string> {
  const result = await exec(command, args, { windowsHide: true, timeout: timeoutMs }).catch(() => ({ stdout: '', stderr: '' }))
  return firstLine(strOf(result.stdout || result.stderr))
}

async function defaultFetchJson(url: string, timeoutMs: number): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

/** 找到可用的 Ollama 可执行文件与其版本。 */
export async function locateOllama(deps: OllamaDeps = {}): Promise<{ path: string; version: string } | null> {
  const run = deps.run ?? defaultRun
  const hasFile = deps.hasFile ?? existsFile
  for (const candidate of [...ollamaBinaryCandidates(deps.platform, deps.env, deps.home), 'ollama']) {
    if (candidate !== 'ollama' && !await hasFile(candidate)) continue
    const line = await run(candidate, ['--version'], 4000)
    const version = /(\d+\.\d+\.\d+)/u.exec(line)?.[1] || ''
    if (version) return { path: candidate, version }
  }
  return null
}

async function probeRunning(fetchJson: ProbeJson): Promise<boolean> {
  try {
    await fetchJson(`${OLLAMA_BASE_URL}/api/version`, 1500)
    return true
  } catch {
    return false
  }
}

/** 读取本机已拉取的模型名。 */
export async function listOllamaModels(fetchJson: ProbeJson = defaultFetchJson): Promise<string[]> {
  try {
    const data = await fetchJson(`${OLLAMA_BASE_URL}/api/tags`, 2000) as { models?: Array<{ name?: unknown }> }
    return (Array.isArray(data.models) ? data.models : [])
      .map(model => (typeof model.name === 'string' ? model.name.trim() : ''))
      .filter(Boolean)
      .slice(0, MAX_MODELS)
  } catch {
    return []
  }
}

function manifestFile(root: string): string {
  return join(root, 'awbotdsh-link', 'ollama.json')
}

/** 读取“已接入模型选择”的记录；文件缺失或损坏按未接入处理。 */
export async function readOllamaManifest(root: string = dshHome()): Promise<OllamaManifest | null> {
  const raw = recordOf(await readJsonFile(manifestFile(root)))
  const models = normalizeOllamaModels(raw.models)
  return typeof raw.connectedAt === 'string' && models.length ? { connectedAt: raw.connectedAt, models } : null
}

/** 记录接入的模型；传空数组即清除。 */
export async function writeOllamaManifest(models: string[], root: string = dshHome()): Promise<void> {
  const file = manifestFile(root)
  await mkdir(join(root, 'awbotdsh-link'), { recursive: true })
  const list = normalizeOllamaModels(models)
  if (!list.length) {
    await writeFile(file, `${JSON.stringify({ connectedAt: '', models: [] }, null, 2)}\n`, 'utf8')
    return
  }
  await writeFile(file, `${JSON.stringify({ connectedAt: new Date().toISOString(), models: list }, null, 2)}\n`, 'utf8')
}

/** 过滤模型名并去重：配置值来自前端输入，不能原样落到 provider 里。 */
export function normalizeOllamaModels(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  const seen = new Set<string>()
  for (const item of list) {
    const model = typeof item === 'string' ? item.trim() : ''
    if (model && MODEL_PATTERN.test(model)) seen.add(model)
    if (seen.size >= MAX_MODELS) break
  }
  return [...seen]
}

/** 生成写进 `llm-pi-ai` 的 provider 配置（免密钥，OpenAI Chat Completions）。 */
export function ollamaProviderProfile(models: string[]): OllamaProviderProfile {
  return {
    displayName: OLLAMA_PROVIDER_NAME,
    api: 'openai-completions',
    baseURL: `${OLLAMA_BASE_URL}/v1`,
    models: normalizeOllamaModels(models).map(model => ({ id: model, name: model })),
  }
}

/** 本机 Ollama 的完整状态：安装、运行、模型与已接入项。 */
export async function scanOllama(deps: OllamaDeps = {}): Promise<OllamaState> {
  const fetchJson = deps.fetchJson ?? defaultFetchJson
  const found = await locateOllama(deps)
  const running = found ? await probeRunning(fetchJson) : false
  const models = running ? await listOllamaModels(fetchJson) : []
  const manifest = await readOllamaManifest(deps.root)
  return {
    installed: found !== null,
    version: found?.version ?? '',
    path: found?.path ?? '',
    running,
    baseUrl: `${OLLAMA_BASE_URL}/v1`,
    models,
    connected: manifest?.models ?? [],
  }
}

/** 拉起 `ollama serve` 并等到本机接口可用。 */
export async function startOllamaServer(deps: OllamaDeps = {}): Promise<OllamaState> {
  const found = await locateOllama(deps)
  if (!found) throw new Error('未找到 Ollama：请先安装最新版 Ollama')
  if (!await probeRunning(deps.fetchJson ?? defaultFetchJson)) {
    const launch = deps.spawnServe ?? ((command: string) => {
      spawn(command, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
    })
    launch(found.path)
  }
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) }))
  const fetchJson = deps.fetchJson ?? defaultFetchJson
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (await probeRunning(fetchJson)) break
    await sleep(500)
  }
  return scanOllama(deps)
}

/** 拉取一个本地模型；返回命令行最后一行作为进度说明。 */
export async function pullOllamaModel(model: string, deps: OllamaDeps = {}): Promise<string> {
  const name = normalizeOllamaModels([model])[0]
  if (!name) throw new Error('模型名无效：只允许字母、数字、点、下划线、斜杠、冒号与连字符')
  const found = await locateOllama(deps)
  if (!found) throw new Error('未找到 Ollama：请先安装最新版 Ollama')
  const pull = deps.pull ?? (async (command: string, args: string[], timeoutMs: number) => exec(command, args, {
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
  }).catch((error: unknown) => {
    const failure = error as { stdout?: unknown; stderr?: unknown; message?: unknown }
    return { stdout: strOf(failure.stdout), stderr: strOf(failure.stderr || failure.message) }
  }))
  const result = await pull(found.path, ['pull', name], 20 * 60_000)
  const lines = `${strOf(result.stdout)}\n${strOf(result.stderr)}`
    .split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  return (lines[lines.length - 1] || `已拉取 ${name}`).slice(0, 200)
}
