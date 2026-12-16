'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config.cjs');

const MAX_PROFILES = 100;

function nowIso() { return new Date().toISOString(); }
function file() { return path.join(config.get().dataDir, 'profiles.json'); }
function keyFile() { return path.join(config.get().dataDir, 'fp-secret.key'); }
function read() {
  try {
    const value = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return { agentProfileId: String(value.agentProfileId || ''), profiles: Array.isArray(value.profiles) ? value.profiles : [] };
  } catch { return { agentProfileId: '', profiles: [] }; }
}
function write(data) {
  fs.mkdirSync(config.get().dataDir, { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(data, null, 2));
}
function secretKey() {
  const target = keyFile();
  if (!fs.existsSync(target)) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, crypto.randomBytes(32), { mode: 0o600 });
  }
  const raw = fs.readFileSync(target);
  return crypto.createHash('sha256').update(raw).digest();
}
function encrypt(value) {
  const text = String(value || '');
  if (!text) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join(':');
}
function decrypt(value) {
  const text = String(value || '');
  if (!text) return '';
  try {
    const [iv, tag, body] = text.split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
  } catch { return ''; }
}
function view(item) {
  if (!item) return null;
  const proxy = Object.assign({}, item.proxy || {});
  proxy.hasPassword = Boolean(proxy.passwordCipher);
  delete proxy.passwordCipher;
  return Object.assign({}, item, { proxy });
}
function normalize(input, current) {
  const base = current || {};
  const seed = Number(input.seed === undefined ? base.seed : input.seed);
  if (!Number.isInteger(seed) || seed <= 0) throw new Error('指纹种子必须是正整数');
  const platform = ['win', 'mac', 'linux'].includes(input.platform) ? input.platform : (base.platform || 'win');
  const name = String(input.name === undefined ? base.name : input.name).trim().slice(0, 60);
  if (!name) throw new Error('请填写窗口名称');
  const proxyInput = Object.assign({}, base.proxy || {}, input.proxy || {});
  const proxy = {
    mode: proxyInput.mode === 'proxy' ? 'proxy' : 'direct',
    type: ['http', 'https', 'socks5'].includes(proxyInput.type) ? proxyInput.type : 'http',
    host: String(proxyInput.host || '').trim().slice(0, 200),
    port: Number(proxyInput.port) || 0,
    authMode: proxyInput.authMode === 'whitelist' ? 'whitelist' : 'password',
    user: String(proxyInput.user || '').trim().slice(0, 100),
    passwordCipher: proxyInput.passwordCipher || base.proxy && base.proxy.passwordCipher || ''
  };
  if (proxy.mode === 'proxy') {
    if (!proxy.host || !(proxy.port >= 1 && proxy.port <= 65535)) throw new Error('代理地址和端口不完整');
    if (proxy.authMode === 'password' && typeof input.proxy?.password === 'string' && input.proxy.password) {
      proxy.passwordCipher = encrypt(input.proxy.password);
    }
  }
  return {
    id: base.id || '',
    name,
    groupName: String(input.groupName === undefined ? base.groupName || '' : input.groupName).trim().slice(0, 40),
    seed,
    platform,
    timezone: String(input.timezone === undefined ? base.timezone || '' : input.timezone).trim().slice(0, 64),
    languages: Array.isArray(input.languages) ? input.languages.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8) : (base.languages || []),
    hardwareConcurrency: Number(input.hardwareConcurrency === undefined ? base.hardwareConcurrency : input.hardwareConcurrency) || 0,
    canvasNoise: ['off', 'light', 'strict'].includes(input.canvasNoise) ? input.canvasNoise : (base.canvasNoise || 'off'),
    audioNoise: ['off', 'light', 'strict'].includes(input.audioNoise) ? input.audioNoise : (base.audioNoise || 'off'),
    webrtcMode: ['proxy', 'disable', 'real'].includes(input.webrtcMode) ? input.webrtcMode : (base.webrtcMode || 'proxy'),
    proxy,
    extensionIds: Array.isArray(input.extensionIds) ? input.extensionIds.map(String).slice(0, 50) : (base.extensionIds || []),
    createdAt: base.createdAt || nowIso(),
    updatedAt: nowIso(),
    lastOpenAt: base.lastOpenAt || null
  };
}
function list() { return read().profiles.map(view); }
function get(id) { return read().profiles.find((item) => item.id === String(id || '')) || null; }
function create(input) {
  const data = read();
  if (data.profiles.length >= MAX_PROFILES) throw new Error('最多 ' + MAX_PROFILES + ' 个窗口');
  const profile = normalize(input, null);
  profile.id = 'fp' + crypto.randomBytes(6).toString('hex');
  data.profiles.unshift(profile);
  write(data);
  return view(profile);
}
function update(id, input) {
  const data = read();
  const index = data.profiles.findIndex((item) => item.id === String(id || ''));
  if (index < 0) throw new Error('窗口不存在');
  data.profiles[index] = normalize(input, data.profiles[index]);
  write(data);
  return view(data.profiles[index]);
}
function remove(id) {
  const data = read();
  const key = String(id || '');
  data.profiles = data.profiles.filter((item) => item.id !== key);
  if (data.agentProfileId === key) data.agentProfileId = '';
  write(data);
  return { ok: true };
}
function agentProfileId() { return read().agentProfileId || ''; }
function agentProfile() {
  const data = read();
  const id = data.agentProfileId;
  return data.profiles.find((item) => item.id === id) || data.profiles[0] || null;
}
function setAgentProfile(id) {
  const data = read();
  data.agentProfileId = String(id || '');
  write(data);
  return { ok: true, agentProfileId: data.agentProfileId };
}
function markOpened(id) {
  const data = read();
  const item = data.profiles.find((row) => row.id === String(id || ''));
  if (item) { item.lastOpenAt = nowIso(); write(data); }
}
function proxyCredentials(profile) {
  if (!profile || !profile.proxy || profile.proxy.mode !== 'proxy') return null;
  return {
    type: profile.proxy.type,
    host: profile.proxy.host,
    port: profile.proxy.port,
    user: profile.proxy.user,
    password: decrypt(profile.proxy.passwordCipher)
  };
}
module.exports = { MAX_PROFILES, list, get, create, update, remove, agentProfileId, agentProfile, setAgentProfile, markOpened, proxyCredentials, view, encrypt, decrypt };
