import { randomUUID } from 'node:crypto';
import { outputImages, outputVideos } from './media.js';
import { stopPolicy } from './manual-stop.js';
import { imageDetails } from './gallery.js';
import type { GenerationRecord } from './contracts.js';
import type { SavedTaskRecord, TaskStore } from './state.js';

/** The runtime facts the monitor reads: the ComfyUI origin plus the change fan-out. */
interface MonitorRuntime {
  url: string
  request(path: string, init?: RequestInit, signal?: AbortSignal): Promise<any>
  tasksChanged?: () => void
}

/** One ComfyUI websocket message; only the fields this module reads are named. */
interface ComfySocketMessage {
  type: string
  data?: { prompt_id?: string; value?: number; max?: number; node?: string | number | null; [key: string]: unknown }
}

/** The websocket surface the monitor uses, satisfied by the browser and Node implementations. */
interface SocketLike {
  readyState: number
  close(): void
  addEventListener(type: 'open', listener: () => void): void
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
  addEventListener(type: 'error' | 'close', listener: () => void): void
}

type SocketConstructor = new (url: URL) => SocketLike

/** One history entry as ComfyUI's /history returns it. */
interface HistoryRecord {
  status?: { messages?: unknown[][]; status_str?: string }
  outputs?: Record<string, Record<string, unknown>>
  prompt?: unknown[]
}

// Tracking can end without knowing whether generation finished. In particular,
// missing history is not evidence of cancellation, nor an unfinished notification.
export const trackingEnded = (result: Record<string, unknown> | undefined): boolean => !!(result?.finished || result?.trackingEnded || result?.status === 'not_found');

