// 一张网络 P1：手机 ⇄ 电脑的 AWBot 消息改走手机既有的 DSH Remote 连接
// （packages/dsh_remote：Noise IK + LAN/P2P/TURN/中继自适应），不再只靠 HTTP 直连
// 帧轮询。直连（awbot/direct_link.dart）保留为连接建立之前的兜底。
//
// 桌面契约（awbotdsh 侧已固定，只用 awbot.* 命名空间）：
//   RPC   awbot.message.send  {text}            → {ok: true}
//   RPC   awbot.message.pull  {peerId, limit?}  → {ok: true, messages: [{id, at, text}]}
//   RPC   awbot.message.ack   {ids}             → {ok: true, acked}
//   RPC   awbot.command.submit {commandId, text, workspaceId?} → {ok: true, taskId, sessionId?}
//   RPC   awbot.command.cancel {commandId}      → {ok: true}
//   RPC   awbot.task.progress {taskId, text}    → {ok: true}
//   RPC   awbot.task.result   {taskId?, status, text?}（尽力而为，status 含 running/blocked）
//   RPC   awbot.settings.get  （无参数）        → {ok: true, aipddApiKey?, model?}
//   RPC   awbot.workspace.list  {}              → {ok: true, workspaces: [{id,title,path}]}（只读）
//   RPC   awbot.session.list    {workspaceId?, limit?} → {ok: true, sessions: [{id,title,createdAt}]}（只读）
//   RPC   awbot.session.transcript {sessionId, limit?} → {ok: true, session:{id,title?}, messages:[{role,text}]}（只读）
//   事件  awbot.message           {id, at, text}
//   事件  awbot.command.progress  {commandId, text}
//   事件  awbot.command.result    {commandId, status, text?, sessionId?}
//
// 协议事件由 dsh_remote 的 RemoteRpcClient.events 送出（event 名 + data），
// 这里按同一连接上的 RPC 收发，选路与重连全部交给 dsh_remote。

import 'dart:async';

import 'package:dsh_client/dsh_client.dart';
import 'package:dsh_remote/dsh_remote.dart' as remote;
import 'package:flutter/foundation.dart';

import '../awbot/awbot_browse.dart';
import '../awbot/awbot_command.dart';
import '../awbot/direct_link.dart' show DirectMessage;

/// 主机插件 AWBot 命名空间。
const String peerMessageEvent = 'awbot.message';
const String peerSendMethod = 'awbot.message.send';
const String peerResultMethod = 'awbot.task.result';
const String peerProgressMethod = 'awbot.task.progress';
const String peerSettingsMethod = 'awbot.settings.get';
const String peerCommandSubmitMethod = 'awbot.command.submit';
const String peerCommandCancelMethod = 'awbot.command.cancel';
const String peerCommandStatusMethod = 'awbot.command.status';
const String peerCommandProgressEvent = 'awbot.command.progress';
const String peerCommandResultEvent = 'awbot.command.result';
const String peerPullMethod = 'awbot.message.pull';
const String peerAckMethod = 'awbot.message.ack';
const String peerWorkspaceListMethod = 'awbot.workspace.list';
const String peerSessionListMethod = 'awbot.session.list';
const String peerTranscriptMethod = 'awbot.session.transcript';

/// 消息 pull 单次要多少条：够补一轮断线，又不会一次塞满。
const int peerPullLimit = 50;

/// 日志行前缀：联调时按这一条 grep 整条连接的来龙去脉。
const String peerLinkLogPrefix = '[awbot-link]';

/// 一行连接日志（统一前缀，正文不带凭据）。
void logPeerLink(String line) => debugPrint('$peerLinkLogPrefix $line');

/// 日志里的短 id：够区分是哪台/哪一轮，又不把整串 id 抄进日志。
String shortId(String value) => value.length <= 8 ? value : value.substring(0, 8);

/// PeerLink 的连接状态。
enum PeerLinkState {
  /// 没有可用的中继主机（没对上、没登录、另一台电脑占着连接）：消息走 HTTP 直连。
  unavailable,

  /// 正在接入（第一次尝试）。
  connecting,

  /// 连接在，消息走它。
  online,

  /// 连接掉了，正在重试；这期间回落到 HTTP 直连。
  reconnecting,
}

/// 连接的数据面，与 dsh_remote `transport.selected` 用语一致。
enum PeerTransport { lan, p2p, turn, relay }

/// 把 dsh_remote 的 `transport` 字符串映射成 [PeerTransport]；未知按 null。
PeerTransport? peerTransportOf(String? wire) => switch (wire) {
  'lan' => PeerTransport.lan,
  'p2p' => PeerTransport.p2p,
  'turn' => PeerTransport.turn,
  'relay' => PeerTransport.relay,
  _ => null,
};

/// 电脑同步过来的模型配置（`awbot.settings.get` 的 `model` 字段）。
@immutable
class PlatformModelSpec {
  const PlatformModelSpec({required this.baseUrl, required this.protocol, required this.apiKey, required this.model});

  final String baseUrl;

  /// 平台用语：`openai` / `anthropic`。
  final String protocol;

  /// 电脑上没有单独给模型存 Key 时为空串，套用时回落到 AIPDD Key。
  final String apiKey;
  final String model;

  @override
  String toString() => 'PlatformModelSpec($model, $protocol, $baseUrl)';
}

/// 电脑同步过来的设置：AIPDD Key 与可选的模型。
@immutable
class PeerLinkSettings {
  const PeerLinkSettings({required this.aipddApiKey, this.model});

