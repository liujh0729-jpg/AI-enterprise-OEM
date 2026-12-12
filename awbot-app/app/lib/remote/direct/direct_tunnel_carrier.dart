// AWBot 直连隧道：把 [DshCarrier] 的两种流量搬到直连 RTC 的 DataChannel 上。
// 帧契约见 docs/awbot-direct-remote-host.md「隧道帧契约 v1」。
//
// 每帧都是一行 JSON 文本，带 `awbotTunnel: 1` 与类型字段 `t`，与同一条
// DataChannel 上的 AWBot 消息、信令互不干扰：不是隧道的帧直接忽略。
//
// 契约只写了帧名和用途，下面这些字段编码由本实现钉住（PC 侧照同一份对齐）：
// * `auth {ticket}`：ticket 原样带过去，来源是 `POST /direct/tunnel/ticket`
//   （token + sealed）换来的一次性票据；
// * 一元 `req {id, method:'POST', path:'/api/<endpoint>', headers, body}`，
//   body 是 base64 的 client-request 信封；应答 `res {id,status,headers,body}`，
//   拒绝 `err {id,status,code}`。HTTP 状态沿用 401/403/404/415 的那套含义；
// * 流 `open {id, path:'<endpoint>', payload, headers}`，PC 应答 `opened {id}`
//   之后照 mux 的词汇收发：`op`/`item` 的 `data` 是 base64 的 JSON value
//   （上行/下行），payload 随 `open` 一起交给 mux；`end`/`cancel`/`err` 同名同义；
// * `ping`/`pong` 由本侧每 [DirectTunnelCarrier.pingInterval] 发起，两个周期内
//   没有任何入帧即判通道已死（RTC 的断链不会自己报出来）。
//
// 没有通道时一元请求明确失败，不回落到 HTTP 加密帧：契约里那条回退端点还没定，
// 先把「没连上」如实报出来，由链路层退避重试。

import 'dart:async';
import 'dart:convert';

import 'package:dsh_client/dsh_client.dart';

import 'tunnel_channel.dart';

/// 一次性通道票据；失败时抛出原因（链路层据此报给界面）。
typedef TunnelTicketFetcher = Future<String> Function();

/// 每次 [DirectTunnelCarrier.openLink] 起一条新通道（App 里是新的数据通道协商）。
typedef TunnelChannelOpener = Future<TunnelChannel> Function();

/// 直连 RTC 上的 [DshCarrier]。
class DirectTunnelCarrier extends DshCarrier {
  DirectTunnelCarrier({
    required this.hostId,
    required this.openChannel,
    required this.fetchTicket,
    this.pingInterval = defaultPingInterval,
    this.callTimeout = const Duration(seconds: 65),
    this.readyTimeout = const Duration(seconds: 20),
    this.tracer,
  });

  static const Duration defaultPingInterval = Duration(seconds: 15);

  /// mux 流的 path 前缀：`/api/remote.mux/<endpoint>`。
  static const String muxPrefix = '/api/remote.mux/';

  final String hostId;

  /// 每次建链路时起一条新通道。
  final TunnelChannelOpener openChannel;

  /// 通道票据的来源（`POST /direct/tunnel/ticket`）。
  final TunnelTicketFetcher fetchTicket;

  final Duration pingInterval;

  /// 一元请求的默认时限。
  final Duration callTimeout;

  /// 通道打开 + 取票的时限：ICE 一直谈不成时不让 mux 永远等在这里。
  final Duration readyTimeout;

  @override
  final DshTracer? tracer;

  _TunnelLink? _link;
  Future<_TunnelLink>? _opening;
  bool _closed = false;

  @override
  String get kind => 'direct';

  /// 契约里 `op`/`item` 与 mux 的上行/下行同向，所以流有上行。
  @override
  bool get supportsUplink => true;

  /// 当前链路；没连上时为 null。
  DshMuxLink? get link => _link;

