// Direct phone ↔ desktop link: pair over the host's own HTTP endpoint with a
// one-time XXXX-XXXX code, then exchange AES-256-GCM frames keyed by X25519 +
// HKDF. No platform is involved, so the pair works offline; the host's card
// generates the code and QR.
//
// Wire format shared with the desktop (awbotdsh-api-link/src/platform/direct-link.ts):
//   pair:  POST /direct/pair  {code, publicKey, name, platform}
//          → {ok, peerId, hostId, hostPublicKey, token}
//   inbox: POST /direct/inbox {token, frame?}   frame = {ids:[…]} (already read)
//          → {ok, frame}                        frame = {messages:[{id,at,text}]}
//   send:  POST /direct/send  {token, frame}    frame = {text}
//   command (方案 §3.2)：
//     POST /direct/command {token, frame}
//          frame = {commandId, text, workspaceId?}  → {ok, taskId, sessionId?}
//     POST /direct/command-status {token, frame}   frame = {commandId}
//          → {ok, frame}  frame = {status, progress, result?, taskId, sessionId?}
//     POST /direct/report {token, frame}           frame = {taskId, status, progress?, text?}
//          → {ok}  — 本机执行电脑下发的任务时回报状态
//   只读镜像（方案 §6）：
//     POST /direct/workspaces {token} → {ok, frame}  frame = {workspaces: [{id,title,path}]}
//     POST /direct/sessions {token, frame}  frame = {workspaceId?, limit?}
//          → {ok, frame}  frame = {sessions: [{id,title,createdAt}]}
//     POST /direct/transcript {token, frame}  frame = {sessionId, limit?}
//          → {ok, frame}  frame = {session: {id,title?}, messages: [{role,text}]}
//   host-claim (D2): POST /direct/host-claim {token, frame}
//          frame = seal({'kind':'host-claim','body': jsonEncode({site, bindCode})})
//          → {ok}  pair reply may carry platformOffer {site, claimCode, expiresAt} (D1)
//   relay-start: POST /direct/relay-start {token, frame}  frame = seal({})
//          → {ok, frame}  frame = seal({pairingText}) — the text the host's DSH
//            Remote plugin shows, fed to the phone's own relay pairing flow
//   relay-confirm: POST /direct/relay-confirm {token, frame}
//          frame = seal({verificationCode, sessionId?})  → {ok}
//   The pair reply carries relay: {available: true} when the host offers that channel.
// Session key = HKDF-SHA256(shared, salt: "<hostId>|<peerId>", info: "awbotdsh-direct-v1", 32).
// Frame = AES-256-GCM(plaintext JSON), AAD "awbotdsh-direct-v1", nonce 12 bytes.

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:awbot_link/awbot_link.dart';
import 'package:flutter/foundation.dart' show debugPrint;
import 'package:cryptography/cryptography.dart'
    show Hkdf, Hmac, KeyPairType, Mac, SecretBox, SecretKeyData, SimpleKeyPairData, SimplePublicKey;
import 'package:cryptography/dart.dart' show DartAesGcm, DartX25519;
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import '../secrets/secure_storage.dart';
import 'awbot_browse.dart';
import 'awbot_command.dart';
import 'awbot_stores.dart' show DirectHostRecord;

final _x25519 = DartX25519();
final _aes = DartAesGcm.with256bits();
final _hkdf = Hkdf(hmac: Hmac.sha256(), outputLength: 32);
final _random = Random.secure();

/// AAD/info shared with the desktop.
const _protocol = 'awbotdsh-direct-v1';

/// Keys kept in the phone's keystore through [AppSecureStorage].
const _tokenKey = 'awbot.directToken';
const _privateKey = 'awbot.directPrivate';
const _localKeyId = 'awbot.directLocalKey';
const _hostIdKey = 'awbot.directHostId';
const _hostKeyKey = 'awbot.directHostKey';
const _peerIdKey = 'awbot.directPeerId';

/// The endpoint that answered pairing; ordinary preference, not a secret.
const _endpointKey = 'awbot.directEndpoint';

/// One inbound message from the desktop.
class DirectMessage {
  const DirectMessage({required this.id, required this.at, required this.text});

  final String id;
  final String at;
  final String text;
}

/// One WebRTC signaling frame exchanged over the paired direct channel.
class DirectSignal {
  const DirectSignal({required this.id, required this.kind, required this.body});

