// 直连隧道的帧映射：auth、一元 req/res、流 open/op/item/end、心跳，都在一个
// 内存双工通道上验证，不依赖真实网络与 WebRTC。

import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/remote/direct/direct_tunnel_carrier.dart';
import 'package:dsh_app/remote/direct/tunnel_channel.dart';
import 'package:dsh_client/dsh_client.dart';
import 'package:flutter_test/flutter_test.dart';

/// 内存双工通道：发出的帧按 JSON 记下来并回调 [onSend]，测试可以主动塞入帧。
class _FakeChannel implements TunnelChannel {
  _FakeChannel({bool opens = true}) {
    if (opens) {
      _opened.complete();
    } else {
      _opened.completeError(StateError('ICE 协商失败'));
      // carrier 会 await opened；这里再挂一个监听，免得未处理的错误打断测试。
      unawaited(_opened.future.catchError((Object _) {}));
    }
  }

  final _in = StreamController<String>();
  final _opened = Completer<void>();
  final List<Map<String, Object?>> sent = [];
  bool closed = false;

  void Function(Map<String, Object?> frame)? onSend;

  @override
  Stream<String> get messages => _in.stream;

  @override
  Future<void> get opened => _opened.future;

  @override
  bool get isOpen => _opened.isCompleted && !closed;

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
    // 没有订阅者的 StreamController.close() 永远不完成：这里只关不等。
    unawaited(_in.close());
  }
}

DirectTunnelCarrier _carrier(
  _FakeChannel channel, {
  Future<String> Function()? fetchTicket,
  Duration ping = const Duration(seconds: 15),
}) => DirectTunnelCarrier(
  hostId: 'host-a',
  openChannel: () async => channel,
  fetchTicket: fetchTicket ?? () async => 'ticket-1',
  pingInterval: ping,
);

Map<String, Object?> _decodeBody(Map<String, Object?> frame) =>
    (jsonDecode(utf8.decode(base64Decode('${frame['body']}'))) as Map).map((key, value) => MapEntry('$key', value));

Map<String, Object?> _response(Map<String, Object?> request, Map<String, Object?> envelope) => {
  't': 'res',
  'id': request['id'],
  'status': 200,
  'headers': const {'content-type': 'application/json'},
  'body': base64.encode(utf8.encode(jsonEncode(envelope))),
};

/// 一元应答的信封：把请求里的 rpcId 原样带回。
Map<String, Object?> _okEnvelope(Map<String, Object?> request, Object? value) => {
  'type': 'server-response',
  'rpcId': _decodeBody(request)['rpcId'],
  'result': {'ok': true, 'value': value},
};

