import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:dsh_client/dsh_client.dart';
import 'package:dsh_remote/dsh_remote.dart' show RemoteDshClient;
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:awbot_link/awbot_link.dart';

import '../l10n/l10n.dart';
import '../link/peer_link.dart';
import '../secrets/secure_storage.dart';
import '../remote/direct/tunnel_channel.dart';
import '../remote/relay/dsh_remote_backend.dart';
import '../state/android_features.dart';
import '../state/app_info.dart';
import '../state/hosts_state.dart';
import '../state/remote_pairing_state.dart';
import '../state/settings_state.dart';
import 'awbot_agent.dart';
import 'awbot_browse.dart';
import 'awbot_command.dart';
import 'awbot_foreground.dart';
import 'awbot_models.dart';
import 'awbot_stores.dart';
import 'direct_link.dart';
import 'direct_rtc.dart';
import 'peer_settings.dart';
import 'relay_pairing.dart';

/// Everything the connection page shows, in one place: the site, the account, the
/// device binding and what the link is doing right now.
@immutable
class AWBotUiState {
  const AWBotUiState({
    this.ready = false,
    this.baseUrl = '',
    this.signedIn = false,
    this.profile = PlatformProfile.empty,
    this.hasDeviceToken = false,
    this.desktopHost = '',
    this.link = const AWBotLinkState(status: AWBotLinkStatus.unpaired),
    this.allowWake = true,
    this.modelSynced = false,
    this.directHost = '',
    this.pairedHostId = '',
    this.directHosts = const [],
    this.directMessages = const [],
    this.commands = const [],
    this.inboundTasks = const {},
    this.computerLinked = false,
    this.relayLinked = false,
    this.peer = const PeerLinkStatus(),
    this.browse = const AwBotBrowseState(),
    this.hostClaimSent = false,
    this.pendingPlatformOffer,
    this.machineCode = '',
    this.sendWorkspaceId = '',
  });

  /// False until the stored site, session and device token have been read.
  final bool ready;
  final String baseUrl;

  /// An account session is on the phone (退出登录 can end it; the device stays).
  final bool signedIn;
  final PlatformProfile profile;

  /// The device token is here: the heartbeat loop runs whether or not the page is open.
  final bool hasDeviceToken;

  /// 扫 AWBotDSH 码时同一账号下的那台桌面主机；平台码为空。
  final String desktopHost;
  final AWBotLinkState link;

  /// A platform command may start this phone's engine (the page's switch).
  final bool allowWake;

  /// The granted platform model is in this phone's provider store.
  final bool modelSynced;

  /// 已直连配对的主机名；空串表示没有直连。
  final String directHost;

  /// 直连通道最近收到的消息，最新的在后。
  final List<DirectMessage> directMessages;

  /// 手机发给电脑的指令，最新的在前：状态、进度与结果都在这里（方案 §5）。
  final List<AwBotCommand> commands;

  /// 电脑发来的任务此刻的执行状态，按消息 id；界面据此显示「执行中 / 等待手机确认」。
  final Map<String, AwBotCommand> inboundTasks;

  /// 手机↔电脑直连已建立（R_BC）：配对成功或重启后恢复了密钥对。
  final bool computerLinked;

  /// 本次运行内远程（DSH Remote）那半也对上了：这条通道经服务器可达，不再要求
  /// 两台在同一网络。只在真的走到服务器确认后置位，重启后按未对上处理。
  final bool relayLinked;

  /// 一张网络：消息此刻走的 DSH Remote 连接（在线时 HTTP 直连轮询暂停）。
  final PeerLinkStatus peer;

  /// 电脑工作区的只读镜像（方案 §6）：工作区 → 会话 → 文本记录。
  final AwBotBrowseState browse;

  /// D2：本手机已把平台绑定票据经直连交给电脑（待电脑确认）。
  final bool hostClaimSent;

  /// D1：电脑在配对应答里附带的平台登录票据，等待用户在手机上确认。
  final DirectPlatformOffer? pendingPlatformOffer;

  /// 本机稳定机器码：同一台手机不变，主机与平台据此区分设备。
  final String machineCode;

  /// 直连电脑在 DSH Remote 上的主机 id；没有中继身份时为空串。
  final String pairedHostId;

  /// 已配对的直连电脑列表；当前主机是其中一台。
  final List<DirectHostView> directHosts;

  /// 下发给电脑的指令默认落在哪个工作区；空串表示电脑最近工作区。
  final String sendWorkspaceId;

  /// 三徽标之一：手机挂到了平台账号（R_AC）。
  bool get platformLinked => hasDeviceToken;

  /// 三徽标之一：任一推导成立即互通——连接在线、直连在、远程通道对上，或手机
  /// 平台在线（电脑经平台可达）。
  bool get interconnectLinked =>
      peer.online ||
      computerLinked ||
      relayLinked ||
      (hasDeviceToken && link.status == AWBotLinkStatus.online);

  bool get running =>
      hasDeviceToken && link.status != AWBotLinkStatus.stopped && link.status != AWBotLinkStatus.unpaired;

  AWBotUiState copyWith({
    bool? ready,
    String? baseUrl,
    bool? signedIn,
    PlatformProfile? profile,
    bool? hasDeviceToken,
    String? desktopHost,
    AWBotLinkState? link,
    bool? allowWake,
    bool? modelSynced,
    String? directHost,
    String? pairedHostId,
    List<DirectHostView>? directHosts,
    List<DirectMessage>? directMessages,
    List<AwBotCommand>? commands,
    Map<String, AwBotCommand>? inboundTasks,
    bool? computerLinked,
    bool? relayLinked,
    PeerLinkStatus? peer,
    AwBotBrowseState? browse,
    bool? hostClaimSent,
    DirectPlatformOffer? pendingPlatformOffer,
    bool clearPendingPlatformOffer = false,
    String? machineCode,
    String? sendWorkspaceId,
  }) => AWBotUiState(
    ready: ready ?? this.ready,
    baseUrl: baseUrl ?? this.baseUrl,
    signedIn: signedIn ?? this.signedIn,
    profile: profile ?? this.profile,
    hasDeviceToken: hasDeviceToken ?? this.hasDeviceToken,
    desktopHost: desktopHost ?? this.desktopHost,
    link: link ?? this.link,
    allowWake: allowWake ?? this.allowWake,
    modelSynced: modelSynced ?? this.modelSynced,
    directHost: directHost ?? this.directHost,
    pairedHostId: pairedHostId ?? this.pairedHostId,
    directHosts: directHosts ?? this.directHosts,
    directMessages: directMessages ?? this.directMessages,
    commands: commands ?? this.commands,
    inboundTasks: inboundTasks ?? this.inboundTasks,
    computerLinked: computerLinked ?? this.computerLinked,
    relayLinked: relayLinked ?? this.relayLinked,
    peer: peer ?? this.peer,
    browse: browse ?? this.browse,
    hostClaimSent: hostClaimSent ?? this.hostClaimSent,
    pendingPlatformOffer:
        clearPendingPlatformOffer ? null : (pendingPlatformOffer ?? this.pendingPlatformOffer),
    machineCode: machineCode ?? this.machineCode,
    sendWorkspaceId: sendWorkspaceId ?? this.sendWorkspaceId,
  );
}

/// Owns the AWBot Link for the life of the app: reads what the phone kept, starts the
/// heartbeat when a device token exists, and hands the pages the actions they need.
///
/// Booted once from `app.dart`, like the other app-lifetime services, so a paired
/// phone is already listening before the settings page is ever opened.
class AWBotController extends Notifier<AWBotUiState> {
  AWBotStore? _store;
  HttpAWBotTransport? _transport;
  AWBotApi? _api;
  AWBotPairer? _pairer;
  AWBotLink? _link;
  StreamSubscription<AWBotLinkState>? _linkChanges;

  /// 直连通道（不依赖平台）：客户端、轮询计时器与最近消息。
  DirectLinkClient? _direct;
  Timer? _directTimer;
  final DirectHostStore _hostStore = const DirectHostStore();

  /// 指令台账按主机分 key 存：换主机时换的是另一台电脑那一份。
  final AWBotHostLedgerStore _ledger = const AWBotHostLedgerStore();
  List<DirectHostRecord> _hosts = [];
  String _activeHostId = '';
  DirectHostRecord? get _activeRecord {
    for (final host in _hosts) {
      if (host.hostId == _activeHostId) return host;
    }
    return null;
  }

  List<DirectHostView> get _hostViews => [
        for (final host in _hosts)
          DirectHostView(
            id: host.hostId,
            name: host.name,
            active: host.hostId == _activeHostId,
            platform: host.remoteHost['platform'] is String ? host.remoteHost['platform'] as String : '',
            version: host.remoteHost['version'] is String ? host.remoteHost['version'] as String : '',
          ),
      ];

  Future<void> _persistHosts() => _hostStore.write(_hosts);
  int _directPolls = 0;
  DateTime? _lastPollErrorAt;
  /// 上一次向电脑索取平台登录邀请的时间：邀请码 5 分钟有效，按同一节奏节流。
  DateTime? _platformOfferAskedAt;
  final List<DirectMessage> _directMessages = [];

  /// 手机发给电脑的指令（按 commandId 归并）：轮询与事件都写这一份。
  final Map<String, AwBotCommand> _commands = {};
  final Map<String, Timer> _commandTimers = {};

  /// 电脑发来、由本机执行的任务状态，按消息 id。
  final Map<String, AwBotCommand> _inbound = {};

  Timer? _commandSaveTimer;
  Timer? _inboundSaveTimer;

  /// 指令状态轮询间隔（方案 §5：收不到事件时 1.5s 一问），以及最多问多久。
  static const Duration _commandPollInterval = Duration(milliseconds: 1500);
  static const Duration _commandPollLimit = Duration(minutes: 20);

  /// 回报执行进度至少隔这么久：事件再密，电脑也只看到一行摘要。
  static const Duration _progressInterval = Duration(seconds: 3);

