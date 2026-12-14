import http from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { dirname, join as joinPath } from 'node:path';
import { gunzipSync, inflateSync, brotliDecompressSync } from 'node:zlib';
import type { ComfyAssets } from '../assets.js';
import { createMcpHandler } from './mcp.js';
import type { McpHandler } from './mcp.js';
import { WorkflowSync } from './sync.js';
import { GenerationMonitor } from './generation.js';
import { VideoMedia } from './media.js';
import { ImageGallery } from './gallery.js';
import { TaskStore } from './state.js';
import { NoteStore } from './notes.js';
import { FileArtifactStore } from './artifacts.js';
import { FileSettings } from './settings.js';
import { ComfyHttpGateway } from './gateway.js';
import { ValueSecret } from './secrets.js';
import type { ComfyCanvasGateway, ComfyGateway } from './ports.js';
import { readTextFile, writeTextFile } from './io.js';

// 8: event streams and bridge channels present a single-use ticket instead of a reusable token in
// their URL. A URL query lands in browser history, proxy logs and `Referer`, which is exactly why
// the master token must never be one: protocol 7 pages are told to refresh (old code sends `?token=`).
export const BRIDGE_PROTOCOL = 8;

/** The pane identity shape a workbench page presents: the panel's random UUID and a DSH session id. */
const PAGE_ID = /^[A-Za-z0-9_.~-]{8,160}$/;
/** A standalone ComfyUI page (not opened by a panel) has no DSH session and gets no credential. */
export const EXTERNAL_SESSION = 'comfyui-external';
/**
 * How long a one-time ticket may live. It is consumed by its first accepted request, so the TTL only
 * bounds an unused ticket: a reconnecting page asks for a fresh one instead of replaying an old URL.
 */
export const EVENT_TICKET_TTL_MS = 60 * 1000;
/** How long the HttpOnly events cookie lives; a pane re-mints it on every reconnect anyway. */
export const EVENTS_COOKIE_TTL_MS = 10 * 60 * 1000;
/** Same-site, HttpOnly cookie the ticket endpoint sets: an EventSource cannot send a header. */
export const EVENTS_COOKIE = 'dsh_comfy_events';
/** The only query credential the event and bridge streams still accept. */
export const EVENT_TICKET_PARAM = 'ticket';
/**
 * How long one pane credential lives. The bridge re-bootstraps on any 403, so an expired grant
 * heals itself on the next poll instead of leaving the page permanently disconnected.
 */
export const BRIDGE_GRANT_TTL_MS = 30 * 60 * 1000;
/** The facts a bridge credential carries; the page sees them, the signature keeps them honest. */
export interface BridgeGrantFacts { clientId: string; sessionId: string; origin: string; expiresAt: number }
/** Who a bridge request speaks for: the control plane (no session binding) or one pane. */
export interface BridgeCaller { sessionId: string | null; clientId: string | null }
/** A one-time URL ticket and the instant it stops being usable. */
export interface EventTicket { ticket: string; expiresAt: number }
/** One issued ticket, as the in-process store keeps it. */
interface TicketFacts { sessionId: string; clientId?: string; expiresAt: number }
/** The signed facts inside the events cookie: one DSH session, one installation origin. */
interface EventsGrantFacts { sessionId: string; origin: string; expiresAt: number }

/** One command waiting for its page-side answer. */
interface QueuedCommand { id: string; action: string; args: Record<string, unknown>; expiresAt: number }

/** One connected bridge page, as /commands, /poll and /state build it. */
export interface ClientEntry {
  id: string
  sessionId: string
  queue: QueuedCommand[]
  seen: number
  ready?: boolean
  allowAI?: boolean
  visible?: boolean
  stream?: ServerResponse | null
  bridgeProtocol?: number | null
  bridgeVersion?: string | null
  workflowTabs?: number | null
  hasActiveWorkflow?: boolean | null
  stalledCommands?: number
  timeouts?: number
  synchronization?: Record<string, number> | null
}

/** One dispatched command awaiting its page reply. */
interface PendingCommand { clientId: string; resolve: (value: unknown) => void; reject: (error: unknown) => void }

/** The single write lease over the shared canvas. */
interface WriteLease { holder: string | null; takenAt: number; renewedAt: number; ttlMs: number }

/** An Error carrying the lease conflict facts the MCP layer forwards verbatim. */
interface LeaseConflictError extends Error { writeLeaseConflict?: boolean; lease?: unknown }

/** Options ComfyRuntime.start() takes. */
export interface ComfyRuntimeOptions { url?: string; port?: number; assets?: ComfyAssets; settings?: FileSettings }

const liveClient = (client: ClientEntry): boolean => !!(client.stream && !client.stream.destroyed && !client.stream.writableEnded) || Date.now() - client.seen < 10000;

export function normalizeUrl(value: string): string {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('请填写 ComfyUI 的 http/https 根地址，例如 http://127.0.0.1:8188');
  }
  return url.origin;
}
export async function readJson(req: IncomingMessage, max = 12 * 1024 * 1024): Promise<Record<string, unknown>> {
  let size = 0; const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const bytes = chunk as Buffer;
    size += bytes.length;
    if (size > max) throw new Error('请求超过 12 MB');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}
export function json(res: ServerResponse, code: number, data: unknown): void {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
const hop = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
function headersOf(headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>): Record<string, string | string[] | undefined> {
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !hop.has(k.toLowerCase())));
}
/** One cookie's decoded value; a malformed escape is treated as absent, never as a wildcard. */
export function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(name + '=')) continue;
    try { return decodeURIComponent(trimmed.slice(name.length + 1)); } catch { return null; }
  }
  return null;
}

// Canvas-mutating page actions. The write lease is taken here — at the one point every caller
// (MCP tools, the host's upload-and-bind, tests) actually dispatches to a live page — instead of
// at the tool boundary: a call that dies on nodeId/widget/MIME validation used to lock the graph
// for its holder anyway (second-round report N2). `upload_image` is absent because uploading is
// not a canvas write; the `bind_image` it may follow is.
const WRITE_ACTIONS = new Set(['update_nodes', 'edit_graph', 'load_workflow', 'bind_image', 'save_workflow',
  'save_as_workflow', 'switch_workflow', 'new_workflow', 'undo', 'redo', 'restore_edit', 'run']);

// `run` is one action with two meanings: a digest-only probe reads the graph and queues nothing, so
// it must not claim the canvas write lease. The real submission still takes it below.
const mutatesCanvas = (action: string, args: Record<string, unknown>): boolean =>
  WRITE_ACTIONS.has(action) && !(action === 'run' && args.digestOnly === true);

