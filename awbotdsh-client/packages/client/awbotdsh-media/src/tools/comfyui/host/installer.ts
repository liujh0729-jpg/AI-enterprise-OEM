// One-shot host-side installer for the official Windows portable ComfyUI bundle:
// download a user-chosen archive URL, extract it into a user-chosen folder, and prove the
// result is a real ComfyUI installation by its files. It never executes anything from the
// archive; starting the installed app stays the launcher's job.
import type { ChildProcessByStdio } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { isAbsolute, join, resolve } from 'node:path';
import type { InstallPolicy } from './contracts.js';
import { appendTextFile, directoryExists, ensureDir, fileExists, httpFetch, openForWrite, readDirectory, removePath, spawnProcess } from './io.js';

export type InstallerPhase = 'idle' | 'downloading' | 'extracting' | 'verifying' | 'done' | 'failed' | 'cancelled';

export interface InstallerStatus {
  phase: InstallerPhase;
  dir?: string;
  url?: string;
  received?: number;
  total?: number | null;
  comfyRoot?: string;
  error?: string;
  logPath?: string;
  startedAt?: number;
  finishedAt?: number;
  /** The archive digest this install was verified against, when one was required. */
  sha256?: string;
}

export interface InstallRequest { dir?: unknown; url?: unknown; sha256?: unknown }

/** Node seams the tests replace; every one matches the node builtin signature it stands in for. */
export interface InstallerDependencies {
  platform?: string;
  spawn?: typeof spawnProcess;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  /** Called after a successful install; the host uses it to auto-detect and select the new installation. */
  onDone?: (status: InstallerStatus) => void | Promise<void>;
  /** The optional host policy: an allow-list of download hosts and an expected archive digest. */
  policy?: InstallPolicy | (() => InstallPolicy | undefined | Promise<InstallPolicy | undefined>);
}

type SpawnedChild = ChildProcessByStdio<null, Readable, Readable>;

const ARCHIVE_LIMIT_BYTES = 20 * 1024 * 1024 * 1024;
const SHA256 = /^[0-9a-f]{64}$/i;
const idle: InstallerStatus = { phase: 'idle' };