  final String id;

  /// `offer`, `answer` or `ice`.
  final String kind;
  final String body;
}

/// 电脑受理一条指令的应答：`taskId` 是主机侧的任务号，之后的进度与结果按它回报。
class DirectCommandAccept {
  const DirectCommandAccept({required this.taskId, this.sessionId = ''});

  final String taskId;

  /// 电脑在哪个会话里执行这条指令；电脑没填时为空串。
  final String sessionId;
}

/// 电脑对一条指令此刻的看法（`/direct/command-status` 解密后的 frame）。
class DirectCommandState {
  const DirectCommandState({
    required this.status,
    this.progress = '',
    this.result = '',
    this.taskId = '',
    this.sessionId = '',
  });

  /// `queued | running | blocked | done | failed | canceled`。
  final AwBotCommandStatus status;

  /// 最近一条进度文本；电脑还没有进度时为空串。
  final String progress;

  /// 终态的结果摘要或失败原因；未结束时为空串。
  final String result;

  final String taskId;
  final String sessionId;
}

/// D1 推导素材：主机在配对应答里附带的平台登录票据。
///
/// `claimCode` 与平台配对码一样，走 AWBotPairer.pairWithCode 兑换即可建立
/// 手机↔平台绑定；缺字段或格式不对时各字段为空串（视为没有附带）。
class DirectPlatformOffer {
  const DirectPlatformOffer({this.site = '', this.claimCode = '', this.expiresAt = ''});

  final String site;

  /// 一次性登录票据（XXXX-XXXX），按平台配对码的同一流程兑换。
  final String claimCode;

  /// ISO 时间；仅用于界面提示有效期。
  final String expiresAt;

  bool get usable => site.isNotEmpty && claimCode.isNotEmpty;
}

/// Parses the `platformOffer` member of a `/direct/pair` reply. Absent or
/// malformed content yields empty fields rather than an error: the pairing
/// itself already succeeded, the offer is optional.
DirectPlatformOffer parseDirectPlatformOffer(Object? raw) {
  if (raw is! Map) return const DirectPlatformOffer();
  return DirectPlatformOffer(
    site: raw['site'] is String ? raw['site'] as String : '',
    claimCode: raw['claimCode'] is String ? raw['claimCode'] as String : '',
    expiresAt: raw['expiresAt'] is String ? raw['expiresAt'] as String : '',
  );
}

/// Parses the `relay` member of a `/direct/pair` reply: the host also runs the
/// DSH Remote plugin, so this pairing can carry a relay channel next to the
/// direct one. Absent or malformed content means the host offers none.
bool parseDirectRelayAvailable(Object? raw) => raw is Map && raw['available'] == true;

/// What pairing stored, shown by the connection page.
class DirectPairResult {
  const DirectPairResult({
    required this.hostId,
    required this.hostName,
    required this.peerId,
    required this.endpoint,
    this.platformOffer,
    this.relayAvailable = false,
    this.remoteHost = const {},
  });

  final String hostId;
  final String hostName;
  final String peerId;
  final String endpoint;

  /// 配对握手交换来的远程主机信息（平台、版本、能力、端点）。
  final Map<String, Object?> remoteHost;

  /// D1：主机替手机备好的平台登录票据；没有或不可用时为 null。
  final DirectPlatformOffer? platformOffer;

  /// 主机同时开着 DSH Remote，本次配对还能顺手对出一条经服务器的通道。
  final bool relayAvailable;
}

Uint8List _bytes(int n) => Uint8List.fromList(List<int>.generate(n, (_) => _random.nextInt(256)));

String _b64(List<int> bytes) => base64.encode(bytes);

Uint8List _unb64(String text) => base64.decode(text);

/// Encodes a frame the way the desktop expects: base64 nonce, ciphertext and tag.
Map<String, String> _seal(List<int> key, String plaintext) {
  final nonce = _bytes(12);
  final box = _aes.encryptSync(Uint8List.fromList(utf8.encode(plaintext)),
      secretKeyData: SecretKeyData(Uint8List.fromList(key)),
      nonce: nonce,
      aad: Uint8List.fromList(utf8.encode(_protocol)));
  return {'n': _b64(nonce), 'c': _b64(box.cipherText), 't': _b64(box.mac.bytes)};
}

