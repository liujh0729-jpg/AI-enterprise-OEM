'use strict';

/**
 * 最小 WebSocket + CDP 客户端：只服务本机指纹内核（127.0.0.1）。
 *
 * Electron 31 内置 Node 20 没有全局 WebSocket；这里实现 RFC6455 的必要子集
 * （握手、掩码文本帧、ping/pong、close）用于 Runtime/Page/Target/Browser 命令。
 */

const crypto = require('node:crypto');
const http = require('node:http');

const MAX_WS_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_HTTP_RESPONSE_BYTES = 4 * 1024 * 1024;

function connect(wsUrl, options = {}) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(wsUrl);
    } catch (error) {
      reject(error);
      return;
    }
    if (url.protocol !== 'ws:') {
      reject(new Error('仅支持本机 ws:// 地址'));
      return;
    }
    const host = String(url.hostname || '').replace(/^\[|\]$/g, '');
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
      reject(new Error('CDP 只允许连接本机回环地址'));
      return;
    }
    const signal = options.signal;
    if (signal && signal.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('CDP 连接已取消'));
      return;
    }
    const key = crypto.randomBytes(16).toString('base64');
    const request = http.request({
      hostname: url.hostname,
      port: url.port || 80,
      path: url.pathname + url.search,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    });
    let client = null;
    const onAbort = () => {
      if (client) client.close();
      else request.destroy(signal.reason instanceof Error ? signal.reason : new Error('CDP 连接已取消'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(
      () => request.destroy(new Error('WebSocket 连接超时')),
      options.timeoutMs || 5000,
    );
    request.on('upgrade', (res, socket, head) => {
      clearTimeout(timer);
      socket.setNoDelay(true);
      client = makeClient(socket);
      if (signal) {
        client.onClose(() => signal.removeEventListener('abort', onAbort));
        if (signal.aborted) client.close();
      }
      resolve(client);
      // 升级应答可能和首批帧一起到达（内核常常握手后立刻推事件），
      // head 若不当成正常数据喂进去，就会被当成"还没收到帧"而白等超时。
      if (head && head.length) queueMicrotask(() => client.push(head));
    });
    request.on('response', (res) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(new Error('WebSocket 握手失败：HTTP ' + res.statusCode));
    });
    request.on('error', (error) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(error);
    });
    request.end();
  });
}

function makeClient(socket) {
  let buffer = Buffer.alloc(0);
  const listeners = [];
  const closeListeners = [];
  let closed = false;
  let notified = false;

  function notifyClosed() {
    if (notified) return;
    notified = true;
    closed = true;
    for (const cb of closeListeners) {
      try {
        cb();
      } catch {
        /* 单个监听器异常不影响其它 */
      }
    }
  }

  function sendFrame(opcode, payload) {
    if (closed) return;
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
    const mask = crypto.randomBytes(4);
    let header;
    if (data.length < 126) {
      header = Buffer.alloc(2);
      header[1] = 0x80 | data.length;
    } else if (data.length < 65536) {
      header = Buffer.alloc(4);
      header[1] = 0x80 | 126;
      header.writeUInt16BE(data.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(data.length), 2);
    }
    header[0] = 0x80 | opcode;
    const masked = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i += 1) masked[i] = data[i] ^ mask[i % 4];
    try {
      socket.write(Buffer.concat([header, mask, masked]));
    } catch {
      /* closed */
    }
  }

  function close() {
    if (closed) return;
    try {
      sendFrame(0x8, Buffer.alloc(0));
    } catch {
      /* ignore */
    }
    closed = true;
    try {
      socket.destroy();
    } catch {
      /* ignore */
    }
  }

  function push(chunk) {
    if (closed) return;
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const first = buffer[0];
      const second = buffer[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) === 0x80;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        const extended = buffer.readBigUInt64BE(2);
        if (extended > BigInt(MAX_WS_FRAME_BYTES)) {
          close();
          return;
        }
        length = Number(extended);
        offset = 10;
      }
      if (length > MAX_WS_FRAME_BYTES) {
        close();
        return;
      }
      let mask = null;
      if (masked) {
        if (buffer.length < offset + 4) return;
        mask = buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      if (buffer.length < offset + length) return;
      let payload = buffer.subarray(offset, offset + length);
      if (mask) {
        const unmasked = Buffer.alloc(payload.length);
        for (let i = 0; i < payload.length; i += 1) unmasked[i] = payload[i] ^ mask[i % 4];
        payload = unmasked;
      }
      buffer = buffer.subarray(offset + length);
      if (opcode === 0x1) {
        for (const cb of listeners) {
          try {
            cb(payload.toString('utf8'));
          } catch {
            /* 单个监听器异常不影响其它 */
          }
        }
      } else if (opcode === 0x8) {
        close();
        return;
      } else if (opcode === 0x9) sendFrame(0xa, payload);
    }
  }
  socket.on('data', push);
  socket.on('close', () => {
    closed = true;
    notifyClosed();
  });
  socket.on('error', () => {
    closed = true;
    notifyClosed();
  });

  return {
    sendText: (text) => sendFrame(0x1, text),
    onText: (cb) => listeners.push(cb),
    onClose: (cb) => {
      // 握手尾包里可能已经出现关闭帧：此时调用方才拿到 client，
      // 必须把"已关闭"补送一次，否则调用方会一直等一个不会再来的事件。
      if (notified) queueMicrotask(cb);
      else closeListeners.push(cb);
    },
    push,
    close,
  };
}