  @override
  Future<RpcResult> call(String endpoint, Map<String, Object?> args, {Duration? timeout}) {
    final link = _link;
    if (link == null || !link.isLive) {
      throw DshTransportException('直连隧道尚未建立：$endpoint 没有可用通道');
    }
    return link.request(endpoint, args, timeout: timeout ?? callTimeout);
  }

  @override
  Future<DshMuxLink> openLink(MuxOptions options) async {
    if (_closed) throw const DshClosedException('直连隧道已关闭');
    return _opening ??= _openLink().whenComplete(() => _opening = null);
  }

  /// 先开通通道、取票，交给第一条链路用。
  ///
  /// mux 会把 carrier 的临时失败吞进自己的退避里（ready 超时前不报错），
  /// 「取不到票 / 通道没开」就只能在半分钟后才浮出水面；链路层先用这一步把
  /// 第一条通道立起来，失败当场报给界面。成功时这条通道由第一次 [openLink]
  /// 取走，没被取走就随 [close] 一起关掉。
  Future<void> prepare() async {
    if (_closed) throw const DshClosedException('直连隧道已关闭');
    if (_prepared != null) return;
    _prepared = await _establish();
  }

  _PreparedChannel? _prepared;

  Future<_TunnelLink> _openLink() async {
    final prepared = _prepared;
    _prepared = null;
    final (channel, ticket) = prepared ?? await _establish();
    if (_closed) {
      await channel.close();
      throw const DshClosedException('直连隧道已关闭');
    }
    final link = _TunnelLink(this, channel, pingInterval: pingInterval, tracer: tracer);
    link.send({'t': 'auth', 'ticket': ticket});
    final previous = _link;
    _link = link;
    if (previous != null) unawaited(previous.close(1000, 'replaced'));
    return link;
  }

  /// 一条打通的通道 + 它的票据：失败的通道当场关掉，不留半条连接。
  Future<(TunnelChannel, String)> _establish() async {
    final channel = await openChannel();
    try {
      await channel.opened.timeout(readyTimeout);
    } on TimeoutException {
      await channel.close();
      throw DshTransportException('直连数据通道 ${readyTimeout.inSeconds}s 内没有打开');
    } on Object catch (error) {
      await channel.close();
      throw DshTransportException('直连数据通道没有打开：$error', error);
    }
    final String ticket;
    try {
      ticket = await fetchTicket();
    } on Object catch (error) {
      await channel.close();
      throw DshTransportException('直连隧道取票失败：$error', error);
    }
    return (channel, ticket);
  }

  @override
  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    final prepared = _prepared;
    _prepared = null;
    final link = _link;
    _link = null;
    if (link != null) await link.close(1000, 'client closed');
    if (prepared != null) await prepared.$1.close();
  }
}

/// 备好的通道与票据（[DirectTunnelCarrier.prepare] 的产物）。
typedef _PreparedChannel = (TunnelChannel, String);

/// 一条已认证的通道，看作 mux 的一条物理链路。
class _TunnelLink implements DshMuxLink {
  _TunnelLink(this._carrier, this.channel, {required this.pingInterval, this.tracer});

  final DirectTunnelCarrier _carrier;
  final TunnelChannel channel;
  final Duration pingInterval;
  final DshTracer? tracer;

  final Map<String, _PendingCall> _pending = {};
  final Set<String> _streams = {};
  StreamSubscription<String>? _frames;
  Timer? _heartbeat;
  DateTime _lastInbound = DateTime.now();
  DshMuxFrameHandler? _onFrame;
  DshMuxLossHandler? _onLost;
  bool _closed = false;
  bool _authenticated = false;

  /// `auth` 已发出且通道还在：一元请求只在这之后才发。
  bool get isLive => _authenticated && !_closed;

  /// 认证帧在 mux 建立链路之前发出（PC 认下 ticket 才放行后面的帧）。
  void send(Map<String, Object?> frame) {
    if (_closed) return;
    _authenticated = true;
    _send(frame);
  }

