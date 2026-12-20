import { homedir } from 'node:os';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client';
import { ComfyRuntime, normalizeUrl, readJson, json } from './runtime.js';
import { connectMcp } from './mcp.js';
import { runWithCompletionJob, resumeCompletionJob } from './completion-job.js';
import { createJobControllerLoader } from './job-controller.js';
import { installComfyExtension } from './extension-install.js';
import { ManualStopGuard } from './manual-stop.js';
import { referenceImages, uploadImage, assertUploadable } from './reference.js';
import { nativeToolSchema } from './tool-definitions.js';

import { ComfyLauncher, pickWindowsPath } from './launcher.js';
import { ComfyInstaller } from './installer.js';
import { WorkflowMarketService } from '../../../market/market-service.js';
import { clearCloudKey, cloudKeyStatus, saveCloudKey } from '../../../market/cloud-key.js';
import { probeCloudKey } from '../../../market/adapters/cloud-source.js';

export const name = 'dsh-comfyui-web';
export const inject = ['tools', 'webServer'];

/** Same host as the request, independent of the request scheme (http/https/proxy). */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
/** Mount the ComfyUI host for one plugin instance; `assets` is that instance's packaged bridge. */
export async function applyHost(ctx, assets) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  // 本地算力插件统一托管 ComfyUI 地址；未安装时退回自己的配置。
  const localCompute = ctx.get?.('awbotdshLocalCompute');
  const runtime = await new ComfyRuntime(join(home, 'comfyui', 'config.json'), { assets, url: localCompute?.comfyuiUrl?.() }).start();
  // 工作流市场：本机来源直接读 ComfyUI userdata，云端来源用用户自己的 Comfy Cloud Key。
  const market = new WorkflowMarketService(ctx, runtime);
  const launcher = await new ComfyLauncher(runtime, { picker: (kind, signal) => {
    const capability = ctx.get?.('directoryPicker')?.capability?.();
    return kind === 'folder' && capability?.kind === 'native' ? capability.pick(signal) : pickWindowsPath(kind, signal);
  }, prepare: async target => {
    const config = await runtime.settings.read();
    const customNodesDir = join(target.comfyRoot, 'custom_nodes');
    const frontendRelative = target.python && config.frontendExtensionsDir ? relative(dirname(target.python), config.frontendExtensionsDir) : null;
    const sameFrontend = frontendRelative !== null && !isAbsolute(frontendRelative) && frontendRelative !== '..' && !frontendRelative.startsWith('..\\') && !frontendRelative.startsWith('../');
    if (!(config.customNodesDir && resolve(config.customNodesDir) === resolve(customNodesDir)) && !sameFrontend) {
      // One adapter for the document: the deletion is part of the same read-modify-write, so it
      // cannot race the connect/launcher writers into a half-old config.
      const next = await runtime.settings.update(current => {
        const { frontendExtensionsDir: _removed, ...rest } = current;
        return { ...rest, customNodesDir };
      });
      runtime.extensionInstallation = await installComfyExtension(assets, next, runtime.frameOrigin);
      return;
    }
    runtime.extensionInstallation = await installComfyExtension(assets, config, runtime.frameOrigin);
  } }).init();
  const installer = runtime.installer = new ComfyInstaller(dirname(runtime.configFile), {
    // A finished download is an installation the launcher can already see; select it so the
    // panel's next refresh offers 启动 without another manual pick.
    onDone: async status => {
      const detected = await launcher.detect();
      const prefix = String(status.dir || '').toLowerCase().replace(/[\\/]+$/, '');
      const target = (detected.targets || []).find(item => item.kind === 'comfyui'
        && (!prefix || resolve(item.path).toLowerCase().startsWith(prefix)));
      if (target) await launcher.select(target.path, target.kind).catch(() => undefined);
    },
    // The install policy is optional and lives in the same settings document as everything else;
    // absent keys keep the old behaviour (any http/https direct link, no digest check).
    policy: async () => (await runtime.settings.read()).installer,
  });
  const ensureController = createJobControllerLoader(ctx);
  const sessions = new Map();
  const stopGuard = runtime.manualStopGuard = new ManualStopGuard(runtime,
    id => ctx.get?.('agents')?.get?.(id)?.session || sessions.get(id));
  const captureStops = () => stopGuard.captureAll();
  runtime.taskListeners.add(captureStops);
  ctx.effect(() => () => { runtime.taskListeners.delete(captureStops); sessions.clear(); });
  runtime.completionNotificationsAvailable = !!ctx.get?.('jobs');
  // 共享算力托管的 ComfyUI 状态：环境装好才算可启动，运行时在线也算就绪。
  const localComfyState = async () => {
    if (typeof localCompute?.snapshot !== 'function') return null;
    try {
      const snapshot = await localCompute.snapshot();
      const runtimeRow = Array.isArray(snapshot?.runtimes) ? snapshot.runtimes.find(row => row?.runtime === 'comfyui') : null;
      return {
        installed: snapshot?.comfyui?.environment?.installed === true,
        sourceInstalled: snapshot?.comfyui?.installed === true,
        online: runtimeRow?.probe?.online === true,
        managed: runtimeRow?.managed === true,
      };
    } catch { return null; }
  };
  // 本地算力托管/外部 ComfyUI 地址变更后，让创作插件跟随同一地址。
  const syncRuntimeToLocalComputeUrl = async (force = false) => {
    try {
      if (!force) {
        const mode = typeof localCompute?.comfyuiMode === 'function' ? localCompute.comfyuiMode() : 'bundled';
        if (mode !== 'external') return;
      }
      const desired = localCompute?.comfyuiUrl?.();
      if (typeof desired !== 'string' || !desired.trim()) return;
      if (normalizeUrl(desired) === runtime.url) return;
      await runtime.setUrl(desired);
    } catch { /* 地址同步失败不阻断设置读取，用户仍可在创作面板手动连接 */ }
  };
  const settings = async () => { await syncRuntimeToLocalComputeUrl(false); return { ...runtime.status(), token: runtime.token, protocol: 'MCP', launcher: await launcher.status(),
    installer: installer.getStatus(),
    mcp: { enabled: runtime.mcpEnabled, endpoint: runtime.frameOrigin + '/mcp',
      clientConfig: { mcpServers: { comfyui: { command: 'node', args: [assets.path('mcp-stdio.mjs')],
        env: { DSH_HOME: home } } } } } } };
  ctx.effect(() => () => runtime.stop());
  const config = await runtime.settings.read();
  const resume = agent => {
    sessions.set(agent.session.id, agent.session);
    if (stopGuard.capture(agent.session)) runtime.generations.changed();
    const sessionId = agent.session.id, jobs = agent.ctx?.get?.('jobs') || ctx.get?.('jobs');
    if (!jobs) return;
    for (const record of runtime.generations.records.values()) {
      if (record.sessionId !== sessionId || record.notificationAttached || record.notificationDelivered || record.notificationDisabled) continue;
      try {
        const resumed = resumeCompletionJob(jobs, record, runtime.generations, () => ensureController(agent));
        resumed?.catch(() => { /* Retry a transient startup failure on the next call. */ });
      } catch { /* Agent's job controller may not yet be attached; retry on its next tool call. */ }
    }
  };
  if (ctx.on) ctx.on('agent/created', ({ agent }) => { resume(agent); });
  runtime.extensionInstallation = await installComfyExtension(assets, config, runtime.frameOrigin);
  if (runtime.extensionInstallation.status !== 'installed') ctx.logger?.warn?.(runtime.extensionInstallation.message);
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/dsh-comfyui/api', handler: async (req, res) => {
      try {
        if (!sameOrigin(req)) { json(res, 403, { error: 'Origin mismatch' }); return; }
        if (req.method === 'GET') { if (!mcpToolsRegistered) void ensureMcp(); json(res, 200, await settings()); return; }
        if (req.method !== 'POST' || !sameOrigin(req) || req.headers['x-dsh-comfy-token'] !== runtime.token) { json(res, 403, { error: 'Authentication failed' }); return; }
        const body = await readJson(req);
        if (body.op === 'connect') { await runtime.setUrl(body.url); json(res, 200, await settings()); void ensureMcp(); }
        else if (body.op === 'setMcpEnabled') { await runtime.setMcpEnabled(body.enabled); json(res, 200, await settings()); }
        else if (body.op === 'launcherDetect') { json(res, 200, await launcher.detect()); }
        else if (body.op === 'launcherInspect') { json(res, 200, await launcher.inspect(body.path)); }
        else if (body.op === 'launcherSelect') { json(res, 200, await launcher.select(body.path, body.kind)); }
        else if (body.op === 'launcherStart') { json(res, 200, await launcher.start()); retryMcp(); }
        else if (body.op === 'localState') { json(res, 200, { comfyui: await localComfyState() }); }
        else if (body.op === 'managedStart') {
          if (typeof localCompute?.startManagedComfyUI !== 'function') throw new Error('本地算力插件未安装，无法启动 ComfyUI');
          const started = await localCompute.startManagedComfyUI();
          await syncRuntimeToLocalComputeUrl(true);
          json(res, 200, started); retryMcp();
        }
        else if (body.op === 'launcherPick') {
          const controller = new AbortController();
          const closed = () => { if (!res.writableEnded) controller.abort(); };
          res.on?.('close', closed);
          try { json(res, 200, await launcher.pick(body.kind, controller.signal)); }
          finally { res.off?.('close', closed); }
        }
        else if (body.op === 'installerStart') json(res, 200, await installer.start({ dir: body.dir, url: body.url }));
        else if (body.op === 'installerCancel') json(res, 200, installer.cancel());
        else if (body.op === 'installerPick') {
          const capability = ctx.get?.('directoryPicker')?.capability?.();
          const controller = new AbortController();
          const closed = () => { if (!res.writableEnded) controller.abort(); };
          res.on?.('close', closed);
          try {
            const path = capability?.kind === 'native' ? await capability.pick(controller.signal) : await pickWindowsPath('folder', controller.signal);
            json(res, 200, path ? { path } : { cancelled: true });
          } finally { res.off?.('close', closed); }
        }
        else if (body.op === 'check') { const stats = await runtime.request('/system_stats'); json(res, 200, { connected: true, system: stats.system }); void ensureMcp(); }
        else if (['galleryList', 'galleryDetails', 'galleryRemove'].includes(body.op)) {
          if (typeof body.sessionId !== 'string' || !body.sessionId || body.sessionId.length > 256) throw new Error('需要当前对话身份');
          const result = body.op === 'galleryList' ? runtime.gallery.list(body.sessionId, body.offset)
            : body.op === 'galleryDetails' ? await runtime.gallery.details(body.sessionId, body.promptId, body.imageId)
            : await runtime.gallery.remove(body.sessionId, body.promptId, body.imageId);
          json(res, 200, result);
        }
        else if (body.op === 'command') { json(res, 200, await runtime.command(body.sessionId, body.action, body.args, undefined, body.clientId)); }
        else if (body.op === 'marketList') {
          json(res, 200, await market.list({
            source: body.source === 'cloud' ? 'cloud' : 'local',
            keyword: typeof body.keyword === 'string' ? body.keyword : '',
            category: typeof body.category === 'string' ? body.category : '',
            sort: ['recommend', 'hot', 'new'].includes(body.sort) ? body.sort : 'recommend',
            page: Number(body.page) > 0 ? Math.trunc(Number(body.page)) : 1,
            pageSize: Number(body.pageSize) > 0 ? Math.min(100, Math.trunc(Number(body.pageSize))) : 20,
          }));
        }
        else if (body.op === 'marketCategories') { json(res, 200, await market.categories(body.source === 'cloud' ? 'cloud' : 'local')); }
        else if (body.op === 'marketDetail') { json(res, 200, await market.detail(body.source === 'cloud' ? 'cloud' : 'local', String(body.id || ''))); }
        else if (body.op === 'marketDownload') { json(res, 200, await market.download(body.source === 'cloud' ? 'cloud' : 'local', String(body.id || ''), body.overwrite === true)); }
        else if (body.op === 'cloudKeyStatus') { json(res, 200, await cloudKeyStatus(ctx)); }
        else if (body.op === 'cloudKeySave') {
          const saved = await saveCloudKey(ctx, body.apiKey);
          const probe = await probeCloudKey({ apiKey: String(body.apiKey || '') });
          json(res, 200, { ...saved, verified: probe.ok, error: probe.error });
        }
        else if (body.op === 'cloudKeyClear') { json(res, 200, await clearCloudKey(ctx)); }
        else throw new Error('Unknown operation');
      } catch(e) { json(res, 400, { error: e.message }); }
    }
  }));
  let mcpClient = null;
  let mcpToolsRegistered = false;
  let mcpConnecting = null;
  let mcpWarned = false;
  let disposed = false;
  ctx.effect(() => () => { disposed = true });
  async function ensureMcp() {
    if (disposed) return null;
    if (mcpToolsRegistered) return mcpClient;
    if (mcpConnecting) return mcpConnecting;
    mcpConnecting = (async () => {
      try {
        const connected = await connectMcp(runtime.frameOrigin + '/mcp', runtime.token);
        mcpClient = connected;
        registerMcpTools(connected);
        return connected;
      } catch (error) {
        if (!mcpWarned) {
          mcpWarned = true;
          ctx.logger?.warn?.('ComfyUI MCP 未连接：' + (error instanceof Error ? error.message : String(error)));
        }
        return null;
      } finally {
        mcpConnecting = null;
      }
    })();
    return mcpConnecting;
  }
  function retryMcp(attempts = 15) {
    let left = attempts;
    const tick = () => {
      if (disposed || mcpToolsRegistered || left <= 0) return;
      left -= 1;
      void ensureMcp().then(client => { if (!client && left > 0) setTimeout(tick, 2000); });
    };
    tick();
  }
  await ensureMcp();
  // Event streams are EventSource connections, which cannot send a header. The panel therefore
  // exchanges its control-plane credential (header, POST body) for a short-lived, session-bound
  // HttpOnly cookie plus a one-time ticket; the master token itself never enters a URL.
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/dsh-comfyui/ticket', handler: async (req, res) => {
    if (!sameOrigin(req)) { json(res, 403, { error: 'Origin mismatch' }); return; }
    await runtime.handleEventTicket(req, res);
  } }));
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/dsh-comfyui/events', handler: (req, res) => {
    const query = new URL(req.url, 'http://localhost').searchParams;
    const authorized = req.method === 'GET' && req.headers['sec-fetch-site'] !== 'cross-site' && sameOrigin(req)
      ? runtime.authorizeEvents(req, query.get('sessionId')) : null;
    if (!authorized) { json(res, 403, { error: 'Authentication failed' }); return; }
    const sessionId = authorized.sessionId;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    const publish = () => { if (!res.destroyed) res.write('data: ' + JSON.stringify({ tasks: runtime.taskResults(sessionId) }) + '\n\n'); };
    runtime.taskListeners.add(publish); publish();
    const heartbeat = setInterval(() => { if (!res.destroyed) res.write(': heartbeat\n\n'); }, 20000);
    const close = () => { clearInterval(heartbeat); runtime.taskListeners.delete(publish); };
    res.on('close', close); ctx.effect(() => () => { close(); res.end(); });
  } }));
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/dsh-comfyui/media',
    handler: (req, res) => runtime.media.handle(req, res).catch(error => {
      if (!res.headersSent) json(res, 502, { error: error.message }); else res.destroy(error);
    }) }));
  function registerMcpTools(client) {
    if (mcpToolsRegistered) return;
    for (const tool of client.tools) {
    ctx.effect(() => ctx.tools.register(createMcpToolDefinition(ctx, {
      name: 'mcp__comfyui__' + tool.name, rawName: tool.name,
      description: tool.description + (!tool.annotations.readOnlyHint ? ' 面板连接不可用时停止操作，勿另写脚本绕过面板修改或提交。' : ''), inputSchema: nativeToolSchema(tool),
      async call(args, exec) {
        const sessionId = exec?.agent?.session?.id;
        if (!sessionId) throw new Error('ComfyUI MCP 未获得 dsh 当前对话身份，请重新加载插件；不要通过扫描硬盘寻找 sessionId。');
        sessions.set(sessionId, exec.agent.session);
        if (tool.name === 'run') stopGuard.check(sessionId);
        resume(exec.agent);
        if (['list_reference_images', 'upload_image'].includes(tool.name) && !args.dataBase64) {
          if (!runtime.mcpEnabled) throw new Error('MCP 已关闭');
          const images = referenceImages(exec.agent.session);
          if (tool.name === 'list_reference_images') {
            const data = { images }; return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
          }
          const image = args.attachmentId ? images.find(image => image.attachmentId === args.attachmentId) : images[0];
          if (!image) throw new Error('当前对话没有该参考图，请先上传图片并用 list_reference_images 查看');
          const attachments = exec.agent.ctx?.get?.('attachments') || ctx.get?.('attachments');
          if (!attachments) throw new Error('dsh 未提供图片附件存储');
          const stored = await attachments.readImage(image, exec.signal);
          // Refuse an unusable attachment before it can lock the graph: claiming the write lease
          // and then failing on MIME or size would leave the canvas reserved for a call that never
          // writes anything (the reviewer's second ghost-session path).
          assertUploadable(image.mediaType, stored.data);
          // runtime.command() takes the write lease at the dispatch, so the bind_image this path may
          // issue is covered. Claiming it here as well is the pre-flight: an upload of several
          // megabytes should not be paid for when another conversation owns the canvas. It is the
          // same call the dispatch would make for this conversation, so it renews rather than races.
          if (typeof runtime.acquireLease === 'function') runtime.acquireLease(sessionId);
          const data = await uploadImage(runtime, { ...args, sessionId, bytes: stored.data, mediaType: image.mediaType }, exec.signal);
          return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
        }
        if (!mcpClient) throw new Error('ComfyUI MCP 未连接，请启动 ComfyUI 后刷新面板');
        const invoke = signal => mcpClient.rpc('tools/call', { name: tool.name, arguments: args, _meta: { dshSessionId: sessionId } }, signal);
        if (tool.name === 'run') {
          const jobs = exec.agent.ctx?.get?.('jobs') || ctx.get?.('jobs');
          const result = await runWithCompletionJob(jobs, sessionId, invoke, runtime.generations, exec.signal,
            () => ensureController(exec.agent));
          if (!result.isError) runtime.completionNotificationStates.set(sessionId, result.structuredContent.completionNotification === true);
          return result;
        }
        return invoke(exec.signal);
      }
    })));
    }
    mcpToolsRegistered = true;
  }
  for (const agent of ctx.get?.('agents')?.list?.() || []) resume(agent);
}