  /// 手机上留多少条指令记录（界面的显示窗口）。
  static const int _commandsKept = 20;

  /// 一张网络：消息走的 DSH Remote 连接（订阅与状态见 [PeerLinkManager]）。
  PeerLinkManager? _peer;

  /// 本机稳定机器码（首启生成、存安全存储；同一台手机不变）。
  static const _machineCodeKey = 'awbot.machineCode';
  String _machineCode = '';

  Future<String> _ensureMachineCode() async {
    if (_machineCode.isNotEmpty) return _machineCode;
    try {
      final storage = const AppSecureStorage();
      var code = await storage.read(key: _machineCodeKey) ?? '';
      if (code.isEmpty) {
        final random = Random.secure();
        code = List<int>.generate(6, (_) => random.nextInt(256)).map((byte) => byte.toRadixString(16).padLeft(2, '0')).join().toUpperCase();
        await storage.write(key: _machineCodeKey, value: code);
      }
      _machineCode = code;
      if (ref.mounted) _update((s) => s.copyWith(machineCode: code));
      return code;
    } on Object {
      // 密钥库不可用（例如测试环境）：机器码留空，不影响配对与收发。
      return '';
    }
  }
  StreamSubscription<PeerLinkStatus>? _peerStatuses;
  StreamSubscription<DirectMessage>? _peerMessages;
  StreamSubscription<PeerCommandEvent>? _peerCommands;
  StreamSubscription<PeerLinkSettings>? _peerSettings;

  /// 最近一次成功落下的电脑设置；相同内容不重复写（避免反复重写模型配置）。
  String _peerSettingsSignature = '';

  /// 电脑同步下来的模型写进哪个供应商：和平台授权同一个 `awbot-platform` 路由，
  /// 由既有的 [EngineModelWriter] 写，不另起一套。

  /// 已配对电脑在 DSH Remote 侧的主机 id：只由中继配对写入，没有就按连接
  /// 不可用处理（HTTP 直连照旧）。
  String _peerHostId = '';

  /// 两条通道汇入的执行队列：同一条消息只执行一次、执行串行。
  HostMessageRunner? _messages;

  /// D2：本次运行内已申请过主机绑定票据的对端，避免同一个 peerId 重复票据。
  final Set<String> _hostClaimTried = {};

  /// 本次运行内已经顺手对过远程通道的对端（peerId）：同一台不重复。
  final Set<String> _relayPaired = {};

  /// 直连上的 WebRTC 数据通道；打开后消息优先走它，失败则继续用 HTTP。
  DirectRtc? _directRtc;
  StreamSubscription<String>? _directRtcMessages;

  /// 手机侧唯一的 Agent：平台指令与电脑指令都进同一个「手机工作区」会话，
/// 不在历史里出现两个同名对话。
  EngineAgent? _phoneAgent;

  /// The notification text currently shown (Android), so a heartbeat that changes
  /// nothing does not talk to the shell every five seconds.
  String? _shownForeground;
  static const _foreground = AWBotForeground();

  /// The platform only accepts these two from a phone.
  static String get platform => Platform.isAndroid
      ? 'android'
      : Platform.isIOS
      ? 'ios'
      : Platform.operatingSystem;

  @override
  AWBotUiState build() {
    ref.onDispose(_disposeAll);
    unawaited(_boot());
    return const AWBotUiState();
  }

  EngineAgent get _agent => _phoneAgent ??= EngineAgent(ref);

  AWBotPairer get _pairerOrThrow => _pairer ?? (throw StateError(appL10n.awbotSiteMissing));

  /// The last model-sync failure, for the page; null after a success.
  String? get modelError => _link?.models.lastError;

  Future<void> _boot() async {
    try {
      unawaited(_ensureMachineCode());
      await _restoreSendWorkspace();
      await _restore();
    } on Object {
      // Preferences or the keystore unavailable: the page opens as 未配对 rather than
      // waiting for a boot that will not finish.
      _update((s) => s.copyWith(ready: true));
    }
  }

  /// 下发目标工作区是手机侧的一次选择，跟当前主机无关：先读回来，界面才有值。
  Future<void> _restoreSendWorkspace() async {
    try {
      final workspace = await AWBotPrefs().read(awbotSendWorkspaceKey);
      if (!ref.mounted) return;
      _update((s) => s.copyWith(sendWorkspaceId: workspace ?? ''));
    } on Object {
      // 偏好文件损坏或存储不可用：沿用空串（电脑最近工作区）。
    }
  }

  /// 读回这台电脑的指令台账：手机发给它的未完成指令继续跟踪/重投；它发来的任务里
  /// 没跑完的统一记为中断，避免重启后重复执行有副作用的动作。
  ///
  /// 台账按主机分开存，换主机时这里整份换掉：A 电脑的指令不会留在 B 的列表里。
  Future<void> _loadLedger(String hostId) async {
    final ledger = await _ledger.adopt(hostId);
    _commands
      ..clear()
      ..addEntries(ledger.commands.map((command) => MapEntry(command.commandId, command)));
    _inbound.clear();
    for (final task in ledger.inbound) {
      _inbound[task.commandId] = task.status.terminal
          ? task
          : task.copyWith(status: AwBotCommandStatus.failed, detail: appL10n.awbotInboundInterrupted);
    }
    if (!ref.mounted) return;
    _update((s) => s.copyWith(
      commands: _commands.values.toList().reversed.toList(),
      inboundTasks: Map.of(_inbound),
    ));
  }

  void _scheduleCommandSave() {
    _commandSaveTimer?.cancel();
    _commandSaveTimer = Timer(const Duration(milliseconds: 300), () { unawaited(_saveCommands()); });
  }

  void _scheduleInboundSave() {
    _inboundSaveTimer?.cancel();
    _inboundSaveTimer = Timer(const Duration(milliseconds: 300), () { unawaited(_saveInbound()); });
  }

  Future<void> _saveCommands() async {
    try {
      await _ledger.writeCommands(_activeHostId, _commands.values);
    } on Object {
      // 偏好写入失败只影响下次启动的恢复，不打扰当前会话。
    }
  }

  Future<void> _saveInbound() async {
    try {
      await _ledger.writeInbound(_activeHostId, _inbound.values);
    } on Object {
      // 同上：恢复失败不阻塞执行。
    }
  }

  /// 上次运行里还没收尾的手机指令：有任务号就继续查状态，没有就带同一个
  /// commandId 重投（电脑按幂等键去重，最多执行一次）。
  ///
  /// [_commands] 只装着当前主机的那一份台账，所以这里的重投不会发给别的电脑。
  void _resumeCommands() {
    if (_activeHostId.isEmpty) return;
    for (final command in _commands.values.toList()) {
      if (command.status.terminal) continue;
      if (command.taskId.isEmpty) {
        unawaited(_resubmitCommand(command));
      } else {
        _trackCommand(command.commandId);
      }
    }
  }

  Future<void> _resubmitCommand(AwBotCommand command) async {
    if (DateTime.now().difference(command.at) > _commandPollLimit) return;
    try {
      final accepted = await _deliverCommand(
        commandId: command.commandId,
        text: command.text,
        workspaceId: command.workspaceId,
      );
      final current = _commands[command.commandId];
      if (current == null || current.status.terminal) return;
      _rememberCommand(current.copyWith(taskId: accepted.taskId, sessionId: accepted.sessionId));
      _trackCommand(command.commandId);
    } on Object catch (error) {
      debugPrint('$peerLinkLogPrefix 指令 ${shortId(command.commandId)} 恢复重投失败：$error');
    }
  }

  Future<void> _restore() async {
    final prefs = AWBotPrefs();
    final store = AWBotStore(secrets: const AWBotVault(), prefs: prefs);
    final baseUrl = await store.readBaseUrl() ?? '';
    final desktopHost = await prefs.read(awbotDesktopHostKey) ?? '';
    final peerHostId = await prefs.read(awbotPeerHostIdKey) ?? '';
    final allowWake = await prefs.read(awbotAllowWakeKey) != 'false';
    // 连接平台 turned off by hand stays off across launches.
    final linked = await prefs.read(awbotLinkedKey) != 'false';
    var signedIn = false;
    var modelSynced = false;
    try {
      signedIn = await store.readSessionToken() != null;
      modelSynced = await store.readGrantFingerprint() != null;
    } on Object {
      // A keystore that will not answer reads as 未登录 / 未配对, so the page can start over.
    }
    if (!ref.mounted) return;
    _store = store;
    if (baseUrl.isNotEmpty) {
      // Validate before touching the live transport: a stored address that no longer
      // passes normalizeBaseUrl (e.g. an old public http site) must not close the old
      // transport and then throw, which would silently drop the pairing.
      try {
        normalizeBaseUrl(baseUrl);
        _open(baseUrl);
      } on Object {
        debugPrint('$peerLinkLogPrefix 已保存的站点地址不可用，已忽略：$baseUrl');
      }
    }
    var paired = false;
    final pairer = _pairer;
    if (pairer != null) {
      try {
        paired = await pairer.restore();
      } on Object {
        // A keystore that will not answer leaves the page saying 未配对; pairing again works.
      }
    }
    var profile = PlatformProfile.empty;
    var signedInNow = signedIn && _api != null;
    if (signedInNow) {
      // Best effort: the stored session is only good while the account is.
      try {
        profile = await _api!.session();
      } on AWBotApiException catch (error) {
        if (error.unauthorized) {
          await pairer!.signOut();
          signedInNow = false;
        }
      }
    }
    if (!ref.mounted) return;
    _update(
      (s) => s.copyWith(
        ready: true,
        baseUrl: baseUrl,
        signedIn: signedInNow,
        profile: profile,
        hasDeviceToken: paired,
        desktopHost: desktopHost,
        allowWake: allowWake,
        modelSynced: modelSynced,
      ),
    );
    if (paired && linked) await _startLink();
    // 直连通道与平台无关：恢复出配对就继续轮询，主机名只用于展示。
    final direct = _direct ??= DirectLinkClient();
    try {
      _hosts = await _hostStore.read();
      _activeHostId = await prefs.read(awbotActiveDirectHostKey) ?? '';
      if (_hosts.isEmpty && await direct.restore()) {
        // 旧版单主机凭据：迁移成一条主机记录，不丢已有配对。
        final storedName = await prefs.read(awbotDirectHostKey) ?? '';
        final legacy = await direct.exportRecord(
          name: storedName.isEmpty ? '电脑' : storedName,
          relayHostId: peerHostId,
        );
        _hosts = [legacy];
        _activeHostId = legacy.hostId;
        await _persistHosts();
        await prefs.write(awbotActiveDirectHostKey, _activeHostId);
      }
      if (_hosts.isNotEmpty) {
        var active = _activeRecord;
        if (active == null) {
          _activeHostId = _hosts.first.hostId;
          active = _hosts.first;
        }
        if (active.relayHostId.isEmpty && peerHostId.isNotEmpty) {
          // 旧版把中继身份单独存着：并进这台电脑的记录，之后按记录走。
          final merged = active.copyWith(relayHostId: peerHostId);
          _hosts = [for (final host in _hosts) host.hostId == merged.hostId ? merged : host];
          await _persistHosts();
          active = merged;
        }
        await _activateHost(active);
      }
    } on Object {
      // 密钥库不可用：直连按未配对处理，重新扫码即可。
    }
  }

