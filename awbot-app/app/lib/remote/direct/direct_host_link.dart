// 一台 AWBot 直连电脑的 HostLink：配对记录 → 直连数据通道 →
// [DirectTunnelCarrier] → [DshClient]。聊天与会话因此跑在这台电脑自己的
// `dsh web` 上，手机只是个遥控器。
//
// 失败不冒充连接：取票失败、通道没打开、ready 超时都以 [HostLinkError] 报出来
// （界面显示原因），退避重试用尽后停在 failed，等人点「重试」。已连上之后的
// 断链由 mux 自己退避重连，每次重连都重新取票、重开一条数据通道。

import 'dart:async';

import 'package:dsh_client/dsh_client.dart';

import '../../awbot/awbot_stores.dart';
import '../../awbot/direct_link.dart';
import '../../awbot/direct_rtc.dart';
import '../../l10n/l10n.dart';
import '../link_status.dart';
import 'direct_tunnel_carrier.dart';
import 'tunnel_channel.dart';

/// 一条配对记录开出的一条通道：App 里是新的 [DirectRtc]，测试给内存双工。
typedef DirectChannelOpener = Future<TunnelChannel> Function(DirectLinkClient client);

/// 起一条直连数据通道；协商失败经 `opened` 交给 carrier，这里只负责开始。
Future<TunnelChannel> openDirectRtc(DirectLinkClient client) async {
  final rtc = DirectRtc(client);
  unawaited(rtc.start().then((_) {}, onError: (Object _) {}));
  return rtc;
}

class DirectHostLink implements HostLink {
  DirectHostLink({
    required this.hostId,
    required this.resolveHost,
    this.openChannel = openDirectRtc,
    this.fetchTicket,
    Stream<void>? kicks,
    Backoff? backoff,
    this.readyTimeout = const Duration(seconds: 30),
  }) : _backoff = backoff ?? Backoff() {
    _kickSub = kicks?.listen((_) => kick());
  }

  final String hostId;

  /// 这台电脑的配对记录（安全存储里那条）；没有记录就没法开隧道。
  final Future<DirectHostRecord?> Function() resolveHost;

  /// 起一条直连数据通道（App 里是 DirectRtc）。
  final DirectChannelOpener openChannel;

  /// 默认按记录取票；测试给一个固定的票据，不必跑真实的加密请求。
  final TunnelTicketFetcher? fetchTicket;

  /// 通道打开到 `$events` ready 的时限。
  final Duration readyTimeout;

  final Backoff _backoff;

  final _statuses = StreamController<HostLinkStatus>.broadcast(sync: true);
  final _clients = StreamController<DshClient>.broadcast();
  final _delay = InterruptibleDelay();
  StreamSubscription<void>? _kickSub;
  StreamSubscription<DshConnectionState>? _muxStates;
  HostLinkStatus _status = HostLinkStatus.idle;
  DshClient? _client;
  Future<DshClient>? _opening;
  bool _closed = false;

  /// The first client goes out through [open]; later ones through [clients].
  bool _published = false;
  int _reconnects = 0;

  @override
  HostLinkStatus get status => _status;

  @override
  Stream<HostLinkStatus> get statuses => _statuses.stream;

  @override
  Stream<DshClient> get clients => _clients.stream;

  @override
  DshClient? get currentClient => _status.isConnected ? _client : null;

  void _emit(HostLinkStatus next) {
    if (_closed) return;
    if (_status.phase == next.phase && _status.step == next.step && _status.attempt == next.attempt) return;
    _status = next;
    _statuses.add(next);
  }

  @override
  Future<DshClient> open() {
    if (_closed) return Future.error(StateError('link closed'));
    final client = currentClient;
    if (client != null) return Future.value(client);
    return _opening ??= _run().whenComplete(() => _opening = null);
  }

  Future<DshClient> _run() async {
    _backoff.reset();
    var last = HostLinkError(HostLinkErrorKind.tunnelFailed, appL10n.remoteDirectTunnelFailed, retryable: true);
    while (!_closed) {
      try {
        return await _connectOnce();
      } on HostLinkError catch (error) {
        last = error;
      } on Object catch (error) {
        last = HostLinkError(
          HostLinkErrorKind.tunnelFailed,
          appL10n.remoteDirectTunnelFailed,
          detail: '$error',
          retryable: true,
        );
      }
      if (_closed || !last.retryable || _backoff.exhausted) break;
      final delay = _backoff.next();
      _emit(
        HostLinkStatus(
          HostLinkPhase.reconnecting,
          attempt: _backoff.attempt,
          error: last,
          nextRetryAt: DateTime.now().add(delay),
        ),
      );
      await _delay.wait(delay);
    }
    _emit(HostLinkStatus(HostLinkPhase.failed, error: last));
    throw last;
  }