  /// 电脑上配置的 AIPDD Key；电脑没配时为空串。
  final String aipddApiKey;

  /// 电脑上正在用的模型；没配或字段不全时为空。
  final PlatformModelSpec? model;

  /// 一条什么都带不来的设置不值得转出。
  bool get isEmpty => aipddApiKey.isEmpty && model == null;

  @override
  String toString() => 'PeerLinkSettings(${aipddApiKey.isEmpty ? '' : 'key, '}model: $model)';
}

/// 解析 `awbot.settings.get` 的返回值；主机没给、字段类型不对或空配置时返回 null。
///
/// 只认 `ok: true`，字段一律按字符串读：多一个字段、少一个字段都不算错，缺
/// `baseUrl` / `protocol` / `model` 的模型当作没有模型。
PeerLinkSettings? parsePeerLinkSettings(Object? raw) {
  if (raw is! Map || raw['ok'] != true) return null;
  final key = raw['aipddApiKey'];
  final aipddApiKey = key is String ? key.trim() : '';
  PlatformModelSpec? model;
  final rawModel = raw['model'];
  if (rawModel is Map) {
    String field(String name) {
      final value = rawModel[name];
      return value is String ? value.trim() : '';
    }

    final baseUrl = field('baseUrl');
    final protocol = field('protocol');
    final id = field('model');
    if (baseUrl.isNotEmpty && protocol.isNotEmpty && id.isNotEmpty) {
      model = PlatformModelSpec(baseUrl: baseUrl, protocol: protocol, apiKey: field('apiKey'), model: id);
    }
  }
  final settings = PeerLinkSettings(aipddApiKey: aipddApiKey, model: model);
  return settings.isEmpty ? null : settings;
}

/// 一条连接此刻的样子：状态 + 数据面（未选定时为 null）。
@immutable
class PeerLinkStatus {
  const PeerLinkStatus({this.state = PeerLinkState.unavailable, this.transport});

  final PeerLinkState state;
  final PeerTransport? transport;

  bool get online => state == PeerLinkState.online;

  @override
  bool operator ==(Object other) =>
      other is PeerLinkStatus && other.state == state && other.transport == transport;

  @override
  int get hashCode => Object.hash(state, transport);

  @override
  String toString() => 'PeerLinkStatus(${state.name}${transport == null ? '' : '/${transport!.name}'})';
}

/// PeerLink 对不上时的稳定错误（消息怎么回由调用方决定）。
class PeerLinkException implements Exception {
  const PeerLinkException(this.code, this.message);

  final String code;
  final String message;

  @override
  String toString() => 'PeerLinkException($code): $message';
}

/// 电脑执行手机指令时回传的一路状态：进度与状态变化两种事件。
sealed class PeerCommandEvent {
  const PeerCommandEvent(this.commandId);

  /// 这条状态属于哪条指令（本机提交时生成的幂等键）。
  final String commandId;
}

/// 执行中（`awbot.command.progress`）：一条进度文本，按 commandId 归并。
final class PeerCommandProgress extends PeerCommandEvent {
  const PeerCommandProgress(super.commandId, this.text);

  final String text;
}

/// 状态变化（`awbot.command.result`）：通常是终态，也可能先来 `running` / `blocked`。
final class PeerCommandResult extends PeerCommandEvent {
  const PeerCommandResult(super.commandId, this.status, {this.text = '', this.sessionId = ''});

  final AwBotCommandStatus status;

  /// 终态的结果摘要；中间态通常为空。
  final String text;
  final String sessionId;
}

/// 电脑受理一条指令的应答（`awbot.command.submit`）。
@immutable
class PeerCommandAccept {
  const PeerCommandAccept({required this.taskId, this.sessionId = ''});

  final String taskId;
  final String sessionId;
}

/// 电脑侧一条指令的快照（`awbot.command.status`）：事件丢了也能补到进度与终态。
@immutable
class PeerCommandState {
  const PeerCommandState({
    required this.status,
    this.progress = '',
    this.result = '',
    this.taskId = '',
    this.sessionId = '',
  });

  final AwBotCommandStatus status;
  final String progress;
  final String result;
  final String taskId;
  final String sessionId;
}

/// 解析 `awbot.message.pull` 的 `messages`：缺 id 或缺文本的条目跳过。
List<DirectMessage> parsePeerMessages(Object? raw) {
  if (raw is! List) return const [];
  final messages = <DirectMessage>[];
  for (final row in raw) {
    if (row is! Map) continue;
    final id = row['id'];
    final text = row['text'];
    if (id is! String || id.isEmpty || text is! String) continue;
    final at = row['at'];
    messages.add(DirectMessage(id: id, at: at is String ? at : '', text: text));
  }
  return messages;
}

/// 一条活的 PeerLink 通道；[DshRemotePeerLinkChannel] 是 dsh_remote 的实现，
/// 测试用假实现。
abstract class PeerLinkChannel {
  /// 当前数据面；还没选定（连接刚建立）时为 null。
  PeerTransport? get transport;

  /// 数据面变化（lan/p2p/turn 切换、连接重建后重新选路）。
  Stream<PeerTransport?> get transports;

  /// 主机发来的消息（协议事件 `awbot.message`）。
  Stream<DirectMessage> get messages;

  /// 电脑执行本机指令的进度与状态（`awbot.command.progress` / `awbot.command.result`）。
  Stream<PeerCommandEvent> get commands;