  @override
  void start({required DshMuxFrameHandler onFrame, required DshMuxLossHandler onLost}) {
    _onFrame = onFrame;
    _onLost = onLost;
    _lastInbound = DateTime.now();
    _frames = channel.messages.listen(
      _onMessage,
      onError: (Object error) => _lose('直连数据通道出错：$error'),
      onDone: () => _lose('直连数据通道已关闭'),
      cancelOnError: true,
    );
    _heartbeat = Timer.periodic(pingInterval, (_) => _beat());
  }

  void _beat() {
    if (_closed) return;
    if (DateTime.now().difference(_lastInbound) >= pingInterval * 2) {
      _lose('直连数据通道 ${pingInterval.inSeconds * 2}s 内没有任何回应');
      unawaited(channel.close());
      return;
    }
    _send({'t': 'ping'});
  }

  Future<RpcResult> request(String endpoint, Map<String, Object?> args, {required Duration timeout}) {
    if (!isLive) throw const DshTransportException('直连隧道尚未建立');
    final id = uuidV4();
    final rpcId = uuidV4();
    final envelope = <String, Object?>{
      'type': 'client-request',
      'rpcId': rpcId,
      'method': endpoint,
      'payload': {'args': args},
    };
    final done = Completer<Map<String, Object?>>();
    _pending[id] = _PendingCall(endpoint, done);
    _send({
      't': 'req',
      'id': id,
      'method': 'POST',
      'path': '/api/$endpoint',
      'headers': const {'content-type': 'application/json'},
      'body': base64Encode(utf8.encode(jsonEncode(envelope))),
    }, level: 'rpc');
    return done.future
        .timeout(
          timeout,
          onTimeout: () {
            _pending.remove(id);
            throw DshTransportException('$endpoint 在直连隧道上超时（${timeout.inSeconds}s）');
          },
        )
        .then((frame) => _readResponse(endpoint, rpcId, frame));
  }

  RpcResult _readResponse(String endpoint, String rpcId, Map<String, Object?> frame) {
    final status = frame['status'];
    final body = frame['body'];
    var text = '';
    if (body is String && body.isNotEmpty) {
      try {
        text = utf8.decode(base64Decode(body));
      } on FormatException {
        throw DshProtocolException('$endpoint: 直连隧道的应答体不是 base64');
      }
    }
    if (status != 200) {
      final code = status is int ? status : 502;
      throw DshHttpException(code, httpRpcStatusMessage(code, endpoint), body: text);
    }
    final Object? decoded;
    try {
      decoded = text.isEmpty ? null : jsonDecode(text);
    } on FormatException {
      throw DshProtocolException('$endpoint: 直连隧道的应答不是 JSON');
    }
    final envelope = decoded is Map ? decoded.map((key, value) => MapEntry('$key', value)) : null;
    return readRpcEnvelope(envelope, rpcId, endpoint);
  }

  void _onMessage(String text) {
    if (_closed) return;
    final Object? decoded;
    try {
      decoded = jsonDecode(text);
    } on FormatException {
      return;
    }
    if (decoded is! Map) return;
    final frame = decoded.map((key, value) => MapEntry('$key', value));
    // 同一条 DataChannel 上还跑着 AWBot 消息与信令：不是隧道帧就与这里无关。
    if (frame['awbotTunnel'] != directTunnelProtocol) return;
    _lastInbound = DateTime.now();
    tracer?.call(DshTraceEntry('in', 'mux', frame));
    final id = frame['id'] is String ? frame['id'] as String : null;
    switch (frame['t']) {
      case 'res':
        final call = id == null ? null : _pending.remove(id);
        if (call != null && !call.done.isCompleted) call.done.complete(frame);
      case 'err':
        _onError(id, frame);
      case 'item':
        if (id == null || !_streams.contains(id)) return;
        final data = frame['data'];
        if (data is! String) return;
        final Object? value;
        try {
          value = jsonDecode(utf8.decode(base64Decode(data)));
        } on Object {
          return;
        }
        _emit({'type': 'item', 'streamId': id, 'value': value});
      case 'end':
        if (id == null || !_streams.remove(id)) return;
        _emit({'type': 'end', 'streamId': id});
      case 'cancel':
        // mux 没有「主机取消」这条帧：按结束处理，订阅者各自收尾。
        if (id == null || !_streams.remove(id)) return;
        _emit({'type': 'end', 'streamId': id});
      case 'ping':
        _send({'t': 'pong'});
      case 'opened':
      case 'pong':
        break;
    }
  }

