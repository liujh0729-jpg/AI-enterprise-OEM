'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const config = require('./config.cjs');
const { extractZipToDir } = require('./zip-extract.cjs');

function userRoot() { return path.join(config.get().dataDir, 'chrome-extensions'); }
function settingsFile() { return path.join(config.get().dataDir, 'extensions.json'); }
function readSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return { disabled: [] }; }
}
function writeSettings(value) {
  fs.mkdirSync(config.get().dataDir, { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(value, null, 2));
}
function readManifest(dir) {
  const file = path.join(dir, 'manifest.json');
  if (!fs.existsSync(file)) throw new Error('缺少 manifest.json');
  const raw = fs.readFileSync(file);
  if (raw.length > 256 * 1024) throw new Error('manifest.json 超过 256KB');
  const manifest = JSON.parse(raw.toString('utf8'));
  if (!manifest.name || !manifest.version) throw new Error('manifest 缺少 name/version');
  return { name: String(manifest.name), version: String(manifest.version), manifestVersion: Number(manifest.manifest_version) };
}
function scan(root, builtin) {
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = path.join(root, entry.name);
    try {
      const manifest = readManifest(dir);
      out.push({ id: entry.name, name: manifest.name, version: manifest.version, manifestVersion: manifest.manifestVersion, path: dir, builtin });
    } catch { /* 损坏的包不展示 */ }
  }
  return out;
}
function list() {
  const disabled = new Set(readSettings().disabled || []);
  return [...scan(config.get().extensionsDir, true), ...scan(userRoot(), false)]
    .map((item) => ({ ...item, disabled: disabled.has(item.id) }));
}
function setEnabled(id, enabled) {
  const data = readSettings();
  const set = new Set(data.disabled || []);
  if (enabled) set.delete(id); else set.add(id);
  data.disabled = [...set];
  writeSettings(data);
  return { ok: true };
}
function resolveDir(id) {
  const builtin = path.join(config.get().extensionsDir, id);
  if (fs.existsSync(path.join(builtin, 'manifest.json'))) return builtin;
  const user = path.join(userRoot(), id);
  if (fs.existsSync(path.join(user, 'manifest.json'))) return user;
  return '';
}
function runtimeId(id) {
  const key = String(id || '');
  if (!/^[a-z0-9._-]+$/i.test(key)) return '';
  const dir = resolveDir(key);
  if (!dir) return '';
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    if (!manifest.key) return '';
    const digest = crypto.createHash('sha256').update(Buffer.from(String(manifest.key), 'base64')).digest().subarray(0, 16);
    return Array.from(digest, (byte) => 'abcdefghijklmnop'[byte >> 4] + 'abcdefghijklmnop'[byte & 15]).join('');
  } catch {
    return '';
  }
}
function enabledDirs(profile) {
  const disabled = new Set(readSettings().disabled || []);
  const builtins = scan(config.get().extensionsDir, true)
    .filter((item) => !disabled.has(item.id))
    .map((item) => item.path);
  const selected = (profile.extensionIds || [])
    .filter((id) => !disabled.has(id))
    .map(resolveDir)
    .filter(Boolean);
  return [...new Set([...builtins, ...selected])];
}
function importZip(zipPath) {
  fs.mkdirSync(userRoot(), { recursive: true });
  const temp = path.join(userRoot(), '.staging-' + process.pid + '-' + Date.now());
  fs.mkdirSync(temp, { recursive: true });
  extractZipToDir(zipPath, temp);
  const base = path.join(temp, fs.readdirSync(temp).length === 1 && fs.statSync(path.join(temp, fs.readdirSync(temp)[0])).isDirectory() ? fs.readdirSync(temp)[0] : '');
  const manifest = readManifest(base || temp);
  const id = manifest.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 60) || 'extension';
  const dest = path.join(userRoot(), id);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(base || temp, dest);
  fs.rmSync(temp, { recursive: true, force: true });
  return { id, name: manifest.name, version: manifest.version };
}
function remove(id) {
  const dir = path.join(userRoot(), String(id || ''));
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true };
}
module.exports = { list, setEnabled, resolveDir, runtimeId, enabledDirs, importZip, remove, userRoot };