/** 发起一次 CDP 调用并等待同 id 的结果。 */
async function cdpCall(wsUrl, method, params, timeoutMs = 8000, signal) {
  const client = await connect(wsUrl, { timeoutMs, signal });
  return new Promise((resolve, reject) => {
    let seq = 0;
    let settled = false;
    const succeed = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      client.close();
      resolve(value);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      client.close();
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error('CDP 调用超时：' + method)), timeoutMs);
    const onAbort = () => fail(signal.reason instanceof Error ? signal.reason : new Error('CDP 调用已取消'));
    client.onClose(() => fail(new Error('CDP 连接已断开')));
    client.onText((text) => {
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (!message || message.id !== seq) return;
      if (message.error) fail(new Error(message.error.message || 'CDP 调用失败：' + method));
      else succeed(message.result || {});
    });
    seq += 1;
    client.sendText(JSON.stringify({ id: seq, method, params: params || {} }));
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    }
  });
}

async function cdpEvaluate(wsUrl, expression, timeoutMs = 8000, signal) {
  const result = await cdpCall(
    wsUrl,
    'Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true },
    timeoutMs,
    signal,
  );
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || 'CDP 执行异常');
  }
  return result.result ? result.result.value : undefined;
}

function getJson(port, pathname, timeoutMs = 2000, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('CDP 请求已取消'));
      return;
    }
    let settled = false;
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const succeed = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const request = http.get(
      'http://127.0.0.1:' + port + pathname,
      { timeout: timeoutMs },
      (res) => {
        const chunks = [];
        let bytes = 0;
        res.on('data', (chunk) => {
          const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += data.length;
          if (bytes > MAX_HTTP_RESPONSE_BYTES) {
            res.destroy(new Error('CDP HTTP 响应超过 4 MiB 上限'));
            return;
          }
          chunks.push(data);
        });
        res.on('end', () => {
          try {
            succeed(JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')));
          } catch {
            succeed(null);
          }
        });
        res.on('error', fail);
      },
    );
    const onAbort = () => request.destroy(signal.reason instanceof Error ? signal.reason : new Error('CDP 请求已取消'));
    request.on('error', fail);
    request.on('timeout', () => request.destroy(new Error('CDP HTTP 超时')));
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    }
  });
}

async function listPages(port, signal) {
  const list = await getJson(port, '/json/list', 2000, signal);
  return (Array.isArray(list) ? list : []).filter(
    (target) => target && target.type === 'page' && /^https?:|^about:/.test(String(target.url || '')),
  );
}

/**
 * 关闭指定 URL 特征的扩展页（例如 Automa 在 --load-extension 启动时自动弹出的欢迎页）。
 * /json/list 会列出所有 target；这里只按匹配规则关扩展页，不影响普通页面与 agent 的 list_tabs。
 */
async function closeExtensionPages(port, matcher, signal) {
  let list;
  try { list = await getJson(port, '/json/list', 2000, signal); } catch { return 0; }
  const pattern = matcher instanceof RegExp ? matcher : /(newtab\.html|welcome|automa)/i;
  const targets = (Array.isArray(list) ? list : []).filter((target) => target
    && target.type === 'page'
    && /^chrome-extension:\/\//i.test(String(target.url || ''))
    && pattern.test(String(target.url || '')));
  if (!targets.length) return 0;
  let endpoint = '';
  try { endpoint = await browserWs(port, signal); } catch { return 0; }
  if (!endpoint) return 0;
  let closed = 0;
  for (const target of targets) {
    const id = String(target.id || '');
    if (!id) continue;
    try {
      await cdpCall(endpoint, 'Target.closeTarget', { targetId: id }, 3000, signal);
      closed += 1;
    } catch { /* 窗口可能已关闭 */ }
  }
  return closed;
}

async function browserWs(port, signal) {
  const version = await getJson(port, '/json/version', 2000, signal);
  return version && version.webSocketDebuggerUrl ? version.webSocketDebuggerUrl : '';
}

async function closeBrowser(port, signal) {
  const endpoint = await browserWs(port, signal);
  if (!endpoint) return false;
  await cdpCall(endpoint, 'Browser.close', {}, 3000, signal);
  return true;
}