  /// 主机同步过来的设置（每次连接落定时拉一次）；不提供设置的通道是空流。
  Stream<PeerLinkSettings> get settings;

  /// 通道再也不能用了（连接掉了、被另一台客户端顶掉）。
  Stream<void> get closed;

  /// 发一条消息；主机没接受时抛 [PeerLinkException]。
  Future<void> sendMessage(String text);

  /// 把一条指令交给电脑执行；主机没受理时抛 [PeerLinkException]。
  Future<PeerCommandAccept> submitCommand({required String commandId, required String text, String? workspaceId});

  /// 结束一条还没收尾的指令；主机没接受时抛 [PeerLinkException]。
  Future<void> cancelCommand(String commandId);

  /// 拉取一条指令的当前快照（`awbot.command.status`）；事件丢失时靠它补齐。
  Future<PeerCommandState> commandStatus(String commandId);

  /// 拉取电脑排队的消息（`awbot.message.pull`）：不清空主机队列，确认走 [ackMessages]。
  Future<List<DirectMessage>> pullMessages({int limit = peerPullLimit});

  /// 确认已经处理过的消息（`awbot.message.ack`）；返回主机报告的条数。
  Future<int> ackMessages(List<String> ids);

  /// 上报执行进度，尽力而为：通道不在或主机不认这个方法都不算失败。
  Future<void> reportTaskProgress({required String taskId, required String text});

  /// 上报任务结果，尽力而为：通道不在或主机不认这个方法都不算失败。
  Future<void> reportTaskResult({String? taskId, required String status, String? text});

  /// 电脑的工作区列表（`awbot.workspace.list`，只读）；主机没给可用应答时抛
  /// [PeerLinkException]。
  Future<List<AwBotWorkspace>> listWorkspaces();

  /// 电脑最近的会话（`awbot.session.list`，只读）：不给 [workspaceId] 就是全部工作区。
  Future<List<AwBotSession>> listSessions({String? workspaceId, int? limit});

  /// 一条会话的只读文本记录（`awbot.session.transcript`）；主机认不出这条会话时抛
  /// [PeerLinkException]。
  Future<AwBotTranscript> readTranscript({required String sessionId, int? limit});

  /// 放弃这条通道；通道自己建立的连接随之关闭。
  Future<void> close();
}

/// 取得通道；返回 null 表示这台手机现在没有可用的中继主机。
typedef PeerLinkConnector = Future<PeerLinkChannel?> Function();

/// 发消息的一面对外只露这两件事，回落逻辑因此可以直接测。
abstract class PeerSender {
  bool get isOnline;

  Future<void> sendMessage(String text);
}

/// 一条消息的出口：PeerLink 在线就走连接，否则（或发送失败）回落到 [fallback]。
///
/// 返回 true 表示走了 PeerLink。回落时 [fallback] 的异常照旧抛给调用方。
Future<bool> sendWithPeerFallback({required PeerSender? peer, required String text, required Future<void> Function() fallback}) async {
  if (peer != null && peer.isOnline) {
    try {
      await peer.sendMessage(text);
      logPeerLink('发送走连接（${text.length} 字）');
      return true;
    } on Object catch (error) {
      // 连接刚好掉了：按 HTTP 直连照常送达，不丢这条消息。
      logPeerLink('连接发送失败，回落 HTTP 直连：$error');
    }
  }
  logPeerLink('发送走 HTTP 直连（${text.length} 字）');
  await fallback();
  return false;
}

/// 维护这台手机与已配对电脑之间的 PeerLink：接入、状态、入站消息、发送。
///
/// 选路与重连都在 dsh_remote 里（连接由 [connector] 交进来），这里只管状态与
/// 消息。对不上时状态为 [PeerLinkState.unavailable]，调用方继续用 HTTP 直连。
class PeerLinkManager implements PeerSender {
  PeerLinkManager({
    required this.connector,
    this.retryDelay = const Duration(seconds: 15),
    this.pullInterval = const Duration(seconds: 5),
  });

  /// Where the channel comes from (the app's DSH Remote connection).
  final PeerLinkConnector connector;

  /// 掉线或对不上之后多久再试（接入是后台行为，不催用户）。
  final Duration retryDelay;

  /// 连接在线时多久从主机 outbox 补一次消息（事件优先，pull 兜底）。
  final Duration pullInterval;

  final StreamController<PeerLinkStatus> _statuses = StreamController.broadcast();
  final StreamController<DirectMessage> _incoming = StreamController.broadcast();
  final StreamController<PeerCommandEvent> _commands = StreamController.broadcast();
  final StreamController<PeerLinkSettings> _settings = StreamController.broadcast();
  StreamSubscription<PeerTransport?>? _transportSub;
  StreamSubscription<DirectMessage>? _messageSub;
  StreamSubscription<PeerCommandEvent>? _commandSub;
  StreamSubscription<PeerLinkSettings>? _settingsSub;
  StreamSubscription<void>? _closedSub;
  PeerLinkChannel? _channel;
  PeerLinkStatus _status = const PeerLinkStatus();
  Timer? _retry;
  Timer? _pullTimer;
  bool _pulling = false;

  /// 这次接入里已经为拉取失败留过一行日志（老主机没实现 pull 时不刷屏）。
  bool _pullFailureLogged = false;
  bool _started = false;
  bool _attempting = false;
  bool _attempted = false;
  bool _everOnline = false;
  bool _disposed = false;

  PeerLinkStatus get status => _status;