void main() {
  test('openLink 先发 auth，票据原样带过去', () async {
    final channel = _FakeChannel();
    final carrier = _carrier(channel);
    addTearDown(carrier.close);

    await carrier.openLink(const MuxOptions());

    expect(channel.sent.single, {'awbotTunnel': 1, 't': 'auth', 'ticket': 'ticket-1'});
  });

  test('取票失败：明确报错，不当成已连接', () async {
    final channel = _FakeChannel();
    final carrier = _carrier(channel, fetchTicket: () async => throw StateError('主机没有 /direct/tunnel/ticket'));
    addTearDown(carrier.close);

    await expectLater(carrier.openLink(const MuxOptions()), throwsA(isA<DshTransportException>()));
    expect(channel.closed, isTrue, reason: '取不到票就把通道收掉');
    expect(carrier.link, isNull);
    expect(() => carrier.call('session/list', const {}), throwsA(isA<DshTransportException>()));
  });

  test('数据通道没打开：明确报错', () async {
    final channel = _FakeChannel(opens: false);
    final carrier = _carrier(channel);
    addTearDown(carrier.close);

    await expectLater(carrier.openLink(const MuxOptions()), throwsA(isA<DshTransportException>()));
    expect(channel.closed, isTrue);
  });

  test('一元：req 走 /api/<endpoint>，res 解回 RpcOk', () async {
    final channel = _FakeChannel();
    final carrier = _carrier(channel);
    addTearDown(carrier.close);
    final link = await carrier.openLink(const MuxOptions());
    link.start(onFrame: (_) {}, onLost: (_, _) {});
    channel.onSend = (frame) {
      if (frame['t'] == 'req') channel.receive(_response(frame, _okEnvelope(frame, {'sessions': ['s1']})));
    };

    final result = await carrier.call('session/list', const {'_request': {}});

    final request = channel.sent.firstWhere((frame) => frame['t'] == 'req');
    expect(request['method'], 'POST');
    expect(request['path'], '/api/session/list');
    final envelope = _decodeBody(request);
    expect(envelope['type'], 'client-request');
    expect(envelope['method'], 'session/list');
    expect(envelope['payload'], {
      'args': {'_request': <String, Object?>{}},
    });
    expect(result, isA<RpcOk>());
    expect((result as RpcOk).value, {
      'sessions': ['s1'],
    });
  });

  test('一元：Host 拒绝的 ok:false 原样变成 RpcError', () async {
    final channel = _FakeChannel();
    final carrier = _carrier(channel);
    addTearDown(carrier.close);
    final link = await carrier.openLink(const MuxOptions());
    link.start(onFrame: (_) {}, onLost: (_, _) {});
    channel.onSend = (frame) {
      if (frame['t'] != 'req') return;
      channel.receive(
        _response(frame, {
          'type': 'server-response',
          'rpcId': _decodeBody(frame)['rpcId'],
          'result': {
            'ok': false,
            'error': {'code': 'session/not-found', 'message': '没有这条会话', 'details': const <String, Object?>{}},
          },
        }),
      );
    };

    final result = await carrier.call('session/page', const {});

    expect(result, isA<RpcError>());
    expect((result as RpcError).error.code, 'session/not-found');
  });

  test('一元：非 200 状态与 err 帧都按 HTTP 状态报错', () async {
    final channel = _FakeChannel();
    final carrier = _carrier(channel);
    addTearDown(carrier.close);
    final link = await carrier.openLink(const MuxOptions());
    link.start(onFrame: (_) {}, onLost: (_, _) {});
    channel.onSend = (frame) {
      if (frame['t'] != 'req') return;
      channel.receive({'t': 'res', 'id': frame['id'], 'status': 415, 'headers': const <String, Object?>{}, 'body': ''});
    };

    await expectLater(
      carrier.call('session/list', const {}),
      throwsA(isA<DshHttpException>().having((error) => error.statusCode, 'statusCode', 415)),
    );

    channel.onSend = (frame) {
      if (frame['t'] != 'req') return;
      channel.receive({'t': 'err', 'id': frame['id'], 'status': 409, 'code': 'TICKET_CONSUMED'});
    };
    await expectLater(
      carrier.call('session/list', const {}),
      throwsA(isA<DshHttpException>().having((error) => error.statusCode, 'statusCode', 409)),
    );
  });

  test(r'mux 的 $events 与普通流照 mux 词汇映射', () async {
    final channel = _FakeChannel();
    final carrier = _carrier(channel);
    addTearDown(carrier.close);
    final paths = <String>[];
    final payloads = <Map<String, Object?>>[];
    channel.onSend = (frame) {
      if (frame['t'] != 'open') return;
      paths.add('${frame['path']}');
      payloads.add((frame['payload'] as Map).map((key, value) => MapEntry('$key', value)));
      channel.receive({'t': 'opened', 'id': frame['id']});
      if (paths.last == r'$events') {
        channel.receive({
          't': 'item',
          'id': frame['id'],
          'data': base64.encode(utf8.encode(jsonEncode({
            'type': 'ready',
            'clientId': 'c1',
            'host': {'home': '/w'},
          }))),
        });
      } else {
        channel.receive({
          't': 'item',
          'id': frame['id'],
          'data': base64.encode(utf8.encode(jsonEncode({'type': 'delta', 'text': '你'}))),
        });
        channel.receive({'t': 'end', 'id': frame['id']});
      }
    };
    final mux = DshMux(carrier);
    addTearDown(mux.close);

    final generation = await mux.ready(timeout: const Duration(seconds: 5));
    expect(generation.clientId, 'c1');
    expect(paths, [r'$events']);
    expect(payloads.single, {'args': <String, Object?>{}});

    final stream = mux.open('session/follow', const {'request': {}});
    final items = await stream.items.toList();
    expect(items.single, {'type': 'delta', 'text': '你'});
    expect(paths.last, 'session/follow');
    expect(payloads.last, {
      'args': {
        'request': <String, Object?>{},
      },
    });
  });

  test('上行与取消：op / end / cancel 各发一帧', () async {
    final channel = _FakeChannel();
    final carrier = _carrier(channel);
    addTearDown(carrier.close);
    final link = await carrier.openLink(const MuxOptions());
    final frames = <Map<String, Object?>>[];
    link.start(onFrame: frames.add, onLost: (_, _) {});

    link.open('s1', 'workspaceFiles/changes', const {'args': {}});
    link.sendItem('s1', {'hello': true});
    link.endUplink('s1');
    link.cancel('s1');

    expect(
      [for (final frame in channel.sent.skip(1)) '${frame['t']}:${frame['id']}'],
      ['open:s1', 'op:s1', 'end:s1', 'cancel:s1'],
    );
    expect(jsonDecode(utf8.decode(base64Decode('${channel.sent[2]['data']}'))), {'hello': true});
  });

  test('隧道帧与 AWBot 消息分得开', () {
    expect(isDirectTunnelFrame('{"awbotTunnel":1,"t":"item","id":"s"}'), isTrue);
    expect(isDirectTunnelFrame('{"text":"电脑发来的一句话"}'), isFalse);
    expect(isDirectTunnelFrame('不是 JSON'), isFalse);
    expect(isDirectTunnelFrame('{"awbotTunnel":2,"t":"item"}'), isFalse, reason: '别的版本不认');
  });

  test('借来的通道：关链路不会关掉 AWBot 的消息通道', () async {
    final owned = _FakeChannel();
    await BorrowedTunnelChannel(owned).close();
    expect(owned.closed, isFalse);
  });

  test('不是隧道的帧直接忽略（同一条通道还跑着 AWBot 消息）', () async {
    final channel = _FakeChannel();
    final carrier = _carrier(channel);
    addTearDown(carrier.close);
    final link = await carrier.openLink(const MuxOptions());
    final frames = <Map<String, Object?>>[];
    final losses = <String>[];
    link.start(onFrame: frames.add, onLost: (failure, _) => losses.add(failure.message));

    channel._in.add(jsonEncode({'text': '电脑发来的一句话'}));
    channel._in.add('不是 JSON');
    await Future<void>.delayed(const Duration(milliseconds: 20));

    expect(frames, isEmpty);
    expect(losses, isEmpty);
  });

  test('心跳：ping 有来有往就继续跑，没有回应就判通道已死', () async {
    final alive = _FakeChannel();
    final aliveCarrier = _carrier(alive, ping: const Duration(milliseconds: 30));
    addTearDown(aliveCarrier.close);
    final aliveLink = await aliveCarrier.openLink(const MuxOptions());
    final aliveLosses = <String>[];
    alive.onSend = (frame) {
      if (frame['t'] == 'ping') alive.receive({'t': 'pong'});
    };
    aliveLink.start(onFrame: (_) {}, onLost: (failure, _) => aliveLosses.add(failure.message));

    await Future<void>.delayed(const Duration(milliseconds: 120));
    expect(alive.sent.where((frame) => frame['t'] == 'ping').length, greaterThanOrEqualTo(2));
    expect(aliveLosses, isEmpty);

    final dead = _FakeChannel();
    final deadCarrier = _carrier(dead, ping: const Duration(milliseconds: 30));
    addTearDown(deadCarrier.close);
    final deadLink = await deadCarrier.openLink(const MuxOptions());
    final deadLosses = <String>[];
    deadLink.start(onFrame: (_) {}, onLost: (failure, _) => deadLosses.add(failure.message));

    await Future<void>.delayed(const Duration(milliseconds: 200));
    expect(deadLosses.single, contains('没有任何回应'));
    expect(dead.closed, isTrue);
  });
}