  Future<DshClient> _connectOnce() async {
    _emit(const HostLinkStatus(HostLinkPhase.connecting, step: HostLinkStep.connect));
    final record = await resolveHost();
    if (_closed) throw StateError('link closed');
    if (record == null) {
      throw HostLinkError(HostLinkErrorKind.other, appL10n.awbotDirectMissing);
    }
    final previous = _client;
    _client = null;
    if (previous != null) unawaited(previous.close().catchError((_) {}));

    final link = DirectLinkClient.forRecord(record);
    final carrier = DirectTunnelCarrier(
      hostId: record.hostId,
      openChannel: () => openChannel(link),
      fetchTicket: fetchTicket ?? link.requestTunnelTicket,
    );
    final DshClient client;
    try {
      _emit(const HostLinkStatus(HostLinkPhase.connecting, step: HostLinkStep.tunnel));
      // 先把通道立起来：取不到票、通道打不开就当场报错，不必等 mux 的 ready 超时。
      await carrier.prepare();
      client = await DshClient.connectCarrier(carrier, readyTimeout: readyTimeout);
    } on Object catch (error) {
      await carrier.close();
      throw switch (error) {
        DshCarrierRefusedException(:final code, :final message) => HostLinkError(
          HostLinkErrorKind.authFailed,
          appL10n.remoteDirectTunnelFailed,
          detail: '$code: $message',
        ),
        DshException(:final message) => HostLinkError(
          HostLinkErrorKind.tunnelFailed,
          appL10n.remoteDirectTunnelFailed,
          detail: message,
          retryable: true,
        ),
        _ => HostLinkError(
          HostLinkErrorKind.tunnelFailed,
          appL10n.remoteDirectTunnelFailed,
          detail: '$error',
          retryable: true,
        ),
      };
    }
    if (_closed) {
      await client.close();
      throw StateError('link closed');
    }
    _client = client;
    _watchMux(client);
    _emit(HostLinkStatus(HostLinkPhase.connected, completed: HostLinkStep.values.toSet()));
    if (_published) _clients.add(client);
    _published = true;
    return client;
  }

  /// Mux 的世代状态：断链由它自己重连（每次重连重新取票、重开通道），这里只把
  /// 状态如实搬给界面，别让连不上的主机一直显示「已连接」。
  void _watchMux(DshClient client) {
    unawaited(_muxStates?.cancel());
    _muxStates = client.mux.states.listen((state) {
      if (_closed || !identical(_client, client)) return;
      switch (state) {
        case DshConnectionState.connected:
          _reconnects = 0;
          _emit(HostLinkStatus(HostLinkPhase.connected, completed: HostLinkStep.values.toSet()));
        case DshConnectionState.reconnecting:
          _reconnects += 1;
          _emit(HostLinkStatus(HostLinkPhase.reconnecting, attempt: _reconnects, error: _tunnelError(client.mux.lastError)));
        case DshConnectionState.unauthorized:
          _emit(
            HostLinkStatus(
              HostLinkPhase.failed,
              error: _tunnelError(client.mux.lastError) ??
                  HostLinkError(HostLinkErrorKind.authFailed, appL10n.remoteDirectTunnelFailed),
            ),
          );
        case DshConnectionState.idle:
        case DshConnectionState.connecting:
        case DshConnectionState.closed:
          break;
      }
    });
  }

  static HostLinkError? _tunnelError(Object? error) => switch (error) {
    null => null,
    DshCarrierRefusedException(:final code, :final message) => HostLinkError(
      HostLinkErrorKind.authFailed,
      appL10n.remoteDirectTunnelFailed,
      detail: '$code: $message',
    ),
    DshException(:final message) => HostLinkError(
      HostLinkErrorKind.tunnelFailed,
      appL10n.remoteDirectTunnelFailed,
      detail: message,
      retryable: true,
    ),
    _ => HostLinkError(
      HostLinkErrorKind.tunnelFailed,
      appL10n.remoteDirectTunnelFailed,
      detail: '$error',
      retryable: true,
    ),
  };

  @override
  void kick() {
    if (_closed) return;
    switch (_status.phase) {
      case HostLinkPhase.reconnecting:
        // 网络变了 / 回到前台：不用等这次退避。
        _delay.skip();
      case HostLinkPhase.failed:
        if (_status.error?.retryable ?? false) retry();
      case HostLinkPhase.connected:
      case HostLinkPhase.connecting:
      case HostLinkPhase.idle:
        break;
    }
  }

  /// 「重试」：从取票开始再来一次。
  @override
  void retry() {
    if (_status.isBusy) return;
    _backoff.reset();
    unawaited(open().then((_) {}, onError: (Object _) {}));
  }

  @override
  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    _delay.cancel();
    await _kickSub?.cancel();
    await _muxStates?.cancel();
    final client = _client;
    _client = null;
    if (client != null) await client.close().catchError((_) {});
    await _statuses.close();
    await _clients.close();
  }
}