async function waitReady(port, timeoutMs = 20000, signal) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const pages = await listPages(port, signal);
      if (pages.length) return pages;
    } catch (error) {
      if (signal && signal.aborted) throw error;
      /* 内核还没就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return null;
}

/**
 * 以浏览器端点 + flatten 会话驱动页面（Playwright 同款路径）。
 * 页面级 WebSocket 在新版内核上不响应命令，必须经 Target.attachToTarget。
 */
async function browserSession(port, timeoutMs = 8000, targetId = '', signal) {
  const endpoint = await browserWs(port, signal);
  if (!endpoint) throw new Error('指纹内核 CDP 不可用');
  const client = await connect(endpoint, { timeoutMs, signal });
  let seq = 0;
  const pending = new Map();
  const eventHandlers = new Set();
  client.onText((text) => {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (!message) return;
    if (message.id && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
      if (message.error) entry.reject(new Error(message.error.message || 'CDP 调用失败'));
      else entry.resolve(message.result || {});
      return;
    }
    // 无 id 的报文是 CDP 事件（Network/Page/Runtime 等）。取证层靠它拿真实协议，
    // 以前这类报文会被直接丢弃，导致只能发命令、收不到网络事件。
    if (message.method) for (const handler of eventHandlers) handler(message);
  });
  client.onClose(() => {
    if (signal) signal.removeEventListener('abort', onSessionAbort);
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      if (entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
      entry.reject(new Error('CDP 连接已断开'));
    }
    pending.clear();
  });
  const onSessionAbort = () => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      if (entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
      entry.reject(signal.reason instanceof Error ? signal.reason : new Error('CDP 调用已取消'));
    }
    pending.clear();
    client.close();
  };
  if (signal) {
    signal.addEventListener('abort', onSessionAbort, { once: true });
    if (signal.aborted) onSessionAbort();
  }
  const call = (method, params, sessionId, ms, callSignal) => {
    const wait = ms || timeoutMs;
    return new Promise((resolve, reject) => {
      const activeSignals = [signal, callSignal].filter(Boolean);
      if (activeSignals.some((item) => item.aborted)) {
        reject(signal?.aborted
          ? (signal.reason instanceof Error ? signal.reason : new Error('CDP 调用已取消'))
          : (callSignal.reason instanceof Error ? callSignal.reason : new Error('CDP 调用已取消')));
        return;
      }
      const id = (seq += 1);
      const entry = { resolve, reject, timer: null, signal: callSignal, onAbort: null };
      const cleanup = () => {
        clearTimeout(entry.timer);
        if (entry.onAbort) entry.signal.removeEventListener('abort', entry.onAbort);
      };
      const fail = (error) => {
        if (!pending.has(id)) return;
        pending.delete(id);
        cleanup();
        reject(error);
      };
      entry.timer = setTimeout(() => fail(new Error('CDP 调用超时：' + method)), wait);
      if (callSignal) {
        entry.onAbort = () => fail(callSignal.reason instanceof Error ? callSignal.reason : new Error('CDP 调用已取消'));
        callSignal.addEventListener('abort', entry.onAbort, { once: true });
      }
      pending.set(id, entry);
      const payload = { id, method, params: params || {} };
      if (sessionId) payload.sessionId = sessionId;
      client.sendText(JSON.stringify(payload));
    });
  };
  try {
    const targets = await call('Target.getTargets', {});
    const page = (targets.targetInfos || []).find((target) => target.type === 'page' && (!targetId || target.targetId === targetId))
      || (targetId ? null : (targets.targetInfos || []).find((target) => target.type === 'page'));
    if (targetId && !page) {
      client.close();
      throw new Error('指纹内核里没有指定页面');
    }
    const attached = page
      ? await call('Target.attachToTarget', { targetId: page.targetId, flatten: true })
      : { sessionId: '' };
    return {
      page: page || null,
      sessionId: attached.sessionId,
      call: (method, params, ms, callSignal) => call(method, params, attached.sessionId, ms, callSignal),
      browserCall: (method, params, ms, callSignal) => call(method, params, '', ms, callSignal),
      /** 订阅本浏览器连接上的 CDP 事件；返回退订函数。事件自带 sessionId，由调用方按会话过滤。 */
      onEvent: (handler) => {
        eventHandlers.add(handler);
        return () => eventHandlers.delete(handler);
      },
      close: () => client.close(),
    };
  } catch (error) {
    client.close();
    throw error;
  }
}

async function pageNavigate(port, url, timeoutMs = 15000) {
  const session = await browserSession(port, timeoutMs);
  try {
    return await session.call('Page.navigate', { url }, timeoutMs);
  } finally {
    session.close();
  }
}

async function pageEvaluate(port, expression, timeoutMs = 15000) {
  const session = await browserSession(port, timeoutMs);
  try {
    const result = await session.call(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      timeoutMs,
    );
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || 'CDP 执行异常');
    }
    return result.result ? result.result.value : undefined;
  } finally {
    session.close();
  }
}

module.exports = {
  connect,
  cdpCall,
  cdpEvaluate,
  listPages,
  browserWs,
  closeBrowser,
  waitReady,
  closeExtensionPages,
  browserSession,
  pageNavigate,
  pageEvaluate,
  MAX_WS_FRAME_BYTES,
  MAX_HTTP_RESPONSE_BYTES,
};