  /// 状态变化（订阅后先读 [status]：广播流不补发当前值）。
  Stream<PeerLinkStatus> get statuses => _statuses.stream;

  /// 主机发来的消息，按到达顺序。
  Stream<DirectMessage> get incoming => _incoming.stream;

  /// 电脑执行本机指令的进度与状态。
  Stream<PeerCommandEvent> get commands => _commands.stream;

  /// 电脑同步下来的设置；每次接上（或重连后重新接上）来一份。
  Stream<PeerLinkSettings> get settings => _settings.stream;

  /// 只要文本的便捷入口。
  Stream<String> get incomingText => _incoming.stream.map((message) => message.text);

  @override
  bool get isOnline => _status.online;

  /// 开始接入（可重复调用）。对不上也会在 [retryDelay] 后自己再试。
  Future<void> start() async {
    if (_disposed) return;
    _started = true;
    await _attempt();
  }

  /// 停下：关掉通道，状态回到 [PeerLinkState.unavailable]。
  Future<void> stop() async {
    _started = false;
    _retry?.cancel();
    _retry = null;
    await _detach();
    _set(const PeerLinkStatus());
  }

  Future<void> dispose() async {
    if (_disposed) return;
    await stop();
    _disposed = true;
    await _statuses.close();
    await _incoming.close();
    await _commands.close();
    await _settings.close();
  }

  @override
  Future<void> sendMessage(String text) async {
    final channel = _channel;
    if (channel == null || !_status.online) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link is not online.');
    }
    await channel.sendMessage(text);
  }

  /// 把一条指令交给电脑执行；连接不在线时抛，由调用方回落 HTTP 直连。
  Future<PeerCommandAccept> submitCommand({required String commandId, required String text, String? workspaceId}) async {
    final channel = _channel;
    if (channel == null || !_status.online) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link is not online.');
    }
    return channel.submitCommand(commandId: commandId, text: text, workspaceId: workspaceId);
  }

  /// 结束一条没收尾的指令；连接不在线时抛（直连没有取消端点）。
  Future<void> cancelCommand(String commandId) async {
    final channel = _channel;
    if (channel == null || !_status.online) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link is not online.');
    }
    await channel.cancelCommand(commandId);
  }

  /// 确认消息已执行完；连接不在线时不报（主机保留消息，下次再投）。
  Future<void> ackMessages(List<String> ids) async {
    if (ids.isEmpty) return;
    final channel = _channel;
    if (channel == null || !_status.online) return;
    try {
      await channel.ackMessages(ids);
    } on Object {
      // 尽力而为：主机没清掉时下次 pull 会再给一遍，执行端按 id 去重。
    }
  }

  /// 拉取一条指令的当前快照；连接不在线时抛，由调用方回落 HTTP 直连。
  Future<PeerCommandState> commandStatus(String commandId) async {
    final channel = _channel;
    if (channel == null || !_status.online) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link is not online.');
    }
    return channel.commandStatus(commandId);
  }

  /// 上报执行进度：通道不在线就不报（HTTP 直连另有 `/direct/report`）。
  Future<void> reportTaskProgress({required String taskId, required String text}) async {
    final channel = _channel;
    if (channel == null || !_status.online) return;
    try {
      await channel.reportTaskProgress(taskId: taskId, text: text);
    } on Object {
      // 尽力而为：主机不认这个方法不影响这一轮执行。
    }
  }

  /// 上报任务结果：通道不在线就不报（HTTP 直连没有这个方法）。
  Future<void> reportTaskResult({String? taskId, required String status, String? text}) async {
    final channel = _channel;
    if (channel == null || !_status.online) return;
    try {
      await channel.reportTaskResult(taskId: taskId, status: status, text: text);
    } on Object {
      // 尽力而为：主机不认这个方法不影响消息本身。
    }
  }

  /// 只读镜像：电脑的工作区列表；连接不在线时抛，由调用方回落 HTTP 直连。
  Future<List<AwBotWorkspace>> listWorkspaces() async {
    final channel = _channel;
    if (channel == null || !_status.online) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link is not online.');
    }
    return channel.listWorkspaces();
  }

  /// 只读镜像：电脑最近的会话；连接不在线时抛，由调用方回落 HTTP 直连。
  Future<List<AwBotSession>> listSessions({String? workspaceId, int? limit}) async {
    final channel = _channel;
    if (channel == null || !_status.online) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link is not online.');
    }
    return channel.listSessions(workspaceId: workspaceId, limit: limit);
  }

  /// 只读镜像：一条会话的文本记录；连接不在线时抛，由调用方回落 HTTP 直连。
  Future<AwBotTranscript> readTranscript({required String sessionId, int? limit}) async {
    final channel = _channel;
    if (channel == null || !_status.online) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link is not online.');
    }
    return channel.readTranscript(sessionId: sessionId, limit: limit);
  }

  Future<void> _attempt() async {
    if (_disposed || !_started || _attempting) return;
    _attempting = true;
    _retry?.cancel();
    _retry = null;
    // 第一次尝试之外不再改「不可用」这个结论，免得状态每 15 秒闪一次。
    if (!_attempted) _set(PeerLinkStatus(state: PeerLinkState.connecting));
    _attempted = true;
    PeerLinkChannel? channel;
    try {
      channel = await connector();
    } on Object {
      channel = null;
    }
    _attempting = false;
    if (_disposed || !_started) {
      await channel?.close();
      return;
    }
    if (channel == null) {
      _fail();
      return;
    }
    _attach(channel);
    _everOnline = true;
    _set(PeerLinkStatus(state: PeerLinkState.online, transport: channel.transport));
  }

  void _attach(PeerLinkChannel channel) {
    _channel = channel;
    _transportSub = channel.transports.listen((transport) {
      if (identical(_channel, channel)) _set(PeerLinkStatus(state: PeerLinkState.online, transport: transport));
    });
    _messageSub = channel.messages.listen((message) {
      if (!_incoming.isClosed) _incoming.add(message);
    });
    _commandSub = channel.commands.listen((event) {
      if (identical(_channel, channel) && !_commands.isClosed) _commands.add(event);
    });
    _settingsSub = channel.settings.listen((settings) {
      if (identical(_channel, channel) && !_settings.isClosed) _settings.add(settings);
    });
    _closedSub = channel.closed.listen((_) => unawaited(_lost(channel)));
    // 事件优先、pull 兜底：事件丢了也能从主机 outbox 补到消息，补到的再确认。
    _pullFailureLogged = false;
    _pullTimer?.cancel();
    _pullTimer = Timer.periodic(pullInterval, (_) => unawaited(_pull(channel)));
    unawaited(_pull(channel));
  }

  /// 补一轮消息并确认；拉失败只留一行日志，下一轮再试。
  Future<void> _pull(PeerLinkChannel channel) async {
    if (_pulling || !identical(_channel, channel)) return;
    _pulling = true;
    try {
      final messages = await channel.pullMessages();
      if (!identical(_channel, channel) || messages.isEmpty) return;
      logPeerLink('拉取补到 ${messages.length} 条消息');
      for (final message in messages) {
        if (!_incoming.isClosed) _incoming.add(message);
      }
      // 拉取不确认：等应用层执行完再 ack，主机队列不会因为进程中途被杀而丢消息。
    } on Object catch (error) {
      // 主机没实现 pull（旧版本）或连接刚好在抖：每次接入只留一行，不刷日志。
      if (!_pullFailureLogged) {
        _pullFailureLogged = true;
        logPeerLink('消息拉取失败：$error');
      }
    } finally {
      _pulling = false;
    }
  }

  Future<void> _lost(PeerLinkChannel channel) async {
    if (!identical(_channel, channel)) return;
    await _detach();
    _fail();
  }

  void _fail() {
    if (_disposed || !_started) {
      _set(const PeerLinkStatus());
      return;
    }
    logPeerLink('没接上电脑，${retryDelay.inSeconds}s 后重试');
    _set(PeerLinkStatus(state: _everOnline ? PeerLinkState.reconnecting : PeerLinkState.unavailable));
    _retry?.cancel();
    _retry = Timer(retryDelay, () => unawaited(_attempt()));
  }

  Future<void> _detach() async {
    final channel = _channel;
    _channel = null;
    _pullTimer?.cancel();
    _pullTimer = null;
    await _transportSub?.cancel();
    await _messageSub?.cancel();
    await _commandSub?.cancel();
    await _settingsSub?.cancel();
    await _closedSub?.cancel();
    _transportSub = null;
    _messageSub = null;
    _commandSub = null;
    _settingsSub = null;
    _closedSub = null;
    await channel?.close();
  }

  void _set(PeerLinkStatus next) {
    if (_status == next || _statuses.isClosed) return;
    _status = next;
    logPeerLink('状态 ${next.state.name} transport=${next.transport?.name ?? '-'}');
    _statuses.add(next);
  }
}

