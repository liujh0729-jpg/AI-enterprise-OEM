'use strict';
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const config = require('./config.cjs');
const kernels = require('./kernels.cjs');
const profiles = require('./profiles.cjs');
const fingerprint = require('./fingerprint.cjs');
const relay = require('./proxy-relay.cjs');
const wsClient = require('./ws-client.cjs');
const extensions = require('./chrome-extensions.cjs');

const windows = new Map();
const opening = new Map();
const closing = new Map();

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 关闭必须等子进程真的退出；优雅关闭无效时再按进程树强制收口。 */
async function terminateChild(child) {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  const exited = new Promise((resolve) => child.once('exit', () => resolve()));
  try { child.kill(); } catch { /* 下面走强制路径 */ }
  await Promise.race([exited, delay(3000)]);
  if (child.exitCode != null || child.signalCode != null) return;
  if (process.platform === 'win32') {
    await new Promise((resolve) => {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      const timer = setTimeout(() => { killer.kill(); resolve(); }, 5000);
      killer.once('error', () => { clearTimeout(timer); resolve(); });
      killer.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  } else {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
  await exited;
}

function settingsFile() { return path.join(config.get().dataDir, 'settings.json'); }
function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return { maxOpen: 20 }; }
}
function writeSettings(value) {
  fs.mkdirSync(config.get().dataDir, { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(value, null, 2));
}
function maxOpen() {
  const value = Number(readSettings().maxOpen) || 20;
  return Math.min(Math.max(Math.round(value), 1), 100);
}
function setMaxOpen(value) {
  const data = readSettings();
  data.maxOpen = Math.min(Math.max(Math.round(Number(value) || 20), 1), 100);
  writeSettings(data);
  return { maxOpen: data.maxOpen };
}
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}
function profileDir(id) { return path.join(config.get().dataDir, 'fp-profiles', id); }

async function open(id, signal) {
  if (signal && signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('浏览器打开已取消');
  const key = String(id || '');
  if (windows.has(key)) {
    const existing = windows.get(key);
    if (existing && existing.cdpPort) {
      try { await wsClient.closeExtensionPages(existing.cdpPort, /(newtab\.html|welcome|automa)/i, signal); } catch { /* ignore */ }
    }
    return existing;
  }
  if (opening.has(key)) return opening.get(key);
  const task = (async () => {
    if (windows.size >= maxOpen()) throw new Error('同时打开的窗口已达上限（' + maxOpen() + '）');
    const profile = profiles.get(key);
    if (!profile) throw new Error('指纹窗口不存在');
    const kernel = kernels.resolve();
    const dir = profileDir(key);
    fs.mkdirSync(dir, { recursive: true });
    const cdpPort = await freePort();
    let relayHandle = null;
    const creds = profiles.proxyCredentials(profile);
    if (creds) {
      relayHandle = await relay.startRelay(creds);
    }
    const args = fingerprint.buildArgs(profile, {
      profileDir: dir,
      relayPort: relayHandle ? relayHandle.port : 0,
      cdpPort,
      extensionDirs: extensions.enabledDirs(profile),
      startUrl: 'about:blank'
    });
    const child = spawn(kernel, args, { cwd: path.dirname(kernel), detached: false, stdio: 'ignore', windowsHide: false });
    let spawnError = null;
    child.on('error', (error) => { spawnError = error; });
    const state = { profileId: key, name: profile.name, cdpPort, pid: child.pid, child, relay: relayHandle, openedAt: new Date().toISOString() };
    windows.set(key, state);
    try {
      await wsClient.waitReady(cdpPort, 30000, signal);
      if (signal && signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('浏览器打开已取消');
      if (spawnError) throw spawnError;
    } catch (error) {
      windows.delete(key);
      try { await terminateChild(child); } catch { /* ignore */ }
      if (relayHandle) await relayHandle.close().catch(() => undefined);
      throw new Error('指纹内核没有在 30 秒内就绪：' + error.message);
    }
    // --load-extension 每次启动都会让随包扩展触发 onInstalled：Automa 会弹 newtab.html#/welcome 欢迎窗口。
    // 这里在启动就绪后主动关掉这类自动弹出的扩展欢迎页，避免盖住用户/Agent 打开的页面。
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (signal && signal.aborted) break;
      try { await wsClient.closeExtensionPages(cdpPort, /(newtab\.html|welcome|automa)/i, signal); } catch { /* 内核可能正在退出 */ }
      await delay(200);
    }
    profiles.markOpened(key);
    return state;
  })();
  opening.set(key, task);
  try { return await task; } finally { opening.delete(key); }
}

async function close(id) {
  const key = String(id || '');
  const existing = closing.get(key);
  if (existing) return existing;
  const state = windows.get(key);
  if (!state) return { closed: false };
  windows.delete(key);
  const task = (async () => {
    try { await wsClient.closeBrowser(state.cdpPort); } catch { /* ignore */ }
    try { await terminateChild(state.child); } finally {
      if (state.relay) await state.relay.close().catch(() => undefined);
    }
    return { closed: true };
  })();
  closing.set(key, task);
  try { return await task; } finally { closing.delete(key); }
}
async function closeAll() {
  await Promise.all([...windows.keys()].map(close));
  return { closed: true };
}
function listOpen() {
  return [...windows.values()].map(({ child, relay, ...rest }) => rest);
}
async function pages() {
  const out = [];
  for (const state of windows.values()) {
    try {
      const list = await wsClient.listPages(state.cdpPort);
      for (const page of list) out.push({ profileId: state.profileId, profileName: state.name, ...page });
    } catch { /* 窗口可能正在关闭 */ }
  }
  return out;
}
function normalizeUrl(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('请输入网址');
  const withScheme = /^[a-z]+:/i.test(text) ? text : 'https://' + text;
  let url;
  try { url = new URL(withScheme); } catch { throw new Error('网址格式不正确'); }
  if (!['http:', 'https:', 'about:'].includes(url.protocol)) throw new Error('只支持 http(s) 或 about: 地址');
  return url.toString();
}
async function navigateAgent(profileId, rawUrl, signal) {
  const target = normalizeUrl(rawUrl);
  const state = await open(profileId);
  const session = await wsClient.browserSession(state.cdpPort, 10000, '', signal);
  try { await session.call('Page.navigate', { url: target }, 20000); }
  finally { session.close(); }
  profiles.markOpened(profileId);
  return { profileId: state.profileId, url: target };
}
async function evaluateAgent(profileId, expression, timeoutMs, signal) {
  const state = await open(profileId);
  const session = await wsClient.browserSession(state.cdpPort, 10000, '', signal);
  try {
    const result = await session.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs || 20000);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || '页面执行异常');
    return result.result ? result.result.value : undefined;
  } finally { session.close(); }
}
async function shutdown() {
  await closeAll();
}
module.exports = { open, close, closeAll, listOpen, pages, navigateAgent, evaluateAgent, maxOpen, setMaxOpen, shutdown };