String _open(List<int> key, Map<String, Object?> frame) {
  final box = SecretBox(_unb64('${frame['c']}'),
      nonce: _unb64('${frame['n']}'), mac: Mac(_unb64('${frame['t']}')));
  final plain = _aes.decryptSync(box,
      secretKeyData: SecretKeyData(Uint8List.fromList(key)),
      aad: Uint8List.fromList(utf8.encode(_protocol)));
  return utf8.decode(plain);
}


/// 主机明确拒绝配对码：其它地址再试也一样，立即把原因交给用户。
class PairCodeRejected implements Exception {
  const PairCodeRejected(this.message);

  final String message;

  @override
  String toString() => message;
}

/// 并行探测所有地址：首个成功即用，全部失败才报错。
///
/// 主机二维码里可能带多块网卡（虚拟网卡/不同网段）；串行逐个等超时会让配对
/// 看起来"永远在配对中"。这里同时发起，最慢只等单次请求超时。
///
/// [abortOn] 命中时立即以该错误收尾：配对码被主机判定无效/过期时，换地址
/// 重试没有意义，用户需要的是马上看到"重新生成"。
Future<T> firstSuccessful<T>(
  List<String> endpoints,
  Future<T> Function(String endpoint) attempt, {
  String Function(String endpoint, Object error)? describeFailure,
  bool Function(Object error)? abortOn,
}) async {
  if (endpoints.isEmpty) throw StateError('配对码里没有可尝试的电脑地址');
  final winner = Completer<T>();
  final failures = <String>[];
  var pending = endpoints.length;
  for (final endpoint in endpoints) {
    unawaited(attempt(endpoint).then((value) {
      if (!winner.isCompleted) winner.complete(value);
    }, onError: (Object error) {
      if ((abortOn?.call(error) ?? false) && !winner.isCompleted) {
        winner.completeError(StateError('$error'), StackTrace.current);
        return;
      }
      failures.add(describeFailure?.call(endpoint, error) ?? '$endpoint: $error');
      pending -= 1;
      if (pending == 0 && !winner.isCompleted) {
        winner.completeError(StateError(failures.join('；')), StackTrace.current);
      }
    }));
  }
  return winner.future;
}

/// 一次配对尝试失败的可读原因：区分超时、连接失败与主机拒绝，便于用户照着处理。
String describePairFailure(String endpoint, Object error) {
  if (error is TimeoutException) {
    final seconds = error.duration?.inSeconds ?? 20;
    return '$endpoint 无响应（${seconds}s 超时，可能不在同一网络或被防火墙拦截）';
  }
  if (error is SocketException) {
    return '$endpoint 连接失败（${error.osError?.message ?? error.message}）';
  }
  if (error is StateError) return '$endpoint ${error.message}';
  if (error is FormatException) return '$endpoint 返回内容无法解析';
  return '$endpoint $error';
}

/// Pairs, polls and sends over the host's direct endpoint.
class DirectLinkClient {
  DirectLinkClient([this._storage = const AppSecureStorage(), http.Client? client])
      : _http = client ?? http.Client();

  /// 用一条已保存的配对记录直接建客户端：凭据只在内存里，不写安全存储，
  /// 也不改动当前主机的凭据（隧道按主机 id 各用各的）。
  DirectLinkClient.forRecord(DirectHostRecord record, {http.Client? client})
      : _storage = const AppSecureStorage(),
        _http = client ?? http.Client() {
    _endpoint = record.endpoint;
    _hostId = record.hostId;
    _hostKey = record.hostKey;
    _localKey = record.localKey;
    _peerId = record.peerId;
    _token = record.token;
    _private = record.privateKey;
  }

  final AppSecureStorage _storage;
  final http.Client _http;

  String _endpoint = '';
  String _hostId = '';
  String _hostKey = '';
  String _localKey = '';
  String _peerId = '';
  String _token = '';

  /// 配对私钥：记录绑定的客户端用内存里的这份，否则从安全存储读。
  String _private = '';

  /// Whether a previous pairing is stored on this phone.
  Future<bool> restore() async {
    _token = await _storage.read(key: _tokenKey) ?? '';
    _hostId = await _storage.read(key: _hostIdKey) ?? '';
    _hostKey = await _storage.read(key: _hostKeyKey) ?? '';
    _localKey = await _storage.read(key: _localKeyId) ?? '';
    _peerId = await _storage.read(key: _peerIdKey) ?? '';
    _endpoint = (await SharedPreferences.getInstance()).getString(_endpointKey) ?? '';
    return paired;
  }