/// [PeerLinkChannel] over one live dsh_remote client: `awbot.*` RPCs on the
/// same Noise IK connection, messages from its protocol events.
///
/// The client is either the app's own relay connection (not owned: closing the
/// channel leaves it alone) or one this channel opened ([ownsClient]).
class DshRemotePeerLinkChannel implements PeerLinkChannel {
  DshRemotePeerLinkChannel._(this._client, this._carrier, {required this.ownsClient, this.peerId = '', this.timeout}) {
    logPeerLink('通道建立 host=${shortId(_carrier.hostId)} 连接=${ownsClient ? '自建' : '复用'}');
    _carrierSub = _carrier.states.listen(_onCarrierState);
    final live = _carrier.session;
    if (live != null) _listen(live);
    _sessionSub = _carrier.sessions.listen(_listen);
  }

  /// 这份客户端还不是一条活的 DSH Remote 连接时返回 null（管理器按不可用处理，
  /// HTTP 直连继续兜底）。
  static DshRemotePeerLinkChannel? attach(DshClient client, {bool ownsClient = false, String peerId = '', Duration? timeout}) {
    final carrier = client.remoteCarrier;
    if (carrier == null || carrier.isClosed || carrier.session == null) return null;
    return DshRemotePeerLinkChannel._(client, carrier, ownsClient: ownsClient, peerId: peerId, timeout: timeout);
  }

  /// RPC 期限；一帧消息远小于 dsh_client 的一轮执行。
  final Duration? timeout;

  /// 连接是本通道开的（关通道时一起关），而不是手机已有的那条。
  final bool ownsClient;

  /// 这台手机在主机直连台账里的编号：多台手机配对时主机据此归属消息来源。
  final String peerId;

  final DshClient _client;
  final remote.RemoteTunnelCarrier _carrier;