  /// Points the phone at a site. Validates first, so a typo never replaces a working one.
  Future<void> setBaseUrl(String raw) async {
    final uri = normalizeBaseUrl(raw);
    final url = uri.toString();
    await _stopLink();
    await _link?.dispose();
    _link = null;
    await _linkChanges?.cancel();
    _linkChanges = null;
    _open(url);
    final store = _store;
    if (store != null) {
      // The old site's credentials mean nothing to the new one.
      await store.writeBaseUrl(url);
      await store.writeSessionToken(null);
      await store.writeHostToken(null);
      await store.writeGrantFingerprint(null);
    }
    _update(
      (s) => s.copyWith(
        baseUrl: url,
        signedIn: false,
        profile: PlatformProfile.empty,
        hasDeviceToken: false,
        desktopHost: '',
        link: const AWBotLinkState(status: AWBotLinkStatus.unpaired),
        modelSynced: false,
        hostClaimSent: false,
      ),
    );
    try {
      await AWBotPrefs().write(awbotDesktopHostKey, null);
    } on Object {
      // 记不住只影响下次显示，不影响配对。
    }
  }

  /// Renumbers the link's own plumbing after a different site was chosen.
  void _open(String baseUrl) {
    _transport?.close();
    final transport = HttpAWBotTransport(baseUrl, timeout: const Duration(seconds: 15));
    // 局域网自托管开发服务器常用自签证书：仅当目标是 https 且主机为本机/私网时放宽证书校验。
    // 公网主机（含被解析到公网的 .local/.test）始终保持严格校验；明文 http 无 TLS，无需放宽。
    if (transport.base.isScheme('https') && isPrivateHost(transport.base.host)) {
      transport.allowInsecureCertificates();
    }
    _transport = transport;
    _api = AWBotApi(transport);
    _pairer = AWBotPairer(
      api: _api!,
      store: _store!,
      deviceInfo: {'platform': platform, 'clientVersion': AppInfo.version},
    );
  }

  /// 扫到平台的码，或扫到 AWBotDSH 的组合码：都先完成平台配对。
  /// 组合码额外带主机信息，由桌面端在 QR 里声明，手机不需要登录平台账号。
  Future<void> pairFromScan(String raw) async {
    // 直连码：手机与主机直接配对，不需要平台。
    if (AWBotDirectPayload.matches(_decodeOrNull(raw))) {
      await pairDirect(AWBotDirectPayload.parse(raw));
      return;
    }
    final payload = AWBotPairPayload.parse(raw);
    await setBaseUrl(payload.site);
    await _redeem(payload.code);
    if (payload.fromDesktop) {
      final name = payload.hostName.isNotEmpty ? payload.hostName : 'AWBotDSH';
      await AWBotPrefs().write(awbotDesktopHostKey, name);
      _update((s) => s.copyWith(desktopHost: name));
    }
  }

  /// 解析失败的 JSON 交给后续解析器给出各自的错误文案。
  static Object? _decodeOrNull(String raw) {
    try {
      return jsonDecode(raw);
    } on FormatException {
      return null;
    }
  }

  /// 直连配对：主机的一次性码换设备令牌，然后开始轮询消息。
  /// 每次扫码新增/更新一台电脑，并把它设为当前主机；其他已配对电脑保留。
  Future<void> pairDirect(AWBotDirectPayload payload) async {
    final client = _direct ??= DirectLinkClient();
    // Android 上 Platform.localHostname 是 localhost，没信息量；退回系统名。
    final hostName = Platform.localHostname;
    final deviceName = 'AWBot · ${hostName.isEmpty || hostName == 'localhost' ? 'Android 手机' : hostName}';
    final result = await client.pair(
      payload,
      deviceName: deviceName,
      platform: platform,
      deviceCode: await _ensureMachineCode(),
      clientVersion: AppInfo.version,
      capabilities: const ['command', 'task-run', 'settings', 'workspace'],
    );
    final record = await client.exportRecord(name: result.hostName, remoteHost: result.remoteHost);
    await _detachDirectSession();
    _hosts = [
      for (final host in _hosts) if (host.hostId != record.hostId) host,
      record,
    ];
    await _persistHosts();
    await AWBotPrefs().write(awbotDirectHostKey, result.hostName);
    // 这台电脑可能早就配过：换上它自己那份台账，别的电脑的记录不跟着过来。
    await _activateHost(record);
    // 刚配好的这台电脑就是聊天/会话的主机：聊天直接跑在它自己的 dsh web 上。
    _useAsChatHost(record.hostId);
    // 手机还挂着别的平台账号时不再提示 D1：兑换会顶掉现有绑定。
    _update((s) => s.copyWith(pendingPlatformOffer: s.hasDeviceToken ? null : result.platformOffer));
    _pairRelayOverDirect(result);
  }

  /// 直连配对成功后顺手把远程通道也对上：主机开着 DSH Remote、本手机也登录了
  /// DSH Remote 时，手机拿主机的配对准入文本走既有配对流程，再把 8 位校验码
  /// 经直连帧交回主机，由主机提交。
  ///
  /// 发出即忘：任何一步没成都不打扰用户——电脑那边仍显示待确认，照旧可以扫码。
  void _pairRelayOverDirect(DirectPairResult result) {
    if (!result.relayAvailable) return;
    final client = _direct;
    if (client == null || !client.paired) return;
    // 同一台电脑每次运行只对一次；失败了也不反复去问主机。
    if (!_relayPaired.add(result.peerId)) return;
    unawaited(_runRelayPairing(client));
  }

  Future<void> _runRelayPairing(DirectLinkClient client) async {
    final container = ref.container;
    // 远程配对的控制器是自动销毁的：这份空订阅把它钉在这次配对期间。收尾时
    // 关掉订阅，它的 onDispose 照常取消还没确认的会话。
    final sub = container.listen(remotePairingProvider, (_, _) {}, fireImmediately: true);
    try {
      if (container.read(remotePairingProvider).step != PairingStep.scanning) {
        debugPrint('$peerLinkLogPrefix 中继配对：跳过（配对控制器正忙）');
        return;
      }
      final account = await ref.read(relayAccountProvider.future).timeout(const Duration(seconds: 10));
      if (!account.signedIn) {
        debugPrint('$peerLinkLogPrefix 中继配对：跳过（远程账号未登录）');
        return;
      }
      final String text;
      try {
        text = await client.relayStart();
        debugPrint('$peerLinkLogPrefix 中继配对：准入文本已取得');
      } on Object catch (error) {
        debugPrint('$peerLinkLogPrefix 中继配对：准入文本获取失败 ${error.runtimeType}: $error');
        rethrow;
      }
      PairingFlowState read() => ref.mounted
          ? container.read(remotePairingProvider)
          : const PairingFlowState(step: PairingStep.failed);
      final flow = container.read(remotePairingProvider.notifier);
      debugPrint('$peerLinkLogPrefix 中继配对：正在申请配对，等电脑显示的校验码');
      final code = await claimRelayCode(read, text, onScanned: flow.scanned, onConfirm: flow.confirm);
      if (code == null) {
        debugPrint('$peerLinkLogPrefix 中继配对：没等到 8 位校验码（超时或流程失败）');
        return;
      }
      debugPrint('$peerLinkLogPrefix 中继配对：校验码已取到，提交给电脑');
      await client.relayConfirm(code);
      if (!await relayPairingDone(read)) {
        debugPrint('$peerLinkLogPrefix 中继配对：电脑没有确认（超时）');
        return;
      }
      debugPrint('$peerLinkLogPrefix 中继配对：完成');
      if (!ref.mounted) return;
      _update((s) => s.copyWith(relayLinked: true));
      // 这次配对产出的就是这台电脑在 DSH Remote 上的身份：一张网络从这里起，
      // 消息改走这条连接（接不上仍回落 HTTP 直连）。
      final host = read().host;
      if (host != null) {
        await _bindPeerHost(host.id);
        // 配对产出的就是这台电脑在 DSH Remote 上的身份：刷新主机列表并切过去，
        // 让「AWBot 直连成功」等价于「远程主机已连接」。
        ref.invalidate(relayAccountProvider);
        try {
          final account = await ref.read(relayAccountProvider.future).timeout(const Duration(seconds: 5));
          if (account.hostById(host.id) != null) {
            ref.read(activeHostProvider.notifier).select(HostRef.relay(host.id, name: host.name));
          }
        } on Object catch (error) {
          debugPrint('$peerLinkLogPrefix 远程主机列表刷新失败：$error');
        }
      }
    } on Object catch (error) {
      // 主机没开远程、远程账号没就绪、服务器不可达：直连照常可用，界面不提示。
      debugPrint('$peerLinkLogPrefix 中继配对：失败 $error');
    } finally {
      sub.close();
    }
  }