// ComfyUI broadcasts a queue status AFTER committing a prompt's history.
// Listen with our own client id so we never replace the frontend preview socket.
export class GenerationMonitor {
  runtime: MonitorRuntime
  WebSocketImpl: SocketConstructor
  clientId: string
  records: Map<string, GenerationRecord>
  stopped: boolean
  dirty: boolean
  checking: boolean
  reconnectDelay: number
  socket?: SocketLike | null
  lastError?: string | null
  store?: TaskStore
  restoring?: boolean
  opening?: Promise<void> | null
  reconnectTimer?: (NodeJS.Timeout | number) | null
  checkWork?: Promise<void>
  constructor(runtime: MonitorRuntime, { WebSocketImpl = globalThis.WebSocket as unknown as SocketConstructor } = {}) {
    this.runtime = runtime; this.WebSocketImpl = WebSocketImpl;
    this.clientId = 'dsh-comfy-monitor-' + randomUUID(); this.records = new Map();
    this.stopped = false; this.dirty = false; this.checking = false; this.reconnectDelay = 1000;
  }
  get active(): GenerationRecord[] { return [...this.records.values()].filter(record => !record.result); }
  status(): Record<string, unknown> { return { connected: this.socket?.readyState === 1, active: this.active.length, error: this.lastError || null }; }
  changed(): void {
    this.runtime.tasksChanged?.();
    if (this.store && !this.stopped && !this.restoring) this.store.save(this.runtime.url, [...this.records.values()])
      .catch((error: Error) => { this.lastError = '任务记录保存失败：' + error.message; });
  }
  async restore(store: TaskStore): Promise<void> {
    this.store = store;
    this.restoring = true;
    for (const saved of store.records.filter((task: SavedTaskRecord) => task.server === this.runtime.url)) {
      const record = this.track(saved.promptId, saved.sessionId);
      Object.assign(record, { created: saved.created, status: saved.status,
        notificationDelivered: saved.notificationDelivered, notificationDisabled: saved.notificationDisabled,
        stopMessageId: saved.stopMessageId, stopReleased: saved.stopReleased,
        galleryHidden: saved.galleryHidden, galleryDetails: saved.galleryDetails });
      if (trackingEnded(saved.result)) this.settle(record, saved.result as Record<string, unknown>);
    }
    this.restoring = false; this.changed();
    if (this.active.length) this.connect().catch((error: Error) => { this.lastError = error.message; this.reconnect(); });
  }
  async flush(): Promise<void> { await this.store?.writes; }
  async connect(signal?: AbortSignal): Promise<void> {
    if (this.stopped) throw new Error('ComfyUI 完成通知已关闭');
    if (signal?.aborted) throw signal.reason;
    if (this.socket?.readyState === 1) { this.schedule(); return; }
    if (!this.opening) {
      const url = new URL('/ws', this.runtime.url);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'; url.searchParams.set('clientId', this.clientId);
      this.opening = new Promise<void>((resolve, reject) => {
        const socket = this.socket = new this.WebSocketImpl(url);
        const timer = setTimeout(() => { reject(new Error('ComfyUI 实时通知连接超时，尚未提交生成任务')); socket.close(); }, 5000);
        socket.addEventListener('open', () => {
          clearTimeout(timer); this.lastError = null; this.reconnectDelay = 1000;
          resolve(); this.schedule();
        });
        socket.addEventListener('message', (event: { data: unknown }) => {
          if (this.stopped || this.socket !== socket || typeof event.data !== 'string') return;
          try {
            const message = JSON.parse(event.data) as ComfySocketMessage;
            const record = message.data?.prompt_id ? this.records.get(message.data.prompt_id) : undefined;
            if (record && !record.result && ['progress', 'executing'].includes(message.type)) {
              if (message.type === 'progress') record.progress = { value: message.data?.value ?? 0, max: message.data?.max ?? 0 };
              if (message.type === 'progress' || message.type === 'executing') { record.nodeId = message.data?.node ?? null; record.status = 'running'; this.runtime.tasksChanged?.(); }
            }
            if (message.type === 'status' || (record && (['execution_success', 'execution_error', 'execution_interrupted'].includes(message.type)
              || (message.type === 'executing' && message.data?.node == null)))) this.schedule();
          } catch { /* Binary previews and unrelated messages carry no completion. */ }
        });
        socket.addEventListener('error', () => { this.lastError = 'ComfyUI 实时通知连接异常'; socket.close(); });
        socket.addEventListener('close', () => {
          clearTimeout(timer); reject(new Error('ComfyUI 实时通知连接已断开'));
          if (this.socket === socket) this.socket = null;
          if (!this.stopped && this.active.length) this.reconnect();
        });
      }).finally(() => { this.opening = null; });
    }
    await withAbort(this.opening as Promise<void>, signal);
  }
  reconnect(): void {
    if (this.reconnectTimer || this.stopped) return;
    const timer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch((error: Error) => { this.lastError = error.message; if (this.active.length) this.reconnect(); });
    }, this.reconnectDelay);
    timer.unref?.();
    this.reconnectTimer = timer;
    this.reconnectDelay = Math.min(10000, this.reconnectDelay * 2);
  }
  track(promptId: string, sessionId: string): GenerationRecord {
    if (typeof promptId !== 'string' || !promptId || !sessionId) throw new Error('ComfyUI 没有返回有效的 prompt_id');
    const existing = this.records.get(promptId);
    if (existing) {
      if (existing.sessionId !== sessionId) throw new Error('生成任务不属于当前对话');
      return existing;
    }
    let resolve!: (value: unknown) => void;
    const record: GenerationRecord = { promptId, sessionId, status: 'queued', created: Date.now(), done: new Promise(r => { resolve = r; }), resolve: null };
    record.resolve = resolve; this.records.set(promptId, record);
    for (const [id, old] of this.records) if (this.records.size > 200 && old.result) this.records.delete(id);
    // Covers a cached, very fast completion that happened before /prompt replied.
    this.changed(); if (!this.restoring) this.schedule(); return record;
  }
  owned(promptId: string, sessionId: string): GenerationRecord {
    const record = this.records.get(promptId);
    if (!record || record.sessionId !== sessionId) throw new Error('该生成任务不属于当前对话，请使用本条对话 run 返回的 prompt_id');
    return record;
  }
  async wait(promptId: string, sessionId: string, signal?: AbortSignal, timeoutMs?: number): Promise<Record<string, unknown>> {
    const record = this.owned(promptId, sessionId);
    if (record.result) return record.result;
    if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)) throw new Error('timeoutMs 必须在 1–120000 之间');
    let timer: NodeJS.Timeout | undefined;
    try {
      const waiting: Promise<unknown> = timeoutMs === undefined ? (record.done as Promise<unknown>) : Promise.race([record.done as Promise<unknown>, new Promise(resolve => {
        timer = setTimeout(() => resolve({ prompt_id: promptId, status: record.status, finished: false, timedOut: true,
          message: '任务仍未结束；这是事件等待超时，生成没有取消，请勿重复 run。' }), timeoutMs);
      })]);
      return await withAbort(waiting, signal) as Record<string, unknown>;
    } finally { clearTimeout(timer); }
  }
  settle(record: GenerationRecord, result: Record<string, unknown>): void {
    if (record.result) return;
    record.result = { prompt_id: record.promptId, ...result,
      ...(result.status === 'not_found' ? { trackingEnded: true } : {}), ...stopPolicy(result.status) }; record.status = String(result.status);
    record.resolve?.(record.result);
    this.changed();
  }
  fromHistory(record: GenerationRecord, history: HistoryRecord): void {
    if (record.result) return;
    const messages = (history.status?.messages || []) as unknown[][];
    const interrupted = messages.find(message => message[0] === 'execution_interrupted');
    const error = messages.find(message => message[0] === 'execution_error');
    const status = interrupted ? 'interrupted' : error || history.status?.status_str === 'error' ? 'failed' : 'completed';
    const images = outputImages(history as Record<string, any>);
    const videos = outputVideos(history.outputs);
    if (status === 'completed' && images.length) record.galleryDetails = imageDetails(history, images) as Record<string, unknown>;
    this.settle(record, { status, finished: true, images, ...(videos.length ? { videos } : {}),
      ...(error && !interrupted ? { error: { nodeId: (error[1] as any)?.node_id, nodeType: (error[1] as any)?.node_type, message: (error[1] as any)?.exception_message } } : {}) });
  }
  schedule(): void {
    if (this.stopped || !this.active.length) return;
    this.dirty = true;
    if (!this.checking) {
      this.checking = true;
      this.checkWork = this.reconcile().finally(() => { this.checking = false; if (this.dirty && !this.stopped) this.schedule(); }) as Promise<void>;
    }
  }
  async reconcile(): Promise<void> {
    while (this.dirty && !this.stopped) {
      this.dirty = false;
      const missing: GenerationRecord[] = [];
      await Promise.all(this.active.map(async record => {
        try {
          const data = await this.runtime.request('/history/' + encodeURIComponent(record.promptId));
          if (data[record.promptId]) this.fromHistory(record, data[record.promptId]);
          else missing.push(record);
        } catch (error) {
          this.lastError = (error as Error).message;
          this.reconnect();
        }
      }));
      if (!missing.length || this.stopped) continue;
      try {
        const queue = await this.runtime.request('/queue');
        const running = new Set((queue.queue_running || []).map((item: unknown[]) => item[1]));
        const pending = new Set((queue.queue_pending || []).map((item: unknown[]) => item[1]));
        await Promise.all(missing.map(async record => {
          if (record.result) return;
          if (running.has(record.promptId)) { record.status = 'running'; this.changed(); }
          else if (pending.has(record.promptId)) { record.status = 'queued'; this.changed(); }
          else {
            // The task can finish between reading history and reading the queue.
            const data = await this.runtime.request('/history/' + encodeURIComponent(record.promptId));
            if (data[record.promptId]) this.fromHistory(record, data[record.promptId]);
            else this.settle(record, { status: 'not_found', finished: false });
          }
        }));
      } catch (error) {
        this.lastError = (error as Error).message; this.reconnect();
      }
    }
  }
  async stop(): Promise<void> {
    await this.flush();
    this.stopped = true; clearTimeout(this.reconnectTimer ?? undefined); this.socket?.close();
    for (const record of this.active) this.settle(record, { status: 'monitor_stopped', finished: false,
      message: '插件通知已停止，ComfyUI 生成没有因此取消。请检查 history，勿重复提交。' });
    await this.checkWork;
    await this.flush();
  }
}

function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason || new Error('已取消等待'));
  return new Promise<T>((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason || new Error('已取消等待')); };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}
