/** Best-effort media kind from a MIME type; metadata can override it. */
export function mediaKindOf(mime: any): "audio" | "video" | "image" | "document" | "archive" | "other";
/** Local piece manifest used when the host does not inject a P2P core. */
export function hashManifest(filePath: any, version: any, pieceSize?: number): Promise<{
    version: string;
    size: number;
    pieceSize: number;
    pieces: string[];
    root: string;
}>;
export const DEFAULT_PIECE_SIZE: number;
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
    constructor({ store, files, clock, manifestOf, p2pCore, baseUrl, findPeers, onSeeded }: {
        store: any;
        files: any;
        clock?: () => number;
        manifestOf?: ((path: string, version: number) => Promise<any>) | null;
        p2pCore?: any;
        baseUrl?: () => string;
        findPeers?: ((input: {
            fileSha256: string;
            version: number;
        }) => Promise<any[]>) | null;
        onSeeded?: ((info: {
            itemId: string;
            shareId: string;
        }) => Promise<void>) | null;
    });
    store: any;
    files: any;
    clock: () => number;
    manifestOf: ((path: string, version: number) => Promise<any>) | null;
    p2pCore: any;
    baseUrl: () => string;
    findPeers: ((input: {
        fileSha256: string;
        version: number;
    }) => Promise<any[]>) | null;
    onSeeded: ((info: {
        itemId: string;
        shareId: string;
    }) => Promise<void>) | null;
    init(): any;
    root(): any;
    folder(folderId: any): any;
    createFolder(input?: {}): {
        id: `${string}-${string}-${string}-${string}-${string}`;
        parent_id: any;
        name: string;
        created_at: number;
        updated_at: number;
    };
    renameFolder(input?: {}): any;
    deleteFolder(input?: {}): {
        deleted: boolean;
        id: string;
    };
    list(folderId: any, { trash }?: {
        trash?: boolean | undefined;
    }): any;
    folders(parentId: any): any;
    item(itemId: any): any;
    /** 公开分享页：解析 token 并返回条目与元数据（不消耗下载次数）。 */
    publicSharePage(token: any): {
        meta: any;
        share: any;
        item: any;
        version: any;
    };
    /** 公开分片：只按有效分享提供，附分片摘要供请求方核对。 */
    publicPiece(token: any, version: any, index: any): Promise<{
        body: Buffer<ArrayBuffer>;
        sha256: any;
    }>;
    importFile(input?: {}): Promise<any>;
    addVersion(input?: {}): Promise<any>;
    versions(itemId: any): any;
    ensureManifest(itemId: any, version: any): Promise<any>;
    downloadShare(input?: {}): Promise<{
        ok: any;
        path: string;
        completed: any;
        total: any;
        failedPieces: any;
        bytes: any;
        aborted: any;
        error: any;
        shareId: any;
        version: any;
        peers: any;
    }>;
    /**
     * Downloads a share owned by another node. The manifest and the file digest
     * arrive from that node, so both are validated before any byte is written and
     * the digest is the only content commitment the sink trusts.
     */
    downloadRemote(input?: {}): Promise<{
        ok: any;
        path: string;
        completed: any;
        total: any;
        failedPieces: any;
        bytes: any;
        aborted: any;
        error: any;
        origin: string;
        version: any;
        fileSha256: string;
        peers: any;
        seeded: {
            itemId: any;
            version: number | null;
            shareId: any;
        } | null;
    }>;
    fetchShareInfo(origin: any, token: any, fetchImpl?: null): Promise<any>;
    seedPeers({ fileSha, version, input }: {
        fileSha: any;
        version: any;
        input?: {} | undefined;
    }): Promise<any>;
    lastPeerError: string | undefined;
    pieceSources({ label, base, token, fileSha, version, peers }: {
        label: any;
        base: any;
        token: any;
        fileSha: any;
        version: any;
        peers?: never[] | undefined;
    }): Promise<any[]>;
    /** Public P2P shares this node can seed; each entry mirrors one DHT asset record. */
    seedableShares(limit?: number): {
        shareId: any;
        name: any;
        fileSha256: any;
        version: number;
        size: number;
        pieces: any;
        pieceSize: number;
        expiresAt: number | null;
    }[];
    lastManifestError: string | undefined;
    /** Resolves a content digest this node may serve, gated on an active public share. */
    seedResolve(contentDigest: any, version: any): any;
    seedManifest(contentDigest: any, version: any): Promise<{
        manifest: any;
        fileId: any;
        itemId: any;
        version: any;
        mime: any;
        name: any;
    }>;
    /**
     * DHT 搜索命中后的网络下载入口：校验本节点可做种后返回清单。
     * 匿名调用不铸造凭据：只复用所有者已建立的公开分享（返回 shareId，不返回 token）；
     * version 省略时取可做种的最高版本。
     */
    networkManifest(input?: {}): Promise<{
        sha256: string;
        token: null;
        shareId: any;
        manifest: any;
        fileId: any;
        itemId: any;
        version: any;
        mime: any;
        name: any;
    }>;
    /** Keeps the downloaded copy in the drive and announces it as a seed. */
    seedDownload(input?: {}): Promise<{
        itemId: any;
        version: number | null;
        shareId: any;
    }>;
    setManifest(itemId: any, version: any, manifest: any): any;
    metadata(itemId: any): any;
    setMetadata(input?: {}): any;
    updateMetadata(input?: {}): any;
    replaceTags(itemId: any, kind: any, values: any): void;
    search(input?: {}): {
        total: number;
        limit: number;
        offset: number;
        items: any;
    };
    facets(input?: {}): {
        media: any;
        categories: any;
        years: any;
        genres: any;
    };
    createShare(input?: {}): {
        token: string;
        id: `${string}-${string}-${string}-${string}-${string}`;
        item_id: any;
        version: any;
        token_hash: string;
        scope: string;
        expires_at: any;
        max_downloads: any;
        downloads: number;
        allow_p2p: number;
        encrypted: number;
        created_at: number;
        revoked_at: null;
    };
    shares(itemId: any): any;
    resolveShare(token: any): {
        share: any;
        item: any;
        version: any;
    };
    consumeShare(token: any): {
        share: any;
        item: any;
        version: any;
    };
    revokeShare(shareId: any): {
        revoked: boolean;
        id: string;
    };
    revokeIndexShare(itemId: any): void;
    refreshIndexShare(itemId: any): any;
    setIndexable(input?: {}): any;
    assetEntries(limit?: number): any;
    trashItem(itemId: any): any;
    restoreItem(itemId: any): any;
    deleteItem(itemId: any): Promise<{
        deleted: boolean;
        id: any;
    }>;
    declareAsset(input?: {}): any;
    assets(): any;
    quota(): {
        bytes: number;
        files: number;
    };
    stats(): {
        bytes: number;
        files: number;
        folders: number;
        items: number;
        trashed: number;
        shares: number;
    };
}
//# sourceMappingURL=drive.d.mts.map