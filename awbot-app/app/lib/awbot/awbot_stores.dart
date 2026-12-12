import 'dart:convert';

import 'package:awbot_link/awbot_link.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../secrets/secure_storage.dart';
import 'awbot_command.dart';

/// The site address and the pairing bookkeeping: ordinary preferences, nothing
/// secret ever lands here ([AWBotStore] keeps the two tokens apart).
class AWBotPrefs implements AWBotKeyValueStore {
  const AWBotPrefs();

  @override
  Future<String?> read(String key) async => (await SharedPreferences.getInstance()).getString(key);

  @override
  Future<void> write(String key, String? value) async {
    final prefs = await SharedPreferences.getInstance();
    if (value == null) {
      await prefs.remove(key);
    } else {
      await prefs.setString(key, value);
    }
  }
}

/// The account session and the device token, in the phone's own keystore
/// (flutter_secure_storage / HarmonyOS HUKS). They never enter a preference
/// file, a log or a diagnostic bundle.
class AWBotVault implements AWBotSecretStore {
  const AWBotVault([this._storage = const AppSecureStorage()]);

  final AppSecureStorage _storage;

  @override
  Future<String?> read(String key) => _storage.read(key: key);

  @override
  Future<void> write(String key, String? value) => _storage.write(key: key, value: value);
}

/// Whether a platform command may start this phone's engine (连接页的开关).
const awbotAllowWakeKey = 'awbot.allowWake';

/// Whether a paired phone reconnects on its own at launch (连接页的总开关).
const awbotLinkedKey = 'awbot.linked';

/// 扫 AWBotDSH 组合码时一起绑定的那台桌面主机名。
const awbotDesktopHostKey = 'awbot.desktopHost';

/// 直连配对的主机名（不依赖平台的那条通道）。
const awbotDirectHostKey = 'awbot.directHost';

/// 手机发给电脑的指令记录的旧版单份 key：首次升级时整体迁给当前主机。
const awbotCommandsKey = 'awbot.commands';

/// 电脑发来任务执行状态的旧版单份 key：同上。
const awbotInboundTasksKey = 'awbot.inboundTasks';

/// 下发指令默认选中的电脑工作区（空串＝电脑最近工作区）。
const awbotSendWorkspaceKey = 'awbot.sendWorkspace';

/// 已配对电脑在 DSH Remote 上的主机 id（中继配对产出）：消息走这条连接。
const awbotPeerHostIdKey = 'awbot.peerHostId';

/// 一台已直连配对的电脑；令牌与私钥只进安全存储，不落普通偏好。
class DirectHostRecord {
  const DirectHostRecord({
    required this.hostId,
    required this.name,
    required this.endpoint,
    required this.hostKey,
    required this.localKey,
    required this.peerId,
    required this.token,
    required this.privateKey,
    required this.pairedAt,
    this.relayHostId = '',
    this.remoteHost = const {},
  });

  final String hostId;
  final String name;
  final String endpoint;
  final String hostKey;
  final String localKey;
  final String peerId;
  final String token;
  final String privateKey;
  final String pairedAt;
  final String relayHostId;

  /// 配对握手交换来的远程主机信息（平台、版本、能力、端点），只作展示与后续隧道使用。
  final Map<String, Object?> remoteHost;

  DirectHostRecord copyWith({String? name, String? relayHostId, String? endpoint, String? pairedAt, Map<String, Object?>? remoteHost}) =>
      DirectHostRecord(
        hostId: hostId,
        name: name ?? this.name,
        endpoint: endpoint ?? this.endpoint,
        hostKey: hostKey,
        localKey: localKey,
        peerId: peerId,
        token: token,
        privateKey: privateKey,
        pairedAt: pairedAt ?? this.pairedAt,
        relayHostId: relayHostId ?? this.relayHostId,
        remoteHost: remoteHost ?? this.remoteHost,
      );

  Map<String, Object?> toJson() => {
        'hostId': hostId,
        'name': name,
        'endpoint': endpoint,
        'hostKey': hostKey,
        'localKey': localKey,
        'peerId': peerId,
        'token': token,
        'privateKey': privateKey,
        'pairedAt': pairedAt,
        'relayHostId': relayHostId,
        if (remoteHost.isNotEmpty) 'remoteHost': remoteHost,
      };

  static DirectHostRecord? fromJson(Object? raw) {
    if (raw is! Map) return null;
    String text(String key) => raw[key] is String ? raw[key] as String : '';
    final hostId = text('hostId');
    final endpoint = text('endpoint');
    final token = text('token');
    if (hostId.isEmpty || endpoint.isEmpty || token.isEmpty) return null;
    return DirectHostRecord(
      hostId: hostId,
      name: text('name'),
      endpoint: endpoint,
      hostKey: text('hostKey'),
      localKey: text('localKey'),
      peerId: text('peerId'),
      token: token,
      privateKey: text('privateKey'),
      pairedAt: text('pairedAt'),
      relayHostId: text('relayHostId'),
      remoteHost: raw['remoteHost'] is Map
          ? (raw['remoteHost'] as Map).map((key, value) => MapEntry('$key', value))
          : const {},
    );
  }
}

/// 手机已配对的电脑列表；整表存安全存储，切换当前主机时按需载入。
class DirectHostStore {
  const DirectHostStore([this._storage = const AppSecureStorage()]);

  static const storageKey = 'awbot.directHosts.v1';
  final AppSecureStorage _storage;