  /// D1：用户确认后，用主机附带的一次性票据走既有平台配对流程登录该平台。
  Future<void> acceptPlatformOffer() async {
    final offer = state.pendingPlatformOffer;
    if (offer == null || !offer.usable) return;
    final expiry = DateTime.tryParse(offer.expiresAt);
    if (expiry != null && DateTime.now().isAfter(expiry.toLocal())) {
      _update((s) => s.copyWith(clearPendingPlatformOffer: true));
      throw StateError(appL10n.awbotOfferExpired);
    }
    final site = normalizeBaseUrl(offer.site).toString();
    if (site != state.baseUrl) await setBaseUrl(site);
    try {
      await _redeem(offer.claimCode);
    } on Object {
      // 票据过期或被拒：提示一次并收起入口，重新配对电脑可再来一张。
      _update((s) => s.copyWith(clearPendingPlatformOffer: true));
      rethrow;
    }
    _update((s) => s.copyWith(clearPendingPlatformOffer: true));
    // R_AC 刚建立而 R_BC 已在：按 D2 把主机带给账号。
    _maybeSendHostClaim(state.directHost);
  }

  /// D1：忽略主机的平台登录请求，只保留直连。
  void rejectPlatformOffer() => _update((s) => s.copyWith(clearPendingPlatformOffer: true));

  /// D2：手机已绑平台时向平台取一次性主机绑定票据，经直连加密帧交给电脑。
  /// 发出即忘：任何一步失败都静默——旧版主机或平台没有这两个端点时不出确认框。
  void _maybeSendHostClaim(String hostName) {
    final client = _direct;
    if (client == null || !client.paired || state.hostClaimSent) return;
    if (!state.hasDeviceToken || state.baseUrl.isEmpty) return;
    final peerId = client.peerId;
    if (peerId.isEmpty || !_hostClaimTried.add(peerId)) return;
    unawaited(() async {
      try {
        final ticket = await _requestHostClaimTicket(peerId, hostName);
        if (ticket == null) return;
        await client.sendHostClaim(ticket.site, ticket.bindCode);
        if (!ref.mounted) return;
        _update((s) => s.copyWith(hostClaimSent: true));
      } on Object {
        // 主机未启用 host-claim 帧、平台票据端点未上线或已过期：本运行期不再重试。
      }
    }());
  }

  /// 以本手机的设备令牌向平台申请主机绑定票据；答得不像票据时返回 null。
  Future<({String site, String bindCode})?> _requestHostClaimTicket(String hostPeerId, String hostName) async {
    final transport = _transport;
    final hostToken = _api?.hostToken;
    if (transport == null || hostToken == null || hostToken.isEmpty) return null;
    final reply = await transport.post(
      '/api/public/awbotdsh/hosts/host-claim-ticket',
      body: {'hostPeerId': hostPeerId, 'hostName': hostName},
      hostToken: hostToken,
    );
    if (reply.status >= 400 || reply.json['ok'] != true) return null;
    final bindCode = reply.json['bindCode'];
    if (bindCode is! String || bindCode.isEmpty) return null;
    // 平台给出的 serverUrl 是票据的权威站点；本机 baseUrl 只做回退。
    final server = reply.json['serverUrl'];
    final site = server is String && server.startsWith('http') ? server : state.baseUrl;
    if (site.isEmpty) return null;
    return (site: site, bindCode: bindCode);
  }

  /// 把一条指令交给电脑执行（方案 §5）：连接在线走 RPC，否则走直连加密帧。
  ///
  /// 手机先把「已提交」显示出来，再按 commandId 收进度与终态（事件优先，轮询兜底）。
  /// 旧协议 `awbot.message.send` 不再承担下发指令，避免两端各执行一次。
  Future<void> submitCommand(String text, {String? workspaceId, String? hostId}) async {
    final content = text.trim();
    if (content.isEmpty) return;
    if (content.length > awbotCommandMaxChars) {
      throw StateError(appL10n.awbotCommandTooLong(awbotCommandMaxChars));
    }
    // 下发前先切到选中的电脑：指令、进度与结果都归当前主机。
    if (hostId != null && hostId.isNotEmpty && hostId != _activeHostId) {
      await switchDirectHost(hostId);
    }
    final target = (workspaceId ?? '').trim();
    final commandId = newAwBotCommandId();
    _rememberCommand(
      AwBotCommand(
        commandId: commandId,
        text: content,
        status: AwBotCommandStatus.queued,
        at: DateTime.now(),
        workspaceId: target,
      ),
    );
    try {
      final accepted = await _deliverCommand(commandId: commandId, text: content, workspaceId: target);
      _rememberCommand(
        _commands[commandId]!.copyWith(taskId: accepted.taskId, sessionId: accepted.sessionId),
      );
      _trackCommand(commandId);
    } on Object catch (error) {
      _rememberCommand(_commands[commandId]!.copyWith(status: AwBotCommandStatus.failed, detail: awbotCommandFailure(error)));
      rethrow;
    }
  }

  /// 手机选择下发目标工作区；空串表示电脑最近工作区。选择会记住，下次默认沿用。
  Future<void> setSendWorkspace(String workspaceId) async {
    final id = workspaceId.trim();
    _update((s) => s.copyWith(sendWorkspaceId: id));
    await AWBotPrefs().write(awbotSendWorkspaceKey, id);
  }

  /// 送达这一条：连接在线优先，接不上（或刚掉线）再走直连；两边都没有就如实报错。
  ///
  /// 两条通道带同一个 commandId，所以回落重投也只执行一次。
  Future<({String taskId, String sessionId})> _deliverCommand({
    required String commandId,
    required String text,
    String workspaceId = '',
  }) async {
    final peer = _peer;
    if (peer != null && peer.isOnline) {
      try {
        final accepted = await peer.submitCommand(
          commandId: commandId,
          text: text,
          workspaceId: workspaceId.isEmpty ? null : workspaceId,
        );
        debugPrint('$peerLinkLogPrefix 指令 ${shortId(commandId)} 已经连接提交 task=${shortId(accepted.taskId)}');
        return (taskId: accepted.taskId, sessionId: accepted.sessionId);
      } on Object catch (error) {
        debugPrint('$peerLinkLogPrefix 指令 ${shortId(commandId)} 连接提交失败，回落直连：$error');
      }
    }
    final client = _direct;
    if (client == null || !client.paired) throw StateError(appL10n.awbotDirectMissing);
    final accepted = await client.submitCommand(
      commandId: commandId,
      text: text,
      workspaceId: workspaceId.isEmpty ? null : workspaceId,
    );
    debugPrint('$peerLinkLogPrefix 指令 ${shortId(commandId)} 已经直连提交 task=${shortId(accepted.taskId)}');
    return (taskId: accepted.taskId, sessionId: accepted.sessionId);
  }

  /// 只读镜像（方案 §6）：电脑的工作区列表。连接在线走中继 RPC，否则走直连加密帧。
  ///
  /// 这一组动作只读：没有写回电脑的路径，也不触发本机 Agent。
  Future<void> loadWorkspaces() async {
    _setBrowse((browse) => browse.copyWith(workspaces: const AwBotBrowseSlice<AwBotWorkspace>(loading: true)));
    try {
      final workspaces = await _readFromComputer(
        viaPeer: (peer) => peer.listWorkspaces(),
        viaDirect: (client) => client.listWorkspaces(),
      );
      _setBrowse((browse) => browse.copyWith(workspaces: AwBotBrowseSlice(items: workspaces)));
    } on Object catch (error) {
      _setBrowse((browse) => browse.copyWith(workspaces: AwBotBrowseSlice(error: _browseFailure(error))));
    }
  }

  /// 只读镜像：某个工作区（不给就是全部）最近在电脑上开过的会话。
  Future<void> loadSessions({String? workspaceId}) async {
    _setBrowse((browse) => browse.copyWith(sessions: const AwBotBrowseSlice<AwBotSession>(loading: true)));
    try {
      final sessions = await _readFromComputer(
        viaPeer: (peer) => peer.listSessions(workspaceId: workspaceId),
        viaDirect: (client) => client.listSessions(workspaceId: workspaceId),
      );
      _setBrowse((browse) => browse.copyWith(sessions: AwBotBrowseSlice(items: sessions)));
    } on Object catch (error) {
      _setBrowse((browse) => browse.copyWith(sessions: AwBotBrowseSlice(error: _browseFailure(error))));
    }
  }

  /// 只读镜像：一条会话的文本记录（只有谁说的与原文）。
  Future<void> loadTranscript(String sessionId) async {
    _setBrowse(
      (browse) => browse.copyWith(
        transcript: const AwBotBrowseSlice<AwBotTranscriptMessage>(loading: true),
        transcriptTitle: '',
      ),
    );
    try {
      final transcript = await _readFromComputer(
        viaPeer: (peer) => peer.readTranscript(sessionId: sessionId),
        viaDirect: (client) => client.readTranscript(sessionId: sessionId),
      );
      _setBrowse(
        (browse) => browse.copyWith(
          transcript: AwBotBrowseSlice(items: transcript.messages),
          transcriptTitle: transcript.title,
        ),
      );
    } on Object catch (error) {
      _setBrowse((browse) => browse.copyWith(transcript: AwBotBrowseSlice(error: _browseFailure(error))));
    }
  }

  /// 只读请求的出口：连接在线先走中继 RPC，不在线或这一问失败再走直连加密帧。
  ///
  /// 两条通道带回的是同一份字段，界面不必知道这次走的是哪条。
  Future<T> _readFromComputer<T>({
    required Future<T> Function(PeerLinkManager peer) viaPeer,
    required Future<T> Function(DirectLinkClient client) viaDirect,
  }) async {
    final peer = _peer;
    if (peer != null && peer.isOnline) {
      try {
        return await viaPeer(peer);
      } on Object catch (error) {
        debugPrint('$peerLinkLogPrefix 只读请求连接失败，回落直连：$error');
      }
    }
    final client = _direct;
    if (client == null || !client.paired) throw StateError(appL10n.awbotDirectMissing);
    return viaDirect(client);
  }