  final StreamController<PeerTransport?> _transports = StreamController.broadcast();
  final StreamController<DirectMessage> _messages = StreamController.broadcast();
  final StreamController<PeerCommandEvent> _commands = StreamController.broadcast();
  final StreamController<PeerLinkSettings> _settings = StreamController.broadcast();
  final StreamController<void> _closed = StreamController.broadcast();
  StreamSubscription<remote.RemoteConnectionState>? _carrierSub;
  StreamSubscription<remote.RemoteHostSession>? _sessionSub;
  StreamSubscription<remote.RemoteEvent>? _events;
  remote.RemoteHostSession? _session;

  /// 当前会话的配置轮询：会话建立时拉一次，之后每 20 秒再拉，主机晚注册/瞬时失败都能补上。
  Timer? _settingsTimer;
  int _sessionCount = 0;
  remote.RemoteConnectionPhase? _phase;
  PeerTransport? _transport;
  bool _ended = false;
  bool _disposed = false;

  @override
  PeerTransport? get transport => _transport;

  @override
  Stream<PeerTransport?> get transports => _transports.stream;

  @override
  Stream<DirectMessage> get messages => _messages.stream;

  @override
  Stream<PeerCommandEvent> get commands => _commands.stream;

  @override
  Stream<PeerLinkSettings> get settings => _settings.stream;

  @override
  Stream<void> get closed => _closed.stream;

  /// 拉一次电脑的配置（`awbot.settings.get`）。
  ///
  /// 拉不到不算连接失败：只留一行日志，连接与消息照旧。拿到非空配置时从这里
  /// 转出，[PeerLinkManager.settings] 再交给应用层。
  Future<PeerLinkSettings?> requestSettings() async {
    final session = _session;
    if (session == null || session.isClosed) {
      logPeerLink('配置拉取失败：连接不在');
      return null;
    }
    final Object? result;
    try {
      result = await session.rpc.call(peerSettingsMethod, null, timeout: timeout ?? const Duration(seconds: 15));
    } on remote.RemoteRpcException catch (error) {
      logPeerLink('配置拉取失败：${error.code} ${error.message}');
      return null;
    } on Object catch (error) {
      logPeerLink('配置拉取失败：$error');
      return null;
    }
    final settings = parsePeerLinkSettings(result);
    if (settings == null) {
      final answered = result is Map && result['ok'] == true;
      logPeerLink(answered ? '电脑没有可同步的配置' : '配置拉取失败：主机没有给出可用配置（${result.runtimeType}）');
      return null;
    }
    logPeerLink(
      '收到电脑配置 key=${settings.aipddApiKey.isEmpty ? '无' : '有'} '
      'model=${settings.model?.model ?? '无'}',
    );
    if (!_settings.isClosed) _settings.add(settings);
    return settings;
  }

