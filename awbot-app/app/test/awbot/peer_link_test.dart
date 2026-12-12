import 'dart:async';

import 'package:dsh_app/awbot/awbot_browse.dart';
import 'package:dsh_app/awbot/awbot_command.dart';
import 'package:dsh_app/awbot/direct_link.dart';
import 'package:dsh_app/link/peer_link.dart';
import 'package:flutter_test/flutter_test.dart';

/// 一条脚本化的 PeerLink 通道：测试自己决定什么时候上线、发消息、掉线。
class _FakeChannel implements PeerLinkChannel {
  _FakeChannel({this.transport = PeerTransport.lan});

  final StreamController<PeerTransport?> _transports = StreamController.broadcast();
  final StreamController<DirectMessage> _messages = StreamController.broadcast();
  final StreamController<PeerCommandEvent> _commands = StreamController.broadcast();
  final StreamController<PeerLinkSettings> _settings = StreamController.broadcast();
  final StreamController<void> _closed = StreamController.broadcast();

  /// 发出去的消息与上报的任务结果，按顺序。
  final List<String> sent = [];
  final List<({String? taskId, String status})> results = [];
  final List<({String taskId, String text})> progress = [];
  final List<({String commandId, String text, String? workspaceId})> submitted = [];
  final List<String> canceled = [];
  final List<List<String>> acks = [];

  /// 下一次 pull 要交回的消息（交出后清空，模拟主机队列不被 pull 清空）。
  final List<DirectMessage> pending = [];

  /// 设上之后发送失败（模拟连接中途掉了）。
  Object? sendError;

  /// 设上之后提交失败。
  Object? submitError;
  bool closedByManager = false;

  @override
  PeerTransport? transport;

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

  @override
  Future<void> sendMessage(String text) async {
    if (sendError case final error?) throw error;
    sent.add(text);
  }

  @override
  Future<PeerCommandAccept> submitCommand({
    required String commandId,
    required String text,
    String? workspaceId,
  }) async {
    if (submitError case final error?) throw error;
    submitted.add((commandId: commandId, text: text, workspaceId: workspaceId));
    return PeerCommandAccept(taskId: 'task-$commandId', sessionId: 'sess-1');
  }

  @override
  Future<void> cancelCommand(String commandId) async => canceled.add(commandId);

  /// 下一次 `awbot.command.status` 交回的快照。
  PeerCommandState commandState = const PeerCommandState(
    status: AwBotCommandStatus.running,
    progress: '正在执行',
    taskId: 'task-ph-1',
  );

  @override
  Future<PeerCommandState> commandStatus(String commandId) async => commandState;

  @override
  Future<List<DirectMessage>> pullMessages({int limit = peerPullLimit}) async {
    final delivered = List<DirectMessage>.of(pending);
    pending.clear();
    return delivered;
  }

  @override
  Future<int> ackMessages(List<String> ids) async {
    acks.add(ids);
    return ids.length;
  }

  @override
  Future<void> reportTaskProgress({required String taskId, required String text}) async {
    progress.add((taskId: taskId, text: text));
  }

  @override
  Future<void> reportTaskResult({String? taskId, required String status, String? text}) async {
    results.add((taskId: taskId, status: status));
  }

  /// 只读镜像这一侧要交回的内容，以及收到过的入参。
  List<AwBotWorkspace> workspaceRows = const [];
  List<AwBotSession> sessionRows = const [];
  AwBotTranscript transcriptResult = const AwBotTranscript(sessionId: 'sess-1');
  final List<({String? workspaceId, int? limit})> sessionQueries = [];
  final List<({String sessionId, int? limit})> transcriptQueries = [];

  @override
  Future<List<AwBotWorkspace>> listWorkspaces() async => workspaceRows;

  @override
  Future<List<AwBotSession>> listSessions({String? workspaceId, int? limit}) async {
    sessionQueries.add((workspaceId: workspaceId, limit: limit));
    return sessionRows;
  }