  bool get paired => _token.isNotEmpty && _hostKey.isNotEmpty && _endpoint.isNotEmpty;

  /// 配对时主机分配的对端标识；平台按它登记主机票据。未配对时为空串。
  String get peerId => _peerId;

  /// 当前配对的主机地址与设备令牌：换电脑时用来通知旧主机删除本机那一行。
  String get endpoint => _endpoint;
  String get token => _token;
  String get hostId => _hostId;

  /// 把当前配对导出成一条可持久化的主机记录（切到别的电脑时用）。
  Future<DirectHostRecord> exportRecord({required String name, String relayHostId = '', Map<String, Object?> remoteHost = const {}}) async {
    final privateKey = await _storage.read(key: _privateKey) ?? '';
    return DirectHostRecord(
      hostId: _hostId,
      name: name,
      endpoint: _endpoint,
      hostKey: _hostKey,
      localKey: _localKey,
      peerId: _peerId,
      token: _token,
      privateKey: privateKey,
      pairedAt: DateTime.now().toUtc().toIso8601String(),
      relayHostId: relayHostId,
      remoteHost: remoteHost,
    );
  }

  /// 把另一台已配对电脑的凭据载入这条通道（同一时间只有当前主机在用）。
  Future<void> adoptRecord(DirectHostRecord record) async {
    _endpoint = record.endpoint;
    _hostId = record.hostId;
    _hostKey = record.hostKey;
    _localKey = record.localKey;
    _peerId = record.peerId;
    _token = record.token;
    _private = record.privateKey;
    await _storage.write(key: _privateKey, value: record.privateKey);
    await _storage.write(key: _localKeyId, value: record.localKey);
    await _storage.write(key: _tokenKey, value: record.token);
    await _storage.write(key: _hostIdKey, value: record.hostId);
    await _storage.write(key: _hostKeyKey, value: record.hostKey);
    await _storage.write(key: _peerIdKey, value: record.peerId);
    await (await SharedPreferences.getInstance()).setString(_endpointKey, record.endpoint);
  }

  /// Probes every endpoint concurrently; stores the answer of the first that pairs.
  Future<DirectPairResult> pair(AWBotDirectPayload payload, {required String deviceName, required String platform, String deviceCode = '', String clientVersion = '', List<String> capabilities = const []}) async {
    final keyPair = await _x25519.newKeyPair();
    final publicKey = await keyPair.extractPublicKey();
    final MapEntry<String, Map<String, Object?>> paired;
    try {
      paired = await firstSuccessful(payload.endpoints, (endpoint) async {
        final watch = Stopwatch()..start();
        try {
          final reply = await _post(endpoint, '/direct/pair', {
            'code': payload.code,
            'publicKey': _b64(publicKey.bytes),
            'name': deviceName,
            'platform': platform,
            if (deviceCode.isNotEmpty) 'deviceCode': deviceCode,
            if (clientVersion.isNotEmpty) 'clientVersion': clientVersion,
            if (capabilities.isNotEmpty) 'capabilities': capabilities,
          });
          debugPrint('[awbot-pair] $endpoint 成功 ${watch.elapsedMilliseconds}ms');
          return MapEntry(endpoint, reply);
        } on Object catch (error) {
          debugPrint('[awbot-pair] $endpoint 失败 ${watch.elapsedMilliseconds}ms ${error.runtimeType}: $error');
          if (error is StateError && error.message.contains('配对码无效或已过期')) {
            throw PairCodeRejected(error.message);
          }
          rethrow;
        }
      }, describeFailure: describePairFailure, abortOn: (error) => error is PairCodeRejected);
    } on PairCodeRejected catch (error) {
      throw StateError(error.message);
    } on StateError catch (error) {
      throw StateError(
        '无法连接电脑。已尝试：${error.message}。'
        '请检查：① 手机与电脑在同一 Wi-Fi；② 电脑防火墙放行端口；'
        '③ 或让手机登录 DSH Remote 后重新扫码（走中继配对，电脑上输入手机显示的 8 位码）。',
      );
    }
    {
      final endpoint = paired.key;
      final reply = paired.value;
        final hostId = '${reply['hostId'] ?? ''}';
        final hostKey = '${reply['hostPublicKey'] ?? ''}';
        final peerId = '${reply['peerId'] ?? ''}';
        final token = '${reply['token'] ?? ''}';
        if (hostId.isEmpty || hostKey.isEmpty || peerId.isEmpty || token.isEmpty) {
          throw StateError('配对应答不完整');
        }
        _endpoint = endpoint;
        _hostId = hostId;
        _hostKey = hostKey;
        _peerId = peerId;
        _token = token;
        _localKey = _b64(publicKey.bytes);
        final privateBytes = await keyPair.extractPrivateKeyBytes();
        await _storage.write(key: _privateKey, value: _b64(privateBytes));
        await _storage.write(key: _localKeyId, value: _b64(publicKey.bytes));
        await _storage.write(key: _tokenKey, value: token);
        await _storage.write(key: _hostIdKey, value: hostId);
        await _storage.write(key: _hostKeyKey, value: hostKey);
        await _storage.write(key: _peerIdKey, value: peerId);
        await (await SharedPreferences.getInstance()).setString(_endpointKey, endpoint);
        var remoteHost = <String, Object?>{};
        try {
          final sealedReply = reply['sealed'];
          if (sealedReply is Map) {
            final opened = jsonDecode(_open(await _sessionKey(), sealedReply.map((key, value) => MapEntry('$key', value))));
            if (opened is Map && opened['remoteHost'] is Map) {
              remoteHost = (opened['remoteHost'] as Map).map((key, value) => MapEntry('$key', value));
            }
          }
          if (remoteHost.isEmpty && reply['remoteHost'] is Map) {
            remoteHost = (reply['remoteHost'] as Map).map((key, value) => MapEntry('$key', value));
          }
        } on Object catch (error) {
          debugPrint('[awbot-pair] 远程主机信息解析失败：$error');
        }
        final offer = parseDirectPlatformOffer(reply['platformOffer']);
        return DirectPairResult(
          hostId: hostId,
          hostName: payload.hostName,
          peerId: peerId,
          endpoint: endpoint,
          platformOffer: offer.usable ? offer : null,
          relayAvailable: parseDirectRelayAvailable(reply['relay']),
          remoteHost: remoteHost,
        );
    }
  }