  @override
  Future<void> sendMessage(String text) async {
    final session = _session;
    if (session == null || session.isClosed) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link has no live connection.');
    }
    final Object? result;
    try {
      result = await session.rpc.call(
        peerSendMethod,
        {'text': text, if (peerId.isNotEmpty) 'peerId': peerId},
        timeout: timeout ?? const Duration(seconds: 30),
      );
    } on remote.RemoteRpcException catch (error) {
      throw PeerLinkException(error.code, error.message);
    }
    if (result is! Map || result['ok'] != true) {
      throw const PeerLinkException('PEER_LINK_REFUSED', 'The host did not accept the message.');
    }
  }

  @override
  Future<void> reportTaskResult({String? taskId, required String status, String? text}) async {
    final session = _session;
    if (session == null || session.isClosed) return;
    await session.rpc.call(
      peerResultMethod,
      {'status': status, 'taskId': ?taskId, 'text': ?text, if (peerId.isNotEmpty) 'peerId': peerId},
      timeout: timeout ?? const Duration(seconds: 30),
    );
  }

  /// 提交一条指令给电脑执行（`awbot.command.submit`），受理即返回。
  @override
  Future<PeerCommandAccept> submitCommand({required String commandId, required String text, String? workspaceId}) async {
    final session = _session;
    if (session == null || session.isClosed) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link has no live connection.');
    }
    final Object? result;
    try {
      result = await session.rpc.call(
        peerCommandSubmitMethod,
        {'commandId': commandId, 'text': text, 'workspaceId': ?workspaceId, if (peerId.isNotEmpty) 'peerId': peerId},
        timeout: timeout ?? const Duration(seconds: 30),
      );
    } on remote.RemoteRpcException catch (error) {
      throw PeerLinkException(error.code, error.message);
    }
    if (result is! Map || result['ok'] != true) {
      throw const PeerLinkException('PEER_LINK_REFUSED', 'The host did not accept the command.');
    }
    final taskId = result['taskId'];
    if (taskId is! String || taskId.isEmpty) {
      throw const PeerLinkException('PEER_LINK_REFUSED', 'The host returned no task id for the command.');
    }
    final sessionId = result['sessionId'];
    return PeerCommandAccept(taskId: taskId, sessionId: sessionId is String ? sessionId : '');
  }

  @override
  Future<void> cancelCommand(String commandId) async {
    final session = _session;
    if (session == null || session.isClosed) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link has no live connection.');
    }
    final Object? result;
    try {
      result = await session.rpc.call(
        peerCommandCancelMethod,
        {'commandId': commandId, if (peerId.isNotEmpty) 'peerId': peerId},
        timeout: timeout ?? const Duration(seconds: 30),
      );
    } on remote.RemoteRpcException catch (error) {
      throw PeerLinkException(error.code, error.message);
    }
    if (result is! Map || result['ok'] != true) {
      throw const PeerLinkException('PEER_LINK_REFUSED', 'The host did not cancel the command.');
    }
  }

  @override
  Future<PeerCommandState> commandStatus(String commandId) async {
    final session = _session;
    if (session == null || session.isClosed) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link has no live connection.');
    }
    final Object? result;
    try {
      result = await session.rpc.call(
        peerCommandStatusMethod,
        {'commandId': commandId, if (peerId.isNotEmpty) 'peerId': peerId},
        timeout: timeout ?? const Duration(seconds: 15),
      );
    } on remote.RemoteRpcException catch (error) {
      throw PeerLinkException(error.code, error.message);
    }
    if (result is! Map || result['ok'] != true) {
      throw const PeerLinkException('PEER_LINK_REFUSED', 'The host returned no command state.');
    }
    final row = result;
    final status = AwBotCommandStatus.parse(row['status']);
    if (status == null) {
      throw const PeerLinkException('PEER_LINK_REFUSED', 'The host returned an unknown command status.');
    }
    String field(String name) => row[name] is String ? row[name] as String : '';
    return PeerCommandState(
      status: status,
      progress: field('progress'),
      result: field('result'),
      taskId: field('taskId'),
      sessionId: field('sessionId'),
    );
  }

  @override
  Future<List<AwBotWorkspace>> listWorkspaces() async {
    final result = await _read(peerWorkspaceListMethod, {if (peerId.isNotEmpty) 'peerId': peerId});
    return parseAwBotWorkspaces(result['workspaces']);
  }

  @override
  Future<List<AwBotSession>> listSessions({String? workspaceId, int? limit}) async {
    final result = await _read(peerSessionListMethod, {
      'workspaceId': ?workspaceId,
      'limit': ?limit,
      if (peerId.isNotEmpty) 'peerId': peerId,
    });
    return parseAwBotSessions(result['sessions']);
  }

  @override
  Future<AwBotTranscript> readTranscript({required String sessionId, int? limit}) async {
    final result = await _read(peerTranscriptMethod, {
      'sessionId': sessionId,
      'limit': ?limit,
      if (peerId.isNotEmpty) 'peerId': peerId,
    });
    final transcript = parseAwBotTranscript(result);
    if (transcript == null) {
      throw const PeerLinkException('PEER_LINK_REFUSED', 'The host returned no transcript.');
    }
    return transcript;
  }

  /// 只读 RPC 的收发：连接不在、主机报错或没给 `ok:true` 都交给调用方处理。
  Future<Map<String, Object?>> _read(String method, Map<String, Object?> args) async {
    final session = _session;
    if (session == null || session.isClosed) {
      throw const PeerLinkException('PEER_LINK_OFFLINE', 'The peer link has no live connection.');
    }
    final Object? result;
    try {
      result = await session.rpc.call(method, args, timeout: timeout ?? const Duration(seconds: 15));
    } on remote.RemoteRpcException catch (error) {
      throw PeerLinkException(error.code, error.message);
    }
    if (result is! Map || result['ok'] != true) {
      throw const PeerLinkException('PEER_LINK_REFUSED', 'The host did not return the requested content.');
    }
    return result.map((name, value) => MapEntry('$name', value));
  }

  @override
  Future<List<DirectMessage>> pullMessages({int limit = peerPullLimit}) async {
    final session = _session;
    if (session == null || session.isClosed) return const [];
    final result = await session.rpc.call(
      peerPullMethod,
      {'peerId': peerId, 'limit': limit},
      timeout: timeout ?? const Duration(seconds: 15),
    );
    if (result is! Map || result['ok'] != true) return const [];
    return parsePeerMessages(result['messages']);
  }

  @override
  Future<int> ackMessages(List<String> ids) async {
    if (ids.isEmpty) return 0;
    final session = _session;
    if (session == null || session.isClosed) return 0;
    final result = await session.rpc.call(
      peerAckMethod,
      {'ids': ids, if (peerId.isNotEmpty) 'peerId': peerId},
      timeout: timeout ?? const Duration(seconds: 15),
    );
    if (result is! Map || result['ok'] != true) return 0;
    final acked = result['acked'];
    return acked is num ? acked.toInt() : ids.length;
  }

  @override
  Future<void> reportTaskProgress({required String taskId, required String text}) async {
    final session = _session;
    if (session == null || session.isClosed) return;
    await session.rpc.call(
      peerProgressMethod,
      {'taskId': taskId, 'text': text, if (peerId.isNotEmpty) 'peerId': peerId},
      timeout: timeout ?? const Duration(seconds: 30),
    );
  }

  @override
  Future<void> close() async {
    if (_disposed) return;
    _disposed = true;
    logPeerLink('通道关闭 host=${shortId(_carrier.hostId)}');
    _settingsTimer?.cancel();
    _settingsTimer = null;
    await _events?.cancel();
    await _sessionSub?.cancel();
    await _carrierSub?.cancel();
    _events = null;
    _sessionSub = null;
    _carrierSub = null;
    _session = null;
    if (ownsClient) await _client.close();
    await _transports.close();
    await _messages.close();
    await _commands.close();
    await _settings.close();
    await _closed.close();
  }

  /// 连接落定（或换了一条）时接上它的 RPC 事件。
  void _listen(remote.RemoteHostSession session) {
    if (_disposed) return;
    unawaited(_events?.cancel());
    _session = session;
    _events = session.rpc.events.listen(_onEvent);
    logPeerLink('会话接入 #${++_sessionCount} host=${shortId(_carrier.hostId)} transport=${session.transport}');
    // 这一轮的通道掉了不算通道结束：dsh_remote 会带着新会话自己重连，
    // 新会话从 carrier.sessions 进来。彻底起不来由 carrier 的状态收尾。
    unawaited(
      session.rpc.done.then((_) {
        if (identical(_session, session)) {
          _events = null;
          logPeerLink('会话断开');
        }
      }),
    );
    _setTransport(peerTransportOf(session.transport));
    // 会话建立时拉一次电脑配置，之后定时补拉：主机扩展可能晚于连接注册，瞬时失败也能恢复。
    _settingsTimer?.cancel();
    unawaited(requestSettings());
    _settingsTimer = Timer.periodic(const Duration(seconds: 20), (_) {
      final live = _session;
      if (live == null || live.isClosed) return;
      unawaited(requestSettings());
    });
  }

  void _onCarrierState(remote.RemoteConnectionState state) {
    if (_phase != state.phase) {
      _phase = state.phase;
      final failure = state.failure;
      logPeerLink(
        '连接 ${state.phase.name} host=${shortId(state.hostId)} '
        'transport=${state.transport ?? '-'}${failure == null ? '' : ' 原因=${failure.code}'}',
      );
    }
    switch (state.phase) {
      case remote.RemoteConnectionPhase.connected:
        _setTransport(peerTransportOf(state.transport));
      case remote.RemoteConnectionPhase.connecting || remote.RemoteConnectionPhase.reconnecting:
        _setTransport(null);
      case remote.RemoteConnectionPhase.failed || remote.RemoteConnectionPhase.closed:
        _end();
    }
  }

  void _onEvent(remote.RemoteEvent event) {
    final data = event.data;
    if (data is! Map) return;
    switch (event.event) {
      case peerMessageEvent:
        final id = data['id'];
        final text = data['text'];
        if (id is! String || id.isEmpty || text is! String) return;
        final at = data['at'];
        if (!_messages.isClosed) _messages.add(DirectMessage(id: id, at: at is String ? at : '', text: text));
      case peerCommandProgressEvent:
        final commandId = data['commandId'];
        final text = data['text'];
        if (commandId is! String || commandId.isEmpty || text is! String || text.isEmpty) return;
        if (!_commands.isClosed) _commands.add(PeerCommandProgress(commandId, text));
      case peerCommandResultEvent:
        final commandId = data['commandId'];
        final status = AwBotCommandStatus.parse(data['status']);
        if (commandId is! String || commandId.isEmpty || status == null) return;
        final text = data['text'];
        final sessionId = data['sessionId'];
        if (!_commands.isClosed) {
          _commands.add(
            PeerCommandResult(
              commandId,
              status,
              text: text is String ? text : '',
              sessionId: sessionId is String ? sessionId : '',
            ),
          );
        }
    }
  }

  void _setTransport(PeerTransport? next) {
    if (_transport == next || _transports.isClosed) return;
    logPeerLink('数据面 ${_transport?.name ?? '-'} → ${next?.name ?? '-'}');
    _transport = next;
    _transports.add(next);
  }

  /// 通道到此为止；管理器会带着新的连接再试。
  void _end() {
    if (_ended || _closed.isClosed) return;
    _ended = true;
    logPeerLink('通道结束：连接不可用（host=${shortId(_carrier.hostId)}）');
    _closed.add(null);
  }
}

