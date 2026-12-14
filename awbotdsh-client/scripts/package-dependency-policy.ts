/** Explicit exceptions and Host packages for the published dependency policy. */

/** Packages treated as Client/Host packages without declaring `dsh.client`. */
const CLIENT_FACE_INCLUDE: readonly string[] = []

/** Packages exempted from automatic Client/Host treatment despite declaring `dsh.client`. */
const CLIENT_FACE_EXCLUDE: readonly string[] = [
  '@deepseek-ai/dsh-api-session-controller',
  '@deepseek-ai/dsh-api-workspace-controller',
]

/** Host-only packages whose peer relays are deliberately flattened. */
const HOST_DEPENDENCY_PACKAGES: readonly string[] = [
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-session',
]

/** Required Cordis services whose Host imports are type-only. */
const REQUIRED_SERVICE_PEERS = {
  '@deepseek-ai/dsh-api-terminal-controller': ['@deepseek-ai/dsh-subprocess'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Development-only package relationships not represented by source imports. */
const CONFIGURATION_ONLY_DEV_DEPENDENCIES = {
  '@deepseek-ai/dsh-client-locale': ['@deepseek-ai/dsh-api-remotes'],
  '@deepseek-ai/dsh-client-ui-conversation': [
    '@deepseek-ai/dsh-api-remotes',
    '@deepseek-ai/dsh-client-ui-workspace',
  ],
  '@deepseek-ai/dsh-client-ui-model-selection': ['@deepseek-ai/dsh-client-ui-input-trigger'],
  '@deepseek-ai/dsh-client-ui-sidebar': ['@deepseek-ai/dsh-client-ui-workspace'],
  '@deepseek-ai/dsh-client-ui-subagent': ['@deepseek-ai/dsh-client-ui-input-trigger'],
  '@deepseek-ai/dsh-client-ui-theme': ['@deepseek-ai/dsh-api-remotes'],
  '@deepseek-ai/dsh-client-ui-tool': ['@deepseek-ai/dsh-api-remotes'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Workspace packages whose complete runtime surface is safe across duplicate installations. */
const DUPLICATE_SAFE_PACKAGES: readonly string[] = [
  '@deepseek-ai/dsh-brand',
  '@deepseek-ai/dsh-lazy-require',
  '@deepseek-ai/dsh-typert-protocol',
  '@deepseek-ai/dsh-util-code-language',
  '@deepseek-ai/dsh-util-crypto',
  '@deepseek-ai/dsh-util-text-search',
  '@deepseek-ai/dsh-util-values',
]

/**
 * Runtime exports whose values remain valid when npm installs another package copy.
 * New entries are forbidden by default. Automated agents must not add an
 * exception; every addition requires explicit human review and a dedicated,
 * prominent heading in the pull request description.
 */
const SAFE_HOST_DEPENDENCY_EXPORTS = {
  '@deepseek-ai/dsh-atomic-write': ['withFileLock', 'writeFileAtomic'],
  '@deepseek-ai/dsh-deque': ['Deque'],
  // Builds a dispatcher from the resolved proxy policy; the caller owns and closes it.
  '@deepseek-ai/dsh-http-proxy': ['createRouteDispatcher'],
  // The Liveshare wire codec and identity helpers are stateless functions over caller-owned values.
  '@deepseek-ai/dsh-experimental-liveshare-protocol': [
    'LIVESHARE_CAPABILITIES', 'LIVESHARE_PROTOCOL_VERSION', 'parseRelayFrame', 'parseShareAccessState',
    'parseTunnelWorkerCommand', 'parseTunnelWorkerEvent', 'rawText', 'sendFrame', 'unsupportedFrameRefusal',
    'viewerRequestFields', 'identityFromKey', 'identityKeyOf',
  ],
  // The shipped profile templates are plain data; a consumer reads their bundle names only.
  '@deepseek-ai/dsh-official-bundles': ['PROFILE_TEMPLATES'],
  // Human-reviewed: panel/body helpers and credential helpers are pure or operate on caller-owned values.
  '@aipdd/dsh-awbotdsh-host-kit': ['createPanelHost', 'readJsonBody'],
  '@deepseek-ai/dsh-credentials': ['credentialKey', 'credentialRef', 'resolveCredentialRef'],
  '@deepseek-ai/dsh-host-webserver': ['isLoopbackHost', 'normalizeBindAddress'],
  '@deepseek-ai/dsh-launch-environment': ['launchEnvironmentOf', 'launchedThroughSsh'],
  // Seed builders, log offsets and model-selection installers keep state on the caller's scope.
  '@deepseek-ai/dsh-session': ['SessionLogOffset', 'buildForkSeed'],
  '@deepseek-ai/dsh-agent': ['installModelSelection'],
  // A stable tool name constant and a pure error formatter.
  '@deepseek-ai/dsh-tools': ['RUN_CODE_NAME'],
  '@deepseek-ai/dsh-error': ['errorMessage'],
  // Caller-owned/stateless helpers: validateManifest reports problems for a caller-owned manifest and keeps no state.
  // Requires the policy's human-review disclosure in the PR description.
  '@deepseek-ai/dsh-p2p-core': [
    'FilePieceSink', 'PieceScheduler', 'buildFileManifest', 'fetchPieceSource', 'httpPieceSource',
    'loadP2PEnvSettings', 'saveP2PEnvSettings', 'validateManifest',
  ],
  // Wire schemas, limits and pure helpers over caller-owned values.
  '@dsh-remote/protocol': [
    'ACP_SESSION_TOOLS_CAPABILITY', 'ACP_TOOL_CALL_ENDPOINTS',
    'ACP_TOOL_STREAM_ENDPOINTS', 'AGENT_ACP_TRANSFER_CHUNK_BYTES', 'ATTENTION_INBOX_CAPABILITY',
    'ATTENTION_SIGNAL_CAPABILITY', 'BINARY_UPLOAD_CAPABILITY', 'BINARY_UPLOAD_CHUNK_BYTES',
    'CODEX_APP_TRANSFER_CHUNK_BYTES', 'DEFAULT_HEARTBEAT_INTERVAL_MS', 'DEFAULT_PREVIOUS_LEG_DRAIN_MS',
    'DSH_WEB_CAPABILITY', 'DSH_WEB_LAN_CAPABILITY', 'DSH_WEB_LAN_IPV6_CAPABILITY',
    'HARNESS_API_TRANSFER_CHUNK_BYTES', 'LAN_UPLOAD_CAPABILITY', 'LAN_UPLOAD_TICKET_MS',
    'LOOPBACK_CHUNK_BYTES', 'LOOPBACK_MAX_BODY_BYTES', 'LOOPBACK_MAX_CONNECTIONS', 'LOOPBACK_MAX_WS_BYTES',
    'MAX_ACTIVE_TRANSFERS_PER_DIRECTION', 'MAX_AGENT_ACP_TRANSFER_BYTES', 'MAX_ALPHA_STREAMS_PER_CONNECTION',
    'MAX_ATTENTION_COUNT', 'MAX_ATTENTION_ITEMS', 'MAX_ATTENTION_SUMMARY_CHARS', 'MAX_ATTENTION_TITLE_CHARS',
    'MAX_CODEX_APP_TRANSFER_BYTES', 'MAX_HARNESS_API_TRANSFER_BYTES', 'MAX_REMOTE_CAPABILITY_ENTRIES',
    'MAX_SECURE_MESSAGE_BYTES', 'MEMBER_RELAY_UPLOAD_CAPABILITY', 'PROTOCOL_VERSION',
    'RELAY_RESUME_CAPABILITY', 'REMOTE_COMPACTION_CAPABILITY', 'REMOTE_SESSION_EVENTS_CAPABILITY',
    'SecureMessageCodec', 'SequencedCiphertextReorderBuffer', 'TRANSFER_IDLE_MS', 'TRANSPORT_UPGRADE_CAPABILITY',
    'WEBRTC_RESUME_CAPABILITY', 'WORKSPACE_GIT_CAPABILITY', 'WORKSPACE_GIT_DEFAULT_CONTEXT_LINES',
    'WORKSPACE_GIT_MAX_CONCURRENT', 'WORKSPACE_GIT_MAX_DIFF_BYTES', 'WORKSPACE_GIT_MAX_DIFF_LINES',
    'WORKSPACE_GIT_MAX_FILES', 'WORKSPACE_GIT_MAX_STATUS_STDOUT_BYTES', 'WORKSPACE_GIT_METHODS',
    'WORKSPACE_GIT_TIMEOUT_MS', 'acceptNegotiatedCapabilities', 'attentionAckUnreadRequestSchema',
    'attentionDigestSchema', 'attentionFollowRequestSchema', 'attentionItemSchema',
    'attentionResolveTokenRequestSchema', 'attentionRpcMethods', 'base64ToBytes', 'bytesToBase64',
    'classifyControlClose', 'compareAttentionItems', 'createControlFrame', 'createEvent',
    'createLanUploadPrologue', 'createMessage', 'createRelayDataFrame', 'createRpcError',
    'createRpcResponse', 'decodeControlFrame', 'decodeMessage', 'decodeRelayDataFrame',
    'deviceTokenPairSchema', 'dshWebGrantSchema', 'dshWebLanOpenSchema', 'dshWebLanSessionSchema',
    'encodeControlFrame', 'encodeMessage', 'encodeRelayDataFrame', 'isDshWebLanAddress',
    'isLanUploadAddress', 'isSafeWorkspaceGitRelativePath', 'lanUploadRequestSchema',
    'loopbackRequestSchema', 'normalizeSdpMLineIndex', 'parseRemoteWorkspaceTypes', 'parseRtcIceServer',
    'sameLinkIpv6PairSchema', 'sessionTransferMethods', 'transportTierRank', 'transportUpgradeAbortSchema',
    'transportUpgradeActivateSchema', 'transportUpgradeDrainSchema', 'transportUpgradeIceSchema',
    'transportUpgradeOfferSchema', 'unwrapUpgradedTransportFrame', 'wireFromTransportTier',
    'workspaceGitDiffParamsSchema', 'workspaceGitStatusParamsSchema', 'workspaceUploadMaxBytes',
    'wrapUpgradedTransportFrame',
  ],
  // Noise handshakes and base64url helpers are caller-owned values.
  '@dsh-remote/crypto': ['NoiseIkSession', 'createNoisePrologue', 'fromBase64Url', 'generateKeyPair', 'toBase64Url'],
  // Transport classes and summaries operate on caller-owned channels/candidates.
  '@dsh-remote/webrtc': [
    'AdaptiveTransport', 'ControlLease', 'DEFAULT_ADAPTIVE_CAPABILITIES', 'DirectPreferredRace',
    'RtcDataChannelTransport', 'SerialSend', 'isTailscaleInterface', 'stunOnlyIceServers',
    'summarizeAddress', 'summarizeIceCandidate', 'waitForRelayCapacity',
  ],
  // Desktop file-manager helpers and remote client classes are caller-owned.
  '@deepseek-ai/dsh-native-command': [
    'canOpenNativePath', 'nativeFileApplications', 'nativeFileManager',
    'openNativeFileApplication', 'openNativeAssociatedPath', 'revealNativePath',
  ],
  '@dsh-remote/client-core': [
    'AgentAcpClient', 'CodexRemoteClient', 'RemoteClientCore', 'canReplayOversizedResponse',
    'deriveCodexCwdWorkspaces', 'projectCodexModel', 'projectCodexThread', 'remoteWorkspaceTypeAvailable',
  ],
  // Unregistered tool definitions and registry-backed file helpers stay caller-owned.
  '@deepseek-ai/dsh-mcp-client': ['createMcpToolDefinition'],
  '@deepseek-ai/dsh-fs-env': ['EnvironmentFiles'],
  '@deepseek-ai/dsh-mcp-manager/server': ['Config'],
  // Messages and assembled blocks are plain data. Each caller owns its assembler.
  '@deepseek-ai/dsh-llm': ['BlockAssembler', 'callConfigEquals', 'createUserMessage'],
  '@deepseek-ai/dsh-session-format': ['sessionFormatLogFilename'],
  '@deepseek-ai/dsh-storage-domain': ['defineDomain'],
  '@deepseek-ai/dsh-timeout': ['MAX_TIMER_DELAY_MS'],
  // Both operate only on the caller's subprocess service and handle; the module memoizes only the binary path.
  '@deepseek-ai/dsh-util-ripgrep': ['readRipgrepLines', 'spawnRipgrep'],
  '@deepseek-ai/schemastery': ['default'],
} as const satisfies HostDependencyExports

/** Runtime exports that require every consumer to resolve the provider's shared peer instance. */
const PEER_REQUIRED_HOST_EXPORTS = {
  // Profile settings must match the installed Node provider's configuration schema.
  '@deepseek-ai/dsh-ptc-runtime-node/configuration': ['resolvePersistentExecution'],
  // CUA mounts the installed provider and shares executor error classes with PTC.
  '@deepseek-ai/dsh-ptc-runtime-node': ['default'],
  // CUA checks UserQuestionError and preserves AttachmentError from image admission; longEdgeDimensions is pure
  // arithmetic that rides the same peer.
  '@deepseek-ai/dsh-attachment': ['admitEncodedImages', 'longEdgeDimensions'],
  '@deepseek-ai/dsh-user-questions': ['UserQuestionError'],
  // The tool registry and every subclass rely on `instanceof` against one HarnessError class.
  '@deepseek-ai/dsh-error': ['HarnessError'],
  // `instanceof` checks need the translator's own class instance.
  '@deepseek-ai/dsh-experimental-translator': ['TranslationError'],
  // Stateless; a safe classification would turn the forge panel's forge and worktree peers into dependencies.
  '@deepseek-ai/dsh-experimental-forge': ['changeRequestKey'],
  '@deepseek-ai/dsh-experimental-worktree': ['generatedWorktreeName', 'CREATED_RECORD', 'createdWorktreeSchema'],
  // The forge panel matches ctx.fs failures with `instanceof FsError`.
  '@deepseek-ai/dsh-fs': ['FsError'],
  '@deepseek-ai/dsh-scope': ['carrierKeyOf', 'createScope', 'scopeChainOf', 'scopeOf', 'scopeParentOf', 'scopeTarget'],
  // Only the format version is a value here. The Session class and the plugin-record helpers live in
  // `@deepseek-ai/dsh-session-store`, and `Session` is a type-only export of this package.
  '@deepseek-ai/dsh-session': ['SESSION_FORMAT_VERSION'],
  '@deepseek-ai/dsh-session-persistence': ['SessionPersistenceNotFoundError'],
  // Session logs and plugin records are written through the provider's own class/private log.
  '@deepseek-ai/dsh-session-store': ['appendPluginRecord', 'pluginRecordOf', 'validateSessionLog'],
  // Error classes carry instance identity for `instanceof` checks.
  '@deepseek-ai/dsh-session-query': ['SessionQueryError'],
  '@deepseek-ai/dsh-im-connector': ['ImConnectorError'],
  // Registry instances are mounted on the provider's context and compared by identity.
  '@deepseek-ai/dsh-tool-registry-ptc': ['PtcToolRegistry'],
  // Event emitting depends on the provider's dispatcher identity.
  '@deepseek-ai/dsh-agent': ['emitAgentEvent'],
  // HarnessError must be the provider's class for `instanceof` checks; the MCP server plugin is a singleton.
  '@deepseek-ai/dsh-llm': ['HarnessError'],
  // The MCP server and background-job controller are singleton plugins assembled from named exports.
  '@deepseek-ai/dsh-mcp-server': ['Config', 'apply', 'inject'],
  '@deepseek-ai/dsh-tool-jobs': ['Config', 'apply', 'inject', 'name'],
  // Error classes need provider identity for `instanceof`.
  '@dsh-remote/client-core': ['RemoteClientError'],
  // Imported titles follow the installed title service's normalization.
  '@deepseek-ai/dsh-session-title': ['normalizeSessionTitle'],
  // Error classes have instance identity; CUA and Liveshare throw the registry's own copy so `instanceof` against it matches.
  '@deepseek-ai/dsh-tools': ['defineTool', 'ToolArgsError', 'ToolContextUnavailableError'],
  // Readers recognize a deadline's TimeoutReason only by `instanceof` against their own copy.
  '@deepseek-ai/dsh-timeout': ['deadline', 'timeoutOf'],
  // Imported web tool results must render exactly like the installed web tools' results and cards.
  '@deepseek-ai/dsh-tool-web': ['fetchMetaFromValue', 'formatFetchOutput', 'formatSearchOutput', 'searchMetaFromValue'],
} as const satisfies HostDependencyExports

/** Exact import specifier to reviewed runtime exports. */
type HostDependencyExports = Readonly<Record<string, readonly string[]>>

/** One reviewed Host export whose only runtime consumer sits outside the published dependency face. */
export interface OutsideFaceHostExportUse {
  /** Workspace package whose authored Host sources import the export. */
  readonly package: string
  /** Import specifier naming the provider package or subpath. */
  readonly specifier: string
  /** Runtime export name that package imports. */
  readonly exportName: string
}

/**
 * Reviewed Host exports consumed only by packages outside the published Client/Host face.
 *
 * Coverage decides which packages' Host imports the gate counts, so an export whose only consumer
 * is unmanaged looks unused. Each entry stays classified in `safeHostDependencyExports` or
 * `peerRequiredHostExports`; the gate re-reads the named import from that package's authored Host
 * sources, so an entry whose consumer disappears fails review instead of exempting the export.
 */
const OUTSIDE_FACE_HOST_EXPORT_USES: readonly OutsideFaceHostExportUse[] = [
  // Preset composition walks scope parents through the installed scope provider's own function.
  {
    package: '@deepseek-ai/dsh-agent-preset-registry',
    specifier: '@deepseek-ai/dsh-scope',
    exportName: 'scopeParentOf',
  },
  // The session store compares request call configurations with this pure helper.
  {
    package: '@deepseek-ai/dsh-session-store',
    specifier: '@deepseek-ai/dsh-llm',
    exportName: 'callConfigEquals',
  },
]

/** Complete configurable input to package dependency classification. */
export interface PackageDependencyPolicy {
  readonly clientFaceInclude: readonly string[]
  readonly clientFaceExclude: readonly string[]
  readonly hostPackages: readonly string[]
  readonly requiredServicePeers?: Readonly<Record<string, readonly string[]>>
  readonly configurationOnlyDevDependencies: Readonly<Record<string, readonly string[]>>
  readonly duplicateSafePackages?: readonly string[]
  readonly safeHostDependencyExports: HostDependencyExports
  readonly peerRequiredHostExports: HostDependencyExports
  readonly outsideFaceHostExportUses?: readonly OutsideFaceHostExportUse[]
}

/** Repository dependency policy consumed by verification and benchmarking. */
export const PACKAGE_DEPENDENCY_POLICY: PackageDependencyPolicy = {
  clientFaceInclude: CLIENT_FACE_INCLUDE,
  clientFaceExclude: CLIENT_FACE_EXCLUDE,
  hostPackages: HOST_DEPENDENCY_PACKAGES,
  requiredServicePeers: REQUIRED_SERVICE_PEERS,
  configurationOnlyDevDependencies: CONFIGURATION_ONLY_DEV_DEPENDENCIES,
  duplicateSafePackages: DUPLICATE_SAFE_PACKAGES,
  safeHostDependencyExports: SAFE_HOST_DEPENDENCY_EXPORTS,
  peerRequiredHostExports: PEER_REQUIRED_HOST_EXPORTS,
  outsideFaceHostExportUses: OUTSIDE_FACE_HOST_EXPORT_USES,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a package manifest declares a dynamically loaded Client entry. */
export function hasClientDeclaration(dshField: unknown): boolean {
  return isRecord(dshField) && Object.hasOwn(dshField, 'client')
}