  void _setBrowse(AwBotBrowseState Function(AwBotBrowseState browse) change) {
    _update((s) => s.copyWith(browse: change(s.browse)));
  }

  /// 只读请求失败时给界面的一句话：连接错误只取它给出的原因。
  static String _browseFailure(Object error) =>
      error is PeerLinkException ? error.message : awbotCommandFailure(error);

  /// 从直连按 commandId 轮询状态，直到终态：事件丢了也能看到进度与结果。
  void _trackCommand(String commandId) {
    _commandTimers[commandId]?.cancel();
    _commandTimers.remove(commandId);
    final client = _direct;
    final peer = _peer;
    final online = peer != null && peer.isOnline;
    if ((client == null || !client.paired) && !online) return;
    _commandTimers[commandId] = Timer.periodic(_commandPollInterval, (_) => unawaited(_pollCommand(commandId)));
  }

  Future<void> _pollCommand(String commandId) async {
    final current = _commands[commandId];
    if (current == null || current.status.terminal) {
      _stopTracking(commandId);
      return;
    }
    if (DateTime.now().difference(current.at) > _commandPollLimit) {
      // 问了太久：停下轮询，事件到达仍会更新这条指令。
      _stopTracking(commandId);
      return;
    }
    // 中继查询优先（不受直连是否可达影响）；失败再回落直连。
    final peer = _peer;
    if (peer != null && peer.isOnline) {
      try {
        final state = await peer.commandStatus(commandId);
        _applyCommandState(
          commandId,
          state.status,
          progress: state.progress,
          result: state.result,
          taskId: state.taskId,
          sessionId: state.sessionId,
        );
        return;
      } on Object catch (error) {
        debugPrint('$peerLinkLogPrefix 指令 ${shortId(commandId)} 连接查询失败，回落直连：$error');
      }
    }
    final client = _direct;
    if (client == null || !client.paired) {
      // 只连着中继且刚才查询失败：下一轮再问，不丢这条记录。
      if (peer == null || !peer.isOnline) _stopTracking(commandId);
      return;
    }
    try {
      final status = await client.commandStatus(commandId);
      _applyCommandState(
        commandId,
        status.status,
        progress: status.progress,
        result: status.result,
        taskId: status.taskId,
        sessionId: status.sessionId,
      );
    } on Object {
      // 电脑暂时不可达：下一轮再问。
    }
  }

  void _stopTracking(String commandId) {
    _commandTimers.remove(commandId)?.cancel();
  }

  /// 轮询与事件写同一处：谁先到用谁的，终态之后不再改。
  void _applyCommandState(
    String commandId,
    AwBotCommandStatus status, {
    String progress = '',
    String result = '',
    String taskId = '',
    String sessionId = '',
  }) {
    final current = _commands[commandId];
    if (current == null || current.status.terminal) return;
    final detail = result.isNotEmpty ? result : (progress.isNotEmpty ? progress : current.detail);
    _rememberCommand(
      current.copyWith(
        status: status,
        detail: detail,
        taskId: taskId.isEmpty ? null : taskId,
        sessionId: sessionId.isEmpty ? null : sessionId,
      ),
    );
    if (status.terminal) _stopTracking(commandId);
  }

  /// 连接上的指令事件：进度按 commandId 归并到同一条记录。
  void _onPeerCommand(PeerCommandEvent event) {
    if (!ref.mounted) return;
    switch (event) {
      case PeerCommandProgress(:final commandId, :final text):
        _applyCommandState(commandId, AwBotCommandStatus.running, progress: text);
      case PeerCommandResult(:final commandId, :final status, :final text, :final sessionId):
        _applyCommandState(commandId, status, result: text, sessionId: sessionId);
    }
  }

  void _rememberCommand(AwBotCommand command) {
    _commands[command.commandId] = command;
    // 插入顺序就是提交顺序：超出窗口丢最老的一条（它的轮询也因此停下）。
    while (_commands.length > _commandsKept) {
      _commands.remove(_commands.keys.first);
    }
    _update((s) => s.copyWith(commands: _commands.values.toList().reversed.toList()));
    if (command.status.terminal) unawaited(_saveCommands());
    _scheduleCommandSave();
  }

  /// 断开前把还没收尾的指令在电脑那边结束掉：不留一条永远等着的任务。
  ///
  /// 记录留在当前主机那一份台账里（状态改「已取消」），切回这台电脑时看得到它
  /// 没有跑完，不会被当成还要重投的指令。
  Future<void> _cancelPendingCommands() async {
    final peer = _peer;
    for (final command in _commands.values.where((command) => !command.status.terminal).toList()) {
      _stopTracking(command.commandId);
      if (peer != null && peer.isOnline) {
        try {
          await peer.cancelCommand(command.commandId);
        } on Object catch (error) {
          debugPrint('$peerLinkLogPrefix 指令 ${shortId(command.commandId)} 取消失败：$error');
        }
      }
      _commands[command.commandId] = command.copyWith(status: AwBotCommandStatus.canceled);
    }
    await _saveCommands();
  }

  /// 断开当前直连（只移除当前主机）。
  Future<void> unpairDirect() async {
    if (_activeHostId.isNotEmpty) await unpairDirectHost(_activeHostId);
  }

  /// 切换当前直连电脑：先把当前主机的台账存好，再换上目标主机的凭据与台账。
  ///
  /// 切换之后这台电脑也是聊天/会话的主机（[_useAsChatHost]）；选的本来就是
  /// 当前主机时只做这一步，让远程主机页能把聊天从别的主机收回来。
  Future<void> switchDirectHost(String hostId) async {
    if (hostId.isEmpty) return;
    DirectHostRecord? target;
    for (final host in _hosts) {
      if (host.hostId == hostId) target = host;
    }
    if (target == null) return;
    if (hostId != _activeHostId) {
      // 台账按主机分开存：先把它发来任务的进度落盘，断开时这份映射会被清空；
      // 手机发给它的指令在断开时已标成取消并落盘。[_activeHostId] 仍是原来那台。
      await _saveInbound();
      await _detachDirectSession();
      await _activateHost(target);
    }
    _useAsChatHost(hostId);
  }

  /// 让聊天/会话改用这台电脑：远程主机是直连隧道，聊天就跑在它的 dsh web 上。
  /// 没有 WebRTC 的环境开不了数据通道，仍留在原来的主机（本机照常可用）。
  void _useAsChatHost(String hostId) {
    if (hostId.isEmpty || !ref.read(webRtcAvailableProvider)) return;
    for (final host in _hosts) {
      if (host.hostId != hostId) continue;
      ref.read(activeHostProvider.notifier).select(HostRef.direct(hostId, name: host.name));
      return;
    }
  }

  /// 移除指定电脑；移的是当前主机时自动切到下一台，没有则回到未配对。
  Future<void> unpairDirectHost(String hostId) async {
    var index = -1;
    for (var i = 0; i < _hosts.length; i += 1) {
      if (_hosts[i].hostId == hostId) index = i;
    }
    if (index < 0) return;
    final record = _hosts[index];
    final active = hostId == _activeHostId;
    if (active) await _detachDirectSession();
    // 只通知这台电脑删掉本机那一行；非当前主机的凭据照旧保留在列表里。
    await _direct?.unpairRemote(record.endpoint, record.token);
    _hosts = [for (final host in _hosts) if (host.hostId != hostId) host];
    await _persistHosts();
    // 这台电脑的指令台账跟着解除配对一起删掉。
    await _ledger.clear(hostId);
    if (!active) {
      _update((s) => s.copyWith(directHosts: _hostViews));
      return;
    }
    _commands.clear();
    _inbound.clear();
    if (_hosts.isEmpty) {
      _activeHostId = '';
      await AWBotPrefs().write(awbotActiveDirectHostKey, null);
      await _direct?.unpair();
      _update(
        (s) => s.copyWith(
          directHost: '',
          pairedHostId: '',
          directHosts: const [],
          computerLinked: false,
        ),
      );
      return;
    }
    await _activateHost(_hosts.first);
  }

  /// 把当前主机切到 [host]：凭据上位、台账换成它那一份、轮询与连接重开。
  ///
  /// 调用方负责先把上一台的台账存好（[switchDirectHost]）。
  Future<void> _activateHost(DirectHostRecord host) async {
    _activeHostId = host.hostId;
    await AWBotPrefs().write(awbotActiveDirectHostKey, host.hostId);
    await _direct?.adoptRecord(host);
    _peerHostId = host.relayHostId;
    if (_peerHostId.isNotEmpty) await AWBotPrefs().write(awbotPeerHostIdKey, _peerHostId);
    _update(
      (s) => s.copyWith(
        directHost: host.name,
        pairedHostId: _peerHostId,
        directHosts: _hostViews,
        computerLinked: true,
      ),
    );
    // 这台电脑自己的指令台账：别的电脑的记录不进来，也就不会被重投。
    await _loadLedger(host.hostId);
    _startDirectPolling();
    // 一张网络：消息优先走 DSH Remote 连接，接上之前 HTTP 轮询照旧。
    _startPeerLink();
    // 直连就能拉电脑配置：不等中继先连上。
    unawaited(_syncDirectSettings());
    // 上次没跑完的指令继续跟踪或重投（同一 commandId 电脑只执行一次）。
    _resumeCommands();
    // 手机若已绑平台、这条直连还没递过票据，补一次 D2。
    _maybeSendHostClaim(host.name);
  }

