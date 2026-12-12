// WebRTC data channel over the direct link: the phone offers, the desktop
// answers, and once the channel opens messages skip HTTP. Signaling rides the
// already-encrypted /direct/signal relay in direct_link.dart; the channel
// itself is plain text, chunked with the RTCH codec shared with the desktop.

import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dsh_remote/dsh_remote.dart' as remote;

import '../remote/direct/tunnel_channel.dart';
import '../remote/relay/webrtc_peer.dart';
import 'direct_link.dart';

/// Builds the underlying peer connection; injectable so tests can drive
/// signaling without a real WebRTC stack.
typedef DirectPeerConnector =
    Future<remote.RemotePeerConnection> Function(List<remote.RemoteIceServer> iceServers, remote.RemotePeerHandlers handlers);

/// Splits [text] into RTCH frames the desktop reassembles.
List<Uint8List> frameText(String text) =>
    remote.RtcChunkCodec().encode(Uint8List.fromList(utf8.encode(text)));

/// One open WebRTC data channel to the paired desktop.
///
/// Doubles as the [TunnelChannel] of the direct tunnel: the same channel carries
/// AWBot messages and `awbotTunnel` frames, told apart by their content.
class DirectRtc implements TunnelChannel {
  DirectRtc(this._link, {this.iceServers = const ['stun:stun.l.google.com:19302'], DirectPeerConnector? connector})
      : _connector = connector ?? flutterPeerConnector;

  final DirectLinkClient _link;
  final List<String> iceServers;
  final DirectPeerConnector _connector;

  final _incoming = remote.RtcChunkCodec();
  final _outgoing = remote.RtcChunkCodec();
  final _messages = StreamController<String>.broadcast();
  final _opened = Completer<void>();

  remote.RemotePeerConnection? _peer;
  Timer? _pump;
  bool _closed = false;
  bool _answered = false;
  final List<Map<String, Object?>> _pendingCandidates = [];

  /// Inbound text messages, reassembled from RTCH chunks.
  @override
  Stream<String> get messages => _messages.stream;

  /// Completes when the DataChannel opens.
  @override
  Future<void> get opened => _opened.future;

  @override
  bool get isOpen => _opened.isCompleted && !_closed;

  /// 这条通道是不是已经废了（协商失败或已关闭）：废了就不再借出去。
  bool get isClosed => _closed;

  /// 对端主机 id：同一时间只借给同一台主机用的一条通道。
  String get hostId => _link.hostId;

  /// Starts negotiation. Safe to call once; returns the open future.
  Future<void> start() async {
    if (_closed || _peer != null) return opened;
    final peer = _peer = await _connector(
      [for (final url in iceServers) remote.RemoteIceServer([url])],
      remote.RemotePeerHandlers(
        onIceCandidate: (candidate) => unawaited(_signal('ice', {'type': 'ice', 'candidate': candidate})),
        onOpen: () {
          if (!_opened.isCompleted) _opened.complete();
        },
        onMessage: _receive,
        onClosed: (reason) => _fail(reason),
      ),
    );
    _pump = Timer.periodic(const Duration(milliseconds: 700), (_) => unawaited(_drainSignals()));
    try {
      final offer = await peer.createOffer(remote.remoteDataChannelLabel);
      await _signal('offer', {'type': 'offer', 'sdp': offer});
    } on Object catch (error) {
      _fail('$error');
    }
    return opened;
  }

  /// Sends one message; chunks large payloads like the desktop.
  @override
  Future<void> send(String text) async {
    final peer = _peer;
    if (peer == null || !isOpen) throw StateError('直连数据通道尚未就绪');
    for (final frame in _outgoing.encode(Uint8List.fromList(utf8.encode(text)))) {
      await peer.send(frame);
    }
  }

  /// Stops negotiating and closes the channel; idempotent.
  @override
  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    _pump?.cancel();
    _pump = null;
    final peer = _peer;
    _peer = null;
    await _messages.close();
    if (peer != null) await peer.close().catchError((Object _) {});
  }

  Future<void> _drainSignals() async {
    if (_closed) return;
    final peer = _peer;
    if (peer == null) return;
    try {
      for (final signal in await _link.exchangeSignal()) {
        if (_closed) return;
        final body = jsonDecode(signal.body) as Map<String, Object?>;
        switch (signal.kind) {
          case 'answer':
            if (_answered) break;
            _answered = true;
            await peer.setAnswer('${body['sdp']}');
            for (final candidate in _pendingCandidates) {
              await peer.addIceCandidate(candidate).catchError((Object _) {});
            }
            _pendingCandidates.clear();
          case 'ice':
            final candidate = (body['candidate'] as Map?)?.cast<String, Object?>();
            if (candidate == null) break;
            if (_answered) {
              await peer.addIceCandidate(candidate).catchError((Object _) {});
            } else {
              _pendingCandidates.add(candidate);
            }
        }
      }
    } on Object {
      // Transient relay failure: the next pump retries.
    }
  }

  Future<void> _signal(String kind, Map<String, Object?> body) => _link.exchangeSignal(kind: kind, body: jsonEncode(body));

  void _receive(Uint8List frame) {
    if (_closed) return;
    final Uint8List? whole;
    try {
      whole = _incoming.decode(frame);
    } on remote.RtcChunkError {
      _fail('数据分片损坏');
      return;
    }
    if (whole != null) _messages.add(utf8.decode(whole, allowMalformed: true));
  }

  void _fail(String reason) {
    if (_closed) return;
    _closed = true;
    _pump?.cancel();
    _pump = null;
    _peer = null;
    if (!_opened.isCompleted) _opened.completeError(StateError(reason));
    unawaited(_messages.close());
  }
}