  /// 向已配对电脑要一张平台登录邀请（电脑后绑平台时补发）；未绑平台返回 null。
  Future<DirectPlatformOffer?> requestPlatformOffer() async {
    if (!paired) return null;
    final reply = await _post(_endpoint, '/direct/platform-offer', {'token': _token});
    final offer = parseDirectPlatformOffer(reply['platformOffer']);
    return offer.usable ? offer : null;
  }

  /// Pulls pending messages and acknowledges the ones returned.
  Future<List<DirectMessage>> poll() async {
    if (!paired) return const [];
    final key = await _sessionKey();
    final reply = await _post(_endpoint, '/direct/inbox', {'token': _token});
    final frame = reply['frame'];
    if (frame is! Map) return const [];
    final opened = jsonDecode(_open(key, frame.map((key, value) => MapEntry('$key', value)))) as Map;
    final rows = opened['messages'] is List ? opened['messages'] as List : const [];
    final messages = <DirectMessage>[];
    for (final row in rows) {
      if (row is! Map) continue;
      final id = '${row['id'] ?? ''}';
      final text = row['text'];
      if (id.isEmpty || text is! String) continue;
      messages.add(DirectMessage(id: id, at: '${row['at'] ?? ''}', text: text));
    }
        // 不在这里回执：消息真正执行完（或明确失败）后由应用层 ack，避免拉起就清、进程被杀丢消息。
    return messages;
  }

  /// 确认已经执行完的消息：只有确认后主机才会把它们从 outbox 清掉。
  Future<void> ackMessages(List<String> ids) async {
    if (!paired || ids.isEmpty) return;
    final key = await _sessionKey();
    final ack = _seal(key, jsonEncode({'ids': ids}));
    await _post(_endpoint, '/direct/inbox', {'token': _token, 'frame': ack});
  }

  /// Sends one message to the desktop.
  ///
  /// 旧协议（`/direct/send`）保留给兼容：指令改走 [submitCommand]，别再用它下发
  /// 要执行的内容，否则两端各执行一次。
  Future<void> send(String text) async {
    if (!paired) throw StateError('尚未与电脑配对');
    final key = await _sessionKey();
    await _post(_endpoint, '/direct/send', {'token': _token, 'frame': _seal(key, jsonEncode({'text': text}))});
  }