  /// 清掉当前直连的会话状态（轮询、RTC、中继、指令与本地台账），但保留 [_direct] 凭据：
  /// 换电脑时先接上新主机，再用旧地址/令牌通知旧主机，最后走这里清旧状态。
  Future<void> _detachDirectSession() async {
    final previousPeerHost = _peerHostId;
    // 断开的是哪台电脑：聊天若正用着它，跟着回到本机。
    final previousDirectHost = _activeHostId;
    _directTimer?.cancel();
    _directTimer = null;
    unawaited(_directRtcMessages?.cancel());
    _directRtcMessages = null;
    unawaited(_directRtc?.close());
    _directRtc = null;
    await _cancelPendingCommands();
    _commandSaveTimer?.cancel();
    _inboundSaveTimer?.cancel();
    await _stopPeerLink();
    _peerHostId = '';
    _messages?.dispose();
    _messages = null;
    await AWBotPrefs().write(awbotPeerHostIdKey, null);
    _directMessages.clear();
    _peerSettingsSignature = '';
    _directPolls = 0;
    _lastPollErrorAt = null;
    _platformOfferAskedAt = null;
    await AWBotPrefs().write(awbotDirectHostKey, '');
    await AWBotPrefs().write(awbotSendWorkspaceKey, null);
    _inbound.clear();
    _update(
      (s) => s.copyWith(
        directHost: '',
        pairedHostId: '',
        directMessages: const [],
        commands: const [],
        inboundTasks: const {},
        sendWorkspaceId: '',
        computerLinked: false,
        relayLinked: false,
        peer: const PeerLinkStatus(),
        browse: const AwBotBrowseState(),
        hostClaimSent: false,
        clearPendingPlatformOffer: true,
      ),
    );
    // 断开/换电脑：当前主机若还是这台电脑，切回本机，避免留下连不上的远程主机。
    final active = ref.read(activeHostProvider);
    final wasRelay = previousPeerHost.isNotEmpty && active.kind == HostKind.relay && active.id == previousPeerHost;
    final wasDirect = active.kind == HostKind.direct && active.id == previousDirectHost;
    if (wasRelay || wasDirect) ref.read(activeHostProvider.notifier).select(HostRef.local);
  }

  void _startDirectPolling() {
    _directTimer?.cancel();
    _directTimer = null;
    _resumeDirectPolling();
    _startDirectRtc();
  }

  /// 只恢复 HTTP 轮询（连接掉了之后回到这里），不动已开的 RTC 通道。
  void _resumeDirectPolling() {
    _directTimer ??= Timer.periodic(const Duration(seconds: 3), (_) => unawaited(_pollDirect()));
  }

  /// 在已配对的直连上开 WebRTC 通道；打不开不影响 HTTP 轮询。
  void _startDirectRtc() {
    final client = _direct;
    if (client == null || !client.paired) return;
    _openDirectRtc(client);
  }

  /// 重开这条数据通道（旧的那条先关掉），返回新的一条。
  DirectRtc _openDirectRtc(DirectLinkClient client) {
    unawaited(_directRtc?.close());
    unawaited(_directRtcMessages?.cancel());
    final rtc = _directRtc = DirectRtc(client);
    _directRtcMessages = rtc.messages.listen(_onDirectRtcMessage);
    unawaited(rtc.start().then((_) {}, onError: (Object _) {}));
    return rtc;
  }

  /// 同一条通道上还跑着直连隧道：带 `awbotTunnel` 的帧归隧道，不能当指令执行。
  void _onDirectRtcMessage(String text) {
    if (isDirectTunnelFrame(text)) return;
    _accept([
      DirectMessage(id: 'rtc-${DateTime.now().microsecondsSinceEpoch}', at: '', text: text),
    ], source: 'rtc');
  }

  /// 直连隧道借用的数据通道（隧道帧契约 v1）。
  ///
  /// PC 端每台手机只有一条数据通道，所以隧道不另开一条：同一台主机就借
  /// AWBot 已经开好的这一条，两端各自按 `awbotTunnel` 跳过对方的帧。隧道关
  /// 链路时用 [BorrowedTunnelChannel]，不会把消息通道一起关掉；不归 AWBot 当前
  /// 主机管的那台才单开一条，由隧道自己收尾。
  Future<TunnelChannel> openDirectChannel(DirectLinkClient client) async {
    final current = _directRtc;
    if (current != null && current.hostId == client.hostId) {
      if (!current.isClosed) return BorrowedTunnelChannel(current);
      return BorrowedTunnelChannel(_openDirectRtc(client));
    }
    if (_direct?.hostId == client.hostId) return BorrowedTunnelChannel(_openDirectRtc(client));
    final rtc = DirectRtc(client);
    unawaited(rtc.start().then((_) {}, onError: (Object _) {}));
    return rtc;
  }

  Future<void> _pollDirect() async {
    final client = _direct;
    if (client == null || !client.paired) return;
    // 电脑配置随轮询顺带同步（约每 30 秒）：引擎晚启动时也能补写之前失败的模型。
    _directPolls += 1;
    if (_directPolls % 10 == 0) unawaited(_syncDirectSettings());
    try {
      final messages = await client.poll();
      _lastPollErrorAt = null;
      if (messages.isEmpty || !ref.mounted) return;
      _accept(messages, source: 'http');
    } on Object catch (error) {
      // 主机暂时不可达：下一轮轮询再试，不清空已收消息。失败最多半分钟记一行，便于排查。
      final now = DateTime.now();
      final last = _lastPollErrorAt;
      if (last == null || now.difference(last) > const Duration(seconds: 30)) {
        _lastPollErrorAt = now;
        debugPrint('$peerLinkLogPrefix 直连轮询失败：$error');
      }
    }
  }

  /// 两条通道（HTTP 直连、PeerLink 事件）的消息都从这里进：去重、串行执行、
  /// 更新界面列表。[source] 只用于日志，说明这一条是从哪条通道来的。
  void _accept(Iterable<DirectMessage> messages, {required String source}) {
    if (!ref.mounted) return;
    // 上次已经执行到终态的消息：可能因崩溃没来得及 ack，重投时只确认、不重跑。
    final settled = messages.where((message) => _inbound[message.id]?.status.terminal == true).toList();
    for (final message in settled) {
      unawaited(_ackTask(message.id));
    }
    final fresh = (_messages ??= HostMessageRunner(run: _runDirect)).offer(
      messages.where((message) => _inbound[message.id]?.status.terminal != true),
    );
    if (fresh.isEmpty) return;
    for (final message in fresh) {
      debugPrint('$peerLinkLogPrefix 收到消息 ${message.id}（${message.text.length} 字，来源 $source）');
      // 这条任务的状态与回报都按消息 id 走；界面拿到的是同一份。
      _inbound[message.id] = AwBotCommand(
        commandId: message.id,
        text: message.text,
        status: AwBotCommandStatus.queued,
        at: DateTime.now(),
        taskId: message.id,
      );
    }
    while (_inbound.length > _commandsKept) {
      _inbound.remove(_inbound.keys.first);
    }
    _directMessages.addAll(fresh);
    if (_directMessages.length > 100) _directMessages.removeRange(0, _directMessages.length - 100);
    _update((s) => s.copyWith(directMessages: List.of(_directMessages), inboundTasks: Map.of(_inbound)));
    _scheduleInboundSave();
  }

  /// 电脑发来任务的状态变化：界面显示，同时也按同一个 taskId 回报电脑。
  void _setInboundStatus(String messageId, AwBotCommandStatus status, {String detail = ''}) {
    final current = _inbound[messageId];
    if (current == null) return;
    _inbound[messageId] = current.copyWith(status: status, detail: detail);
    _update((s) => s.copyWith(inboundTasks: Map.of(_inbound)));
    if (status.terminal) unawaited(_saveInbound());
    _scheduleInboundSave();
  }

