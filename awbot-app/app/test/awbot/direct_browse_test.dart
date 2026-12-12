// 只读镜像的三条直连帧（方案 §3.2）：/direct/workspaces、/direct/sessions、
// /direct/transcript。测试按生产同一套 X25519 + HKDF 自己解帧，校验发出的字段与
// 收到的内容，而不是信任客户端自己的约定。

import 'dart:convert';

import 'package:cryptography/cryptography.dart';
import 'package:cryptography/dart.dart' show DartAesGcm, DartX25519;
import 'package:dsh_app/awbot/direct_link.dart';
import 'package:dsh_app/secrets/secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

const String _endpoint = 'http://127.0.0.1:9';

final _x25519 = DartX25519();
final _aes = DartAesGcm.with256bits();

/// 与 `direct_link.dart` 的 `_seal` 同一份帧格式：nonce / 密文 / tag 各自 base64。
final _aad = utf8.encode('awbotdsh-direct-v1');

Map<String, String> _seal(List<int> key, String plaintext) {
  final nonce = List<int>.generate(12, (index) => index);
  final box = _aes.encryptSync(utf8.encode(plaintext), secretKeyData: SecretKeyData(key), nonce: nonce, aad: _aad);
  return {'n': base64.encode(nonce), 'c': base64.encode(box.cipherText), 't': base64.encode(box.mac.bytes)};
}

String _open(List<int> key, Map<String, Object?> frame) {
  final box = SecretBox(
    base64.decode('${frame['c']}'),
    nonce: base64.decode('${frame['n']}'),
    mac: Mac(base64.decode('${frame['t']}')),
  );
  return utf8.decode(_aes.decryptSync(box, secretKeyData: SecretKeyData(key), aad: _aad));
}

class _MemoryStorage extends AppSecureStorage {
  _MemoryStorage();

  final Map<String, String> values = {};

  @override
  Future<String?> read({required String key}) async => values[key];

  @override
  Future<void> write({required String key, required String? value}) async {
    if (value == null) {
      values.remove(key);
    } else {
      values[key] = value;
    }
  }
}

/// 一台假电脑：配对材料齐备，请求帧解开记账，应答由测试决定。
class _Host {
  _Host._(this._key, this.client);

  final List<int> _key;
  final DirectLinkClient client;

  /// 请求到达的路径与解开后的帧，按顺序（不带帧的请求只记路径）。
  final List<String> paths = [];
  final List<Map<String, Object?>> frames = [];

  /// 应答一枚加密帧（只读镜像的三种形状都由调用方给） 。
  Map<String, Object?> sealedFrame(Map<String, Object?> frame) => {'ok': true, 'frame': _seal(_key, jsonEncode(frame))};

