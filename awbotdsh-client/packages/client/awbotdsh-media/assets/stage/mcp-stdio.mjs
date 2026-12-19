/**
 * MCP stdio 桥：把标准输入输出的 JSON-RPC 行转发到 AWBotDSH 创作插件的
 * HTTP MCP 端点 `/api/drama/mcp`。
 *
 * 用途：在 MCP Hub（「技能-MCP」）里登记一条 stdio 服务器：
 *   command: node
 *   args:    ["<本目录>/mcp-stdio.mjs"]
 *
 * 配置（环境变量或连接文件 `$DSH_HOME/awbotdsh-media/mcp-connection.json`）：
 * - `endpoint` / `AWBOTDSH_MCP_ENDPOINT`：DSH 服务地址，例如 `http://127.0.0.1:1234`；
 * - `cookie` / `AWBOTDSH_MCP_COOKIE`：已登录的会话 cookie（`名称=值`，可从浏览器复制）；
 * - `launchToken` / `AWBOTDSH_MCP_LAUNCH_TOKEN`：启动令牌；桥会到 `/connect?token=` 换取 cookie。
 *
 * 都找不到时向 stderr 输出可操作提示并以非零码退出；运行中单条消息失败只回 error。
 */
import { createInterface } from 'node:readline'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const configPath = process.env.AWBOTDSH_MCP_CONFIG
  || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'awbotdsh-media', 'mcp-connection.json')

const fromEnv = (env, file, key) => {
  if (env) return env
  const value = file[key]
  return typeof value === 'string' ? value : ''
}

const saved = await readFile(configPath, 'utf8').then(text => JSON.parse(text), () => ({}))
const endpoint = fromEnv(process.env.AWBOTDSH_MCP_ENDPOINT || process.env.AWBOTDSH_BASE_URL, saved, 'endpoint').replace(/\/+$/, '')
let cookie = fromEnv(process.env.AWBOTDSH_MCP_COOKIE, saved, 'cookie')
const launchToken = fromEnv(process.env.AWBOTDSH_MCP_LAUNCH_TOKEN || process.env.AWBOTDSH_MCP_TOKEN, saved, 'launchToken')

if (!endpoint) {
  process.stderr.write(`[awbotdsh-media mcp] 缺少端点：设置 AWBOTDSH_MCP_ENDPOINT，或写入 ${configPath} 的 endpoint\n`)
  process.exit(1)
}

// 没有现成 cookie 时用启动令牌换取：/connect 成功会下发会话 cookie。
if (!cookie && launchToken) {
  try {
    const response = await fetch(`${endpoint}/connect?interactions=none&token=${encodeURIComponent(launchToken)}`, { redirect: 'manual' })
    const setCookie = response.headers.get('set-cookie') || ''
    cookie = setCookie.split(';')[0]
  } catch (error) {
    process.stderr.write(`[awbotdsh-media mcp] 换取会话失败：${error.message}\n`)
  }
}
if (!cookie) {
  process.stderr.write(`[awbotdsh-media mcp] 缺少会话：设置 AWBOTDSH_MCP_COOKIE 或 AWBOTDSH_MCP_LAUNCH_TOKEN，或写入 ${configPath}\n`)
  process.exit(1)
}

const url = endpoint + '/api/drama/mcp'
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })

input.on('line', async (line) => {
  if (!line.trim()) return
  let message
  try {
    message = JSON.parse(line)
  } catch (error) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: error.message } }) + '\n')
    return
  }
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        cookie,
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify(message),
    })
    const body = await response.text()
    // 通知（单条无 id、或数组里全是通知）没有可回写的内容。
    const isBatch = Array.isArray(message)
    if (!isBatch && message.id === undefined) return
    if (!response.ok) {
      const reply = { jsonrpc: '2.0', id: isBatch ? null : message.id, error: { code: -32000, message: `HTTP ${response.status}: ${body.slice(0, 300)}` } }
      process.stdout.write(JSON.stringify(reply) + '\n')
      return
    }
    // 批量请求必须整批回写：数组里每条都可能带 id。
    if (isBatch && body.trim() === '[]') return
    process.stdout.write((body.trim() || '{}') + '\n')
  } catch (error) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: error.message } }) + '\n')
  }
})