export class ComfyRuntime implements ComfyGateway, ComfyCanvasGateway {
  configFile: string
  settings: FileSettings
  gateway: ComfyGateway
  /** The master token as a secret reference: only the connection.json writer reveals it. */
  controlSecret: ValueSecret
  assets: ComfyAssets | undefined
  url: string
  gallery: ImageGallery
  preferredPort: number
  token: string
  bridgeKey: Buffer
  /** HMAC key for the short-lived events cookie, derived like the bridge key but under its own label. */
  eventKey: Buffer
  /** Unused-or-not-yet-used URL tickets, keyed by the random value handed to the page. */
  eventTickets: Map<string, TicketFacts>
  clients: Map<string, ClientEntry>
  pending: Map<string, PendingCommand>
  sockets: Set<Duplex>
  sync: WorkflowSync
  generations: GenerationMonitor
  mcpEnabled: boolean
  taskListeners: Set<() => void>
  completionNotificationStates: Map<string, boolean>
  completionNotificationsAvailable?: boolean
  extensionInstallation: import('./extension-install.js').ComfyExtensionResult | null
  installer?: import('./installer.js').ComfyInstaller
  lease: WriteLease
  deadHolderGraceMs: number
  mcpHandler: McpHandler
  bridgeCode?: string
  bridgeVersion?: string
  frameOrigin?: string
  media?: VideoMedia
  taskStore?: TaskStore
  noteStore?: NoteStore
  artifacts?: FileArtifactStore
  manualStopGuard?: import('./manual-stop.js').ManualStopGuard
  server?: http.Server