  static Future<_Host> start(Future<http.Response> Function(_Host host, Map<String, Object?> frame) answer) async {
    final phone = await _x25519.newKeyPair();
    final phonePublic = await phone.extractPublicKey();
    final host = await _x25519.newKeyPair();
    final hostPublic = await host.extractPublicKey();
    final shared = await _x25519.sharedSecretKey(keyPair: phone, remotePublicKey: hostPublic);
    final derived = await Hkdf(
      hmac: Hmac.sha256(),
      outputLength: 32,
    ).deriveKey(secretKey: shared, nonce: utf8.encode('host-1|peer-1'), info: utf8.encode('awbotdsh-direct-v1'));
    final key = await derived.extractBytes();

    final storage = _MemoryStorage()
      ..values['awbot.directToken'] = 'token-1'
      ..values['awbot.directHostId'] = 'host-1'
      ..values['awbot.directHostKey'] = base64.encode(hostPublic.bytes)
      ..values['awbot.directLocalKey'] = base64.encode(phonePublic.bytes)
      ..values['awbot.directPrivate'] = base64.encode(await phone.extractPrivateKeyBytes())
      ..values['awbot.directPeerId'] = 'peer-1';
    SharedPreferences.setMockInitialValues({'awbot.directEndpoint': _endpoint});

    late final _Host harness;
    final mock = MockClient((request) async {
      final body = (jsonDecode(request.body) as Map).cast<String, Object?>();
      expect(body['token'], 'token-1', reason: '每个请求都带配对令牌');
      final frame = body['frame'];
      if (frame is Map) {
        harness.frames.add((jsonDecode(_open(key, frame.cast<String, Object?>())) as Map).cast<String, Object?>());
      }
      harness.paths.add(request.url.path);
      return answer(harness, frame is Map ? harness.frames.last : const <String, Object?>{});
    });
    harness = _Host._(key, DirectLinkClient(storage, mock));
    await harness.client.restore();
    return harness;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('/direct/workspaces：只带令牌、不发帧，解应答帧取工作区并丢弃坏条目', () async {
    final host = await _Host.start(
      (host, frame) async => http.Response(
        jsonEncode(
          host.sealedFrame({
            'workspaces': [
              {'id': 'ws-1', 'title': '工位', 'path': '/home/me/work'},
              {'id': '', 'title': '没有 id'},
              {'id': 'ws-2', 'title': 9, 'path': null},
            ],
          }),
        ),
        200,
      ),
    );
    final workspaces = await host.client.listWorkspaces();

    expect(host.paths, ['/direct/workspaces']);
    expect(host.frames, isEmpty, reason: '工作区列表没有入参，不发帧');
    expect(workspaces.map((workspace) => workspace.id), ['ws-1', 'ws-2']);
    expect(workspaces.first.title, '工位');
    expect(workspaces.first.path, '/home/me/work');
    expect(workspaces.last.title, '');
  });

  test('/direct/sessions：给了工作区与条数就进帧，不给就不塞', () async {
    final filtered = await _Host.start(
      (host, frame) async => http.Response(
        jsonEncode(
          host.sealedFrame({
            'sessions': [
              {'id': 's-1', 'title': '整理待办', 'createdAt': 1767312000000},
            ],
          }),
        ),
        200,
      ),
    );
    final sessions = await filtered.client.listSessions(workspaceId: 'ws-1', limit: 20);

    expect(filtered.paths, ['/direct/sessions']);
    expect(filtered.frames.single, {'workspaceId': 'ws-1', 'limit': 20});
    expect(sessions.single.id, 's-1');
    expect(sessions.single.createdAt, DateTime.fromMillisecondsSinceEpoch(1767312000000));

    final all = await _Host.start(
      (host, frame) async => http.Response(jsonEncode(host.sealedFrame({'sessions': const []})), 200),
    );
    await all.client.listSessions();
    expect(all.frames.single, isEmpty, reason: '不给工作区就是全部工作区');
  });

  test('/direct/transcript：帧里带 sessionId 与 limit，应答取会话与消息', () async {
    final host = await _Host.start(
      (host, frame) async => http.Response(
        jsonEncode(
          host.sealedFrame({
            'session': {'id': 's-1', 'title': '整理待办'},
            'messages': [
              {'role': 'user', 'text': '整理一下今天的待办'},
              {'role': 'assistant', 'text': '已经整理好三条。'},
              {'role': 'assistant'},
            ],
          }),
        ),
        200,
      ),
    );
    final transcript = await host.client.readTranscript(sessionId: 's-1', limit: 50);

    expect(host.paths, ['/direct/transcript']);
    expect(host.frames.single, {'sessionId': 's-1', 'limit': 50});
    expect(transcript.sessionId, 's-1');
    expect(transcript.title, '整理待办');
    expect(transcript.messages.map((message) => message.text), ['整理一下今天的待办', '已经整理好三条。']);
  });

  test('/direct/transcript：应答里没有可用的 session 视为读取失败', () async {
    final host = await _Host.start(
      (host, frame) async => http.Response(jsonEncode(host.sealedFrame({'messages': const []})), 200),
    );
    await expectLater(host.client.readTranscript(sessionId: 's-1'), throwsA(isA<StateError>()));
  });

  test('未配对时三个只读请求都按「尚未与电脑配对」失败', () async {
    final client = DirectLinkClient(_MemoryStorage(), MockClient((request) async => http.Response('{}', 200)));
    expect(client.paired, isFalse);
    await expectLater(client.listWorkspaces(), throwsA(isA<StateError>()));
    await expectLater(client.listSessions(), throwsA(isA<StateError>()));
    await expectLater(client.readTranscript(sessionId: 's-1'), throwsA(isA<StateError>()));
  });
}