  /// 把一条指令交给电脑执行（方案 §3.2 `/direct/command`）；电脑受理即返回。
  ///
  /// [commandId] 由本机生成，是两端共用的幂等键：同一 id 重投只执行一次。
  Future<DirectCommandAccept> submitCommand({
    required String commandId,
    required String text,
    String? workspaceId,
  }) async {
    if (!paired) throw StateError('尚未与电脑配对');
    final key = await _sessionKey();
    final reply = await _post(_endpoint, '/direct/command', {
      'token': _token,
      'frame': _seal(key, jsonEncode({'commandId': commandId, 'text': text, 'workspaceId': ?workspaceId})),
    });
    final taskId = '${reply['taskId'] ?? ''}';
    if (taskId.isEmpty) throw StateError('电脑没有返回任务号');
    return DirectCommandAccept(taskId: taskId, sessionId: '${reply['sessionId'] ?? ''}');
  }

  /// 按指令 id 问一次状态：事件丢了也能看到进度与终态（轮询兜底）。
  Future<DirectCommandState> commandStatus(String commandId) async {
    if (!paired) throw StateError('尚未与电脑配对');
    final key = await _sessionKey();
    final reply = await _post(_endpoint, '/direct/command-status', {
      'token': _token,
      'frame': _seal(key, jsonEncode({'commandId': commandId})),
    });
    final frame = reply['frame'];
    if (frame is! Map) throw StateError('电脑返回了无法解析的内容');
    final opened = jsonDecode(_open(key, frame.map((key, value) => MapEntry('$key', value))));
    if (opened is! Map) throw StateError('电脑返回了无法解析的内容');
    final status = AwBotCommandStatus.parse(opened['status']);
    if (status == null) throw StateError('电脑返回了无法解析的内容');
    String field(String name) => opened[name] is String ? opened[name] as String : '';
    return DirectCommandState(
      status: status,
      progress: field('progress'),
      result: field('result'),
      taskId: field('taskId'),
      sessionId: field('sessionId'),
    );
  }

  /// 回报本机执行电脑下发任务的状态（方案 §3.2 `/direct/report`）。
  ///
  /// [status] 用 `running` / `blocked` / `done` / `failed` / `canceled`；[progress]
  /// 是进度百分比，本机只用文本（[text]），所以传 null。
  Future<void> reportTask({required String taskId, required String status, int? progress, String? text}) async {
    if (!paired) throw StateError('尚未与电脑配对');
    final key = await _sessionKey();
    await _post(_endpoint, '/direct/report', {
      'token': _token,
      'frame': _seal(key, jsonEncode({'taskId': taskId, 'status': status, 'progress': ?progress, 'text': ?text})),
    });
  }

  /// D2：把平台颁发的一次性设备绑定票据经加密帧交给主机，由主机确认后完成
  /// 主机↔平台绑定。`site` 是手机已登录的平台地址；主机侧确认前不落任何凭据。
  Future<void> sendHostClaim(String site, String bindCode) async {
    if (!paired) throw StateError('主机通道不可用');
    final key = await _sessionKey();
    final body = jsonEncode({'kind': 'host-claim', 'body': jsonEncode({'site': site, 'bindCode': bindCode})});
    await _post(_endpoint, '/direct/host-claim', {'token': _token, 'frame': _seal(key, body)});
  }

  /// 拉取电脑的本机设置（AIPDD Key 与模型授权）：直连可用即可，不要求中继或平台。
  ///
  /// 返回解密后的原始对象，由应用层按 `parsePeerLinkSettings` 的口径套用；
  /// 主机没有可下发的内容时为空对象。
  Future<Map<String, Object?>> fetchSettings() async {
    if (!paired) throw StateError('尚未与电脑配对');
    final key = await _sessionKey();
    final reply = await _post(_endpoint, '/direct/settings', {'token': _token});
    final frame = reply['frame'];
    if (frame is! Map) return const <String, Object?>{};
    final opened = jsonDecode(_open(key, frame.map((key, value) => MapEntry('$key', value))));
    return opened is Map ? opened.map((key, value) => MapEntry('$key', value)) : const <String, Object?>{};
  }

