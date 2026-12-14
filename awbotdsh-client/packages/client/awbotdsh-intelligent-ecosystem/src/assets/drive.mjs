import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
const NAME_MAX = 120;
const MIME_MAX = 120;
export const DEFAULT_PIECE_SIZE = 4 * 1024 * 1024;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS drive_folders (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES drive_folders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS drive_folders_parent ON drive_folders(parent_id);
CREATE TABLE IF NOT EXISTS drive_items (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL REFERENCES drive_folders(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  indexable INTEGER NOT NULL DEFAULT 0,
  index_token TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  trashed_at INTEGER
);
CREATE INDEX IF NOT EXISTS drive_items_folder ON drive_items(folder_id);
CREATE INDEX IF NOT EXISTS drive_items_file ON drive_items(file_id);
CREATE TABLE IF NOT EXISTS drive_versions (
  item_id TEXT NOT NULL REFERENCES drive_items(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE RESTRICT,
  size INTEGER NOT NULL,
  manifest_json TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(item_id, version)
);
CREATE INDEX IF NOT EXISTS drive_versions_file ON drive_versions(file_id);
CREATE TABLE IF NOT EXISTS drive_shares (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES drive_items(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL DEFAULT 'download',
  expires_at INTEGER,
  max_downloads INTEGER,
  downloads INTEGER NOT NULL DEFAULT 0,
  allow_p2p INTEGER NOT NULL DEFAULT 1,
  encrypted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS drive_shares_item ON drive_shares(item_id);
CREATE TABLE IF NOT EXISTS p2p_assets (
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  size INTEGER NOT NULL,
  declared INTEGER NOT NULL DEFAULT 0,
  verified_at INTEGER,
  last_served_at INTEGER,
  priority INTEGER NOT NULL DEFAULT 100,
  PRIMARY KEY(file_id, version)
);
CREATE TABLE IF NOT EXISTS drive_metadata (
  item_id TEXT PRIMARY KEY REFERENCES drive_items(id) ON DELETE CASCADE,
  media_kind TEXT NOT NULL DEFAULT 'other',
  title TEXT,
  description TEXT,
  creator TEXT,
  album TEXT,
  category TEXT,
  year INTEGER,
  duration_ms INTEGER,
  season INTEGER,
  episode INTEGER,
  resolution TEXT,
  language TEXT,
  extra_json TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS drive_metadata_kind ON drive_metadata(media_kind);
CREATE INDEX IF NOT EXISTS drive_metadata_category ON drive_metadata(category);
CREATE INDEX IF NOT EXISTS drive_metadata_year ON drive_metadata(year);
CREATE TABLE IF NOT EXISTS drive_item_tags (
  item_id TEXT NOT NULL REFERENCES drive_items(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY(item_id, kind, tag)
);
CREATE INDEX IF NOT EXISTS drive_item_tags_lookup ON drive_item_tags(kind, tag);
`;
function text(value, max) {
    return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function requiredText(value, label, max) {
    const result = text(value, max);
    if (!result)
        throw new Error(`${label} is required`);
    return result;
}
function identifier(value, label) {
    const result = text(value, 80);
    if (!/^[a-zA-Z0-9_-]+$/.test(result))
        throw new Error(`invalid ${label}`);
    return result;
}
function positiveInteger(value, label) {
    if (!Number.isInteger(value) || value <= 0)
        throw new Error(`${label} must be a positive integer`);
    return value;
}
function hashToken(token) {
    return createHash('sha256').update(token).digest('hex');
}
const MEDIA_KINDS = new Set(['audio', 'video', 'image', 'document', 'archive', 'other']);
/** Best-effort media kind from a MIME type; metadata can override it. */
export function mediaKindOf(mime) {
    const value = text(mime, MIME_MAX).toLowerCase();
    if (value.startsWith('audio/'))
        return 'audio';
    if (value.startsWith('video/'))
        return 'video';
    if (value.startsWith('image/'))
        return 'image';
    if (value.startsWith('text/') || value === 'application/pdf' || /(word|excel|powerpoint|epub|mobi)/.test(value))
        return 'document';
    if (/(zip|rar|7z|tar|gzip)/.test(value))
        return 'archive';
    return 'other';
}
function mediaKind(value, fallback) {
    if (value === undefined || value === null || value === '')
        return fallback;
    const kind = text(value, 20).toLowerCase();
    if (!MEDIA_KINDS.has(kind))
        throw new Error(`unsupported media kind: ${kind}`);
    return kind;
}
function optionalText(value, max) {
    const result = text(value, max);
    return result || null;
}
function optionalInteger(value, label, min, max) {
    if (value === undefined || value === null || value === '')
        return null;
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max)
        throw new Error(`${label} must be an integer between ${min} and ${max}`);
    return number;
}
function stringList(value, label, maxItems = 20, maxLength = 40) {
    if (value === undefined)
        return undefined;
    if (!Array.isArray(value))
        throw new Error(`${label} must be an array`);
    const result = [];
    for (const entry of value) {
        const item = text(entry, maxLength);
        if (item && !result.includes(item))
            result.push(item);
    }
    if (result.length > maxItems)
        throw new Error(`${label} supports at most ${maxItems} entries`);
    return result;
}
function extraJson(value) {
    if (value === undefined)
        return undefined;
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('extra must be an object');
    const encoded = JSON.stringify(value);
    if (encoded.length > 16384)
        throw new Error('extra is too large');
    return encoded;
}
function toItem(row) {
    return row ? { ...row, trashed: !!row.trashed_at } : null;
}
function contentSha(value) {
    const normalized = String(value || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(normalized))
        throw new Error('invalid file sha256');
    return normalized;
}
/** Keeps a remote share name inside one filesystem segment. */
function safeName(value) {
    const last = String(value || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*]/g, '').trim();
    return (last || 'download.bin').slice(0, NAME_MAX);
}
function parseShareUrl(value) {
    let url = null;
    try {
        url = new URL(String(value || ''));
    }
    catch {
        throw new Error('share url is required');
    }
    if (!['http:', 'https:'].includes(url.protocol))
        throw new Error('share url must be http(s)');
    if (url.username || url.password)
        throw new Error('share url must not carry credentials');
    const match = url.pathname.match(/^\/(?:s|api\/drive\/(?:share|download))\/([^/]+)/);
    if (!match)
        throw new Error('unrecognized share link');
    return { origin: url.origin, token: decodeURIComponent(match[1]) };
}
function ensureColumn(db, table, column, ddl) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((entry) => entry.name === column))
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
const MEDIA_LABELS = { audio: '音乐', video: '视频', image: '图片', document: '文档', archive: '压缩包', other: '文件' };
function humanSize(bytes) {
    const size = Number(bytes) || 0;
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = size;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
        value /= 1024;
        index += 1;
    }
    return `${index === 0 ? value : value.toFixed(1)}${units[index]}`;
}
/** Local piece manifest used when the host does not inject a P2P core. */
export async function hashManifest(filePath, version, pieceSize = DEFAULT_PIECE_SIZE) {
    const size = Math.max(1, Number(pieceSize) || DEFAULT_PIECE_SIZE);
    const pieces = [];
    let pending = Buffer.alloc(0);
    let total = 0;
    for await (const chunk of createReadStream(filePath)) {
        total += chunk.length;
        pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        while (pending.length >= size) {
            pieces.push(createHash('sha256').update(pending.subarray(0, size)).digest('hex'));
            pending = pending.subarray(size);
        }
    }
    if (pending.length)
        pieces.push(createHash('sha256').update(pending).digest('hex'));
    const root = createHash('sha256').update(pieces.join(':')).digest('hex');
    return { version: String(version), size: total, pieceSize: size, pieces, root };
}
/**
 * Virtual cloud-drive layer over the existing content-addressed FileStore.
 * Byte layout stays in FileStore; this module only adds folders, versions,
 * shares and P2P declarations.
 */
export class DriveStore {
    /**
     * @param {{
     *   store: any,
     *   files: any,
     *   clock?: () => number,
     *   manifestOf?: ((path: string, version: number) => Promise<any>) | null,
     *   p2pCore?: any,
     *   baseUrl?: () => string,
     *   findPeers?: ((input: { fileSha256: string; version: number }) => Promise<any[]>) | null,
     *   onSeeded?: ((info: { itemId: string; shareId: string }) => Promise<void>) | null,
     * }} options
     */
    constructor({ store, files, clock = Date.now, manifestOf = null, p2pCore = null, baseUrl = () => '', findPeers = null, onSeeded = null }) {
        this.store = store;
        this.files = files;
        this.clock = clock;
        this.manifestOf = manifestOf;
        this.p2pCore = p2pCore;
        this.baseUrl = baseUrl;
        this.findPeers = findPeers;
        this.onSeeded = onSeeded;
    }
    init() {
        this.store.db.exec(SCHEMA);
        ensureColumn(this.store.db, 'drive_items', 'indexable', 'INTEGER NOT NULL DEFAULT 0');
        ensureColumn(this.store.db, 'drive_items', 'index_token', 'TEXT');
        const root = this.store.db.prepare('SELECT * FROM drive_folders WHERE parent_id IS NULL ORDER BY created_at LIMIT 1').get();
        if (root)
            return root;
        const now = this.clock();
        const row = { id: randomUUID(), parent_id: null, name: '我的云盘', created_at: now, updated_at: now };
        this.store.db.prepare('INSERT INTO drive_folders(id,parent_id,name,created_at,updated_at) VALUES(?,?,?,?,?)').run(row.id, row.parent_id, row.name, row.created_at, row.updated_at);
        return row;
    }
    root() {
        return this.store.db.prepare('SELECT * FROM drive_folders WHERE parent_id IS NULL ORDER BY created_at LIMIT 1').get();
    }
    folder(folderId) {
        if (!folderId)
            return this.root();
        const row = this.store.db.prepare('SELECT * FROM drive_folders WHERE id=?').get(identifier(folderId, 'folder'));
        if (!row)
            throw new Error('folder not found');
        return row;
    }
    createFolder(input = {}) {
        const parent = this.folder(input.parentId);
        const name = requiredText(input.name, 'folder name', NAME_MAX);
        const now = this.clock();
        const row = { id: randomUUID(), parent_id: parent.id, name, created_at: now, updated_at: now };
        this.store.db.prepare('INSERT INTO drive_folders(id,parent_id,name,created_at,updated_at) VALUES(?,?,?,?,?)').run(row.id, row.parent_id, row.name, row.created_at, row.updated_at);
        return row;
    }
    renameFolder(input = {}) {
        const id = identifier(input.id, 'folder');
        const existing = this.folder(id);
        if (!existing.parent_id)
            throw new Error('cannot rename the root folder');
        const name = requiredText(input.name, 'folder name', NAME_MAX);
        this.store.db.prepare('UPDATE drive_folders SET name=?, updated_at=? WHERE id=?').run(name, this.clock(), id);
        return this.folder(id);
    }
    deleteFolder(input = {}) {
        const id = identifier(input.id, 'folder');
        const existing = this.folder(id);
        if (!existing.parent_id)
            throw new Error('cannot delete the root folder');
        const items = this.store.db.prepare('SELECT COUNT(*) AS count FROM drive_items WHERE folder_id=? AND trashed_at IS NULL').get(id);
        const children = this.store.db.prepare('SELECT COUNT(*) AS count FROM drive_folders WHERE parent_id=?').get(id);
        if (Number(items?.count ?? 0) > 0 || Number(children?.count ?? 0) > 0)
            throw new Error('folder is not empty');
        this.store.db.prepare('DELETE FROM drive_folders WHERE id=?').run(id);
        return { deleted: true, id };
    }
    list(folderId, { trash = false } = {}) {
        const folder = this.folder(folderId);
        const rows = this.store.db.prepare(`SELECT i.*, (SELECT COUNT(*) FROM drive_shares s WHERE s.item_id=i.id AND s.revoked_at IS NULL) AS share_count
       FROM drive_items i WHERE i.folder_id=? AND ${trash ? 'i.trashed_at IS NOT NULL' : 'i.trashed_at IS NULL'}
       ORDER BY i.name COLLATE NOCASE, i.created_at`).all(folder.id);
        return rows.map(toItem);
    }
    folders(parentId) {
        const parent = this.folder(parentId);
        return this.store.db.prepare('SELECT * FROM drive_folders WHERE parent_id=? ORDER BY name COLLATE NOCASE').all(parent.id);
    }
    item(itemId) {
        const row = this.store.db.prepare('SELECT * FROM drive_items WHERE id=?').get(identifier(itemId, 'item'));
        if (!row)
            throw new Error('item not found');
        return toItem(row);
    }
    /** 公开分享页：解析 token 并返回条目与元数据（不消耗下载次数）。 */
    publicSharePage(token) {
        const resolved = this.resolveShare(token);
        const meta = this.store.db.prepare('SELECT title,description,creator,album,category,year,media_kind FROM drive_metadata WHERE item_id=?').get(resolved.item.id);
        return { ...resolved, meta };
    }
    /** 公开分片：只按有效分享提供，附分片摘要供请求方核对。 */
    async publicPiece(token, version, index) {
        const resolved = this.resolveShare(token);
        if (Number(resolved.version.version) !== Number(version))
            throw new Error('version mismatch');
        const manifest = await this.ensureManifest(resolved.item.id, resolved.version.version);
        if (!Number.isInteger(index) || index < 0 || index >= manifest.pieces.length)
            throw new Error('piece not found');
        const start = index * manifest.pieceSize;
        const length = Math.min(manifest.pieceSize, manifest.size - start);
        const handle = await open(await this.files.pathFor(resolved.version.file_id), 'r');
        try {
            const buffer = Buffer.alloc(length);
            await handle.read(buffer, 0, length, start);
            return { body: buffer, sha256: manifest.pieces[index] };
        }
        finally {
            await handle.close();
        }
    }
    async importFile(input = {}) {
        const folder = this.folder(input.folderId);
        if (typeof input.sourcePath !== 'string' || !input.sourcePath || input.sourcePath.includes('\0'))
            throw new Error('sourcePath is required');
        const name = requiredText(input.name || path.basename(input.sourcePath), 'item name', NAME_MAX);
        const mime = text(input.mime, MIME_MAX) || 'application/octet-stream';
        const file = await this.files.importFile(path.resolve(input.sourcePath), mime);
        let manifest = null;
        if (this.manifestOf) {
            try {
                manifest = await this.manifestOf(await this.files.pathFor(file.id), 1);
            }
            catch (error) {
                await this.files.remove(file.id).catch(() => undefined);
                throw error;
            }
        }
        const now = this.clock();
        const item = {
            id: randomUUID(), folder_id: folder.id, file_id: file.id, name, mime,
            size: file.size, version: 1, created_at: now, updated_at: now, trashed_at: null,
        };
        try {
            this.store.transaction(() => {
                this.store.db.prepare('INSERT INTO drive_items(id,folder_id,file_id,name,mime,size,version,created_at,updated_at,trashed_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(item.id, item.folder_id, item.file_id, item.name, item.mime, item.size, item.version, item.created_at, item.updated_at, item.trashed_at);
                this.store.db.prepare('INSERT INTO drive_versions(item_id,version,file_id,size,manifest_json,created_at) VALUES(?,?,?,?,?,?)').run(item.id, 1, file.id, file.size, manifest ? JSON.stringify(manifest) : null, now);
            });
        }
        catch (error) {
            await this.files.remove(file.id).catch(() => undefined);
            throw error;
        }
        try {
            this.setMetadata({ ...(input.metadata || {}), itemId: item.id });
        }
        catch (error) {
            await this.deleteItem(item.id).catch(() => undefined);
            throw error;
        }
        return this.metadata(item.id);
    }
    async addVersion(input = {}) {
        const item = this.item(input.itemId);
        if (typeof input.sourcePath !== 'string' || !input.sourcePath || input.sourcePath.includes('\0'))
            throw new Error('sourcePath is required');
        const mime = text(input.mime, MIME_MAX) || item.mime;
        const file = await this.files.importFile(path.resolve(input.sourcePath), mime);
        const version = item.version + 1;
        let manifest = null;
        if (this.manifestOf) {
            try {
                manifest = await this.manifestOf(await this.files.pathFor(file.id), version);
            }
            catch (error) {
                await this.files.remove(file.id).catch(() => undefined);
                throw error;
            }
        }
        const now = this.clock();
        try {
            this.store.transaction(() => {
                this.store.db.prepare('INSERT INTO drive_versions(item_id,version,file_id,size,manifest_json,created_at) VALUES(?,?,?,?,?,?)').run(item.id, version, file.id, file.size, manifest ? JSON.stringify(manifest) : null, now);
                this.store.db.prepare('UPDATE drive_items SET file_id=?,mime=?,size=?,version=?,updated_at=? WHERE id=?').run(file.id, mime, file.size, version, now, item.id);
            });
        }
        catch (error) {
            await this.files.remove(file.id).catch(() => undefined);
            throw error;
        }
        // A re-indexed item gets a fresh share token so stale search hits cannot point at the old blob.
        if (item.indexable)
            this.refreshIndexShare(item.id);
        return this.item(item.id);
    }
    versions(itemId) {
        const item = this.item(itemId);
        return this.store.db.prepare('SELECT * FROM drive_versions WHERE item_id=? ORDER BY version DESC').all(item.id);
    }
    async ensureManifest(itemId, version) {
        const item = this.item(itemId);
        const row = this.store.db.prepare('SELECT * FROM drive_versions WHERE item_id=? AND version=?').get(item.id, positiveInteger(version, 'version'));
        if (!row)
            throw new Error('version not found');
        if (row.manifest_json) {
            try {
                return JSON.parse(row.manifest_json);
            }
            catch (error) {
                // Corrupted cache is regenerated from the immutable blob below.
                void error;
            }
        }
        const build = this.manifestOf || ((filePath, version) => hashManifest(filePath, version));
        const manifest = await build(await this.files.pathFor(row.file_id), row.version);
        this.setManifest(item.id, row.version, manifest);
        return manifest;
    }
    async downloadShare(input = {}) {
        const core = this.p2pCore;
        if (!core?.PieceScheduler || !core?.FilePieceSink || !core?.fetchPieceSource)
            throw new Error('P2P core is not available');
        const token = requiredText(input.token, 'share token', 200);
        const resolved = this.consumeShare(token);
        const manifest = await this.ensureManifest(resolved.item.id, resolved.version.version);
        const file = this.store.db.prepare('SELECT sha256 FROM files WHERE id=?').get(resolved.version.file_id);
        if (!file)
            throw new Error('file not found');
        const base = String(this.baseUrl?.() || '').replace(/\/+$/, '');
        if (!base)
            throw new Error('local service is not open');
        const peers = await this.seedPeers({ fileSha: file.sha256, version: resolved.version.version, input });
        const sources = await this.pieceSources({ label: 'owner', base, token, fileSha: file.sha256, version: resolved.version.version, peers });
        const destination = input.destination
            ? path.resolve(String(input.destination))
            : path.join(this.files.root, '..', 'downloads', resolved.item.name);
        const result = await new core.PieceScheduler().run({
            manifest,
            sources,
            sink: new core.FilePieceSink(destination, file.sha256),
            concurrency: Number.isInteger(input.concurrency) ? input.concurrency : 4,
        });
        return {
            ok: result.ok,
            path: result.ok ? destination : '',
            completed: result.completed,
            total: result.total,
            failedPieces: result.failedPieces,
            bytes: result.receivedBytes,
            aborted: result.aborted,
            error: result.error,
            shareId: resolved.share.id,
            version: resolved.version.version,
            peers: peers.length,
        };
    }
    /**
     * Downloads a share owned by another node. The manifest and the file digest
     * arrive from that node, so both are validated before any byte is written and
     * the digest is the only content commitment the sink trusts.
     */
    async downloadRemote(input = {}) {
        const core = this.p2pCore;
        if (!core?.PieceScheduler || !core?.FilePieceSink || !core?.fetchPieceSource)
            throw new Error('P2P core is not available');
        const link = input.shareUrl ? parseShareUrl(input.shareUrl) : null;
        const origin = link ? link.origin : String(input.baseUrl || '').replace(/\/+$/, '');
        const token = link ? link.token : requiredText(input.token, 'share token', 200);
        if (!/^https?:\/\//i.test(origin))
            throw new Error('share origin must be http(s)');
        const info = await this.fetchShareInfo(origin, token, input.fetchImpl);
        const problems = core.validateManifest(info.manifest);
        if (problems.length)
            throw new Error(`share manifest invalid: ${problems[0]}`);
        const fileSha = contentSha(info.version?.sha256);
        const version = positiveInteger(Number(info.version?.version) || 1, 'version');
        const peers = await this.seedPeers({ fileSha, version, input });
        const sources = await this.pieceSources({ label: 'owner', base: origin, token, fileSha, version, peers });
        const name = safeName(info.item?.name);
        const destination = input.destination ? path.resolve(String(input.destination)) : path.join(this.files.root, '..', 'downloads', name);
        const result = await new core.PieceScheduler().run({
            manifest: info.manifest,
            sources,
            sink: new core.FilePieceSink(destination, fileSha),
            concurrency: Number.isInteger(input.concurrency) ? input.concurrency : 4,
        });
        let seeded = null;
        if (result.ok && input.seed) {
            seeded = await this.seedDownload({ fileSha256: fileSha, sourcePath: destination, name, mime: info.item?.mime, folderId: input.folderId, expiresAt: input.seedExpiresAt });
        }
        return {
            ok: result.ok,
            path: result.ok ? destination : '',
            completed: result.completed,
            total: result.total,
            failedPieces: result.failedPieces,
            bytes: result.receivedBytes,
            aborted: result.aborted,
            error: result.error,
            origin,
            version,
            fileSha256: fileSha,
            peers: peers.length,
            seeded,
        };
    }
    async fetchShareInfo(origin, token, fetchImpl = null) {
        const response = await (fetchImpl || fetch)(`${origin}/api/drive/share/${encodeURIComponent(token)}`, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok)
            throw new Error(`share lookup failed with ${response.status}`);
        const data = await response.json();
        if (!data || typeof data !== 'object' || !data.manifest)
            throw new Error('share lookup returned no manifest');
        return data;
    }
    async seedPeers({ fileSha, version, input = {} }) {
        if (Array.isArray(input.peers) && input.peers.length)
            return input.peers.slice(0, 12);
        if (input.peers === false || input.usePeers === false || !this.findPeers)
            return [];
        try {
            return (await this.findPeers({ fileSha256: fileSha, version })) || [];
        }
        catch (error) {
            // Discovery is best effort; the share owner still serves every piece.
            this.lastPeerError = String(error?.message || error);
            return [];
        }
    }
    async pieceSources({ label, base, token, fileSha, version, peers = [] }) {
        const core = this.p2pCore;
        const sources = [];
        for (const peer of peers) {
            const endpoint = String(peer?.endpoint || peer?.baseUrl || '').replace(/\/+$/, '');
            if (!endpoint || endpoint === base)
                continue;
            const grant = typeof peer.grant === 'string' && peer.grant ? peer.grant : '';
            const peerToken = typeof peer.token === 'string' && peer.token ? peer.token : '';
            if (!grant && !peerToken)
                continue;
            const urlFor = grant
                ? index => `${endpoint}/api/drive/seed/${fileSha}/${version}/${index}?grant=${encodeURIComponent(grant)}`
                : index => `${endpoint}/api/drive/piece/${encodeURIComponent(peerToken)}/${version}/${index}`;
            sources.push(core.fetchPieceSource({ label: `peer:${endpoint}`, urlFor, timeoutMs: 15_000 }));
        }
        if (base && token) {
            sources.push(core.fetchPieceSource({
                label,
                urlFor: index => `${base}/api/drive/piece/${encodeURIComponent(token)}/${version}/${index}`,
                timeoutMs: 30_000,
            }));
        }
        return sources;
    }
    /** Public P2P shares this node can seed; each entry mirrors one DHT asset record. */
    seedableShares(limit = 200) {
        const rows = this.store.db.prepare(`SELECT s.id AS share_id, s.version, s.expires_at, v.size, v.manifest_json, f.sha256, i.name
       FROM drive_shares s
       JOIN drive_items i ON i.id=s.item_id
       JOIN drive_versions v ON v.item_id=i.id AND v.version=s.version
       JOIN files f ON f.id=v.file_id
       WHERE s.allow_p2p=1 AND s.encrypted=0 AND s.revoked_at IS NULL AND i.trashed_at IS NULL
         AND (s.expires_at IS NULL OR s.expires_at>?)
       ORDER BY s.created_at DESC LIMIT ?`).all(this.clock(), Math.min(200, Math.max(1, Number(limit) || 200)));
        const assets = [];
        for (const row of rows) {
            let manifest = null;
            try {
                manifest = row.manifest_json ? JSON.parse(row.manifest_json) : null;
            }
            catch (error) {
                // A broken cache is rebuilt by seedManifest, so the asset is not publishable yet.
                this.lastManifestError = String(error?.message || error);
                continue;
            }
            if (!manifest || !Array.isArray(manifest.pieces) || !manifest.pieces.length)
                continue;
            assets.push({
                shareId: row.share_id,
                name: row.name,
                fileSha256: row.sha256,
                version: Number(row.version),
                size: Number(row.size) || 0,
                pieces: manifest.pieces.length,
                pieceSize: Number(manifest.pieceSize) || 0,
                expiresAt: row.expires_at ? Number(row.expires_at) : null,
            });
        }
        return assets;
    }
    /** Resolves a content digest this node may serve, gated on an active public share. */
    seedResolve(contentDigest, version) {
        const sha = contentSha(contentDigest);
        const wanted = positiveInteger(Number(version), 'version');
        const row = this.store.db.prepare(`SELECT v.item_id AS itemId, v.version AS version, v.file_id AS fileId, i.mime AS mime, i.name AS name
       FROM drive_versions v
       JOIN drive_items i ON i.id=v.item_id
       JOIN files f ON f.id=v.file_id
       WHERE f.sha256=? AND v.version=? AND i.trashed_at IS NULL
         AND EXISTS (SELECT 1 FROM drive_shares s WHERE s.item_id=v.item_id AND s.version=v.version
                     AND s.allow_p2p=1 AND s.encrypted=0 AND s.revoked_at IS NULL
                     AND (s.expires_at IS NULL OR s.expires_at>?))
       LIMIT 1`).get(sha, wanted, this.clock());
        if (!row)
            throw new Error('asset is not seedable here');
        return row;
    }
    async seedManifest(contentDigest, version) {
        const seed = this.seedResolve(contentDigest, version);
        const manifest = await this.ensureManifest(seed.itemId, seed.version);
        this.store.db.prepare('UPDATE p2p_assets SET last_served_at=? WHERE file_id=? AND version=?').run(this.clock(), seed.fileId, seed.version);
        return { manifest, fileId: seed.fileId, itemId: seed.itemId, version: seed.version, mime: seed.mime, name: seed.name };
    }
    /**
     * DHT 搜索命中后的网络下载入口：校验本节点可做种后返回清单。
     * 匿名调用不铸造凭据：只复用所有者已建立的公开分享（返回 shareId，不返回 token）；
     * version 省略时取可做种的最高版本。
     */
    async networkManifest(input = {}) {
        const sha = contentSha(input.fileSha256);
        const requested = input.version === undefined || input.version === null ? 0 : positiveInteger(Number(input.version), 'version');
        // 候选只取所有者已建立公开分享的可做种资产：无分享的资产匿名不可见，也不得被铸造凭据。
        const publicShares = this.store.db.prepare(
            `SELECT s.item_id AS itemId, s.version AS version FROM drive_shares s
       JOIN drive_versions v ON v.item_id=s.item_id AND v.version=s.version
       JOIN files f ON f.id=v.file_id
       WHERE s.allow_p2p=1 AND s.encrypted=0 AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at>?)
         AND f.sha256=?`,
        ).all(this.clock(), sha);
        const candidates = publicShares.filter((row) => !requested || Number(row.version) === requested);
        if (!candidates.length)
            throw new Error('asset has no active public share');
        const version = requested || Math.max(...candidates.map(row => Number(row.version)));
        const seeded = await this.seedManifest(sha, version);
        const share = this.store.db.prepare(
            `SELECT id FROM drive_shares WHERE item_id=? AND version=? AND allow_p2p=1 AND encrypted=0 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at DESC LIMIT 1`,
        ).get(seeded.itemId, seeded.version, this.clock());
        if (!share) throw new Error('asset has no active public share');
        return { ...seeded, sha256: sha, token: null, shareId: share.id };
    }
    /** Keeps the downloaded copy in the drive and announces it as a seed. */
    async seedDownload(input = {}) {
        const sha = contentSha(input.fileSha256);
        const existing = this.store.db.prepare(`SELECT v.item_id AS itemId, v.version AS version FROM drive_versions v
       JOIN drive_items i ON i.id=v.item_id JOIN files f ON f.id=v.file_id
       WHERE f.sha256=? AND i.trashed_at IS NULL LIMIT 1`).get(sha);
        let itemId = existing ? existing.itemId : null;
        let version = existing ? Number(existing.version) : null;
        if (!itemId) {
            const item = await this.importFile({
                sourcePath: requiredText(input.sourcePath, 'sourcePath', 1000),
                name: input.name,
                mime: input.mime,
                folderId: input.folderId,
            });
            itemId = item.id;
            version = item.version;
        }
        const share = this.store.db.prepare('SELECT id FROM drive_shares WHERE item_id=? AND version=? AND allow_p2p=1 AND encrypted=0 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) LIMIT 1').get(itemId, version, this.clock());
        const shareId = share ? share.id : this.createShare({ itemId, version, allowP2P: true, expiresAt: input.expiresAt }).id;
        if (this.onSeeded)
            await this.onSeeded({ itemId, shareId });
        return { itemId, version, shareId };
    }
    setManifest(itemId, version, manifest) {
        const item = this.item(itemId);
        const row = this.store.db.prepare('SELECT * FROM drive_versions WHERE item_id=? AND version=?').get(item.id, positiveInteger(version, 'version'));
        if (!row)
            throw new Error('version not found');
        const encoded = JSON.stringify(manifest);
        if (encoded.length > 10 * 1024 * 1024)
            throw new Error('manifest is too large');
        this.store.db.prepare('UPDATE drive_versions SET manifest_json=? WHERE item_id=? AND version=?').run(encoded, item.id, row.version);
        return this.store.db.prepare('SELECT * FROM drive_versions WHERE item_id=? AND version=?').get(item.id, row.version);
    }
    metadata(itemId) {
        const item = this.item(itemId);
        const row = this.store.db.prepare('SELECT * FROM drive_metadata WHERE item_id=?').get(item.id);
        const tags = this.store.db.prepare('SELECT kind,tag FROM drive_item_tags WHERE item_id=? ORDER BY kind, tag').all(item.id);
        let extra = null;
        if (row?.extra_json) {
            try {
                extra = JSON.parse(row.extra_json);
            }
            catch (error) {
                // Corrupted free-form metadata must not break the item listing.
                void error;
                extra = null;
            }
        }
        return {
            ...item,
            metadata: row ? { ...row, extra } : null,
            tags: tags.filter(entry => entry.kind === 'tag').map(entry => entry.tag),
            genres: tags.filter(entry => entry.kind === 'genre').map(entry => entry.tag),
        };
    }
    setMetadata(input = {}) {
        const item = this.item(input.itemId);
        const existing = this.store.db.prepare('SELECT * FROM drive_metadata WHERE item_id=?').get(item.id);
        const current = existing ?? {};
        const media = mediaKind(input.mediaKind, current.media_kind ?? mediaKindOf(item.mime));
        const title = input.title === undefined ? (current.title ?? item.name) : optionalText(input.title, 200);
        const description = input.description === undefined ? (current.description ?? null) : optionalText(input.description, 2000);
        const creator = input.creator === undefined ? (current.creator ?? null) : optionalText(input.creator, 120);
        const album = input.album === undefined ? (current.album ?? null) : optionalText(input.album, 120);
        const category = input.category === undefined ? (current.category ?? null) : optionalText(input.category, 40);
        const year = input.year === undefined ? (current.year ?? null) : optionalInteger(input.year, 'year', 1800, 3000);
        const durationMs = input.durationMs === undefined ? (current.duration_ms ?? null) : optionalInteger(input.durationMs, 'durationMs', 0, Number.MAX_SAFE_INTEGER);
        const season = input.season === undefined ? (current.season ?? null) : optionalInteger(input.season, 'season', 1, 10000);
        const episode = input.episode === undefined ? (current.episode ?? null) : optionalInteger(input.episode, 'episode', 1, 100000);
        const resolution = input.resolution === undefined ? (current.resolution ?? null) : optionalText(input.resolution, 40);
        const language = input.language === undefined ? (current.language ?? null) : optionalText(input.language, 20);
        const extra = input.extra === undefined ? (current.extra_json ?? null) : extraJson(input.extra);
        const tags = stringList(input.tags, 'tags');
        const genres = stringList(input.genres, 'genres');
        const now = this.clock();
        this.store.transaction(() => {
            this.store.db.prepare(`INSERT INTO drive_metadata(item_id,media_kind,title,description,creator,album,category,year,duration_ms,season,episode,resolution,language,extra_json,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(item_id) DO UPDATE SET media_kind=excluded.media_kind, title=excluded.title, description=excluded.description,
           creator=excluded.creator, album=excluded.album, category=excluded.category, year=excluded.year, duration_ms=excluded.duration_ms,
           season=excluded.season, episode=excluded.episode, resolution=excluded.resolution, language=excluded.language,
           extra_json=excluded.extra_json, updated_at=excluded.updated_at`).run(item.id, media, title, description, creator, album, category, year, durationMs, season, episode, resolution, language, extra, now);
            if (tags !== undefined)
                this.replaceTags(item.id, 'tag', tags);
            if (genres !== undefined)
                this.replaceTags(item.id, 'genre', genres);
        });
        return this.metadata(item.id);
    }
    updateMetadata(input = {}) {
        return this.setMetadata(input);
    }
    replaceTags(itemId, kind, values) {
        this.store.db.prepare('DELETE FROM drive_item_tags WHERE item_id=? AND kind=?').run(itemId, kind);
        const insert = this.store.db.prepare('INSERT OR IGNORE INTO drive_item_tags(item_id,kind,tag) VALUES(?,?,?)');
        for (const value of values)
            insert.run(itemId, kind, value);
    }
    search(input = {}) {
        const limit = Math.max(1, Math.min(200, Number.isInteger(Number(input.limit)) ? Number(input.limit) : 50));
        const offset = Math.max(0, Number.isInteger(Number(input.offset)) ? Number(input.offset) : 0);
        const where = ['1=1'];
        const params = [];
        if (!input.includeTrashed)
            where.push('i.trashed_at IS NULL');
        if (input.folderId) {
            where.push('i.folder_id=?');
            params.push(this.folder(input.folderId).id);
        }
        if (input.mediaKind) {
            where.push("COALESCE(m.media_kind,'other')=?");
            params.push(mediaKind(input.mediaKind, 'other'));
        }
        if (input.category) {
            where.push('m.category=?');
            params.push(text(input.category, 40));
        }
        if (input.year !== undefined && input.year !== null && input.year !== '') {
            const year = optionalInteger(input.year, 'year', 1800, 3000);
            if (year !== null) {
                where.push('m.year=?');
                params.push(year);
            }
        }
        if (input.creator && text(input.creator, 120)) {
            where.push("LOWER(COALESCE(m.creator,'')) LIKE ?");
            params.push(`%${text(input.creator, 120).toLowerCase()}%`);
        }
        if (input.genre && text(input.genre, 40)) {
            where.push("EXISTS (SELECT 1 FROM drive_item_tags t WHERE t.item_id=i.id AND t.kind='genre' AND t.tag=?)");
            params.push(text(input.genre, 40));
        }
        if (input.tag && text(input.tag, 40)) {
            where.push("EXISTS (SELECT 1 FROM drive_item_tags t WHERE t.item_id=i.id AND t.kind='tag' AND t.tag=?)");
            params.push(text(input.tag, 40));
        }
        const query = text(input.query, 200);
        for (const term of query.split(/\s+/).filter(Boolean).slice(0, 8)) {
            const like = `%${term.toLowerCase()}%`;
            where.push(`(LOWER(i.name) LIKE ? OR LOWER(COALESCE(m.title,'')) LIKE ? OR LOWER(COALESCE(m.description,'')) LIKE ?
          OR LOWER(COALESCE(m.creator,'')) LIKE ? OR LOWER(COALESCE(m.album,'')) LIKE ?
          OR EXISTS (SELECT 1 FROM drive_item_tags t WHERE t.item_id=i.id AND LOWER(t.tag) LIKE ?))`);
            params.push(like, like, like, like, like, like);
        }
        const sortMap = {
            name: 'i.name COLLATE NOCASE',
            created_at: 'i.created_at',
            updated_at: 'i.updated_at',
            size: 'i.size',
            year: 'm.year',
        };
        const sort = sortMap[text(input.sort, 20)] ?? sortMap.name;
        const direction = text(input.direction, 4).toLowerCase() === 'desc' ? 'DESC' : 'ASC';
        const whereSql = where.join(' AND ');
        const total = Number(this.store.db.prepare(`SELECT COUNT(*) AS count FROM drive_items i LEFT JOIN drive_metadata m ON m.item_id=i.id WHERE ${whereSql}`).get(...params)?.count ?? 0);
        const rows = this.store.db.prepare(`SELECT i.*, COALESCE(m.media_kind,'other') AS media_kind, m.title, m.description, m.creator, m.album,
         m.category, m.year, m.duration_ms, m.season, m.episode, m.resolution, m.language
       FROM drive_items i LEFT JOIN drive_metadata m ON m.item_id=i.id
       WHERE ${whereSql} ORDER BY ${sort} ${direction}, i.id LIMIT ? OFFSET ?`).all(...params, limit, offset);
        const tags = new Map();
        if (rows.length) {
            const placeholders = rows.map(() => '?').join(',');
            const tagRows = this.store.db.prepare(`SELECT item_id,kind,tag FROM drive_item_tags WHERE item_id IN (${placeholders}) ORDER BY kind, tag`).all(...rows.map(row => row.id));
            for (const row of tagRows) {
                const entry = tags.get(row.item_id) ?? { tags: [], genres: [] };
                if (row.kind === 'tag')
                    entry.tags.push(row.tag);
                if (row.kind === 'genre')
                    entry.genres.push(row.tag);
                tags.set(row.item_id, entry);
            }
        }
        return {
            total,
            limit,
            offset,
            items: rows.map(row => ({
                ...toItem(row),
                tags: tags.get(row.id)?.tags ?? [],
                genres: tags.get(row.id)?.genres ?? [],
            })),
        };
    }
    facets(input = {}) {
        const where = ['1=1'];
        const params = [];
        if (!input.includeTrashed)
            where.push('i.trashed_at IS NULL');
        if (input.folderId) {
            where.push('i.folder_id=?');
            params.push(this.folder(input.folderId).id);
        }
        const scope = where.join(' AND ');
        const media = this.store.db.prepare(`SELECT COALESCE(m.media_kind,'other') AS value, COUNT(*) AS count
       FROM drive_items i LEFT JOIN drive_metadata m ON m.item_id=i.id
       WHERE ${scope} GROUP BY value ORDER BY count DESC, value`).all(...params);
        const categories = this.store.db.prepare(`SELECT m.category AS value, COUNT(*) AS count
       FROM drive_items i JOIN drive_metadata m ON m.item_id=i.id
       WHERE ${scope} AND m.category IS NOT NULL GROUP BY m.category ORDER BY count DESC, value`).all(...params);
        const years = this.store.db.prepare(`SELECT m.year AS value, COUNT(*) AS count
       FROM drive_items i JOIN drive_metadata m ON m.item_id=i.id
       WHERE ${scope} AND m.year IS NOT NULL GROUP BY m.year ORDER BY value DESC`).all(...params);
        const genres = this.store.db.prepare(`SELECT t.tag AS value, COUNT(*) AS count
       FROM drive_item_tags t JOIN drive_items i ON i.id=t.item_id
       WHERE t.kind='genre' AND ${scope} GROUP BY t.tag ORDER BY count DESC, value`).all(...params);
        return {
            media: media.map(row => ({ value: row.value, count: Number(row.count) })),
            categories: categories.map(row => ({ value: row.value, count: Number(row.count) })),
            years: years.map(row => ({ value: Number(row.value), count: Number(row.count) })),
            genres: genres.map(row => ({ value: row.value, count: Number(row.count) })),
        };
    }
    createShare(input = {}) {
        const item = this.item(input.itemId);
        const version = input.version === undefined ? item.version : positiveInteger(input.version, 'version');
        const versionRow = this.store.db.prepare('SELECT * FROM drive_versions WHERE item_id=? AND version=?').get(item.id, version);
        if (!versionRow)
            throw new Error('version not found');
        const expiresAt = input.expiresAt === undefined || input.expiresAt === null ? null : positiveInteger(input.expiresAt, 'expiresAt');
        const maxDownloads = input.maxDownloads === undefined || input.maxDownloads === null ? null : positiveInteger(input.maxDownloads, 'maxDownloads');
        if (expiresAt !== null && expiresAt <= this.clock())
            throw new Error('expiresAt must be in the future');
        const token = randomBytes(32).toString('base64url');
        const now = this.clock();
        const share = {
            id: randomUUID(), item_id: item.id, version, token_hash: hashToken(token),
            scope: 'download', expires_at: expiresAt, max_downloads: maxDownloads, downloads: 0,
            allow_p2p: input.allowP2P === false ? 0 : 1, encrypted: input.encrypted === true ? 1 : 0,
            created_at: now, revoked_at: null,
        };
        this.store.db.prepare(`INSERT INTO drive_shares(id,item_id,version,token_hash,scope,expires_at,max_downloads,downloads,allow_p2p,encrypted,created_at,revoked_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(share.id, share.item_id, share.version, share.token_hash, share.scope, share.expires_at, share.max_downloads, share.downloads, share.allow_p2p, share.encrypted, share.created_at, share.revoked_at);
        return { ...share, token };
    }
    shares(itemId) {
        const item = this.item(itemId);
        return this.store.db.prepare('SELECT * FROM drive_shares WHERE item_id=? ORDER BY created_at DESC').all(item.id);
    }
    resolveShare(token) {
        const value = requiredText(token, 'share token', 200);
        const share = this.store.db.prepare('SELECT * FROM drive_shares WHERE token_hash=?').get(hashToken(value));
        if (!share)
            throw new Error('share not found');
        if (share.revoked_at)
            throw new Error('share revoked');
        if (share.expires_at !== null && share.expires_at <= this.clock())
            throw new Error('share expired');
        if (share.max_downloads !== null && share.downloads >= share.max_downloads)
            throw new Error('share download limit reached');
        const item = this.item(share.item_id);
        if (item.trashed_at)
            throw new Error('item is trashed');
        const version = this.store.db.prepare('SELECT * FROM drive_versions WHERE item_id=? AND version=?').get(item.id, share.version);
        if (!version)
            throw new Error('share version not found');
        return { share, item, version };
    }
    consumeShare(token) {
        const resolved = this.resolveShare(token);
        this.store.transaction(() => {
            const result = this.store.db.prepare('UPDATE drive_shares SET downloads=downloads+1 WHERE id=? AND revoked_at IS NULL AND (max_downloads IS NULL OR downloads < max_downloads)').run(resolved.share.id);
            if (!result.changes)
                throw new Error('share download limit reached');
        });
        return resolved;
    }
    revokeShare(shareId) {
        const id = identifier(shareId, 'share');
        const result = this.store.db.prepare('UPDATE drive_shares SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(this.clock(), id);
        if (!result.changes)
            throw new Error('share not found or already revoked');
        return { revoked: true, id };
    }
    revokeIndexShare(itemId) {
        const row = this.store.db.prepare('SELECT index_token FROM drive_items WHERE id=?').get(itemId);
        if (!row?.index_token)
            return;
        const share = this.store.db.prepare('SELECT id FROM drive_shares WHERE token_hash=?').get(hashToken(row.index_token));
        if (share)
            this.store.db.prepare('UPDATE drive_shares SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(this.clock(), share.id);
    }
    refreshIndexShare(itemId) {
        const item = this.item(itemId);
        this.revokeIndexShare(item.id);
        const share = this.createShare({ itemId: item.id, version: item.version, allowP2P: true });
        this.store.db.prepare('UPDATE drive_items SET index_token=? WHERE id=?').run(share.token, item.id);
        return this.item(item.id);
    }
    setIndexable(input = {}) {
        const item = this.item(input.itemId);
        const enabled = input.indexable === undefined ? true : input.indexable === true;
        if (!enabled) {
            this.revokeIndexShare(item.id);
            this.store.db.prepare('UPDATE drive_items SET indexable=0,index_token=NULL,updated_at=? WHERE id=?').run(this.clock(), item.id);
            return this.item(item.id);
        }
        if (item.trashed_at)
            throw new Error('item is trashed');
        this.store.db.prepare('UPDATE drive_items SET indexable=1,updated_at=? WHERE id=?').run(this.clock(), item.id);
        return this.refreshIndexShare(item.id);
    }
    assetEntries(limit = 500) {
        const rows = this.store.db.prepare(`SELECT i.id,i.name,i.mime,i.size,i.updated_at,i.index_token,
              m.title,m.description,m.media_kind,m.creator,m.album,m.category,m.year,
              (SELECT GROUP_CONCAT(tag,' ') FROM drive_item_tags WHERE item_id=i.id AND kind='tag') AS tags,
              (SELECT GROUP_CONCAT(tag,' ') FROM drive_item_tags WHERE item_id=i.id AND kind='genre') AS genres
       FROM drive_items i LEFT JOIN drive_metadata m ON m.item_id=i.id
       WHERE i.indexable=1 AND i.trashed_at IS NULL AND i.index_token IS NOT NULL
       ORDER BY i.updated_at DESC LIMIT ?`).all(Math.max(1, Math.min(Number(limit) || 500, 1000)));
        return rows.map((row) => {
            const label = MEDIA_LABELS[row.media_kind] || '文件';
            const meta = [label, row.creator, row.album, row.category, row.year, row.genres, row.tags].filter(Boolean);
            const body = [row.description, row.creator ? `创作者：${row.creator}` : '', row.album ? `所属：${row.album}` : '', meta.join(' · '), `大小：${humanSize(row.size)}`, `类型：${row.mime}`].filter(Boolean).join('\n');
            return {
                docId: `asset:${row.id}`,
                kind: 'asset',
                title: row.title || row.name,
                summary: [row.description, meta.join(' · ')].filter(Boolean).join(' · ').slice(0, 120),
                body,
                entry: `/s/${row.index_token}`,
                updatedAt: row.updated_at,
            };
        });
    }
    trashItem(itemId) {
        const item = this.item(itemId);
        const now = this.clock();
        this.store.db.prepare('UPDATE drive_items SET trashed_at=?, updated_at=? WHERE id=?').run(now, now, item.id);
        return this.item(item.id);
    }
    restoreItem(itemId) {
        const item = this.item(itemId);
        this.store.db.prepare('UPDATE drive_items SET trashed_at=NULL, updated_at=? WHERE id=?').run(this.clock(), item.id);
        return this.item(item.id);
    }
    async deleteItem(itemId) {
        const item = this.item(itemId);
        // One FileStore reference exists per version, even when contents dedupe.
        const fileIds = this.store.db.prepare('SELECT file_id FROM drive_versions WHERE item_id=?').all(item.id).map(row => row.file_id);
        this.store.db.prepare('DELETE FROM drive_items WHERE id=?').run(item.id);
        for (const fileId of fileIds)
            await this.files.remove(fileId).catch(() => undefined);
        return { deleted: true, id: item.id };
    }
    declareAsset(input = {}) {
        const item = this.item(input.itemId);
        const version = input.version === undefined ? item.version : positiveInteger(input.version, 'version');
        const row = this.store.db.prepare('SELECT * FROM drive_versions WHERE item_id=? AND version=?').get(item.id, version);
        if (!row)
            throw new Error('version not found');
        const declared = input.declared === false ? 0 : 1;
        this.store.db.prepare(`INSERT INTO p2p_assets(file_id,version,size,declared,verified_at,last_served_at,priority)
       VALUES(?,?,?,?,?,?,?) ON CONFLICT(file_id,version) DO UPDATE SET declared=excluded.declared, size=excluded.size, priority=excluded.priority`).run(row.file_id, version, row.size, declared, declared ? this.clock() : null, null, Number.isInteger(input.priority) ? input.priority : 100);
        return this.store.db.prepare('SELECT * FROM p2p_assets WHERE file_id=? AND version=?').get(row.file_id, version);
    }
    assets() {
        return this.store.db.prepare('SELECT * FROM p2p_assets WHERE declared=1 ORDER BY priority ASC, last_served_at ASC').all();
    }
    quota() {
        const row = this.store.db.prepare('SELECT COALESCE(SUM(size),0) AS bytes, COUNT(*) AS files FROM (SELECT DISTINCT file_id, size FROM drive_versions)').get();
        return { bytes: Number(row?.bytes ?? 0), files: Number(row?.files ?? 0) };
    }
    stats() {
        const folder = this.store.db.prepare('SELECT COUNT(*) AS count FROM drive_folders').get();
        const items = this.store.db.prepare('SELECT COUNT(*) AS count FROM drive_items WHERE trashed_at IS NULL').get();
        const trashed = this.store.db.prepare('SELECT COUNT(*) AS count FROM drive_items WHERE trashed_at IS NOT NULL').get();
        const shares = this.store.db.prepare('SELECT COUNT(*) AS count FROM drive_shares WHERE revoked_at IS NULL').get();
        return {
            folders: Number(folder?.count ?? 0),
            items: Number(items?.count ?? 0),
            trashed: Number(trashed?.count ?? 0),
            shares: Number(shares?.count ?? 0),
            ...this.quota(),
        };
    }
}
