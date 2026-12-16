'use strict';

/**
 * 指纹内核管理：随包内核 + 本机导入的内核。
 *
 * 目录：$DSH_HOME/awbotdsh-browser/kernels/<version>/
 *   chrome.exe + manifest.json { version, exe, source, installedAt }
 *
 * 官方安装包内置可用内核；这里导入 ZIP 或指定目录仅用于安装替代内核。
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('./config.cjs');
const { extractZipToDir } = require('./zip-extract.cjs');

/** Chrome 150 的 chrome.dll 已超 300MB，内核包需要更大的单文件与总量上限。 */
const KERNEL_LIMITS = { entries: 20000, file: 512 * 1024 * 1024, total: 2048 * 1024 * 1024 };

function isExecutable(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function findIn(dir) {
  const names = process.platform === 'win32'
    ? ['chrome.exe', 'chromium.exe', 'thorium.exe']
    : ['chrome', 'chromium', 'Chromium'];
  for (const name of names) {
    const file = path.join(dir, name);
    if (isExecutable(file)) return file;
  }
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const nested = findIn(path.join(dir, entry.name));
      if (nested) return nested;
    }
  } catch {
    /* 目录不存在 */
  }
  return '';
}

function kernelsRoot() {
  return path.join(config.get().dataDir, 'kernels');
}

function candidates() {
  const cfg = config.get();
  const dirs = [
    String(process.env.AWBOTDSH_KERNEL_DIR || '').trim(),
    String(cfg.kernelDir || '').trim(),
    process.resourcesPath ? path.join(process.resourcesPath, 'kernels') : '',
    process.resourcesPath ? path.join(process.resourcesPath, 'awbotdsh-kernel') : '',
    process.resourcesPath ? path.join(process.resourcesPath, 'app.asar.unpacked', 'kernels') : '',
    process.resourcesPath ? path.join(process.resourcesPath, 'awbotdsh-browser', 'kernels') : '',
    path.join(path.dirname(process.execPath), 'resources', 'kernels'),
    path.join(path.dirname(process.execPath), 'kernels'),
    path.join(cfg.dataDir, 'kernels'),
  ];
  return [...new Set(dirs.filter(Boolean))];
}

/** 找到就返回可执行文件路径；空串表示这台机器还没有内核。 */
function locate() {
  for (const dir of candidates()) {
    if (isExecutable(dir)) return dir;
    const hit = findIn(dir);
    if (hit) return hit;
  }
  return '';
}

function safeVersion(raw) {
  const text = String(raw || '').trim();
  return /^[A-Za-z0-9._-]{1,64}$/.test(text) ? text : '';
}

function findExe(root, depth = 0) {
  if (depth > 3) return '';
  const direct = findIn(root);
  if (direct) return direct;
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const hit = findExe(path.join(root, entry.name), depth + 1);
      if (hit) return hit;
    }
  } catch {
    /* 读不到就当作没有 */
  }
  return '';
}

function detectVersion(dir) {
  const match = path.basename(String(dir || '')).match(/(\d+\.\d+\.\d+\.\d+)/);
  return match ? match[1] : '';
}

function singleChild(dir) {
  try {
    const entries = fs.readdirSync(dir);
    if (entries.length !== 1) return '';
    const only = path.join(dir, entries[0]);
    return fs.statSync(only).isDirectory() ? only : '';
  } catch {
    return '';
  }
}

function readManifest(dir) {
  const file = path.join(dir, 'manifest.json');
  if (!fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const version = safeVersion(raw.version);
    const exe = path.join(dir, String(raw.exe || 'chrome.exe'));
    if (!version || !fs.existsSync(exe)) return null;
    return { version, dir, exe, source: String(raw.source || ''), installedAt: String(raw.installedAt || '') };
  } catch {
    return null;
  }
}

function list() {
  const root = kernelsRoot();
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const manifest = readManifest(path.join(root, entry.name));
    if (manifest) items.push(manifest);
  }
  return items.sort((a, b) => String(b.version).localeCompare(String(a.version), undefined, { numeric: true }));
}

function writeInstalled(dest, exe, version, source) {
  const manifest = { version, exe: path.basename(exe), source, installedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { ...manifest, dir: dest };
}

/** 从 ZIP 导入内核：解压 → 找 chrome.exe → 落到 kernelsRoot/<version>。 */
function installFromZip(zipPath, options = {}) {
  const source = String(zipPath || '').trim();
  if (!source) throw new Error('请填写内核 ZIP 的路径');
  if (!isExecutable(source)) throw new Error('找不到内核 ZIP 文件：' + source);
  const root = kernelsRoot();
  fs.mkdirSync(root, { recursive: true });
  const staging = path.join(root, '.staging-' + process.pid + '-' + Date.now());
  fs.mkdirSync(staging, { recursive: true });
  try {
    extractZipToDir(fs.readFileSync(source), staging, KERNEL_LIMITS);
    const base = singleChild(staging) || staging;
    const exe = findExe(base);
    if (!exe) throw new Error('内核 ZIP 里没有 chrome.exe：请导入 fingerprint-chromium 这类已改造内核的解压包');
    const version =
      safeVersion(options.version) ||
      safeVersion(detectVersion(base)) ||
      safeVersion(detectVersion(path.dirname(exe))) ||
      'custom-' + Date.now().toString(36);
    const dest = path.join(root, version);
    fs.rmSync(dest, { recursive: true, force: true });
    if (base === staging) {
      fs.renameSync(staging, dest);
    } else {
      fs.mkdirSync(dest, { recursive: true });
      fs.cpSync(base, dest, { recursive: true });
      fs.rmSync(staging, { recursive: true, force: true });
    }
    return writeInstalled(dest, exe, version, 'zip:' + source);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

/** 从已有目录导入内核（开发机或已解压的内核目录）。 */
function installFromDir(srcDir, options = {}) {
  const source = path.resolve(String(srcDir || '').trim());
  if (!source || source === path.resolve('.')) throw new Error('请填写内核目录路径');
  const exe = findExe(source);
  if (!exe) throw new Error('内核目录里没有 chrome.exe：' + source);
  const version =
    safeVersion(options.version) ||
    safeVersion(detectVersion(source)) ||
    safeVersion(detectVersion(path.dirname(exe))) ||
    'custom-' + Date.now().toString(36);
  const dest = path.join(kernelsRoot(), version);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(source, dest, { recursive: true });
  return writeInstalled(dest, exe, version, 'dir:' + source);
}

function remove(version) {
  const key = safeVersion(version);
  if (!key) throw new Error('内核版本号不合法');
  fs.rmSync(path.join(kernelsRoot(), key), { recursive: true, force: true });
  return { ok: true, removed: key };
}

function resolve() {
  const hit = locate();
  if (hit) return hit;
  throw new Error(
    '没有检测到可用的指纹内核：官方客户端应已内置内核，请重新安装客户端；' +
      '也可到「设置 → 浏览器设置 → 内核与运行」导入包含 chrome.exe 的内核 ZIP 或指定已有内核目录。'
  );
}

module.exports = {
  resolve,
  locate,
  candidates,
  findIn,
  isExecutable,
  list,
  installFromZip,
  installFromDir,
  remove,
  kernelsRoot,
};