  /// 电脑的工作区列表（方案 §6 `/direct/workspaces`）：只读，不改电脑上任何东西。
  Future<List<AwBotWorkspace>> listWorkspaces() async {
    if (!paired) throw StateError('尚未与电脑配对');
    final key = await _sessionKey();
    final reply = await _post(_endpoint, '/direct/workspaces', {'token': _token});
    return parseAwBotWorkspaces(_openReply(key, reply)['workspaces']);
  }

  /// 电脑最近的会话（`/direct/sessions`）：不给 [workspaceId] 就是全部工作区。
  Future<List<AwBotSession>> listSessions({String? workspaceId, int? limit}) async {
    if (!paired) throw StateError('尚未与电脑配对');
    final key = await _sessionKey();
    final reply = await _post(_endpoint, '/direct/sessions', {
      'token': _token,
      'frame': _seal(key, jsonEncode({'workspaceId': ?workspaceId, 'limit': ?limit})),
    });
    return parseAwBotSessions(_openReply(key, reply)['sessions']);
  }

  /// 一条会话的只读文本记录（`/direct/transcript`）：电脑认不出这条会话时报错。
  Future<AwBotTranscript> readTranscript({required String sessionId, int? limit}) async {
    if (!paired) throw StateError('尚未与电脑配对');
    final key = await _sessionKey();
    final reply = await _post(_endpoint, '/direct/transcript', {
      'token': _token,
      'frame': _seal(key, jsonEncode({'sessionId': sessionId, 'limit': ?limit})),
    });
    final transcript = parseAwBotTranscript(_openReply(key, reply));
    if (transcript == null) throw StateError('电脑返回了无法解析的内容');
    return transcript;
  }

  /// 请主机给出它的 DSH Remote 配对准入文本：正是主机 Remote 插件屏幕上那张
  /// 二维码的内容，手机拿它走自己的远程配对流程。
  ///
  /// 主机没启用远程、或拒绝这次请求时抛 `StateError('远程配对不可用')`。
  Future<String> relayStart() async {
    if (!paired) throw StateError('远程配对不可用');
    final key = await _sessionKey();
    final Map<String, Object?> reply;
    try {
      reply = await _post(_endpoint, '/direct/relay-start', {
        'token': _token,
        'frame': _seal(key, jsonEncode(const <String, Object?>{})),
      });
    } on StateError {
      throw StateError('远程配对不可用');
    }
    final frame = reply['frame'];
    if (frame is! Map) throw StateError('远程配对不可用');
    final opened = jsonDecode(_open(key, frame.map((key, value) => MapEntry('$key', value))));
    final text = opened is Map ? opened['pairingText'] : null;
    if (text is! String || text.isEmpty) throw StateError('远程配对不可用');
    return text;
  }

  /// 把远程配对流程里的 8 位校验码交回主机，由主机替你提交；服务器确认后
  /// 远程通道才算对上。
  Future<void> relayConfirm(String verificationCode, {String? sessionId}) async {
    if (!paired) throw StateError('远程配对不可用');
    final key = await _sessionKey();
    await _post(_endpoint, '/direct/relay-confirm', {
      'token': _token,
      'frame': _seal(key, jsonEncode({'verificationCode': verificationCode, 'sessionId': ?sessionId})),
    });
  }

  /// 直连隧道的一次性通道票据（隧道帧 v1）：设备令牌 + 加密帧 `seal({})`，
  /// 应答的加密帧里是 32B 票据，手机把它放进 `auth` 帧认证数据通道。
  ///
  /// 主机没有这条端点（旧版 EXE）或拒绝时抛出原因，由链路层如实报给界面。
  Future<String> requestTunnelTicket() async {
    if (!paired) throw StateError('直连隧道不可用');
    final key = await _sessionKey();
    final reply = await _post(_endpoint, '/direct/tunnel/ticket', {
      'token': _token,
      'frame': _seal(key, jsonEncode(const <String, Object?>{})),
    });
    final ticket = _openReply(key, reply)['ticket'];
    if (ticket is! String || ticket.isEmpty) throw StateError('电脑没有给出直连隧道票据');
    return ticket;
  }

