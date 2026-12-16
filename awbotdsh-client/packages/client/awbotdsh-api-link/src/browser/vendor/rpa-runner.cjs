'use strict';

/**
 * RPA 执行端：把平台派发的 Automa 工作流跑在这台机器的指纹窗口里。
 *
 * 链路：平台「RPA 任务」目标设备＝AWBotDSH 浏览器 → 主机令牌通道领取 →
 * 打开（或复用）任务指定的指纹窗口 → 经 CDP 进 Automa 自己的扩展页发
 * `background--workflow:execute` → 盯 Automa 的执行台账到终态 → 回传结果。
 *
 * 四条底线：
 *  - 只连本机内核（127.0.0.1 上的 CDP 端口），不监听也不外连；
 *  - 不回传任何目标平台口令（平台侧本来就没存）；
 *  - 工作流正文原样交给 Automa，客户端不解释业务语义；
 *  - 发信方必须是「插件自己的页面」：Automa 后台只在 chrome.runtime.onMessage 上收
 *    `background--*`，而 service worker 自己 sendMessage 收不到自己（实测如此），
 *    所以这里找插件页面当发信方，不去调插件内部函数。
 */

const wsClient = require('./ws-client.cjs');
const launch = require('./launch.cjs');
const profiles = require('./profiles.cjs');
const extensions = require('./chrome-extensions.cjs');

/**
 * 盯台账的间隔；「压根没开始跑」的判定窗口（秒）。
 *
 * 判定要留够余量：Automa 的运行中状态表只在状态被改写时才落存储，
 * 一次真的开始完全可能先只出现在执行台账里。窗口太短会把一次正常执行误判成失败。
 */
const POLL_MS = 1500;
const START_GRACE_SECONDS = 90;
/** 单条任务最长等待的兜底上限（秒）：任务自己没填或填得离谱时按它收口。 */
const DEFAULT_LIMIT_SECONDS = 3600;
const MAX_LIMIT_SECONDS = 24 * 3600;

const state = {
  active: false,
  taskId: 0,
  executionId: 0,
  name: '',
  profileId: '',
  note: '',
  startedAt: 0
};

function sleep(ms, signal) {
  if (signal && signal.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('RPA 已取消'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(signal.reason instanceof Error ? signal.reason : new Error('RPA 已取消')); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function clip(value, max) {
  const raw = typeof value === 'string' ? value.trim() : '';
  return raw.length > max ? raw.slice(0, max) : raw;
}

/** 一次只跑一条：平台侧抢单已经是原子的，本机再串行一遍，避免互相抢标签页。 */
function isBusy() {
  return state.active;
}

function status() {
  return { ...state };
}

/**
 * 浏览器级 CDP 会话：既能按 target 挂接调用，也能收事件。
 * ws-client.browserSession 只认 type==='page' 的第一个页面，这里需要自己挑发信页。
 */
function makeSession(client, signal) {
  let seq = 0;
  const pending = new Map();
  client.onText((raw) => {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (!message || typeof message !== 'object' || !message.id) return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error.message || 'CDP 调用失败'));
    else entry.resolve(message.result || {});
  });
  if (signal) {
    const onAbort = () => {
      for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('RPA 已取消')); }
      pending.clear();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    client.onClose(() => signal.removeEventListener('abort', onAbort));
  }
  function call(method, params, sessionId, timeoutMs, force) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted && !force) { reject(new Error('RPA 已取消')); return; }
      const id = (seq += 1);
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('CDP 调用超时：' + method));
      }, timeoutMs || 10000);
      pending.set(id, { resolve, reject, timer });
      const payload = { id, method, params: params || {} };
      if (sessionId) payload.sessionId = sessionId;
      client.sendText(JSON.stringify(payload));
    });
  }
  return {
    call: (method, params, timeoutMs) => call(method, params, '', timeoutMs),
    callIn: (sessionId, method, params, timeoutMs, force) =>
      call(method, params, sessionId, timeoutMs, force),
    attach: async (targetId, force) => {
      const attached = await call('Target.attachToTarget', { targetId, flatten: true }, '', 8000, force);
      return attached.sessionId;
    },
    detach: (targetId, force) => call('Target.detachToTarget', { targetId }, '', 4000, force).catch(() => null),
    targets: async () => {
      const result = await call('Target.getTargets', {}, '', 8000);
      return Array.isArray(result.targetInfos) ? result.targetInfos : [];
    },
    close: () => client.close()
  };
}