  /// 把主机消息交给本机 Agent 执行，进度与结果回报电脑；引擎不可用时如实回报
  /// 未执行，不让电脑只看到「已发出」。
  Future<void> _runDirect(DirectMessage message) async {
    final client = _direct;
    final peer = _peer;
    if (client == null && (peer == null || !peer.isOnline)) return;
    final messenger = _foreground;
    final agent = _agent;
    final watch = Stopwatch()..start();
    final taskId = message.id;
    try {
      // wait: 直连任务可以等引擎拉起，但只有用户允许时才真的启动。
      if (!await agent.wakeIfNeeded(allowed: state.allowWake)) {
        debugPrint('$peerLinkLogPrefix 跳过执行 $taskId：引擎未启动');
        _setInboundStatus(taskId, AwBotCommandStatus.failed, detail: appL10n.awbotDirectReplyFailed);
        await _reportTask(taskId, AwBotCommandStatus.failed, text: appL10n.awbotDirectReplyFailed);
        return;
      }
      final sessionId = await agent.session();
      debugPrint('$peerLinkLogPrefix 开始执行 $taskId');
      _setInboundStatus(taskId, AwBotCommandStatus.running);
      await _reportTask(taskId, AwBotCommandStatus.running);
      final answer = StringBuffer();
      String? turnError;
      var blocked = false;
      var timedOut = false;
      var lastProgressAt = DateTime.fromMillisecondsSinceEpoch(0);
      var lastProgress = '';
      // 进度节流：事件再密，也只每 [_progressInterval] 回一行最近的文本。
      void reportProgress() {
        final tail = awbotProgressTail(answer.toString());
        if (tail.isEmpty || tail == lastProgress) return;
        if (DateTime.now().difference(lastProgressAt) < _progressInterval) return;
        lastProgress = tail;
        lastProgressAt = DateTime.now();
        unawaited(_reportProgress(taskId, tail));
      }

      final settled = Completer<void>();
      final sub = agent.follow(sessionId, autoApprovePhoneTools: true).listen(
        (event) {
          switch (event) {
            case AgentDelta(:final text):
              answer.write(text);
              if (blocked) {
                // 人已经确认，回合同样在继续：状态从「等待确认」回到执行中。
                blocked = false;
                _setInboundStatus(taskId, AwBotCommandStatus.running);
              }
              reportProgress();
            case AgentNotice(:final text):
              answer.write('$text\n');
              reportProgress();
            case AgentBlocked(:final text):
              // 审批等的是这块屏幕：报 blocked，电脑显示「等待手机确认」，不冒充结束。
              // 监听保持打开：人确认后同一回合会继续，终态还要回传。
              if (!blocked) {
                blocked = true;
                _setInboundStatus(taskId, AwBotCommandStatus.blocked, detail: text);
                unawaited(_reportTask(taskId, AwBotCommandStatus.blocked, text: text));
              }
            case AgentSettled(:final error):
              turnError = error;
              if (!settled.isCompleted) settled.complete();
          }
        },
        onError: (Object error, StackTrace stack) {
          turnError ??= '$error';
          if (!settled.isCompleted) settled.complete();
        },
      );
      try {
        await agent.send(sessionId, message.text, requestId: 'direct-$taskId');
        await settled.future.timeout(const Duration(minutes: 10), onTimeout: () { timedOut = true; });
      } finally {
        await sub.cancel();
      }
      final reply = answer.toString().trim();
      if (timedOut) {
        // 一直没人确认：给电脑一个明确的终态，任务板不要永远停在等待。
        debugPrint('$peerLinkLogPrefix 执行超时 $taskId 用时 ${watch.elapsedMilliseconds}ms');
        _setInboundStatus(taskId, AwBotCommandStatus.failed, detail: appL10n.awbotApprovalTimeout);
        await _reportTask(taskId, AwBotCommandStatus.failed, text: appL10n.awbotApprovalTimeout);
        return;
      }
      if (turnError != null && turnError!.isNotEmpty) {
        debugPrint(
          '$peerLinkLogPrefix 执行结束 $taskId 用时 ${watch.elapsedMilliseconds}ms '
          '回复 ${reply.length} 字（引擎失败：$turnError）',
        );
        // 引擎这一轮失败：把引擎给的原因展示出来（例如未登录/未配置模型），并回报主机。
        unawaited(messenger.show(title: appL10n.awbotDirectTitle, text: turnError!));
        _setInboundStatus(taskId, AwBotCommandStatus.failed, detail: turnError!);
        await _reportTask(taskId, AwBotCommandStatus.failed, text: turnError);
        return;
      }
      debugPrint('$peerLinkLogPrefix 执行结束 $taskId 用时 ${watch.elapsedMilliseconds}ms 回复 ${reply.length} 字');
      _setInboundStatus(taskId, AwBotCommandStatus.done, detail: reply);
      await _reportTask(taskId, AwBotCommandStatus.done, text: reply.isEmpty ? null : reply);
      if (reply.isEmpty) return;
      await sendWithPeerFallback(
        peer: peer,
        text: reply,
        fallback: () async {
          final rtc = _directRtc;
          if (rtc != null && rtc.isOpen) {
            await rtc.send(reply);
          } else if (client != null) {
            await client.send(reply);
          }
        },
      );
    } on Object catch (error) {
      // 引擎未运行或执行失败：把具体原因带给用户与主机，消息仍留在列表里可查看。
      final detail = '$error';
      debugPrint('$peerLinkLogPrefix 执行失败 $taskId 用时 ${watch.elapsedMilliseconds}ms：$detail');
      unawaited(messenger.show(
        title: appL10n.awbotDirectTitle,
        text: detail.isEmpty ? appL10n.awbotDirectReplyFailed : '${appL10n.awbotDirectReplyFailed}：$detail',
      ));
      _setInboundStatus(taskId, AwBotCommandStatus.failed, detail: detail.isEmpty ? appL10n.awbotDirectReplyFailed : detail);
      await _reportTask(taskId, AwBotCommandStatus.failed, text: detail.isEmpty ? appL10n.awbotDirectReplyFailed : detail);
    } finally {
      // 执行有了结论才回执：中途被杀时主机保留消息，下次拉取会重投。
      await _ackTask(taskId);
    }
  }

  /// 消息执行完（无论成败）才确认；连接不在时回落直连加密帧。
  Future<void> _ackTask(String taskId) async {
    if (taskId.isEmpty) return;
    final peer = _peer;
    if (peer != null && peer.isOnline) {
      try {
        await peer.ackMessages([taskId]);
        return;
      } on Object catch (error) {
        debugPrint('$peerLinkLogPrefix 连接回执 ${shortId(taskId)} 失败，回落直连：$error');
      }
    }
    final client = _direct;
    if (client == null || !client.paired) return;
    try {
      await client.ackMessages([taskId]);
    } on Object catch (error) {
      debugPrint('$peerLinkLogPrefix 回执 ${shortId(taskId)} 失败：$error');
    }
  }

  /// 回报一条任务的状态：连接在线走 RPC，否则走直连加密帧（`/direct/report`）。
  Future<void> _reportTask(String taskId, AwBotCommandStatus status, {String? text}) async {
    final peer = _peer;
    if (peer != null && peer.isOnline) {
      try {
        await peer.reportTaskResult(taskId: taskId, status: status.wire, text: text);
        return;
      } on Object catch (error) {
        debugPrint('$peerLinkLogPrefix 连接回报 ${shortId(taskId)} 失败，回落直连：$error');
      }
    }
    final client = _direct;
    if (client == null || !client.paired) return;
    try {
      await client.reportTask(taskId: taskId, status: status.wire, text: text);
    } on Object catch (error) {
      debugPrint('$peerLinkLogPrefix 回报 ${shortId(taskId)} 状态失败：$error');
    }
  }

  /// 回报执行进度：连接在线走 `awbot.task.progress`，否则仍是 `/direct/report`。
  Future<void> _reportProgress(String taskId, String text) async {
    final peer = _peer;
    if (peer != null && peer.isOnline) {
      try {
        await peer.reportTaskProgress(taskId: taskId, text: text);
        return;
      } on Object catch (error) {
        debugPrint('$peerLinkLogPrefix 连接回报 ${shortId(taskId)} 进度失败，回落直连：$error');
      }
    }
    final client = _direct;
    if (client == null || !client.paired) return;
    try {
      await client.reportTask(taskId: taskId, status: AwBotCommandStatus.running.wire, text: text);
    } on Object catch (error) {
      debugPrint('$peerLinkLogPrefix 回报 ${shortId(taskId)} 进度失败：$error');
    }
  }

  /// 记下这台电脑在 DSH Remote 上的身份，然后接入连接。
  Future<void> _bindPeerHost(String hostId) async {
    if (hostId.isEmpty) return;
    _peerHostId = hostId;
    try {
      await AWBotPrefs().write(awbotPeerHostIdKey, hostId);
    } on Object {
      // 记不住只影响下次启动的接入，本次照常连。
    }
    if (!ref.mounted) return;
    _update((s) => s.copyWith(pairedHostId: hostId));
    for (var i = 0; i < _hosts.length; i += 1) {
      if (_hosts[i].hostId == _activeHostId) {
        _hosts[i] = _hosts[i].copyWith(relayHostId: hostId);
        unawaited(_persistHosts());
        break;
      }
    }
    _startPeerLink();
  }

  /// 一张网络：尽力把消息接到 DSH Remote 连接上。接上就把 HTTP 轮询停掉，
  /// 掉了再恢复（[PeerLinkManager] 自己按退避重试）。
  void _startPeerLink() {
    if (_peerHostId.isEmpty) return;
    final peer = _peer ??= PeerLinkManager(connector: _connectPeerLink);
    _peerStatuses ??= peer.statuses.listen(_onPeerStatus);
    _peerMessages ??= peer.incoming.listen((message) => _accept([message], source: 'event'));
    _peerCommands ??= peer.commands.listen(_onPeerCommand);
    _peerSettings ??= peer.settings.listen(_onPeerSettings);
    _update((s) => s.copyWith(peer: peer.status));
    unawaited(peer.start());
  }

  Future<void> _stopPeerLink() async {
    await _peerStatuses?.cancel();
    await _peerMessages?.cancel();
    await _peerCommands?.cancel();
    await _peerSettings?.cancel();
    _peerStatuses = null;
    _peerMessages = null;
    _peerCommands = null;
    _peerSettings = null;
    await _peer?.stop();
  }

  /// 电脑每次接上（或直连每次同步）都会送来当下的设置：内容没变就不重写；
  /// 有写入失败（引擎未启动等）时保留签名，下一轮同步再试。
  void _onPeerSettings(PeerLinkSettings settings) {
    if (!ref.mounted) return;
    final signature = '${settings.aipddApiKey}\u0000${settings.model}';
    if (signature == _peerSettingsSignature) return;
    unawaited(_applyPeerSettings(settings, signature));
  }

  Future<void> _applyPeerSettings(PeerLinkSettings settings, String signature) async {
    final applied = await applyPeerLinkSettings(
      settings,
      currentApiKey: () => ref.read(settingsProvider).apiKey,
      setApiKey: (key) => ref.read(settingsProvider.notifier).setApiKey(key),
    );
    if (applied) _peerSettingsSignature = signature;
  }

  /// 直连通道也能拉配置：不依赖中继，配对后即可拿到电脑的 Key 与模型。
  Future<void> _syncDirectSettings() async {
    final client = _direct;
    if (client == null || !client.paired) return;
    try {
      final raw = await client.fetchSettings();
      // 直连帧只带设置字段；解析器与中继应答同一口径，补一个成功标记。
      final settings = parsePeerLinkSettings(<String, Object?>{'ok': true, ...raw});
      if (settings != null) _onPeerSettings(settings);
    } on Object catch (error) {
      debugPrint('$peerLinkLogPrefix 直连配置拉取失败：$error');
    }
    unawaited(_maybeRequestPlatformOffer());
  }