/// 两条通道（HTTP 直连收件箱与 PeerLink 事件）汇成一个入口：同一条消息按 id
/// 只交给执行器一次，执行串行（同一个引擎会话不并发）。
///
/// 连接在线时 HTTP 轮询会停，但断开那一刻可能已经有一轮在飞：正是这里挡住
/// 同一条消息被执行两次。
class HostMessageRunner {
  HostMessageRunner({required this.run, this.remember = 256});

  /// 执行一条消息（AWBot 的引擎执行器）。
  final Future<void> Function(DirectMessage message) run;

  /// 记住多少个 id；超了忘掉最老的。
  final int remember;

  final Set<String> _seen = <String>{};
  final List<DirectMessage> _queue = <DirectMessage>[];
  Completer<void>? _idle;
  bool _draining = false;
  bool _disposed = false;

  /// 去重后的新消息（调用方拿去更新界面列表）；重复的既不返回也不执行。
  List<DirectMessage> offer(Iterable<DirectMessage> incoming) {
    if (_disposed) return const [];
    final fresh = <DirectMessage>[];
    for (final message in incoming) {
      if (message.id.isNotEmpty) {
        if (!_seen.add(message.id)) continue;
        if (_seen.length > remember) _seen.remove(_seen.first);
      }
      fresh.add(message);
      _queue.add(message);
    }
    if (fresh.isNotEmpty) unawaited(_drain());
    return fresh;
  }

  /// 队列跑空时完成。
  Future<void> get idle {
    if (!_draining) return Future<void>.value();
    return (_idle ??= Completer<void>()).future;
  }

  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _queue.clear();
    _settleIdle();
  }

  Future<void> _drain() async {
    if (_draining) return;
    _draining = true;
    try {
      while (_queue.isNotEmpty && !_disposed) {
        final message = _queue.removeAt(0);
        try {
          await run(message);
        } on Object {
          // 执行出错由执行器自己提示；后面的消息照旧执行。
        }
      }
    } finally {
      _draining = false;
      _settleIdle();
    }
  }

  void _settleIdle() {
    final idle = _idle;
    _idle = null;
    if (idle != null && !idle.isCompleted) idle.complete();
  }
}