/** 在某个 target 里执行表达式：表达式自己返回字符串，避免 CDP 远程对象跨上下文。 */
async function evalIn(session, targetId, expression, timeoutMs, force) {
  const sessionId = await session.attach(targetId, force);
  try {
    const result = await session.callIn(
      sessionId,
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      timeoutMs || 10000,
      force
    );
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || '插件页执行异常');
    }
    return result.result ? result.result.value : undefined;
  } finally {
    await session.detach(targetId, force);
  }
}

function parseJson(raw, fallback) {
  try {
    const parsed = JSON.parse(String(raw ?? ''));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

/** 发信用的扩展页面：优先用内核里已经开着的插件页（Automa 的 newtab/popup）。 */
async function findSenderTarget(session) {
  const infos = await session.targets();
  const id = extensions.runtimeId('automa') || 'hgppffefgolfkiliifdijnpnjbophdmh';
  const page = infos.find(
    (item) => item.type === 'page' && String(item.url || '').startsWith('chrome-extension://' + id + '/')
  );
  return page ? page.targetId : '';
}

/**
 * 一个插件页面都没有时，临时开一个当发信方。
 * 扩展 ID 不硬编码：解包加载时 ID 由 manifest.key 派生，这里先从已有插件相关 target 里取，
 * 完全没有线索才用内置 Automa 的固定 ID 试一次。
 */
async function openSenderTarget(session) {
  const id = extensions.runtimeId('automa') || 'hgppffefgolfkiliifdijnpnjbophdmh';
  for (const page of ['newtab.html', 'popup.html', 'params.html']) {
    try {
      const created = await session.call('Target.createTarget', {
        url: 'chrome-extension://' + id + '/' + page
      }, 8000);
      if (created && created.targetId) return created.targetId;
    } catch {
      /* 这个页面打不开就换下一个 */
    }
  }
  return '';
}

/** 触发 Automa 跑这份流程：正文原样带上，任务参数当 Automa 变量注入，不弹参数框。 */
function triggerExpression(workflow, variables, tabId) {
  const options = { checkParams: false, variables, data: { variables } };
  if (tabId) options.tabId = tabId;
  const payload = JSON.stringify({ ...workflow, options });
  return (
    'new Promise((resolve) => {' +
    'try {' +
    'chrome.runtime.sendMessage({ name: "background--workflow:execute", data: ' +
    payload +
    ' }, () => resolve(JSON.stringify({ sent: true, error: chrome.runtime.lastError ? String(chrome.runtime.lastError.message) : "" })));' +
    '} catch (error) { resolve(JSON.stringify({ sent: false, error: String((error && error.message) || error) })); }' +
    '})'
  );
}

/**
 * 一次读回「还在跑吗」+「跑成什么样」：
 * workflowStates 是 Automa 的运行中状态表，logs 库的 items 表是它的执行台账（历史页同源）。
 */
function stopExpression(workflowId) {
  return 'new Promise((resolve) => { try { chrome.runtime.sendMessage({ type: "workflow:stop", id: ' + JSON.stringify(workflowId) + ' }, () => resolve(JSON.stringify({ sent: true, error: chrome.runtime.lastError ? String(chrome.runtime.lastError.message) : "" }))); } catch (error) { resolve(JSON.stringify({ sent: false, error: String((error && error.message) || error) })); } })';
}

function outcomeExpression(workflowId, notBefore) {
  return (
    '(async () => {' +
    'const out = { running: false, item: null, error: "" };' +
    'try {' +
    'const stored = await chrome.storage.local.get("workflowStates");' +
    'const raw = stored ? stored.workflowStates : null;' +
    // Automa 在不同版本里把这个表存成数组或按 id 索引的对象，两种都要认
    'const rows = Array.isArray(raw) ? raw : (raw && typeof raw === "object" ? Object.values(raw) : []);' +
    'out.running = rows.some((row) => row && row.workflowId === ' +
    JSON.stringify(workflowId) +
    ');' +
    '} catch (error) { out.error += "状态表读取失败:" + String((error && error.message) || error); }' +
    'out.item = await new Promise((resolve) => {' +
    'let request;' +
    'try { request = indexedDB.open("logs", 1); }' +
    'catch (error) { out.error += " 台账打不开:" + String(error); return resolve(null); }' +
    'request.onerror = () => resolve(null);' +
    'request.onsuccess = () => {' +
    'const database = request.result;' +
    'try {' +
    'if (!database.objectStoreNames.contains("items")) { resolve(null); return; }' +
    'const store = database.transaction("items", "readonly").objectStore("items");' +
    'const cursorRequest = store.openCursor(null, "prev");' +
    'let scanned = 0;' +
    'cursorRequest.onsuccess = (event) => {' +
    'const cursor = event.target.result;' +
    'if (!cursor || scanned >= 200) { resolve(null); return; }' +
    'scanned += 1;' +
    'const value = cursor.value;' +
    'if (value && value.workflowId === ' +
    JSON.stringify(workflowId) +
    ' && Number(value.startedAt) >= ' +
    Number(notBefore) +
    ') { resolve({ status: String(value.status || ""), message: String(value.message || ""), startedAt: Number(value.startedAt) || 0, endedAt: Number(value.endedAt) || 0 }); return; }' +
    'cursor.continue();' +
    '};' +
    'cursorRequest.onerror = () => resolve(null);' +
    '} catch (error) { out.error += " 台账读取异常:" + String((error && error.message) || error); resolve(null); } finally { try { database.close(); } catch (ignored) {} }' +
    '};' +
    '});' +
    'return JSON.stringify(out);' +
    '})()'
  );
}

/** 起始地址必须在创建标签页之前完成校验，且只接受绝对 http(s) 地址。 */
function normalizeStartUrl(raw) {
  const text = clip(raw, 2000);
  if (!text) return '';
  let url;
  try { url = new URL(text); } catch { throw new Error('起始地址不是合法的绝对 URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('起始地址只允许不带凭据的 http(s) URL');
  }
  return url.toString();
}

/** 给新建 target 打主世界唯一标记；后续只能认这个标记，不能按网址或活动标签猜测。 */
async function markWorkTarget(session, targetId) {
  const marker = '__awbotdsh_work_' + require('node:crypto').randomBytes(16).toString('hex');
  const source = '(() => { try { Object.defineProperty(window, ' + JSON.stringify(marker) +
    ', { value: true, configurable: false }); } catch (_) {} })()';
  const attached = await session.attach(targetId);
  try {
    await session.callIn(attached, 'Page.addScriptToEvaluateOnNewDocument', { source }, 8000);
    await session.callIn(attached, 'Runtime.evaluate', { expression: source, returnByValue: true }, 8000);
  } finally {
    await session.detach(targetId);
  }
  return marker;
}

/** 从扩展页逐个核对主世界标记；命中数不是 1 就失败，绝不退回活动标签或同网址标签。 */
async function findCreatedWorkTab(session, senderTargetId, marker) {
  const expression =
    '(async () => {' +
    'const hits = [];' +
    'try {' +
    'const tabs = await chrome.tabs.query({});' +
    'for (const tab of tabs) {' +
    'if (!tab.id) continue;' +
    'try {' +
    'const rows = await chrome.scripting.executeScript({' +
    'target: { tabId: tab.id }, world: "MAIN",' +
    'func: (key) => Boolean(window[key] === true), args: [' + JSON.stringify(marker) + ']' +
    '});' +
    'if (rows && rows[0] && rows[0].result === true) hits.push(tab.id);' +
    '} catch (_) {}' +
    '}' +
    'return JSON.stringify({ ids: hits });' +
    '} catch (error) { return JSON.stringify({ ids: hits, error: String((error && error.message) || error) }); }' +
    '})()';
  const parsed = parseJson(await evalIn(session, senderTargetId, expression, 15000), null);
  if (!parsed || !Array.isArray(parsed.ids)) {
    throw new Error('无法确认新建工作标签页：' + String(parsed?.error || '插件没有响应'));
  }
  if (parsed.ids.length !== 1) {
    throw new Error('无法唯一确认新建工作标签页（命中 ' + parsed.ids.length + ' 个），已拒绝操作其它标签页');
  }
  return Number(parsed.ids[0]) || 0;
}

/** 任务没指定窗口时：用 Agent 默认窗口，没有就取最近更新的一个（列表按 updated_at 倒序）。 */
function autoPickProfile() {
  const agent = profiles.agentProfile();
  if (agent && agent.id) return agent.id;
  const list = profiles.list();
  return list.length ? list[0].id : '';
}

function limitSecondsOf(task) {
  const raw = Number(task.timeoutSeconds);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_LIMIT_SECONDS;
  return Math.min(Math.max(Math.round(raw), 30), MAX_LIMIT_SECONDS);
}

function assertWorkflow(workflow) {
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
    throw new Error('派发正文不是 Automa 工作流 JSON 对象');
  }
  const drawflow = workflow.drawflow;
  if (!drawflow || !Array.isArray(drawflow.nodes) || !drawflow.nodes.length) {
    throw new Error('这份 Automa 流程里没有任何区块：请在 Automa 画布补齐后重新导出');
  }
  const labels = drawflow.nodes.map((node) => String((node && node.label) || ''));
  if (!labels.includes('trigger')) {
    throw new Error('这份 Automa 流程里没有触发区块（Trigger）：Automa 无法开始执行');
  }
}

/** 起窗口 → 找发信页 → 触发工作流 → 盯台账到终态。 */
async function execute(task, signal) {
  assertWorkflow(task.workflow);
  const startUrl = normalizeStartUrl(task.startUrl);
  const requested = clip(task.profileId, 64);
  const profileId = requested || autoPickProfile();
  const profile = profiles.get(profileId);
  if (!profile) {
    throw new Error(
      '指纹窗口「' + (requested || '（本机还没有任何窗口）') + '」不存在：请在客户端「浏览器」页新建后重试'
    );
  }
  state.note = '正在打开指纹窗口「' + (profile.name || profileId) + '」';
  const opened = await launch.open(profileId, signal);
  const port = Number(opened.cdpPort) || 0;
  if (!port) throw new Error('指纹窗口没有可用的调试端口');

  const endpoint = await wsClient.browserWs(port, signal);
  if (!endpoint) throw new Error('指纹内核 CDP 不可用');
  const client = await wsClient.connect(endpoint, { timeoutMs: 8000, signal });
  const session = makeSession(client, signal);
  let temporarySender = false;
  let createdWorkTargetId = '';
  try {
    let senderTargetId = await findSenderTarget(session);
    temporarySender = !senderTargetId;
    if (!senderTargetId) senderTargetId = await openSenderTarget(session);
    if (!senderTargetId) {
      throw new Error(
        '这个窗口里找不到 Automa 插件页面：请确认客户端内置插件已随包分发（「浏览器」页打开窗口后手动点一次插件图标），再重开该窗口'
      );
    }
    state.note = '已连上 Automa，正在准备落脚点';

    let tabId = 0;
    if (startUrl) {
      const created = await session.call('Target.createTarget', { url: startUrl }, 8000);
      createdWorkTargetId = String(created?.targetId || '');
      if (!createdWorkTargetId) throw new Error('新建起始地址标签页失败：浏览器没有返回 targetId');
      const marker = await markWorkTarget(session, createdWorkTargetId);
      await sleep(1000, signal);
      tabId = await findCreatedWorkTab(session, senderTargetId, marker);
      if (!tabId) throw new Error('无法确认新建工作标签页');
    }

    const workflow = task.workflow;
    const workflowId = clip(workflow.id, 64) || 'botbuddy-' + state.executionId;
    const notBefore = Date.now() - 2000;
    state.note = '已触发工作流，等待执行结果';
    const triggered = parseJson(
      await evalIn(
        session,
        senderTargetId,
        triggerExpression({ ...workflow, id: workflowId }, task.params || {}, tabId),
        8000
      ),
      {}
    );
    if (!triggered || !triggered.sent) {
      throw new Error('触发 Automa 失败：' + ((triggered && triggered.error) || '插件没有响应'));
    }
    if (triggered.error) {
      throw new Error('Automa 后台拒了这次触发：' + triggered.error);
    }
    return await waitForOutcome(session, senderTargetId, workflowId, notBefore, task, signal);
  } finally {
    if (createdWorkTargetId) {
      await session.call('Target.closeTarget', { targetId: createdWorkTargetId }, 4000, true).catch(() => null);
    }
    if (temporarySender && senderTargetId) {
      await session.call('Target.closeTarget', { targetId: senderTargetId }, 4000, true).catch(() => null);
    }
    client.close();
  }
}

/** 触发之后到终态：读台账、认「没开始」、按 timeoutSeconds 收口。 */
async function waitForOutcome(session, senderTargetId, workflowId, notBefore, task, signal) {
  const limit = limitSecondsOf(task);
  const deadline = Date.now() + limit * 1000;
  const startedBy = Date.now() + START_GRACE_SECONDS * 1000;
  let seenRunning = false;
  try {
    for (;;) {
      if (signal && signal.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error('RPA 已取消');
      }
      if (Date.now() > deadline) {
        await evalIn(session, senderTargetId, stopExpression(workflowId), 4000, true).catch(() => undefined);
        return {
          status: 'failed',
          message: '超过 ' + limit + ' 秒仍未跑完，客户端已停止等待',
          output: { workflowId, seenRunning }
        };
      }
      await sleep(POLL_MS, signal);
      const outcome = parseJson(
        await evalIn(session, senderTargetId, outcomeExpression(workflowId, notBefore), 10000),
        null
      );
      if (!outcome) continue;
      if (outcome.item) {
        const status = String(outcome.item.status || '').toLowerCase();
        const durationMs =
          outcome.item.endedAt && outcome.item.startedAt
            ? outcome.item.endedAt - outcome.item.startedAt
            : null;
        return {
          status: status === 'success' ? 'success' : 'failed',
          message:
            status === 'success'
              ? ''
              : outcome.item.message || 'Automa 把这次执行记为「' + outcome.item.status + '」',
          output: { workflowId, automaStatus: outcome.item.status, durationMs }
        };
      }
      if (outcome.running) {
        seenRunning = true;
        continue;
      }
      if (!seenRunning && Date.now() > startedBy) {
        return {
          status: 'failed',
          message:
            'Automa 没有开始执行这份工作流：通常是流程正文里缺触发区块、或这个窗口的插件没有响应。' +
            (outcome.error ? '（插件侧提示：' + outcome.error + '）' : ''),
          output: { workflowId }
        };
      }
    }
  } catch (error) {
    await evalIn(session, senderTargetId, stopExpression(workflowId), 4000, true).catch(() => undefined);
    throw error;
  }
}

function workflowCatalogExpression() {
  return '(async () => { try { const stored = await chrome.storage.local.get(["workflows", "teamWorkflows", "workflowHosts"]); const values = (value) => Array.isArray(value) ? value : (value && typeof value === "object" ? Object.values(value) : []); const all = values(stored.workflows).concat(values(stored.workflowHosts)); const teams = stored.teamWorkflows && typeof stored.teamWorkflows === "object" ? Object.values(Object.values(stored.teamWorkflows)[0] || {}) : []; return JSON.stringify(all.concat(values(teams)).filter((item) => item && typeof item === "object").map((item) => ({ ...item, id: String(item.id || item.hostId || "") }))); } catch (error) { return JSON.stringify({ error: String((error && error.message) || error) }); } })()';
}

async function withAutoma(profileId, signal, work) {
  const id = clip(profileId, 64) || autoPickProfile();
  const profile = profiles.get(id);
  if (!profile) throw new Error('指纹窗口不存在：' + (id || '本机还没有任何窗口'));
  const opened = await launch.open(id, signal);
  const port = Number(opened.cdpPort) || 0;
  if (!port) throw new Error('指纹窗口没有可用的调试端口');
  const endpoint = await wsClient.browserWs(port, signal);
  if (!endpoint) throw new Error('指纹内核 CDP 不可用');
  const client = await wsClient.connect(endpoint, { timeoutMs: 8000, signal });
  const session = makeSession(client, signal);
  let senderTargetId = '';
  let temporarySender = false;
  try {
    senderTargetId = await findSenderTarget(session);
    temporarySender = !senderTargetId;
    if (!senderTargetId) senderTargetId = await openSenderTarget(session);
    if (!senderTargetId) throw new Error('这个窗口里找不到 Automa 插件页面');
    return await work(session, senderTargetId);
  } finally {
    if (temporarySender && senderTargetId) await session.call('Target.closeTarget', { targetId: senderTargetId }, 4000, true).catch(() => null);
    client.close();
  }
}

async function readCatalog(session, senderTargetId) {
  const parsed = parseJson(await evalIn(session, senderTargetId, workflowCatalogExpression(), 10000), null);
  if (!Array.isArray(parsed)) throw new Error('读取 Automa 工作流失败：' + String(parsed?.error || '插件没有响应'));
  return parsed;
}

function workflowSummary(workflow) {
  const drawflow = workflow.drawflow;
  const nodes = drawflow && Array.isArray(drawflow.nodes) ? drawflow.nodes : [];
  const trigger = workflow.trigger || (drawflow && drawflow.data) || {};
  const triggers = Array.isArray(trigger.triggers) ? trigger.triggers : (trigger.type ? [trigger] : []);
  return {
    id: String(workflow.id || workflow.hostId || ''),
    name: clip(workflow.name, 300),
    description: clip(workflow.description, 1000),
    disabled: workflow.isDisabled === true,
    createdAt: Number(workflow.createdAt) || 0,
    updatedAt: Number(workflow.updatedAt) || 0,
    nodeCount: nodes.length,
    triggerCount: triggers.length,
  };
}

async function catalog(profileId, options = {}) {
  return withAutoma(profileId, options.signal, async (session, senderTargetId) =>
    (await readCatalog(session, senderTargetId)).slice(0, 500).map(workflowSummary));
}

async function get(profileId, workflowId, options = {}) {
  const id = clip(workflowId, 128);
  if (!id) throw new Error('请提供 Automa 工作流 id');
  return withAutoma(profileId, options.signal, async (session, senderTargetId) => {
    const workflow = (await readCatalog(session, senderTargetId)).find((item) => String(item.id || '') === id);
    if (!workflow) throw new Error('Automa 工作流不存在：' + id);
    return workflow;
  });
}

async function stop(profileId, workflowId, options = {}) {
  const id = clip(workflowId, 128);
  if (!id) throw new Error('请提供 Automa 工作流 id');
  return withAutoma(profileId, options.signal, async (session, senderTargetId) => {
    const result = parseJson(await evalIn(session, senderTargetId, stopExpression(id), 8000), {});
    if (!result || !result.sent || result.error) throw new Error('停止 Automa 失败：' + String(result?.error || '插件没有响应'));
    return { stopped: true, workflowId: id };
  });
}

module.exports = {
  isBusy,
  status,
  // 与 Automa 的通信契约（消息名与报文形状）单独导出：改动这几串字符就等于改契约，
  // 需要 tools/_rpa-unit.js 里那条假 CDP 回归一起过。
  buildTriggerExpression: triggerExpression,
  buildOutcomeExpression: outcomeExpression,
  normalizeStartUrl,
  findCreatedWorkTab,
  assertWorkflow,
  limitSecondsOf,
  catalog,
  get,
  stop,
  /** 跑一条已认领的任务：任何异常都收口成一次 failed 回传，绝不让任务卡在「执行中」。 */
  run: async (task, options = {}) => {
    const signal = options.signal;
    if (state.active) throw new Error('本机正在跑另一条 RPA 任务，请等它结束');
    state.active = true;
    state.taskId = Number(task.taskId) || 0;
    state.executionId = Number(task.executionId) || 0;
    state.name = clip(task.taskName, 200);
    state.profileId = clip(task.profileId, 64);
    state.startedAt = Date.now();
    state.note = '已领取，正在准备窗口';
    try {
      const outcome = await execute(task, signal);
      state.note = outcome.status === 'success' ? '执行完成' : '执行结束（失败）';
      return outcome;
    } catch (error) {
      const message = clip((error && error.message) || '执行失败', 500);
      state.note = message;
      return { status: 'failed', message, output: {} };
    } finally {
      state.active = false;
    }
  }
};