  @override
  Future<AwBotTranscript> readTranscript({required String sessionId, int? limit}) async {
    transcriptQueries.add((sessionId: sessionId, limit: limit));
    return transcriptResult;
  }

  @override
  Future<void> close() async {
    closedByManager = true;
    for (final controller in [_transports, _messages, _commands, _settings, _closed]) {
      if (!controller.isClosed) await controller.close();
    }
  }

  void setTransport(PeerTransport? next) {
    transport = next;
    if (!_transports.isClosed) _transports.add(next);
  }

  void receive(String id, String text) {
    if (!_messages.isClosed) _messages.add(DirectMessage(id: id, at: '', text: text));
  }

  void emitCommand(PeerCommandEvent event) {
    if (!_commands.isClosed) _commands.add(event);
  }

  void deliverSettings(PeerLinkSettings settings) {
    if (!_settings.isClosed) _settings.add(settings);
  }

  void drop() {
    if (!_closed.isClosed) _closed.add(null);
  }
}

class _FakePeer implements PeerSender {
  _FakePeer({required this.isOnline, this.error});

  @override
  final bool isOnline;
  final Object? error;
  final List<String> sent = [];

  @override
  Future<void> sendMessage(String text) async {
    if (error case final error?) throw error;
    sent.add(text);
  }
}