  void _onError(String? id, Map<String, Object?> frame) {
    final code = frame['code'] is String ? frame['code'] as String : 'unknown';
    // 没有 id：通道级拒绝（例如 ticket 不认）。
    if (id == null) {
      _lose('直连隧道拒绝了这条通道：$code');
      unawaited(channel.close());
      return;
    }
    if (_streams.remove(id)) {
      _emit({
        'type': 'error',
        'streamId': id,
        'error': {'code': code, 'message': code, 'details': const <String, Object?>{}},
      });
      return;
    }
    final call = _pending.remove(id);
    if (call == null || call.done.isCompleted) return;
    final status = frame['status'];
    call.done.completeError(
      status is int
          ? DshHttpException(status, httpRpcStatusMessage(status, call.endpoint))
          : DshCarrierRefusedException(code, '${call.endpoint}: $code'),
    );
  }

  void _emit(Map<String, Object?> frame) {
    if (_closed) return;
    _onFrame?.call(frame);
  }

  void _send(Map<String, Object?> frame, {String level = 'mux'}) {
    if (_closed) return;
    final wire = <String, Object?>{'awbotTunnel': directTunnelProtocol, ...frame};
    tracer?.call(DshTraceEntry('out', level, wire));
    unawaited(channel.send(jsonEncode(wire)).catchError((Object error) => _lose('直连数据通道发送失败：$error')));
  }

  @override
  void open(String streamId, String endpoint, Map<String, Object?> payload) {
    if (_closed) return;
    _streams.add(streamId);
    _send({
      't': 'open',
      'id': streamId,
      'path': endpoint,
      'payload': payload,
      'headers': const <String, Object?>{},
    });
  }

  @override
  void sendItem(String streamId, Object? value) {
    if (_closed || !_streams.contains(streamId)) return;
    _send({
      't': 'op',
      'id': streamId,
      'data': base64Encode(utf8.encode(jsonEncode(value))),
    });
  }

  @override
  void endUplink(String streamId) {
    if (_closed || !_streams.contains(streamId)) return;
    _send({'t': 'end', 'id': streamId});
  }

  @override
  void cancel(String streamId) {
    if (_closed || !_streams.remove(streamId)) return;
    _send({'t': 'cancel', 'id': streamId});
  }

  @override
  Future<void> close(int code, String reason) async {
    if (_closed) return;
    _closed = true;
    _authenticated = false;
    _heartbeat?.cancel();
    await _frames?.cancel();
    _failPending(const DshClosedException('直连隧道链路已关闭'));
    _streams.clear();
    if (identical(_carrier._link, this)) _carrier._link = null;
    await channel.close();
  }

  /// 通道自己没了（关闭、报错、心跳超时）：交给 mux 退避重连。
  void _lose(String reason) {
    if (_closed) return;
    _closed = true;
    _authenticated = false;
    _heartbeat?.cancel();
    unawaited(_frames?.cancel());
    _failPending(DshCarrierLostException(reason));
    _streams.clear();
    if (identical(_carrier._link, this)) _carrier._link = null;
    _onLost?.call(DshCarrierLostException(reason), null);
  }

  void _failPending(Object error) {
    for (final call in _pending.values) {
      if (!call.done.isCompleted) call.done.completeError(error);
    }
    _pending.clear();
  }
}

class _PendingCall {
  _PendingCall(this.endpoint, this.done);

  final String endpoint;
  final Completer<Map<String, Object?>> done;
}