function httpsUrl(value: unknown): string {
  let url: URL;
  try { url = new URL(String(value)); } catch { throw new Error('请填写有效的压缩包下载地址（http/https 直链）'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('下载地址只能是 http/https 直链');
  return url.origin + url.pathname;
}

/** A configured entry may be a bare host, a host:port or a full URL; the policy compares hosts. */
function hostOf(entry: string): string {
  const raw = entry.trim().toLowerCase();
  if (!raw) return '';
  try { return new URL(raw.includes('://') ? raw : 'http://' + raw).host.toLowerCase() } catch { return raw }
}

function allowedHost(url: string, policy: InstallPolicy | undefined): void {
  const hosts = (policy?.allowedHosts ?? []).filter((host): host is string => typeof host === 'string')
    .map(hostOf).filter(host => host !== '');
  if (!hosts.length) return;
  const host = new URL(url).host.toLowerCase();
  const bare = host.replace(/:\d+$/, '');
  if (hosts.some(allowed => host === allowed || bare === allowed || host.endsWith('.' + allowed))) return;
  throw new Error('该下载地址不在允许的主机列表内（installer.allowedHosts）：' + host);
}

function archiveKind(url: string): 'zip' | '7z' {
  if (/\.zip$/i.test(url)) return 'zip';
  if (/\.7z$/i.test(url)) return '7z';
  throw new Error('安装包只能是 .zip 或 .7z 压缩包（ComfyUI 便携版发布包）');
}

// A drive-root or UNC path is as dangerous as no path at all: extraction would spray the
// archive into the whole drive or a share.
function installDir(value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\0') || !isAbsolute(value)) throw new Error('请选择本机的绝对安装目录');
  const dir = resolve(value);
  if (/^[A-Za-z]:[\\/]*$/.test(dir)) throw new Error('不能直接把盘符根目录作为安装目录，请指定一个子文件夹');
  if (/^\\\\[^\\/]+(\\[^\\/]+)?\\*$/.test(dir)) throw new Error('不能把 UNC 共享根作为安装目录，请指定具体文件夹');
  return dir;
}

/** Depth-capped scan for a folder that looks like the portable bundle root (ComfyUI/main.py or python_embeded). */
async function findComfyRoot(dir: string): Promise<string | null> {
  const candidates = [dir, join(dir, 'ComfyUI_windows_portable')];
  const entries = await readDirectory(dir);
  for (const entry of entries) if (entry.isDirectory() && candidates.length < 24) candidates.push(join(dir, entry.name));
  for (const root of candidates) {
    if (await fileExists(join(root, 'ComfyUI', 'main.py'))) return join(root, 'ComfyUI');
    if (await fileExists(join(root, 'main.py')) && await directoryExists(join(root, 'comfy'))) return root;
  }
  return null;
}

export class ComfyInstaller {
  private readonly platform: string;
  private readonly spawnFn: typeof spawnProcess;
  private readonly fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  private readonly now: () => number;
  private status: InstallerStatus = idle;
  private controller: AbortController | null = null;
  private child: SpawnedChild | null = null;
  private settleWaiters: (() => void)[] = [];

  constructor(private readonly workDir: string, private readonly options: InstallerDependencies = {}) {
    this.platform = options.platform || process.platform;
    this.spawnFn = options.spawn || spawnProcess;
    this.fetchFn = options.fetch || httpFetch;
    this.now = options.now || Date.now;
  }

  getStatus(): InstallerStatus { return { ...this.status }; }

  /** Resolve once the running install reaches a terminal phase; instant for an idle/terminal installer. */
  settled(): Promise<void> {
    if (!['downloading', 'extracting', 'verifying'].includes(this.status.phase)) return Promise.resolve();
    return new Promise(resolve => { this.settleWaiters.push(resolve); });
  }

  async wait(timeoutMs: number): Promise<InstallerStatus> {
    let id: ReturnType<typeof setTimeout>;
    const timeout = new Promise<void>(resolve => { id = setTimeout(resolve, Math.min(Math.max(timeoutMs, 1000), 120000)); });
    await Promise.race([this.settled(), timeout]);
    clearTimeout(id!);
    return this.getStatus();
  }

  cancel(): InstallerStatus {
    if (!['downloading', 'extracting', 'verifying'].includes(this.status.phase)) return this.getStatus();
    this.controller?.abort(new Error('已取消安装'));
    this.child?.kill();
    return this.getStatus();
  }

  private async policy(): Promise<InstallPolicy | undefined> {
    const source = this.options.policy;
    return typeof source === 'function' ? await source() : source;
  }

  async start(request: InstallRequest): Promise<InstallerStatus> {
    if (this.platform !== 'win32') throw new Error('一键安装目前仅支持 Windows，其他系统请按安装说明手动部署 ComfyUI');
    if (['downloading', 'extracting', 'verifying'].includes(this.status.phase)) throw new Error('已有一个安装任务正在进行，请先等待完成或取消');
    const dir = installDir(request.dir);
    const url = httpsUrl(request.url);
    const policy = await this.policy();
    allowedHost(url, policy);
    const kind = archiveKind(url);
    const requested = request.sha256 ?? policy?.sha256;
    // An empty string means "do not verify", exactly like omitting the key.
    const expected = typeof requested === 'string' && requested.trim() === '' ? undefined : requested;
    if (expected !== undefined && (typeof expected !== 'string' || !SHA256.test(expected))) {
      throw new Error('sha256 必须是 64 位十六进制摘要，或留空不校验');
    }
    const runId = createHash('sha256').update(url + this.now()).digest('hex').slice(0, 12);
    // The multi-gigabyte archive lands next to its destination, not in $DSH_HOME on the system drive.
    const temp = join(dir, '.dsh-comfyui-install');
    const archive = join(temp, `comfyui-${runId}.${kind}`);
    const logPath = join(this.workDir, 'install.log');
    await ensureDir(temp).catch(() => { throw new Error('无法创建安装目录，请检查路径与磁盘权限'); });
    const controller = new AbortController();
    this.controller = controller;
    const startedAt = this.now();
    this.status = { phase: 'downloading', dir, url, received: 0, total: null, startedAt, logPath };
    // The heavy lifting runs detached from this call: the panel polls status(), and an MCP
    // tool reply must not sit on a multi-gigabyte download.
    void this.run(dir, url, kind, temp, archive, logPath, controller, startedAt, typeof expected === 'string' ? expected.toLowerCase() : null).finally(() => {
      this.controller = null;
      for (const waiter of this.settleWaiters.splice(0)) waiter();
    });
    return this.getStatus();
  }

  private async run(dir: string, url: string, kind: 'zip' | '7z', temp: string, archive: string, logPath: string, controller: AbortController, startedAt: number, expected: string | null): Promise<void> {
    try {
      const digest = await this.download(url, archive, controller);
      if (controller.signal.aborted) throw new Error('已取消安装');
      // Verified before anything is extracted: an archive that does not match the policy is not
      // unpacked at all, let alone run.
      if (expected !== null && digest.toLowerCase() !== expected) {
        throw new Error('安装包校验失败：下载内容的 sha256 与配置不一致（' + digest + '），已停止，未解压任何内容');
      }
      this.status = { ...this.status, phase: 'extracting', ...(expected !== null ? { sha256: digest } : {}) };
      await this.extract(kind, archive, dir, logPath, controller);
      this.status = { ...this.status, phase: 'verifying' };
      const comfyRoot = await findComfyRoot(dir);
      if (!comfyRoot) throw new Error('解压完成，但目录里没有 ComfyUI（main.py 或 ComfyUI 子目录）。请确认下载的是 ComfyUI_windows_portable 完整包');
      this.status = { phase: 'done', dir, url, comfyRoot, startedAt, finishedAt: this.now(), logPath, ...(expected !== null ? { sha256: digest } : {}) };
      await appendTextFile(logPath, `[${new Date().toISOString()}] done ${comfyRoot}\n`).catch(() => undefined);
      await removePath(temp, { recursive: true }).catch(() => undefined);
      try { await this.options.onDone?.(this.getStatus()); } catch { /* A failed auto-select must not rewrite a finished install. */ }
    } catch (error) {
      const message = controller.signal.aborted ? '安装已取消。下载或解压中断，安装目录里可能留有部分文件，可手动清理后重试。'
        : error instanceof Error ? error.message : String(error);
      this.status = { ...this.status, phase: controller.signal.aborted ? 'cancelled' : 'failed', error: message, finishedAt: this.now() };
      await removePath(archive).catch(() => undefined);
      await appendTextFile(logPath, `[${new Date().toISOString()}] ${this.status.phase} ${message}\n`).catch(() => undefined);
    }
  }

  private async download(url: string, archive: string, controller: AbortController): Promise<string> {
    const response = await this.fetchFn(url, { signal: controller.signal }).catch((error: unknown) => {
      throw new Error('下载失败：' + (error instanceof Error ? error.message : String(error)));
    });
    if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}，请确认直链有效或换用镜像地址`);
    if (!response.body) throw new Error('下载失败：响应没有内容');
    const totalHeader = Number(response.headers.get('content-length'));
    const total = Number.isSafeInteger(totalHeader) && totalHeader > 0 ? totalHeader : null;
    this.status = { ...this.status, total };
    const handle = await openForWrite(archive);
    const hash = createHash('sha256');
    const reader = response.body.getReader();
    let received = 0;
    try {
      for (;;) {
        if (controller.signal.aborted) throw new Error('已取消安装');
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > ARCHIVE_LIMIT_BYTES) throw new Error('安装包超过 20 GB，已停止下载');
        hash.update(value);
        await handle.write(value, 0, value.byteLength, received - value.byteLength);
        this.status = { ...this.status, received };
      }
    } finally {
      await handle.close().catch(() => undefined);
      if (this.status.phase !== 'downloading') { await removePath(archive).catch(() => undefined); throw new Error('已取消安装'); }
    }
    return hash.digest('hex');
  }

  private async extract(kind: 'zip' | '7z', archive: string, dir: string, logPath: string, controller: AbortController): Promise<void> {
    // Static PowerShell/7z scripts receive paths through argv only; nothing from the URL or
    // the folder name is interpolated into shell code.
    const command = kind === 'zip' ? 'powershell.exe' : await this.sevenZip();
    const args = kind === 'zip'
      ? ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath ${JSON.stringify(archive)} -DestinationPath ${JSON.stringify(dir)} -Force`]
      : ['x', `-o${dir}`, '-y', archive];
    await appendTextFile(logPath, `[${new Date().toISOString()}] extract ${kind} ${archive} -> ${dir}\n`).catch(() => undefined);
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const child = this.spawnFn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }) as unknown as SpawnedChild;
      this.child = child;
      let stderr = '';
      child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-4000); });
      const abort = (): void => { child.kill(); };
      controller.signal.addEventListener('abort', abort, { once: true });
      child.once('error', error => { controller.signal.removeEventListener('abort', abort); this.child = null; rejectPromise(new Error('无法执行解压命令：' + error.message)); });
      child.once('close', code => {
        controller.signal.removeEventListener('abort', abort); this.child = null;
        if (controller.signal.aborted) rejectPromise(new Error('已取消安装'));
        else if (code !== 0) rejectPromise(new Error(`解压失败（退出码 ${code}）${stderr ? '：' + stderr.slice(0, 400) : '，压缩包可能损坏或磁盘空间不足'}`));
        else resolvePromise();
      });
    });
  }

  private async sevenZip(): Promise<string> {
    const roots = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)'], join(process.env['LOCALAPPDATA'] || '', 'Programs')]
      .filter((value): value is string => !!value);
    for (const root of roots) {
      const path = join(root, '7-Zip', '7z.exe');
      if (await fileExists(path)) return path;
    }
    return '7z.exe';
  }
}