void main() {
  group('PeerLinkManager', () {
    test('没有中继主机时按不可用处理，HTTP 直连继续兜底', () async {
      final peer = PeerLinkManager(connector: () async => null, retryDelay: const Duration(minutes: 1));
      addTearDown(peer.dispose);
      await peer.start();
      expect(peer.status.state, PeerLinkState.unavailable);
      expect(peer.isOnline, isFalse);
      await expectLater(peer.sendMessage('hi'), throwsA(isA<PeerLinkException>()));
    });

    test('接上后在线并带数据面，数据面变化跟着走', () async {
      final channel = _FakeChannel(transport: PeerTransport.lan);
      final peer = PeerLinkManager(connector: () async => channel);
      addTearDown(peer.dispose);
      final statuses = <PeerLinkStatus>[];
      peer.statuses.listen(statuses.add);

      await peer.start();
      expect(peer.status, const PeerLinkStatus(state: PeerLinkState.online, transport: PeerTransport.lan));

      channel.setTransport(PeerTransport.relay);
      await pumpEventQueue();
      expect(peer.status, const PeerLinkStatus(state: PeerLinkState.online, transport: PeerTransport.relay));
      expect(statuses.first.state, PeerLinkState.connecting);
    });

    test('通道掉了转重连，下一条通道接上后恢复在线', () async {
      final first = _FakeChannel();
      final second = _FakeChannel(transport: PeerTransport.turn);
      final channels = <PeerLinkChannel>[first, second];
      var opens = 0;
      final peer = PeerLinkManager(
        connector: () async => opens < channels.length ? channels[opens++] : null,
        retryDelay: const Duration(milliseconds: 10),
      );
      addTearDown(peer.dispose);
      await peer.start();
      expect(peer.isOnline, isTrue);

      first.drop();
      await pumpEventQueue();
      expect(peer.status.state, PeerLinkState.reconnecting);

      await Future<void>.delayed(const Duration(milliseconds: 40));
      expect(peer.status, const PeerLinkStatus(state: PeerLinkState.online, transport: PeerTransport.turn));
      expect(first.closedByManager, isTrue, reason: '旧通道被关掉');
    });

    test('入站消息按文本转出，发送走当前通道', () async {
      final channel = _FakeChannel();
      final peer = PeerLinkManager(connector: () async => channel);
      addTearDown(peer.dispose);
      final texts = <String>[];
      final ids = <String>[];
      peer.incomingText.listen(texts.add);
      peer.incoming.listen((message) => ids.add(message.id));
      await peer.start();

      channel.receive('m-1', '打开灯');
      await peer.sendMessage('收到');
      await peer.reportTaskResult(taskId: 'm-1', status: 'failed');
      await pumpEventQueue();

      expect(ids, ['m-1']);
      expect(texts, ['打开灯']);
      expect(channel.sent, ['收到']);
      expect(channel.results, [(taskId: 'm-1', status: 'failed')]);
    });

    test('提交指令走通道，受理应答带回任务号；取消也走通道', () async {
      final channel = _FakeChannel();
      final peer = PeerLinkManager(connector: () async => channel, pullInterval: const Duration(minutes: 1));
      addTearDown(peer.dispose);
      await peer.start();

      final accepted = await peer.submitCommand(commandId: 'ph-1-abcdef', text: '打开小红书');
      await peer.cancelCommand('ph-1-abcdef');

      expect(accepted.taskId, 'task-ph-1-abcdef');
      expect(accepted.sessionId, 'sess-1');
      expect(channel.submitted.single, (commandId: 'ph-1-abcdef', text: '打开小红书', workspaceId: null));
      expect(channel.canceled, ['ph-1-abcdef']);
    });

    test('不在线时提交与取消都抛 PEER_LINK_OFFLINE，交给直连兜底', () async {
      final peer = PeerLinkManager(connector: () async => null, retryDelay: const Duration(minutes: 1));
      addTearDown(peer.dispose);
      await peer.start();

      await expectLater(
        peer.submitCommand(commandId: 'ph-1-abcdef', text: 'x'),
        throwsA(isA<PeerLinkException>().having((error) => error.code, 'code', 'PEER_LINK_OFFLINE')),
      );
      await expectLater(peer.cancelCommand('ph-1-abcdef'), throwsA(isA<PeerLinkException>()));
    });

    test('指令状态可经连接补查，离线时抛 PEER_LINK_OFFLINE', () async {
      final channel = _FakeChannel();
      final peer = PeerLinkManager(connector: () async => channel, pullInterval: const Duration(minutes: 1));
      addTearDown(peer.dispose);
      await peer.start();

      final state = await peer.commandStatus('ph-1-abcdef');
      expect(state.status, AwBotCommandStatus.running);
      expect(state.progress, '正在执行');

      await peer.stop();
      await expectLater(peer.commandStatus('ph-1-abcdef'), throwsA(isA<PeerLinkException>()));
    });

    test('只读镜像走通道：工作区、会话与文本记录连同入参一起转出', () async {
      final channel = _FakeChannel()
        ..workspaceRows = const [AwBotWorkspace(id: 'ws-1', title: '工位', path: '/home/me/work')]
        ..sessionRows = [
          AwBotSession(id: 's-1', title: '整理待办', createdAt: DateTime.fromMillisecondsSinceEpoch(1767312000000)),
        ]
        ..transcriptResult = const AwBotTranscript(
          sessionId: 's-1',
          title: '整理待办',
          messages: [AwBotTranscriptMessage(role: 'user', text: '整理一下今天的待办')],
        );
      final peer = PeerLinkManager(connector: () async => channel, pullInterval: const Duration(minutes: 1));
      addTearDown(peer.dispose);
      await peer.start();

      final workspaces = await peer.listWorkspaces();
      final sessions = await peer.listSessions(workspaceId: 'ws-1', limit: 20);
      final transcript = await peer.readTranscript(sessionId: 's-1', limit: 50);

      expect(workspaces.single.id, 'ws-1');
      expect(workspaces.single.label, '工位');
      expect(workspaces.single.path, '/home/me/work');
      expect(channel.sessionQueries.single, (workspaceId: 'ws-1', limit: 20));
      expect(sessions.single.createdAt, DateTime.fromMillisecondsSinceEpoch(1767312000000));
      expect(channel.transcriptQueries.single, (sessionId: 's-1', limit: 50));
      expect(transcript.title, '整理待办');
      expect(transcript.messages.single.text, '整理一下今天的待办');
    });

    test('不在线时三个只读请求都抛 PEER_LINK_OFFLINE，交给直连兜底', () async {
      final peer = PeerLinkManager(connector: () async => null, retryDelay: const Duration(minutes: 1));
      addTearDown(peer.dispose);
      await peer.start();

      Matcher offline() => throwsA(isA<PeerLinkException>().having((error) => error.code, 'code', 'PEER_LINK_OFFLINE'));
      await expectLater(peer.listWorkspaces(), offline());
      await expectLater(peer.listSessions(), offline());
      await expectLater(peer.readTranscript(sessionId: 's-1'), offline());
    });

    test('电脑的进度与终态按 commandId 转出', () async {
      final channel = _FakeChannel();
      final peer = PeerLinkManager(connector: () async => channel, pullInterval: const Duration(minutes: 1));
      addTearDown(peer.dispose);
      final events = <PeerCommandEvent>[];
      peer.commands.listen(events.add);
      await peer.start();

      channel.emitCommand(const PeerCommandProgress('ph-1-abcdef', '正在打开'));
      channel.emitCommand(
        const PeerCommandResult('ph-1-abcdef', AwBotCommandStatus.done, text: '已打开', sessionId: 'sess-1'),
      );
      await pumpEventQueue();

      expect(events, hasLength(2));
      expect(events.first, isA<PeerCommandProgress>());
      expect((events.first as PeerCommandProgress).text, '正在打开');
      final result = events.last as PeerCommandResult;
      expect(result.status, AwBotCommandStatus.done);
      expect(result.text, '已打开');
      expect(result.sessionId, 'sess-1');
    });

    test('连接在线时每轮 pull 补消息，执行完才确认', () async {
      final channel = _FakeChannel();
      final peer = PeerLinkManager(connector: () async => channel, pullInterval: const Duration(milliseconds: 20));
      addTearDown(peer.dispose);
      final ids = <String>[];
      peer.incoming.listen((message) => ids.add(message.id));
      await peer.start();

      channel.pending.add(const DirectMessage(id: 'm-9', at: 't', text: '事件丢了这一条'));
      await Future<void>.delayed(const Duration(milliseconds: 80));

      expect(ids, contains('m-9'));
      // 拉取不提前确认：进程中途被杀时主机还会重投。
      expect(channel.acks.expand((confirmed) => confirmed), isNot(contains('m-9')));
      await peer.ackMessages(['m-9']);
      expect(channel.acks.expand((confirmed) => confirmed), contains('m-9'));
    });

    test('上报进度与结果；连接停掉之后不再报', () async {
      final channel = _FakeChannel();
      final peer = PeerLinkManager(connector: () async => channel, pullInterval: const Duration(minutes: 1));
      addTearDown(peer.dispose);
      await peer.start();

      await peer.reportTaskProgress(taskId: 'm-1', text: '正在执行');
      await peer.reportTaskResult(taskId: 'm-1', status: 'blocked', text: '等待确认');
      expect(channel.progress.single, (taskId: 'm-1', text: '正在执行'));
      expect(channel.results, [(taskId: 'm-1', status: 'blocked')]);

      await peer.stop();
      await peer.reportTaskProgress(taskId: 'm-1', text: '不再报');
      expect(channel.progress, hasLength(1));
    });

    test('通道送来的电脑设置原样转出', () async {
      final channel = _FakeChannel();
      final peer = PeerLinkManager(connector: () async => channel);
      addTearDown(peer.dispose);
      final received = <PeerLinkSettings>[];
      peer.settings.listen(received.add);
      await peer.start();

      channel.deliverSettings(const PeerLinkSettings(aipddApiKey: 'sk-phone'));
      await pumpEventQueue();

      expect(received.single.aipddApiKey, 'sk-phone');
    });

    test('stop 之后回到不可用', () async {
      final channel = _FakeChannel();
      final peer = PeerLinkManager(connector: () async => channel);
      addTearDown(peer.dispose);
      await peer.start();
      await peer.stop();
      expect(peer.status.state, PeerLinkState.unavailable);
      expect(channel.closedByManager, isTrue);
    });
  });

  group('sendWithPeerFallback', () {
    test('连接在线走连接', () async {
      final peer = _FakePeer(isOnline: true);
      var fallbacks = 0;
      final used = await sendWithPeerFallback(peer: peer, text: '回复', fallback: () async => fallbacks++);
      expect(used, isTrue);
      expect(peer.sent, ['回复']);
      expect(fallbacks, 0);
    });

    test('连接不在线或发送失败时回落 HTTP 直连', () async {
      var fallbacks = 0;
      Future<void> fallback() async => fallbacks++;

      final offline = _FakePeer(isOnline: false);
      expect(await sendWithPeerFallback(peer: offline, text: 'a', fallback: fallback), isFalse);
      expect(offline.sent, isEmpty);

      final failing = _FakePeer(isOnline: true, error: const PeerLinkException('PEER_LINK_OFFLINE', 'gone'));
      expect(await sendWithPeerFallback(peer: failing, text: 'b', fallback: fallback), isFalse);
      expect(fallbacks, 2);
    });
  });

  group('HostMessageRunner', () {
    test('同一条消息经 HTTP 与事件各来一次，只执行一次', () async {
      final ran = <String>[];
      final runner = HostMessageRunner(run: (message) async => ran.add(message.id));
      addTearDown(runner.dispose);

      final viaHttp = runner.offer([const DirectMessage(id: 'm-1', at: 't1', text: '你好')]);
      final viaEvent = runner.offer([
        const DirectMessage(id: 'm-1', at: 't1', text: '你好'),
        const DirectMessage(id: 'm-2', at: 't2', text: '再来'),
      ]);
      await runner.idle;

      expect(viaHttp.map((m) => m.id), ['m-1']);
      expect(viaEvent.map((m) => m.id), ['m-2']);
      expect(ran, ['m-1', 'm-2']);
    });

    test('执行串行：前一条没跑完不开始下一条', () async {
      final gate = Completer<void>();
      final order = <String>[];
      final runner = HostMessageRunner(
        run: (message) async {
          order.add('start:${message.id}');
          if (message.id == 'a') await gate.future;
          order.add('end:${message.id}');
        },
      );
      addTearDown(runner.dispose);

      runner.offer([const DirectMessage(id: 'a', at: '', text: '1'), const DirectMessage(id: 'b', at: '', text: '2')]);
      await pumpEventQueue();
      expect(order, ['start:a']);

      gate.complete();
      await runner.idle;
      expect(order, ['start:a', 'end:a', 'start:b', 'end:b']);
    });

    test('执行出错不影响后面的消息', () async {
      final ran = <String>[];
      final runner = HostMessageRunner(
        run: (message) async {
          if (message.id == 'boom') throw StateError('engine down');
          ran.add(message.id);
        },
      );
      addTearDown(runner.dispose);

      runner.offer([
        const DirectMessage(id: 'boom', at: '', text: ''),
        const DirectMessage(id: 'ok', at: '', text: ''),
      ]);
      await runner.idle;
      expect(ran, ['ok']);
    });
  });

  test('数据面用语与 dsh_remote 的 transport 一致', () {
    expect(peerTransportOf('lan'), PeerTransport.lan);
    expect(peerTransportOf('p2p'), PeerTransport.p2p);
    expect(peerTransportOf('turn'), PeerTransport.turn);
    expect(peerTransportOf('relay'), PeerTransport.relay);
    expect(peerTransportOf(null), isNull);
    expect(peerTransportOf('quic'), isNull);
  });

  group('parsePeerMessages', () {
    test('只认有 id 与文本的对象条目', () {
      final messages = parsePeerMessages([
        {'id': 'a', 'at': 't1', 'text': '一'},
        {'id': '', 'text': '二'},
        {'id': 'c', 'text': 3},
        'x',
      ]);
      expect(messages.map((message) => message.id), ['a']);
      expect(messages.single.at, 't1');
      expect(parsePeerMessages(null), isEmpty);
      expect(parsePeerMessages(const <Object?>[]), isEmpty);
    });
  });

  group('只读镜像解析', () {
    test('工作区：缺 id 丢弃，标题与路径类型不对按空串', () {
      final rows = parseAwBotWorkspaces([
        {'id': 'ws-1', 'title': '工位', 'path': '/home/me/work'},
        {'id': '', 'title': '没有 id'},
        {'id': 'ws-3', 'title': 7},
        'x',
      ]);
      expect(rows.map((row) => row.id), ['ws-1', 'ws-3']);
      expect(rows.first.label, '工位');
      expect(rows.first.path, '/home/me/work');
      expect(rows.last.title, '');
      expect(rows.last.label, 'ws-3');
      expect(parseAwBotWorkspaces(null), isEmpty);
    });

    test('会话：缺 id 丢弃，顺序按电脑给的（最近在前），时间认 Unix 毫秒', () {
      final rows = parseAwBotSessions([
        {'id': 's-1', 'title': '整理待办', 'createdAt': 1767312000000},
        {'title': '没有 id'},
        {'id': 's-2', 'createdAt': '2026-01-02T00:00:00Z'},
        {'id': 's-3', 'createdAt': 'oops'},
        null,
      ]);
      expect(rows.map((row) => row.id), ['s-1', 's-2', 's-3']);
      expect(rows.first.createdAt, DateTime.fromMillisecondsSinceEpoch(1767312000000));
      expect(rows[1].createdAt, DateTime.parse('2026-01-02T00:00:00Z'));
      expect(rows.last.createdAt, isNull, reason: '读不懂的时间按没有时间处理');
      expect(rows.last.label, 's-3');
      expect(parseAwBotSessions('s-1'), isEmpty);
    });

    test('记录：缺 session.id 整份丢弃，单条消息缺角色或文本就跳过', () {
      final transcript = parseAwBotTranscript({
        'session': {'id': 's-1', 'title': '整理待办'},
        'messages': [
          {'role': 'user', 'text': '整理一下今天的待办'},
          {'role': 'assistant'},
          {'text': '没有角色'},
          'x',
        ],
      });
      expect(transcript!.sessionId, 's-1');
      expect(transcript.title, '整理待办');
      expect(transcript.messages.single.role, 'user');
      expect(
        parseAwBotTranscript({
          'session': {'title': '没有 id'},
        }),
        isNull,
      );
      expect(parseAwBotTranscript(null), isNull);
    });

    test('只读 RPC 名称与方案 §3.2 逐字一致', () {
      expect(peerWorkspaceListMethod, 'awbot.workspace.list');
      expect(peerSessionListMethod, 'awbot.session.list');
      expect(peerTranscriptMethod, 'awbot.session.transcript');
    });
  });

  group('指令契约', () {
    test('状态闭集与线上用语一一对应，终态只有三个', () {
      expect(AwBotCommandStatus.values.map((status) => status.wire), [
        'queued',
        'running',
        'blocked',
        'done',
        'failed',
        'canceled',
      ]);
      expect(AwBotCommandStatus.values.where((status) => status.terminal), [
        AwBotCommandStatus.done,
        AwBotCommandStatus.failed,
        AwBotCommandStatus.canceled,
      ]);
      expect(AwBotCommandStatus.parse('blocked'), AwBotCommandStatus.blocked);
      expect(AwBotCommandStatus.parse('exploded'), isNull);
      expect(AwBotCommandStatus.parse(null), isNull);
    });

    test(r'指令 id 落在 ^[A-Za-z0-9._-]{8,64}$ 里，长度与字符集都校验', () {
      final id = newAwBotCommandId();
      expect(isAwBotCommandId(id), isTrue, reason: id);
      expect(id.length, lessThanOrEqualTo(64));
      expect(RegExp(r'^[A-Za-z0-9._-]{8,64}$').hasMatch(id), isTrue);
      expect(isAwBotCommandId('short'), isFalse);
      expect(isAwBotCommandId('a' * 65), isFalse);
      expect(isAwBotCommandId('bad id with space'), isFalse);
    });

    test('进度只带最近的一段文本', () {
      expect(awbotProgressTail('把这句话交给电脑'), '把这句话交给电脑');
      expect(awbotProgressTail('长' * 300).startsWith('…'), isTrue);
      expect(awbotProgressTail('  '), '');
    });
  });
}