  /// 电脑后绑平台时补发登录邀请：本机还没登录平台、手上也没有待确认邀请时，
  /// 每 5 分钟最多向已配对电脑问一次。手机仍要在页面上点「登录」才会真正加入平台。
  Future<void> _maybeRequestPlatformOffer() async {
    final client = _direct;
    if (client == null || !client.paired) return;
    final current = state;
    if (!current.computerLinked || current.hasDeviceToken || current.pendingPlatformOffer != null) return;
    final now = DateTime.now();
    final asked = _platformOfferAskedAt;
    if (asked != null && now.difference(asked) < const Duration(minutes: 5)) return;
    _platformOfferAskedAt = now;
    try {
      final offer = await client.requestPlatformOffer();
      if (!ref.mounted || offer == null) return;
      if (state.hasDeviceToken || state.pendingPlatformOffer != null) return;
      _update((s) => s.copyWith(pendingPlatformOffer: offer));
    } on Object catch (error) {
      debugPrint('$peerLinkLogPrefix 平台登录邀请获取失败：$error');
    }
  }

  void _onPeerStatus(PeerLinkStatus status) {
    if (!ref.mounted) return;
    final was = state.peer.online;
    _update((s) => s.copyWith(peer: status));
    if (status.online == was) return;
    if (status.online) {
      // 事件优先，但直连轮询与 RTC 保留为兜底：事件通道失效时消息仍能从 outbox 到达。
      debugPrint('$peerLinkLogPrefix 连接在线，直连轮询保留为兜底');
      // 上次没接上的指令，这次连接恢复后继续跟踪/重投。
      _resumeCommands();
    } else {
      // 连接没了：直连轮询与它自己的 RTC 通道继续兜底，直到连接再上来。
      debugPrint('$peerLinkLogPrefix 连接断开，继续用直连轮询');
      _resumeDirectPolling();
      if (_directRtc == null) _startDirectRtc();
    }
  }

  /// 取得消息通道：已经连着这台电脑就骑在这条连接上（不另开），没连就经中继
  /// 账号连一次。
  ///
  /// 另一台电脑正连着这条账号时不去抢（DSH Remote 一台设备只允许一条连接）：
  /// 返回 null，状态按不可用处理，HTTP 直连照旧。
  Future<PeerLinkChannel?> _connectPeerLink() async {
    final hostId = _peerHostId;
    if (hostId.isEmpty || !ref.mounted) return null;
    final backend = ref.read(relayBackendProvider);
    if (backend is! DshRemoteRelayBackend) return null;
    final live = backend.account.activeClient;
    final carrier = live?.remoteCarrier;
    if (live != null && carrier != null && !carrier.isClosed) {
      // 已经连着这台电脑：骑在这条连接上，不另开一条。
      if (carrier.hostId != hostId) return null;
      return DshRemotePeerLinkChannel.attach(live, peerId: _direct?.peerId ?? '');
    }
    final RelayHost? host;
    try {
      host = (await ref.read(relayAccountProvider.future).timeout(const Duration(seconds: 15))).hostById(hostId);
    } on Object {
      return null;
    }
    if (host == null || !host.online) return null;
    final DshClient client;
    try {
      client = await backend.connectHost(host);
    } on Object {
      return null;
    }
    final channel = DshRemotePeerLinkChannel.attach(client, ownsClient: true, peerId: _direct?.peerId ?? '');
    if (channel == null) {
      unawaited(client.close());
      return null;
    }
    return channel;
  }

  /// 手输配对码：站点 + 平台生成的 12 位码。
  Future<void> pairWithCode(String site, String code) async {
    await setBaseUrl(site);
    await _redeem(code);
  }

  Future<void> _redeem(String code) async {
    final outcome = await _pairerOrThrow.pairWithCode(code.trim());
    if (outcome == null) {
      throw const FormatException('Pairing code was not accepted');
    }
    _update((s) => s.copyWith(hasDeviceToken: true));
    await _startLink();
  }

  /// 暂停 / 继续 on the page. Pausing keeps the device token and is remembered.
  Future<void> setLinked(bool linked) async {
    if (linked) {
      await _startLink();
    } else {
      await _stopLink();
    }
    try {
      await AWBotPrefs().write(awbotLinkedKey, '$linked');
    } on Object {
      // Not remembering the pause only means the next launch connects again.
    }
  }

  Future<void> setAllowWake(bool allowed) async {
    _link?.allowWake = allowed;
    _update((s) => s.copyWith(allowWake: allowed));
    try {
      await AWBotPrefs().write(awbotAllowWakeKey, '$allowed');
    } on Object {
      // Not remembering the switch only means it comes back on next launch.
    }
  }

  /// 断开连接: goes offline on the platform, drops the token and takes the granted
  /// model back out of the provider store.
  Future<void> unbind() async {
    final link = _link;
    if (link != null) await link.unbind();
    _update(
      (s) => s.copyWith(
        hasDeviceToken: false,
        desktopHost: '',
        modelSynced: false,
        hostClaimSent: false,
        link: const AWBotLinkState(status: AWBotLinkStatus.unpaired),
      ),
    );
    try {
      await AWBotPrefs().write(awbotDesktopHostKey, null);
    } on Object {
      // 同上：显示用元数据，清不掉也不影响已断开的状态。
    }
  }

  Future<void> _startLink() async {
    final api = _api;
    final store = _store;
    if (api == null || store == null) return;
    var link = _link;
    if (link == null) {
      final agent = _agent;
      link = AWBotLink(
        api: api,
        agent: agent,
        store: store,
        models: AWBotModelSync(
          writer: EngineModelWriter(ref, session: agent.session),
          store: store,
          displayName: appL10n.awbotProviderName,
          // 平台只发任务；用哪个模型由手机自己的模型设置决定。
          acceptGrants: false,
        ),
        platform: platform,
        clientVersion: AppInfo.version,
      );
      link.allowWake = state.allowWake;
      // 电量/充电/网络 ride along in the caps the platform's device card reads.
      // 平台设备卡读的胶囊：直连/中继状态如实上报，未连上就不冒充。
      link.extraCaps = () async {
        final caps = await _foreground.deviceCaps();
        final transport = state.peer.transport;
        final machineCode = await _ensureMachineCode();
        return {
          ...caps,
          if (machineCode.isNotEmpty) 'machineCode': machineCode,
          if (state.peer.online && transport != null) 'transport': transport.name,
        };
      };
      _link = link;
      _linkChanges = link.changes.listen(_onLink);
    }
    await link.start();
    _onLink(link.state);
  }

  Future<void> _stopLink() async {
    final link = _link;
    if (link == null) return;
    await link.stop();
    _onLink(link.state);
  }

  void _onLink(AWBotLinkState link) {
    if (!ref.mounted) return;
    final before = state.link;
    _update((s) => s.copyWith(link: link));
    _updateForeground(link);
    // Only when something that can change the model copy happened, not every heartbeat.
    if (before.status != link.status || before.reports.length != link.reports.length) {
      unawaited(_refreshModelState());
    }
  }

  /// The Android notification follows what the link is doing; on other platforms
  /// [AWBotForeground] does nothing.
  void _updateForeground(AWBotLinkState link) {
    final active =
        state.hasDeviceToken && link.status != AWBotLinkStatus.stopped && link.status != AWBotLinkStatus.unpaired;
    final text = !active
        ? ''
        : link.runningTitle.isNotEmpty
        ? appL10n.awbotRunning(link.runningTitle)
        : switch (link.status) {
            AWBotLinkStatus.online => appL10n.awbotStatusOnlineHint,
            AWBotLinkStatus.starting => appL10n.awbotStatusStarting,
            AWBotLinkStatus.retrying => appL10n.awbotStatusRetrying,
            _ => appL10n.awbotStatusOnline,
          };
    if (text == _shownForeground) return;
    _shownForeground = text;
    if (text.isEmpty) {
      unawaited(_foreground.hide());
    } else {
      unawaited(_foreground.show(title: appL10n.awbotTitle, text: text));
    }
  }

  Future<void> _refreshModelState() async {
    final store = _store;
    if (store == null) return;
    final synced = await store.readGrantFingerprint() != null;
    if (!ref.mounted) return;
    _update((s) => s.copyWith(modelSynced: synced));
  }

  void _update(AWBotUiState Function(AWBotUiState) change) {
    if (ref.mounted) state = change(state);
  }

  void _disposeAll() {
    _directTimer?.cancel();
    _directTimer = null;
    _commandSaveTimer?.cancel();
    _inboundSaveTimer?.cancel();
    for (final timer in _commandTimers.values) {
      timer.cancel();
    }
    _commandTimers.clear();
    unawaited(_directRtcMessages?.cancel());
    _directRtcMessages = null;
    unawaited(_directRtc?.close());
    _directRtc = null;
    unawaited(_peerStatuses?.cancel());
    unawaited(_peerMessages?.cancel());
    unawaited(_peerCommands?.cancel());
    unawaited(_peerSettings?.cancel());
    unawaited(_peer?.dispose());
    _messages?.dispose();
    unawaited(_linkChanges?.cancel());
    unawaited(_link?.dispose());
    unawaited(_foreground.hide());
    _transport?.close();
  }
}

final awbotProvider = NotifierProvider<AWBotController, AWBotUiState>(AWBotController.new);

/// [raw] 是不是 AWBot 的配对码——平台码、AWBotDSH 组合码或直连码。
///
/// 只解析、不联网：扫码页据此决定交给哪条配对流程（其余的按电脑的远程配对
/// 准入处理）。认得出但不被平台接受的码仍由 [AWBotController.pairFromScan] 报错，
/// 不会因为兑换失败就换去另一条流程。
bool isAWBotPairingText(String raw) {
  if (AWBotDirectPayload.matches(AWBotController._decodeOrNull(raw))) return true;
  try {
    AWBotPairPayload.parse(raw);
    return true;
  } on FormatException {
    return false;
  }
}

/// 直连码里随码携带的中继配对文本；没有或不完整时返回 null。
///
/// 直连不可达的手机用它继续走远程配对，8 位确认码由人在电脑上输入。
String? embeddedRelayText(String raw) {
  final decoded = AWBotController._decodeOrNull(raw);
  if (decoded is! Map) return null;
  final relay = decoded['relay'];
  if (relay is! Map) return null;
  final text = relay['text'];
  return text is String && text.trim().isNotEmpty ? text : null;
}