  /// Exchanges one WebRTC signal frame (offer / answer / ice) with the desktop and
  /// returns whatever the desktop queued for this phone. Both sides carry the
  /// signaling over the already-paired encrypted channel, so no platform is needed.
  Future<List<DirectSignal>> exchangeSignal({String? kind, String? body}) async {
    if (!paired) throw StateError('尚未与电脑配对');
    final key = await _sessionKey();
    final reply = await _post(_endpoint, '/direct/signal', {
      'token': _token,
      if (kind != null && body != null) 'frame': _seal(key, jsonEncode({'kind': kind, 'body': body})),
    });
    final frame = reply['frame'];
    if (frame is! Map) return const [];
    final opened = jsonDecode(_open(key, frame.map((key, value) => MapEntry('$key', value)))) as Map;
    final rows = opened['signals'] is List ? opened['signals'] as List : const [];
    final signals = <DirectSignal>[];
    for (final row in rows) {
      if (row is! Map) continue;
      final kind = '${row['kind'] ?? ''}';
      final body = row['body'];
      final id = '${row['id'] ?? ''}';
      if (id.isEmpty || body is! String || !const ['offer', 'answer', 'ice'].contains(kind)) continue;
      signals.add(DirectSignal(id: id, kind: kind, body: body));
    }
    return signals;
  }

  /// Forgets the pairing. Best effort tells the host to drop this phone's row too,
  /// so switching computers never leaves the old one listing a phone it cannot reach.
  Future<void> unpair() async {
    await unpairRemote(_endpoint, _token);
    for (final key in [_tokenKey, _privateKey, _localKeyId, _hostIdKey, _hostKeyKey, _peerIdKey]) {
      await _storage.write(key: key, value: null);
    }
    await (await SharedPreferences.getInstance()).remove(_endpointKey);
    _token = '';
    _hostId = '';
    _hostKey = '';
    _localKey = '';
    _peerId = '';
    _endpoint = '';
  }

  /// 通知一台旧主机解除本机配对；失败只记日志，不影响继续连接新电脑。
  Future<void> unpairRemote(String endpoint, String token) async {
    if (endpoint.isEmpty || token.isEmpty) return;
    try {
      await _post(endpoint, '/direct/unpair', {'token': token}).timeout(const Duration(seconds: 3));
    } on Object catch (error) {
      debugPrint('[awbot-pair] 通知旧电脑解除配对失败（忽略）：$error');
    }
  }

  Future<List<int>> _sessionKey() async {
    final private = _private.isNotEmpty ? _private : (await _storage.read(key: _privateKey) ?? '');
    if (private.isEmpty || _localKey.isEmpty) throw StateError('缺少本机配对私钥，请重新配对');
    final keyPair = SimpleKeyPairData(
      _unb64(private),
      publicKey: SimplePublicKey(_unb64(_localKey), type: KeyPairType.x25519),
      type: KeyPairType.x25519,
    );
    final shared = await _x25519.sharedSecretKey(
      keyPair: keyPair,
      remotePublicKey: SimplePublicKey(_unb64(_hostKey), type: KeyPairType.x25519),
    );
    final derived = await _hkdf.deriveKey(
      secretKey: shared,
      nonce: utf8.encode('$_hostId|$_peerId'),
      info: utf8.encode(_protocol),
    );
    return derived.extractBytes();
  }

  /// 应答里那枚加密帧：解不开或缺帧都按「电脑返回了无法解析的内容」处理。
  Map<String, Object?> _openReply(List<int> key, Map<String, Object?> reply) {
    final frame = reply['frame'];
    if (frame is! Map) throw StateError('电脑返回了无法解析的内容');
    final opened = jsonDecode(_open(key, frame.map((name, value) => MapEntry('$name', value))));
    if (opened is! Map) throw StateError('电脑返回了无法解析的内容');
    return opened.map((name, value) => MapEntry('$name', value));
  }

  Future<Map<String, Object?>> _post(String endpoint, String path, Map<String, Object?> body) async {
    final response = await _http
        .post(Uri.parse('$endpoint$path'), headers: {'content-type': 'application/json'}, body: jsonEncode(body))
        .timeout(const Duration(seconds: 20));
    final Object? decoded;
    try {
      decoded = response.body.isEmpty ? null : jsonDecode(response.body);
    } on FormatException {
      throw StateError('电脑返回了无法解析的内容');
    }
    if (decoded is! Map) throw StateError('电脑返回了无法解析的内容');
    final reply = decoded.map((key, value) => MapEntry('$key', value));
    if (reply['ok'] != true) throw StateError('${reply['error'] ?? '电脑请求失败（${response.statusCode}）'}');
    return reply;
  }
}