  constructor(configFile: string, options: ComfyRuntimeOptions = {}) {
    this.configFile = configFile; this.url = options.url || 'http://127.0.0.1:8188';
    this.settings = options.settings ?? new FileSettings(configFile);
    this.assets = options.assets;
    this.gateway = new ComfyHttpGateway(() => this.url);
    this.gallery = new ImageGallery(this);
    this.preferredPort = options.port ?? 18188;
    this.controlSecret = new ValueSecret('comfy.control-token');
    this.token = this.controlSecret.value;
    // Pane credentials are signed with this key instead of handing out `token`: a page that leaks,
    // caches or is screenshotted carries a grant that dies with its pane and DSH session, while the
    // master token never enters page code at all (S0: token handout).
    this.bridgeKey = createHmac('sha256', this.token).update('dsh-comfyui-bridge-grant/v1').digest();
    // Event-stream credentials: a page's EventSource cannot set a header, so it presents either the
    // HttpOnly cookie this key signs or a one-time ticket. Neither is the master token.
    this.eventKey = createHmac('sha256', this.token).update('dsh-comfyui-event-grant/v1').digest();
    this.eventTickets = new Map();
    this.clients = new Map(); this.pending = new Map(); this.sockets = new Set();
    this.sync = new WorkflowSync();
    this.generations = new GenerationMonitor(this);
    this.mcpEnabled = true;
    this.taskListeners = new Set();
    this.completionNotificationStates = new Map();
    this.extensionInstallation = null;
    // One conversation at a time may write the shared canvas. Reads are always allowed.
    this.lease = { holder: null, takenAt: 0, renewedAt: 0, ttlMs: 5 * 60 * 1000 };
    // A holder with no live page cannot write again — its next call is refused by the guard below —
    // so keeping its lease is a deadlock with a five-minute fuse. Silence from a *living* page is
    // patience; silence from a dead one is abandonment, and 15s (one and a half liveness windows)
    // is enough to tell them apart (third-round report, N1 residual).
    this.deadHolderGraceMs = 15000;
    this.mcpHandler = createMcpHandler(this, readJson, json);
  }
  // A connected panel means the conversation is still around; it does NOT mean it is still
  // writing. Two different questions, and conflating them is what made the TTL decorative:
  // a page can sit open for an hour, so "holder is alive" stayed true and the lease never
  // expired. Expiry is decided by silence (ttlMs since the last write), with one exception: a
  // holder that has no live client at all cannot write again, so its lease stops being patience
  // after `deadHolderGraceMs` and becomes a lock nobody can use. Liveness is also reported
  // (`holderAlive`) so a conflict reply can say whether the holder could be told about it.
  leaseAlive(): boolean {
    const holder = this.lease.holder;
    return !!holder && [...this.clients.values()].some(client => client.sessionId === holder && liveClient(client));
  }
  leaseExpired(): boolean {
    if (!this.lease.holder) return false;
    const idle = Date.now() - this.lease.renewedAt;
    return idle > this.lease.ttlMs || (idle > this.deadHolderGraceMs && !this.leaseAlive());
  }
  leaseState(): { holder: string | null; held: boolean; holderAlive: boolean; idleMs?: number; heldForMs?: number; ttlMs: number; abandonedAfterMs: number } {
    if (this.leaseExpired()) { this.lease = { ...this.lease, holder: null, takenAt: 0, renewedAt: 0 }; }
    const holder = this.lease.holder;
    return { holder: holder || null, held: !!holder, holderAlive: this.leaseAlive(),
      ...(holder ? { idleMs: Date.now() - this.lease.renewedAt, heldForMs: Date.now() - this.lease.takenAt } : {}),
      // Both clocks are reported because they answer different questions: `ttlMs` is how long a
      // living page may stay idle, `abandonedAfterMs` is how long a page that is gone may keep
      // others out. A caller told only about the first waits five minutes for a lock that lifts in
      // fifteen seconds.
      ttlMs: this.lease.ttlMs, abandonedAfterMs: this.deadHolderGraceMs };
  }
  acquireLease(sessionId: string, force = false): ReturnType<ComfyRuntime['leaseState']> {
    if (!sessionId) throw new Error('写操作需要对话身份。');
    this.leaseState();
    const holder = this.lease.holder;
    if (holder && holder !== sessionId && !force) {
      // The wait the caller is being told about depends on which clock is running: a living page
      // keeps the lease until its write silence reaches the TTL, a dead one gives it back after the
      // abandonment grace. Saying "5 minutes" when it is 15 seconds sends the model to wait it out.
      const reachable = this.leaseAlive();
      const error: LeaseConflictError = new Error('写租约被另一条对话持有（' + holder + '，空闲 '
        + Math.round((Date.now() - this.lease.renewedAt) / 1000) + ' 秒），本次写入未执行。'
        + (reachable
          ? '对方页面仍在线，闲置到 ' + Math.round(this.lease.ttlMs / 1000) + ' 秒才会自动释放。'
          : '对方页面已不在线，约 ' + Math.round((this.deadHolderGraceMs - (Date.now() - this.lease.renewedAt)) / 1000) + ' 秒后自动释放。')
        + '画布是用户正在看的实时窗口，接管需要用户明确同意——请报告冲突并等用户指示（用户同意后可用 lease(op=take, force:true)）。');
      error.writeLeaseConflict = true;
      error.lease = this.leaseState();
      throw error;
    }
    // Only a conversation with a LIVE panel may hold the write lease — for a new claim or for a
    // renewal. A client entry that merely exists is not a page: `server_info` hides stale entries
    // behind its own filter while they stay in the Map, so a scripted POST to /state used to be
    // enough to claim the canvas and keep renewing it forever (second-round report N1). Renewal is
    // not exempt either, because the exemption was the permanent-occupation vector; a page that is
    // really gone cannot receive a write anyway.
    if (![...this.clients.values()].some(client => client.sessionId === sessionId && liveClient(client))) {
      throw new Error('写租约必须由连着 ComfyUI 面板的对话持有：会话 ' + sessionId
        + ' 没有活着的页面（从未连接，或页面已关闭/挂起），不能占用写权。先打开或刷新面板让页面连上再试。');
    }
    if (holder !== sessionId) { this.lease.holder = sessionId; this.lease.takenAt = Date.now(); }
    this.lease.renewedAt = Date.now();
    return this.leaseState();
  }
  releaseLease(sessionId: string, force = false): ReturnType<ComfyRuntime['leaseState']> {
    const holder = this.lease.holder;
    if (holder && holder !== sessionId && !force) {
      const error: LeaseConflictError = new Error('写租约由另一条对话持有（' + holder + '），不能替它释放。确需接管用 force:true 直接写入。');
      error.writeLeaseConflict = true;
      throw error;
    }
    this.lease = { ...this.lease, holder: null, takenAt: 0, renewedAt: 0 };
    return this.leaseState();
  }
  /** HMAC over one credential body; the key lives only in this process, inside `bridgeKey`. */
  signBridgeGrant(data: string): Buffer {
    return createHmac('sha256', this.bridgeKey).update(data).digest();
  }
  /**
   * Mint the credential one workbench pane uses. It is bound to the pane's `clientId`, the DSH
   * session and the ComfyUI origin it was minted against, and it expires. It is deliberately *not*
   * the master token: a leaked page credential cannot drive MCP, the panel API or another session.
   */
  mintBridgeGrant(clientId: string, sessionId: string): { token: string; expiresAt: number } {
    const facts: BridgeGrantFacts = { clientId, sessionId, origin: new URL(this.url).origin, expiresAt: Date.now() + BRIDGE_GRANT_TTL_MS };
    const data = Buffer.from(JSON.stringify(facts)).toString('base64url');
    return { token: data + '.' + this.signBridgeGrant(data).toString('base64url'), expiresAt: facts.expiresAt };
  }
  verifyBridgeGrant(value: unknown): BridgeGrantFacts | null {
    if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return null;
    const [data, signature, extra] = value.split('.');
    if (!data || !signature || extra) return null;
    const expected = this.signBridgeGrant(data);
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    let facts: BridgeGrantFacts;
    try { facts = JSON.parse(Buffer.from(data, 'base64url').toString()) as BridgeGrantFacts; }
    catch { return null; }
    if (!facts || typeof facts.clientId !== 'string' || typeof facts.sessionId !== 'string'
      || !PAGE_ID.test(facts.clientId) || !PAGE_ID.test(facts.sessionId)) return null;
    // A grant minted against another ComfyUI address is not a ticket into this one.
    if (facts.origin !== new URL(this.url).origin) return null;
    if (!(typeof facts.expiresAt === 'number' && facts.expiresAt > Date.now())) return null;
    return facts;
  }
  /** Constant-time check of the control-plane token, so a wrong-length guess costs the same. */
  matchesControlToken(value: unknown): boolean {
    if (typeof value !== 'string' || value.length !== this.token.length) return false;
    return timingSafeEqual(Buffer.from(value), Buffer.from(this.token));
  }
  /** Drop tickets nobody used; the store is tiny, but a dev session can mint thousands. */
  sweepEventTickets(): void {
    const now = Date.now();
    for (const [key, facts] of this.eventTickets) if (facts.expiresAt <= now) this.eventTickets.delete(key);
  }
  /**
   * Mint a one-time URL ticket bound to one DSH session (and pane, when the caller has one). It is
   * random rather than signed because the server, not the URL, remembers it: whoever sees the URL
   * gets at most the request that already used it.
   */
  mintEventTicket(sessionId: string, clientId?: string, ttlMs = EVENT_TICKET_TTL_MS): EventTicket {
    this.sweepEventTickets();
    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + ttlMs;
    this.eventTickets.set(ticket, { sessionId, ...(clientId ? { clientId } : {}), expiresAt });
    return { ticket, expiresAt };
  }
  /**
   * Consume a ticket. Unknown, expired, already-used, or bound to another session/pane all fail, and
   * a rejected attempt still burns the ticket so a replay cannot win a second try.
   */
  consumeEventTicket(value: unknown, sessionId?: unknown, clientId?: unknown): TicketFacts | null {
    if (typeof value !== 'string' || !value || value.length > 256) return null;
    const facts = this.eventTickets.get(value);
    if (!facts) return null;
    this.eventTickets.delete(value);
    if (facts.expiresAt <= Date.now()) return null;
    if (sessionId !== undefined && sessionId !== facts.sessionId) return null;
    if (clientId !== undefined && facts.clientId !== undefined && clientId !== facts.clientId) return null;
    return facts;
  }
  /** Sign the facts one events cookie carries: this session, this installation, this instant. */
  mintEventsGrant(sessionId: string): { value: string; expiresAt: number } {
    const facts: EventsGrantFacts = { sessionId, origin: this.frameOrigin ?? '', expiresAt: Date.now() + EVENTS_COOKIE_TTL_MS };
    const data = Buffer.from(JSON.stringify(facts)).toString('base64url');
    return { value: data + '.' + createHmac('sha256', this.eventKey).update(data).digest('base64url'), expiresAt: facts.expiresAt };
  }
  verifyEventsGrant(value: unknown): EventsGrantFacts | null {
    if (typeof value !== 'string' || !value || value.length > 2048) return null;
    const [data, signature, extra] = value.split('.');
    if (!data || !signature || extra) return null;
    const expected = createHmac('sha256', this.eventKey).update(data).digest();
    const actual = Buffer.from(signature, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    let facts: EventsGrantFacts;
    try { facts = JSON.parse(Buffer.from(data, 'base64url').toString()) as EventsGrantFacts; }
    catch { return null; }
    if (!facts || typeof facts.sessionId !== 'string' || !PAGE_ID.test(facts.sessionId)) return null;
    // A cookie minted by another installation does not name a stream in this one.
    if (facts.origin !== (this.frameOrigin ?? '')) return null;
    if (!(typeof facts.expiresAt === 'number' && facts.expiresAt > Date.now())) return null;
    return facts;
  }
  /**
   * Set-Cookie for the events stream. HttpOnly (page code cannot read it), SameSite=Strict (no
   * cross-site document sends it), Path-scoped to the control plane, and short-lived. No `Secure`
   * because the DSH web UI is served over loopback http; the loopback binding is the outer boundary.
   */
  eventsCookie(value: string): string {
    return EVENTS_COOKIE + '=' + encodeURIComponent(value)
      + '; Path=/dsh-comfyui; HttpOnly; SameSite=Strict; Max-Age=' + Math.floor(EVENTS_COOKIE_TTL_MS / 1000);
  }
  /** Mint the ticket + cookie pair the ticket endpoint hands to one pane. */
  mintEventStreamCredential(sessionId: string): { ticket: string; expiresAt: number; cookie: string } {
    if (typeof sessionId !== 'string' || !PAGE_ID.test(sessionId) || sessionId === EXTERNAL_SESSION) {
      throw new Error('事件流凭证需要当前对话身份（sessionId）。');
    }
    const ticket = this.mintEventTicket(sessionId);
    return { ...ticket, cookie: this.eventsCookie(this.mintEventsGrant(sessionId).value) };
  }
  /**
   * `POST /dsh-comfyui/ticket`: the same-origin panel swaps the control-plane token it sends in a
   * header for what an EventSource can actually present — an HttpOnly SameSite cookie and a
   * one-time ticket. The master token stays out of every URL and every response body.
   */
  async handleEventTicket(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') { json(res, 405, { error: 'Method not allowed' }); return; }
    if (!this.matchesControlToken(req.headers['x-dsh-comfy-token'])) { json(res, 403, { error: 'Authentication failed' }); return; }
    let body: Record<string, unknown>;
    try { body = await readJson(req, 8 * 1024); } catch (error) { json(res, 400, { error: (error as Error).message }); return; }
    try {
      const issued = this.mintEventStreamCredential(body.sessionId as string);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
        'Set-Cookie': issued.cookie });
      res.end(JSON.stringify({ ticket: issued.ticket, expiresAt: issued.expiresAt }));
    } catch (error) { json(res, 400, { error: (error as Error).message }); }
  }
  /** The query parameters of a request, parsed without ever throwing on a malformed URL. */
  requestQuery(req: IncomingMessage): URLSearchParams {
    try { return new URL(req.url ?? '/', this.frameOrigin ?? 'http://127.0.0.1').searchParams; } catch { return new URLSearchParams(); }
  }
  /**
   * Authorize one `/dsh-comfyui/events` stream. Header first (control-plane master token or a signed
   * grant), then the HttpOnly cookie the ticket endpoint sets, and last a one-time `ticket` query
   * parameter. A `token` in the query is deliberately not a credential any more: it used to be the
   * master token sitting in history and access logs.
   */
  authorizeEvents(req: IncomingMessage, requestedSession?: unknown): { sessionId: string; via: 'header' | 'cookie' | 'ticket' } | null {
    const session = typeof requestedSession === 'string' && PAGE_ID.test(requestedSession) ? requestedSession : null;
    if (!session) return null;
    const header = req.headers['x-dsh-comfy-token'];
    if (typeof header === 'string' && header) {
      if (this.matchesControlToken(header)) return { sessionId: session, via: 'header' };
      const grant = this.verifyEventsGrant(header);
      if (grant && grant.sessionId === session) return { sessionId: session, via: 'header' };
    }
    const cookie = cookieValue(req.headers.cookie, EVENTS_COOKIE);
    if (cookie && !this.matchesControlToken(cookie)) {
      const grant = this.verifyEventsGrant(cookie);
      if (grant && grant.sessionId === session) return { sessionId: session, via: 'cookie' };
    }
    const ticket = this.requestQuery(req).get(EVENT_TICKET_PARAM);
    const facts = ticket ? this.consumeEventTicket(ticket, session) : null;
    if (facts) return { sessionId: session, via: 'ticket' };
    return null;
  }
  /**
   * Who may open the bridge command stream (`/__dsh_comfyui/commands`). The pane grant is bound to
   * its clientId + session; the control plane speaks for any pane; a one-time ticket must name the
   * same pair. The reusable credential never rides in the URL.
   */
  commandsCaller(req: IncomingMessage, clientId: string | null, sessionId: string | null): BridgeCaller | null {
    if (!clientId || !sessionId) return null;
    const header = req.headers['x-dsh-comfy-token'];
    if (typeof header === 'string' && header) {
      if (this.matchesControlToken(header)) return { sessionId, clientId };
      const grant = this.verifyBridgeGrant(header);
      if (grant && grant.clientId === clientId && grant.sessionId === sessionId) return { sessionId, clientId };
    }
    const cookie = cookieValue(req.headers.cookie, 'dsh_comfy_bridge');
    if (cookie && !this.matchesControlToken(cookie)) {
      const grant = this.verifyBridgeGrant(cookie);
      if (grant && grant.clientId === clientId && grant.sessionId === sessionId) return { sessionId, clientId };
    }
    const ticket = this.requestQuery(req).get(EVENT_TICKET_PARAM);
    const facts = ticket ? this.consumeEventTicket(ticket, sessionId, clientId) : null;
    return facts ? { sessionId, clientId } : null;
  }
  /**
   * Resolve who a bridge request speaks for. The control plane presents the master token and is
   * bound to nothing; a pane presents its signed grant and may only act for the clientId + session
   * it was minted for. Anything else is unauthorized — no request is ever admitted by omission.
   */
  bridgeCaller(token: unknown, clientId?: unknown, sessionId?: unknown): BridgeCaller | null {
    if (this.matchesControlToken(token)) return { sessionId: null, clientId: null };
    const grant = this.verifyBridgeGrant(token);
    if (!grant) return null;
    if (clientId !== undefined && clientId !== grant.clientId) return null;
    if (sessionId !== undefined && sessionId !== grant.sessionId) return null;
    return { sessionId: grant.sessionId, clientId: grant.clientId };
  }
  /**
   * The credential a reverse-proxy (or WebSocket) request carries: header first, then the HttpOnly
   * pane cookie, then a one-time `ticket` query parameter. A `token` in the query is no longer a
   * credential at all — a URL ends up in history, logs and `Referer`, so only a value that dies on
   * its first use may travel there. The master token stays header-only.
   */
  proxyCaller(req: IncomingMessage): BridgeCaller | null {
    const header = req.headers['x-dsh-comfy-token'];
    if (typeof header === 'string' && header) {
      const caller = this.bridgeCaller(header);
      if (caller) return caller;
    }
    const cookie = cookieValue(req.headers.cookie, 'dsh_comfy_bridge');
    if (cookie && !this.matchesControlToken(cookie)) {
      const caller = this.bridgeCaller(cookie);
      if (caller?.sessionId) return caller;
    }
    const ticket = this.requestQuery(req).get(EVENT_TICKET_PARAM);
    const facts = ticket ? this.consumeEventTicket(ticket) : null;
    return facts ? { sessionId: facts.sessionId, clientId: facts.clientId ?? null } : null;
  }
  /**
   * Strip the credential from a request we forward upstream: it authorized this hop, not ComfyUI's,
   * so it must not reach ComfyUI's access log or a third-party node's request hook.
   */
  scrubProxyCredential(headers: http.OutgoingHttpHeaders, target: URL): void {
    delete headers['x-dsh-comfy-token']; target.searchParams.delete('token'); target.searchParams.delete(EVENT_TICKET_PARAM);
    if (typeof headers.cookie !== 'string') return;
    const kept = headers.cookie.split(';').map(part => part.trim())
      .filter(part => part && !part.startsWith('dsh_comfy_bridge='));
    if (kept.length) headers.cookie = kept.join('; '); else delete headers.cookie;
  }
  async start(): Promise<this> {
    const assets = this.assets;
    if (!assets) throw new Error('ComfyUI 资源目录尚未初始化');
    const config = await this.settings.read();
    this.url = normalizeUrl(config.url || this.url);
    this.mcpEnabled = config.mcpEnabled !== false;
    this.bridgeCode = await readTextFile(assets.path('bridge.js'));
    this.bridgeVersion = JSON.parse(await readTextFile(assets.path('version.json'))).version;
    this.media = await new VideoMedia(this).start(joinPath(dirname(this.configFile), 'media-key'));
    this.taskStore = await new TaskStore(joinPath(dirname(this.configFile), 'tasks.json')).start();
    // Usage notes are per-install, not per-conversation: what one conversation learns about a
    // pack is exactly what the next one needs, and it must survive a DSH restart.
    this.noteStore = await new NoteStore(joinPath(dirname(this.configFile), 'usage-notes.json')).start();
    // Provenance of every submitted generation: what it ran and which job followed it.
    this.artifacts = await new FileArtifactStore(joinPath(dirname(this.configFile), 'artifacts.json')).start();
    const server = this.server = http.createServer((req, res) => this.handle(req, res).catch((e: Error) => { if (!res.headersSent) json(res, 502, { error: e.message }); else res.destroy(e); }));
    server.on('connection', socket => { this.sockets.add(socket); socket.on('close', () => this.sockets.delete(socket)); });
    server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
    const listen = (port: number) => new Promise<void>((resolve, reject) => {
      const fail = (e: Error) => { server.off('listening', ready); reject(e); };
      const ready = () => { server.off('error', fail); resolve(); };
      server.once('error', fail).once('listening', ready).listen(port, '127.0.0.1');
    });
    try { await listen(this.preferredPort); } catch(e) { if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e; await listen(0); }
    this.frameOrigin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    await writeTextFile(joinPath(dirname(this.configFile), 'connection.json'), JSON.stringify({ endpoint: this.frameOrigin + '/mcp', token: await this.controlSecret.reveal() }) + '\n');
    await this.generations.restore(this.taskStore);
    return this;
  }
  async stop(): Promise<void> {
    await this.generations.stop();
    await this.artifacts?.flush();
    for (const p of this.pending.values()) p.reject(new Error('ComfyUI 插件已关闭'));
    for (const socket of this.sockets) socket.destroy();
    if (this.server?.listening) await new Promise<void>(resolve => { this.server?.close(() => resolve()); });
  }
  async setUrl(value: string): Promise<void> {
    const next = normalizeUrl(value);
    if (new URL(next).origin === this.frameOrigin) throw new Error('不能连接插件自身的代理端口');
    await this.settings.update(current => ({ ...current, url: next }));
    await this.generations.stop();
    this.url = next;
    this.generations = new GenerationMonitor(this);
    await this.generations.restore(this.taskStore as TaskStore);
    this.sync = new WorkflowSync();
    for (const p of this.pending.values()) p.reject(new Error('ComfyUI 地址已更改，请重新打开面板'));
    this.clients.clear();
  }
  async setMcpEnabled(enabled: boolean): Promise<void> {
    if (typeof enabled !== 'boolean') throw new Error('MCP 开关必须是布尔值');
    await this.settings.update(current => ({ ...current, url: this.url, mcpEnabled: enabled }));
    this.mcpEnabled = enabled;
    if (!enabled) for (const [id, pending] of [...this.pending]) {
      if (this.clients.get(pending.clientId)?.queue.some(command => command.id === id)) pending.reject(new Error('MCP 已关闭'));
    }
  }
  status(sessionId?: string): Record<string, unknown> {
    const recent = [...this.clients.values()].filter(c => liveClient(c) || Date.now() - c.seen < 60000);
    return { url: this.url, frameOrigin: this.frameOrigin, mcpEnabled: this.mcpEnabled,
      bridgeVersion: this.bridgeVersion, bridgeProtocol: BRIDGE_PROTOCOL,
      // The master token now leaves the control plane only: /dsh-comfyui/api (authenticated DSH
      // route, same-origin), the MCP Bearer handshake, and ~/.dsh/comfyui/connection.json (0600).
      // A ComfyUI page gets a signed grant bound to its own pane + session instead, and the served
      // bridge.js carries no secret; the proxy requires that same grant and, for writes, the
      // session's write lease. Loopback-only binding remains the outer boundary.
      localTrustBoundary: '主 token 只在控制面（/dsh-comfyui/api、/dsh-comfyui/ticket、MCP Bearer、0600 的 connection.json）；ComfyUI 页面只拿到绑定自身 clientId + DSH 会话、30 分钟过期的签名凭证，bootstrap 不回主 token，bridge.js 源码不含密钥；事件流与命令流只接受 10 分钟 HttpOnly 同站 cookie 或一次性 ticket（首个请求即失效），query 里的长期 token 一律拒绝；反代与 WebSocket 需同一类凭证，写方法还需该会话持有写租约。端口只绑 127.0.0.1，远程不可达。',
      extensionInstallation: this.extensionInstallation,
      writeLease: this.leaseState(),
      generationMonitor: this.generations.status(),
      completionNotificationsAvailable: sessionId && this.completionNotificationStates.has(sessionId)
        ? this.completionNotificationStates.get(sessionId) : this.completionNotificationsAvailable === true,
      syncClients: recent.filter(c => !sessionId || c.sessionId === sessionId).map(c => ({
        // A page running a copy that was never version-injected sends an explicit null, which is a
        // different fault from an old bridge that sent no field at all ('legacy'): only the first
        // one means the injection step is missing, and 'legacy' would send the reader to refresh.
        clientId: c.id, external: c.sessionId === 'comfyui-external',
        bridgeVersion: c.bridgeVersion === null ? null : (c.bridgeVersion || 'legacy'),
        // The negotiated protocol travelled over /poll but was never reported, which left the
        // doctor's version check comparing against undefined. Report the number itself.
        bridgeProtocol: c.bridgeProtocol ?? null,
        refreshRequired: c.bridgeProtocol !== BRIDGE_PROTOCOL, ready: c.ready,
        visible: c.visible, connected: !!liveClient(c), heartbeatAgeMs: Date.now() - c.seen,
        workflowTabs: c.workflowTabs ?? null, hasActiveWorkflow: c.hasActiveWorkflow ?? null,
        stalledCommands: c.stalledCommands ?? 0, timeouts: c.timeouts ?? 0,
        synchronization: c.synchronization ?? null
      })), clients: [...this.clients.values()]
      .filter(c => c.sessionId !== 'comfyui-external' && (!sessionId || c.sessionId === sessionId) && (liveClient(c) || Date.now() - c.seen < 60000))
      .map(c => ({ clientId: c.id, sessionId: c.sessionId, ready: c.ready, allowAI: this.mcpEnabled && c.allowAI,
        connected: !!liveClient(c), heartbeatAgeMs: Date.now() - c.seen, visible: c.visible,
        stalledCommands: c.stalledCommands ?? 0, timeouts: c.timeouts ?? 0 })) };
  }
  tasksChanged(): void { for (const listener of this.taskListeners) { try { listener(); } catch { /* Isolate a closed event stream. */ } } }
  taskResults(sessionId: string): unknown[] {
    const files = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value as Record<string, unknown>[] : [];
    return [...this.generations.records.values()].filter(record => record.sessionId === sessionId).map(record => ({
      promptId: record.promptId, status: record.status, created: record.created, progress: record.progress,
      result: record.result, ...(record.provenance ? { provenance: record.provenance } : {}),
      media: record.result?.status === 'completed' ?
        [...files(record.result.images), ...files(record.result.videos)].flatMap(file => {
          try { return [this.media?.describe(file, record.promptId, sessionId)]; } catch { return []; }
        }) : []
    }));
  }
  request(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<any> {
    return this.gateway.request(path, init, signal);
  }
  fetch(path: string, init: RequestInit = {}): Promise<Response> {
    return this.gateway.fetch(path, init);
  }
  send(url: string, init: RequestInit = {}): Promise<Response> {
    return this.gateway.send(url, init);
  }
  socket(url: URL): import('./ports.js').ComfySocketLike {
    return this.gateway.socket(url);
  }
  command(sessionId: string, action: string, args: Record<string, unknown> = {}, signal?: AbortSignal, clientId?: string): Promise<unknown> {
    if (!this.mcpEnabled) throw new Error('MCP 已关闭，请在面板的“连接设置”中开启。');
    const own = [...this.clients.values()].filter(c => c.sessionId === sessionId);
    const candidates = own.filter(c => c.ready && c.allowAI && liveClient(c));
    const client = clientId ? candidates.find(c => c.id === clientId) : candidates.filter(c => c.visible).at(-1) || (candidates.length === 1 ? candidates[0] : undefined);
    if (!client) {
      if (!own.length) throw new Error('本条对话尚未收到 ComfyUI 桥接扩展连接。请确认面板已打开，并检查扩展安装（连接设置中的安装说明）。'
        + (this.extensionInstallation?.message ? ' ' + this.extensionInstallation.message : '')
        + ' 不要改用脚本绕过面板提交生成。');
      if (!own.some(liveClient)) throw new Error('本条对话的 ComfyUI 连接已断开，等待自动重连或刷新面板；这不表示 MCP 开关关闭。请勿绕过面板写入或重复提交。');
      if (own.every(c => !c.allowAI)) throw new Error('本条对话面板尚未允许 AI 操作，请查看 连接设置。');
      if (own.every(c => !c.ready)) throw new Error('ComfyUI 工作流正在加载或同步代码需要刷新，请稍后重试读取状态。');
      throw new Error('面板身份未匹配或有多个面板，请从 server_info 选择本条对话的有效 clientId。');
    }
    // The lease is taken at the dispatch, against the client the write will actually use: the page
    // is live and has allowed AI, so the guard inside acquireLease is not a second guess. A call
    // that failed validation before ever getting here no longer reserves the graph (N2), and a
    // conversation whose panel closed cannot keep the lease alive by renewing it (N1).
    const write = mutatesCanvas(action, args) && typeof this.acquireLease === 'function';
    // Read through leaseState(): a lease that already expired is free, so taking it here is a new
    // claim (with the give-back below), not a renewal of a lock nobody holds.
    const heldBefore = write ? this.leaseState().holder : null;
    const renewBefore = write ? this.lease.renewedAt : 0;
    if (write) this.acquireLease(sessionId);
    // A page-side failure must not leave the canvas reserved by a call that wrote nothing: this is
    // the same lock, only taken further down the stack (third-round N10 — `switch_workflow` with a
    // path that does not exist refused and still held the lease for the full TTL). Only a lease this
    // call actually established is given back, so an established holder keeps its grip across a
    // failed write and can retry without a takeover.
    const established = write && heldBefore !== sessionId;
    // R8-C: acquireLease both claims and renews, and claiming before the dispatch is what keeps a
    // second conversation out while this write is in flight. An established holder has nothing to
    // claim, so its renewal is undone here and only earned again when the write actually lands: a
    // page-side refusal wrote nothing, yet it used to push `renewedAt` forward — an idle holder that
    // kept retrying and failing could hold the canvas forever without ever writing to it.
    // Undone right here, synchronously, rather than in a catch: the renewal is never part of the
    // lease this call hands out, so a refusal does not have to be caught to leave the clock alone.
    if (write && !established) this.lease.renewedAt = renewBefore;
    if (signal?.aborted) return Promise.reject(signal.reason);
    const dispatched = this.dispatch(client, action, args, signal);
    if (!write) return dispatched;
    if (established) return dispatched.catch(error => {
      if (this.lease.holder === sessionId) { try { this.releaseLease(sessionId); } catch {} }
      throw error;
    });
    return dispatched.then(result => {
      // Only this conversation may move its own clock: a takeover during the write must leave the
      // new holder's lease untouched.
      if (this.lease.holder === sessionId) this.lease.renewedAt = Date.now();
      return result;
    });
  }
  // Split out from `command()` so a test can fake the page at the transport seam while the
  // identity guards and the write lease above it stay in play — faking `command()` itself meant
  // the lease rules were only ever exercised by the HTTP-layer tests.
  dispatch(client: ClientEntry, action: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = randomUUID(); let timer: NodeJS.Timeout;
      const finish = (fn: (value: unknown) => void, value: unknown) => { clearTimeout(timer); signal?.removeEventListener('abort', abort); this.pending.delete(id); client.queue = client.queue.filter(c => c.id !== id); fn(value); };
      const abort = () => finish(reject, signal?.reason || new Error('已取消。若指令已送达，请检查面板后再操作。'));
      this.pending.set(id, { clientId: client.id, resolve: (value: unknown) => finish(resolve, value), reject: (error: unknown) => finish(reject, error) });
      timer = setTimeout(() => {
        client.timeouts = (client.timeouts || 0) + 1;
        finish(reject, new Error('面板响应超时。页面可能在执行这条指令（保存类动作常已落盘），先读当前图和队列再决定是否重发；'
          + '若所有工具都超时而页面仍显示连接，是页面里等不到回调（后台标签页的 requestAnimationFrame 不触发），F5 刷新该页面即恢复。'));
      }, 25000);
      signal?.addEventListener('abort', abort, { once: true });
      client.queue.push({ id, action, args, expiresAt: Date.now() + 25000 }); this.deliverCommands(client);
    });
  }
  deliverCommands(client: ClientEntry): void {
    if (!this.mcpEnabled || !client.ready || !client.allowAI || !client.stream || client.stream.destroyed) return;
    const commands = client.queue.splice(0);
    if (commands.length) client.stream.write('data: ' + JSON.stringify({ commands }) + '\n\n');
  }
  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) { json(res, 400, { error: 'Invalid request path' }); return; }
    const path = new URL(req.url, this.frameOrigin).pathname;
    const originalOrigin = new URL(this.url).origin;
    const bridgePath = path.startsWith('/__dsh_comfyui/');
    if (bridgePath && req.headers.origin === originalOrigin) {
      res.setHeader('Access-Control-Allow-Origin', originalOrigin);
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Dsh-Comfy-Token' }); res.end(); return;
      }
    }
    if (req.headers.origin && req.headers.origin !== this.frameOrigin && !(bridgePath && req.headers.origin === originalOrigin)) { json(res, 403, { error: 'Origin mismatch' }); return; }
    if (path === '/mcp') { await this.mcpHandler(req, res); return; }
    if (path === '/__dsh_comfyui/bootstrap' && req.method === 'GET') {
      // Only a pane the control plane opened may pair with the bridge: the panel mints `dsh_client`
      // once per pane and passes it, with the DSH session, in the frame URL. The reply is a signed
      // grant bound to that pair — never the master token, which used to answer any local GET.
      const query = new URL(req.url, this.frameOrigin).searchParams;
      const clientId = query.get('clientId') ?? query.get('dsh_client') ?? '';
      const sessionId = query.get('sessionId') ?? query.get('dsh_session') ?? '';
      if (!PAGE_ID.test(clientId) || !PAGE_ID.test(sessionId) || sessionId === EXTERNAL_SESSION) {
        json(res, 401, { code: 'unauthorized',
          error: '桥接握手需要面板页身份（clientId + DSH 会话）；bootstrap 只向已授权、同会话的控制面发放凭证。' }); return;
      }
      const grant = this.mintBridgeGrant(clientId, sessionId);
      // The command stream is an EventSource, so its credential cannot be a header: the handshake
      // also returns a one-time ticket bound to this very pane + session, and the URL carries only
      // that. Every reconnect bootstraps again, so a consumed ticket never has to be reused.
      const ticket = this.mintEventTicket(sessionId, clientId);
      json(res, 200, { bridgeBase: this.frameOrigin, bridgeToken: grant.token, expiresAt: grant.expiresAt,
        bridgeTicket: ticket.ticket, bridgeTicketExpiresAt: ticket.expiresAt,
        clientId, sessionId, originalOrigin, bridgeVersion: this.bridgeVersion, bridgeProtocol: BRIDGE_PROTOCOL }); return;
    }
    if (path === '/__dsh_comfyui/bridge.js' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      // Static page code with no secret in it: the credential arrives over bootstrap, so serving
      // this asset to anyone grants nothing. The version sits inside quotes already and is injected
      // raw — quoting it would hand the page a version string wrapped in literal quote characters
      // and keep doctor's version check red forever.
      res.end(this.bridgeCode!.replace('__DSH_BRIDGE_VERSION__', () => this.bridgeVersion as string)); return;
    }
    if (path === '/__dsh_comfyui/commands' && req.method === 'GET') {
      const query = this.requestQuery(req);
      const id = query.get('clientId'), sessionId = query.get('sessionId');
      // A pane channel: the credential must name this very pane and session, so a ticket stolen from
      // one pane cannot subscribe to another conversation's commands. The URL only ever carries the
      // one-time ticket (or an HttpOnly cookie), never the reusable pane grant or the master token.
      if (!id || !sessionId || Number(query.get('bridgeProtocol')) !== BRIDGE_PROTOCOL
        || !this.commandsCaller(req, id, sessionId)) {
        json(res, 403, { code: 'unauthorized', error: 'Command stream authentication failed' }); return;
      }
      let client = this.clients.get(id);
      if (client && client.sessionId !== sessionId) { json(res, 403, { error: 'Session mismatch' }); return; }
      if (!client) { client = { id, sessionId, queue: [], seen: Date.now(), ready: false, allowAI: false }; this.clients.set(id, client); }
      const entry = client;
      entry.stream?.end(); entry.stream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n'); this.deliverCommands(entry);
      const heartbeat = setInterval(() => { if (!res.destroyed) res.write(': heartbeat\n\n'); }, 15000);
      res.on('close', () => { clearInterval(heartbeat); if (entry.stream === res) entry.stream = null; });
      return;
    }
    if (path === '/__dsh_comfyui/poll' || path === '/__dsh_comfyui/result' || path === '/__dsh_comfyui/sync' || path === '/__dsh_comfyui/state') {
      const presented = req.headers['x-dsh-comfy-token'];
      if (req.method !== 'POST' || !this.bridgeCaller(presented)) { json(res, 403, { code: 'unauthorized', error: 'Bridge authentication failed' }); return; }
      const data = await readJson(req) as Record<string, any>;
      if (typeof data.clientId !== 'string' || typeof data.sessionId !== 'string') throw new Error('Invalid client identity');
      // The body's identity must be the one the credential was minted for; the master token (the
      // control plane and tests) is the only caller that may speak for an arbitrary pane.
      if (!this.bridgeCaller(presented, data.clientId, data.sessionId)) { json(res, 403, { code: 'unauthorized', error: 'Session mismatch' }); return; }
      if (path.endsWith('/sync') || path.endsWith('/poll') || path.endsWith('/state')) {
        let client = this.clients.get(data.clientId);
        if (client && client.sessionId !== data.sessionId) throw new Error('Session mismatch');
        if (!client) { client = { id: data.clientId, sessionId: data.sessionId, queue: [], seen: Date.now() }; this.clients.set(client.id, client); }
        const entry = client;
        Object.assign(entry, { ready: data.ready === true && data.bridgeProtocol === BRIDGE_PROTOCOL,
          allowAI: data.allowAI === true, visible: data.visible === true, seen: Date.now(),
          bridgeProtocol: data.bridgeProtocol, bridgeVersion: data.bridgeVersion,
          workflowTabs: Number.isInteger(data.workflowTabs) ? data.workflowTabs : null,
          hasActiveWorkflow: typeof data.hasActiveWorkflow === 'boolean' ? data.hasActiveWorkflow : null,
          synchronization: Object.fromEntries(['loaded', 'published', 'deferred', 'conflicts'].map(key =>
            [key, Number.isSafeInteger(data.synchronization?.[key]) && data.synchronization[key] >= 0 ? data.synchronization[key] : 0])),
          // Round 7 (R7-7): a wedged command loop looks exactly like a healthy page from the outside —
          // the SSE stream stays open, so `connected` stays true while every command times out. These two
          // counters are the only difference between 「页面在忙」 and 「页面里有等不到的回调」, and the page
          // is the only one that can know them.
          stalledCommands: Number.isSafeInteger(data.stalledCommands) && data.stalledCommands >= 0 ? data.stalledCommands : 0 });
        // Expired clients cannot capture a later session's graph. Commands are delivered once.
        for (const [id, c] of this.clients) if (!liveClient(c) && Date.now() - c.seen > 60000) this.clients.delete(id);
        // Old pages keep their original JS after a plugin upgrade. Never send them
        // another graph: their loader may create a new ComfyUI workflow tab.
        if (data.bridgeProtocol !== BRIDGE_PROTOCOL) {
          json(res, path.endsWith('/sync') ? 409 : 200, {
            commands: [], refreshRequired: true, bridgeProtocol: BRIDGE_PROTOCOL,
            error: 'ComfyUI 同步代码已更新，请刷新此 ComfyUI 页面后继续。'
          }); return;
        }
        if (path.endsWith('/sync')) { json(res, 200, this.sync.exchange(data)); return; }
        this.deliverCommands(entry);
        const commands = entry.allowAI && entry.ready ? entry.queue.splice(0) : [];
        json(res, 200, { commands }); return;
      }
      const pending = this.pending.get(data.id);
      if (pending?.clientId === data.clientId) {
        if (data.error) {
          // Page-side failures carry a stack, the failing stage and a next-step hint;
          // dropping them here is what made "Cannot destructure property 'e'" a dead end.
          const failure = new Error(String(data.error)) as Error & Record<string, unknown> & { pageSide?: boolean };
          for (const key of ['stack', 'action', 'nodeId', 'widget', 'widgetKind', 'stage', 'hint']) {
            if (data[key] !== undefined && data[key] !== null && data[key] !== '') failure[key] = data[key];
          }
          failure.pageSide = true;
          pending.reject(failure);
        } else pending.resolve(data.result);
      }
      json(res, 200, { ok: true }); return;
    }
    if (path.startsWith('/__dsh_comfyui/')) { json(res, 404, { error: 'Not found' }); return; }
    // S0: the proxy used to forward any local request straight into ComfyUI, so a process that never
    // touched a panel could rewrite the canvas without the write lease the command channel enforces.
    // It now speaks only for an authorized session: a valid pane grant (or the control-plane token)
    // is required to read, and a canvas-mutating method additionally takes/needs that session's
    // write lease. Nothing falls through unauthenticated.
    const caller = this.proxyCaller(req);
    if (!caller) {
      json(res, 401, { code: 'unauthorized',
        error: 'ComfyUI 反代只接受已授权会话的凭证（X-Dsh-Comfy-Token 头、dsh_comfy_bridge Cookie 或一次性 ?ticket=）；未授权请求不再转发。' }); return;
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? 'GET')) {
      if (!caller.sessionId) {
        json(res, 403, { code: 'session_required',
          error: '反代写操作需要面板页凭证：画布写入必须绑定一个连着面板的对话，主 token 不能代替会话身份。' }); return;
      }
      try { this.acquireLease(caller.sessionId); }
      catch (error) {
        const conflict = error as LeaseConflictError;
        json(res, 403, { code: 'lease_conflict', error: (error as Error).message,
          lease: conflict.lease ?? this.leaseState() }); return;
      }
    }
    const target = new URL(req.url, this.url); const transport = target.protocol === 'https:' ? https : http;
    const headers: http.OutgoingHttpHeaders = headersOf(req.headers); headers.host = target.host;
    this.scrubProxyCredential(headers, target);
    if (typeof headers.origin === 'string') headers.origin = target.origin;
    const frameOrigin = this.frameOrigin;
    if (typeof headers.referer === 'string' && frameOrigin && headers.referer.startsWith(frameOrigin)) headers.referer = headers.referer.replace(frameOrigin, target.origin);
    const inject = path === '/' && req.method === 'GET';
    if (inject) { headers['accept-encoding'] = 'identity'; delete headers['if-none-match']; delete headers['if-modified-since']; }
    const upstream = transport.request(target, { method: req.method, headers }, response => {
      const outHeaders: http.OutgoingHttpHeaders = headersOf(response.headers);
      if (inject && response.statusCode === 200 && String(outHeaders['content-type']).includes('text/html')) {
        const parts: Buffer[] = []; response.on('data', (chunk: Buffer) => parts.push(chunk));
        response.on('end', () => {
          try {
            let buffer = Buffer.concat(parts); const encoding = String(outHeaders['content-encoding'] ?? '');
            if (encoding === 'gzip') buffer = gunzipSync(buffer); else if (encoding === 'deflate') buffer = inflateSync(buffer); else if (encoding === 'br') buffer = brotliDecompressSync(buffer);
            const html = buffer.toString().replace(/<\/body>/i, '<script defer src="/__dsh_comfyui/bridge.js"></script></body>');
            delete outHeaders['content-length']; delete outHeaders['content-encoding']; delete outHeaders.etag;
            outHeaders['cache-control'] = 'no-store';
            res.writeHead(200, outHeaders); res.end(html);
          } catch(e) { res.destroy(e as Error); }
        }); response.on('error', e => res.destroy(e));
      } else { res.writeHead(response.statusCode ?? 502, outHeaders); response.pipe(res); }
    });
    upstream.setTimeout(60000, () => upstream.destroy(new Error('ComfyUI 连接超时')));
    upstream.on('error', e => { if (!res.headersSent) json(res, 502, { error: '连接不到 ComfyUI：' + e.message }); else res.destroy(e); });
    res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
    req.pipe(upstream);
  }
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) { socket.destroy(); return; }
    if (req.headers.origin && req.headers.origin !== this.frameOrigin) { socket.destroy(); return; }
    // The same authorization as the HTTP proxy: a WebSocket is another door into ComfyUI, and
    // leaving it open would restore the bypass through a different verb.
    if (!this.proxyCaller(req)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n'
        + 'Content-Length: 12\r\n\r\nunauthorized');
      return;
    }
    const target = new URL(req.url, this.url); const transport = target.protocol === 'https:' ? https : http;
    const headers: http.OutgoingHttpHeaders = { ...req.headers, host: target.host, origin: target.origin };
    this.scrubProxyCredential(headers, target);
    const upstream = transport.request(target, { headers });
    upstream.on('upgrade', (response, peer: Duplex, upstreamHead: Buffer) => {
      this.sockets.add(peer); peer.on('close', () => this.sockets.delete(peer));
      socket.write(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n` + Object.entries(response.headers).map(([key, value]) => `${key}: ${value}\r\n`).join('') + '\r\n');
      if (upstreamHead.length) socket.write(upstreamHead); if (head.length) peer.write(head);
      peer.on('error', () => socket.destroy()); socket.on('error', () => peer.destroy());
      peer.on('close', () => socket.destroy()); socket.on('close', () => peer.destroy());
      peer.pipe(socket); socket.pipe(peer);
    });
    upstream.on('response', () => socket.destroy()); upstream.on('error', () => socket.destroy());
    upstream.setTimeout(15000, () => upstream.destroy()); upstream.end();
  }
}
