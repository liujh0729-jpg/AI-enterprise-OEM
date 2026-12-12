// 直连电脑作为远程主机：DirectHostLink 用配对记录开一条直连通道，再用
// DshClient 跑 mux；取票失败、没有记录都如实报错，不冒充已连接。

import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/awbot/awbot_stores.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/remote/direct/direct_host_link.dart';
import 'package:dsh_app/remote/direct/tunnel_channel.dart';
import 'package:dsh_app/remote/link_status.dart';
import 'package:flutter_test/flutter_test.dart';

class _FakeChannel implements TunnelChannel {
  final _in = StreamController<String>();
  final _opened = Completer<void>()..complete();
  final List<Map<String, Object?>> sent = [];
  bool closed = false;

  void Function(Map<String, Object?> frame)? onSend;

  @override
  Stream<String> get messages => _in.stream;

  @override
  Future<void> get opened => _opened.future;

  @override
  bool get isOpen => !closed;

  @override
  Future<void> send(String text) async {
    final frame = (jsonDecode(text) as Map).map((key, value) => MapEntry('$key', value));
    sent.add(frame);
    onSend?.call(frame);
  }

  void receive(Map<String, Object?> frame) => _in.add(jsonEncode({'awbotTunnel': 1, ...frame}));

  @override
  Future<void> close() async {
    closed = true;
    // 没有订阅者的 StreamController.close() 永远不完成。
    unawaited(_in.close());
  }
}

DirectHostRecord _record() => const DirectHostRecord(
  hostId: 'host-a',
  name: 'A 电脑',
  endpoint: 'http://127.0.0.1:1',
  hostKey: 'host-key',
  localKey: 'local-key',
  peerId: 'peer-a',
  token: 'token-a',
  privateKey: 'private-a',
  pairedAt: '2026-12-12T00:00:00.000Z',
);

/// 通道一开就把 `$events` 的 ready 交回去，mux 因此连上。
void _answerReady(_FakeChannel channel) {
  channel.onSend = (frame) {
    if (frame['t'] != 'open') return;
    channel.receive({'t': 'opened', 'id': frame['id']});
    channel.receive({
      't': 'item',
      'id': frame['id'],
      'data': base64.encode(utf8.encode(jsonEncode({
        'type': 'ready',
        'clientId': 'c1',
        'host': {'home': '/w'},
      }))),
    });
  };
}

void main() {
  test('配对记录 → 直连通道 → 已连接', () async {
    final channel = _FakeChannel();
    _answerReady(channel);
    final link = DirectHostLink(
      hostId: 'host-a',
      resolveHost: () async => _record(),
      openChannel: (_) async => channel,
      fetchTicket: () async => 'ticket-test',
    );
    addTearDown(link.close);

    final client = await link.open();

    expect(channel.sent.first, {'awbotTunnel': 1, 't': 'auth', 'ticket': 'ticket-test'});
    expect(link.currentClient, same(client));
    expect(link.status.phase, HostLinkPhase.connected);
    expect(link.status.isConnected, isTrue);
  });

  test('取票失败：给出可读原因，停在 failed', () async {
    final channel = _FakeChannel();
    final link = DirectHostLink(
      hostId: 'host-a',
      resolveHost: () async => _record(),
      openChannel: (_) async => channel,
      fetchTicket: () async => throw StateError('主机没有 /direct/tunnel/ticket'),
      backoff: Backoff(initial: const Duration(milliseconds: 1), maxAttempts: 1),
    );
    addTearDown(link.close);

    await expectLater(link.open(), throwsA(isA<HostLinkError>()));

    expect(link.status.phase, HostLinkPhase.failed);
    expect(link.status.error?.kind, HostLinkErrorKind.tunnelFailed);
    expect(link.status.error?.message, appL10n.remoteDirectTunnelFailed);
    expect(link.status.error?.detail, contains('ticket'));
    expect(link.currentClient, isNull);
    expect(channel.closed, isTrue, reason: '取不到票就把通道收掉');
  });

  test('手机上没有这台电脑的记录：报「先配对」，不重试', () async {
    final link = DirectHostLink(
      hostId: 'host-gone',
      resolveHost: () async => null,
      backoff: Backoff(initial: const Duration(milliseconds: 1), maxAttempts: 1),
    );
    addTearDown(link.close);

    await expectLater(link.open(), throwsA(isA<HostLinkError>()));

    expect(link.status.phase, HostLinkPhase.failed);
    expect(link.status.error?.message, appL10n.awbotDirectMissing);
    expect(link.status.error?.retryable, isFalse);
  });
}