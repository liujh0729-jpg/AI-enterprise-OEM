/** DSH 数据目录；与宿主其它插件保持同一约定。 */
export declare function dshHome(): string;
/** 环境级 P2P 配置目录：所有消耗 P2P 的插件共用这一份。 */
export declare function p2pEnvRoot(): string;
export declare function p2pEnvSettingsFile(): string;
/**
 * 环境级 P2P 配置（L2 环境设置）。地址、端口、DHT 种子、磁盘配额等
 * 不随某个功能变化的能力都放这里，功能插件只读取、不再各自存一份。
 */
export interface P2PEnvSettings {
    /** 独立 awbotdsh-p2p 服务的控制面地址；空表示使用本机默认端口。 */
    controlUrl: string;
    /** 与控制面通信的协议版本。 */
    protocol: string;
    /**
     * DHT bootstrap 种子地址列表（任意已知节点即可）。
     * 默认为空：对端来自局域网发现、入站连接与本机 P2P 控制服务，
     * 不需要任何带域名的线上地址；用户可自行填入已知节点。
     */
    bootstrap: string[];
    /** 做种监听端口。 */
    peerPort: number;
    /** 做种监听地址。 */
    peerBind: '0.0.0.0' | '127.0.0.1';
    /** 对外通告的端点；空表示自动。 */
    advertiseEndpoint: string;
    /** 分片存储配额（字节）。 */
    diskBytes: number;
    /** 把本机采集数据回流到共享网络。 */
    contributeBack: boolean;
}
export declare const P2P_ENV_DEFAULTS: {
    readonly controlUrl: "http://127.0.0.1:47654";
    readonly protocol: "2";
    readonly bootstrap: [];
    readonly peerPort: 47654;
    readonly peerBind: "127.0.0.1";
    readonly advertiseEndpoint: "";
    readonly diskBytes: number;
    readonly contributeBack: false;
};
export declare function defaultP2PEnvSettings(): P2PEnvSettings;
export declare function normalizeP2PEnvSettings(raw: unknown, base?: P2PEnvSettings): P2PEnvSettings;
export declare function loadP2PEnvSettings(): Promise<P2PEnvSettings>;
/** 原子写入，权限仅当前用户可读；这里不保存任何密钥。 */
export declare function saveP2PEnvSettings(next: Partial<P2PEnvSettings>): Promise<P2PEnvSettings>;
//# sourceMappingURL=env-settings.d.ts.map