  Future<List<DirectHostRecord>> read() async {
    try {
      final raw = await _storage.read(key: storageKey);
      if (raw == null || raw.isEmpty) return const [];
      final value = jsonDecode(raw);
      if (value is! List) return const [];
      return value.map(DirectHostRecord.fromJson).whereType<DirectHostRecord>().toList();
    } on Object {
      return const [];
    }
  }

  Future<void> write(List<DirectHostRecord> hosts) async {
    await _storage.write(
      key: storageKey,
      value: jsonEncode([for (final host in hosts) host.toJson()]),
    );
  }
}

/// 当前主机 id（普通偏好，不含密钥）。
const awbotActiveDirectHostKey = 'awbot.activeDirectHost';

/// 远程主机页展示用的轻量视图。
class DirectHostView {
  const DirectHostView({
    required this.id,
    required this.name,
    required this.active,
    this.platform = '',
    this.version = '',
  });

  final String id;
  final String name;
  final bool active;
  final String platform;
  final String version;
}

/// 一台电脑的指令台账：手机发给它的指令与它发来、由本机执行的任务各一份。
///
/// 两个方向都按主机分开记：换到另一台电脑时读到的是它自己那一份，重启时也只
/// 恢复当前主机的记录，A 电脑的指令不会重投给 B。
class AWBotHostLedger {
  const AWBotHostLedger({this.commands = const [], this.inbound = const []});

  static const AWBotHostLedger empty = AWBotHostLedger();

  /// 手机发给这台电脑的指令，最早的在前（与落盘顺序一致）。
  final List<AwBotCommand> commands;

  /// 这台电脑发来、由本机执行的任务，最早的在前。
  final List<AwBotCommand> inbound;

  bool get isEmpty => commands.isEmpty && inbound.isEmpty;
}

/// 按主机分 key 存指令台账：`awbot.commands.<hostId>` / `awbot.inboundTasks.<hostId>`。
///
/// 没有当前主机（空 hostId）时无处可归，读写都直接跳过：这类记录只活在内存里。
class AWBotHostLedgerStore {
  const AWBotHostLedgerStore([this._prefs = const AWBotPrefs()]);

  final AWBotKeyValueStore _prefs;

  /// 每台电脑各留多少条：终态记录只用于回看，够翻最近几次就停。
  static const int commandsKept = 50;
  static const int inboundKept = 20;

  static String commandsKey(String hostId) => '$awbotCommandsKey.$hostId';

  static String inboundKey(String hostId) => '$awbotInboundTasksKey.$hostId';

  /// 读这台电脑的台账；没有当前主机时返回空。
  Future<AWBotHostLedger> read(String hostId) async {
    if (hostId.isEmpty) return AWBotHostLedger.empty;
    return AWBotHostLedger(
      commands: await _readList(commandsKey(hostId), commandsKept),
      inbound: await _readList(inboundKey(hostId), inboundKept),
    );
  }

  /// 读这台电脑的台账；它还没有自己的记录时，把旧版单份 key 迁过来并删掉旧 key。
  ///
  /// 只在当前主机名下发生一次：迁完旧 key 就没了，之后再切到别的电脑不会重复领取。
  Future<AWBotHostLedger> adopt(String hostId) async {
    final own = await read(hostId);
    if (!own.isEmpty) return own;
    final legacy = AWBotHostLedger(
      commands: await _readList(awbotCommandsKey, commandsKept),
      inbound: await _readList(awbotInboundTasksKey, inboundKept),
    );
    if (legacy.isEmpty) return legacy;
    await write(hostId, legacy);
    await _prefs.write(awbotCommandsKey, null);
    await _prefs.write(awbotInboundTasksKey, null);
    return legacy;
  }

  Future<void> writeCommands(String hostId, Iterable<AwBotCommand> commands) async {
    if (hostId.isEmpty) return;
    await _writeList(commandsKey(hostId), commands, commandsKept);
  }

  Future<void> writeInbound(String hostId, Iterable<AwBotCommand> inbound) async {
    if (hostId.isEmpty) return;
    await _writeList(inboundKey(hostId), inbound, inboundKept);
  }

  Future<void> write(String hostId, AWBotHostLedger ledger) async {
    await writeCommands(hostId, ledger.commands);
    await writeInbound(hostId, ledger.inbound);
  }

  /// 这台电脑解除配对：它那一份台账跟着删掉。
  Future<void> clear(String hostId) async {
    if (hostId.isEmpty) return;
    await _prefs.write(commandsKey(hostId), null);
    await _prefs.write(inboundKey(hostId), null);
  }

  Future<List<AwBotCommand>> _readList(String key, int kept) async {
    final raw = await _prefs.read(key);
    if (raw == null || raw.isEmpty) return const [];
    try {
      final rows = jsonDecode(raw);
      if (rows is! List) return const [];
      final commands = rows.map(AwBotCommand.fromJson).whereType<AwBotCommand>().toList();
      // 落盘是「最早的在前」，超出窗口时留最近的几条。
      return commands.length <= kept ? commands : commands.sublist(commands.length - kept);
    } on FormatException {
      // 偏好里的整段记录坏了：这台电脑从空台账开始，不影响配对与收发。
      return const [];
    }
  }

  Future<void> _writeList(String key, Iterable<AwBotCommand> rows, int kept) async {
    final all = rows.toList();
    final recent = all.length <= kept ? all : all.sublist(all.length - kept);
    await _prefs.write(key, jsonEncode([for (final row in recent) row.toJson()]));
  }
}
