// 直连兜底的三条指令帧（方案 §3.2）：/direct/command、/direct/command-status、
// /direct/report。测试按生产同一套 X25519 + HKDF 自己解帧，校验字段而不是信任
// 客户端自己的解析。

import 'dart:convert';

import 'package:awbot_link/awbot_link.dart' show AWBotDirectPayload;
import 'package:cryptography/cryptography.dart';
import 'package:cryptography/dart.dart' show DartAesGcm, DartX25519;
import 'package:dsh_app/awbot/awbot_command.dart';
import 'package:dsh_app/awbot/direct_link.dart';
import 'package:dsh_app/secrets/secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

const String _endpoint = 'http://127.0.0.1:9';

final _x25519 = DartX25519();
final _aes = DartAesGcm.with256bits();

final _aad = utf8.encode('awbotdsh-direct-v1');

/// 与 `direct_link.dart` 的 `_seal` 同一份帧格式：nonce / 密文 / tag 各自 base64。
Map<String, String> _seal(List<int> key, String plaintext) {
  final nonce = List<int>.generate(12, (index) => index);
  final box = _aes.encryptSync(
    utf8.encode(plaintext),
    secretKeyData: SecretKeyData(key),
    nonce: nonce,
    aad: _aad,
  );
  return {
    'n': base64.encode(nonce),
    'c': base64.encode(box.cipherText),
    't': base64.encode(box.mac.bytes),
  };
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

/// 一台假电脑：配对材料齐备、每个请求帧都解开记账，应答由测试决定。
class _Host {
  _Host._(this._key, this.client);

  final List<int> _key;
  final DirectLinkClient client;

  /// 请求到达的路径与解开后的帧，按顺序。
  final List<String> paths = [];
  final List<Map<String, Object?>> frames = [];

  /// 应答一枚加密帧（`/direct/command-status` 的形状）。
  Map<String, Object?> sealedFrame(Map<String, Object?> frame) => {'ok': true, 'frame': _seal(_key, jsonEncode(frame))};

  static Future<_Host> start(
    Future<http.Response> Function(_Host host, Map<String, Object?> frame, String path) answer,
  ) async {
    final phone = await _x25519.newKeyPair();
    final phonePublic = await phone.extractPublicKey();
    final host = await _x25519.newKeyPair();
    final hostPublic = await host.extractPublicKey();
    final shared = await _x25519.sharedSecretKey(keyPair: phone, remotePublicKey: hostPublic);
    final derived = await Hkdf(hmac: Hmac.sha256(), outputLength: 32).deriveKey(
      secretKey: shared,
      nonce: utf8.encode('host-1|peer-1'),
      info: utf8.encode('awbotdsh-direct-v1'),
    );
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
      return answer(harness, frame is Map ? harness.frames.last : const <String, Object?>{}, request.url.path);
    });
    harness = _Host._(key, DirectLinkClient(storage, mock));
    await harness.client.restore();
    return harness;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('/direct/command：帧里带 commandId/text，应答取 taskId 与 sessionId', () async {
    final host = await _Host.start(
      (host, frame, path) async => http.Response(jsonEncode({'ok': true, 'taskId': 'task-1', 'sessionId': 'sess-1'}), 200),
    );
    final accepted = await host.client.submitCommand(commandId: 'ph-1-abcdef', text: '打开小红书');

    expect(host.paths, ['/direct/command']);
    expect(host.frames.single, {'commandId': 'ph-1-abcdef', 'text': '打开小红书'});
    expect(accepted.taskId, 'task-1');
    expect(accepted.sessionId, 'sess-1');
  });

  test('/direct/command：给了工作区就原样进帧；电脑没给 taskId 视为受理失败', () async {
    final host = await _Host.start(
      (host, frame, path) async => http.Response(jsonEncode({'ok': true, 'taskId': 'task-1'}), 200),
    );
    await host.client.submitCommand(commandId: 'ph-1-abcdef', text: '整理今天的待办', workspaceId: 'ws-1');
    expect(host.frames.single['workspaceId'], 'ws-1');

    final empty = await _Host.start((host, frame, path) async => http.Response(jsonEncode({'ok': true}), 200));
    await expectLater(empty.client.submitCommand(commandId: 'ph-1-abcdef', text: 'x'), throwsA(isA<StateError>()));
  });

  test('/direct/command-status：请求带 commandId，解密应答帧取状态与进度', () async {
    final host = await _Host.start(
      (host, frame, path) async => http.Response(
        jsonEncode(
          host.sealedFrame({
            'status': 'blocked',
            'progress': '等待在手机上的确认',
            'taskId': 'task-1',
            'sessionId': 'sess-1',
          }),
        ),
        200,
      ),
    );
    final state = await host.client.commandStatus('ph-1-abcdef');

    expect(host.paths, ['/direct/command-status']);
    expect(host.frames.single, {'commandId': 'ph-1-abcdef'});
    expect(state.status, AwBotCommandStatus.blocked);
    expect(state.progress, '等待在手机上的确认');
    expect(state.result, '');
    expect(state.taskId, 'task-1');
    expect(state.sessionId, 'sess-1');
  });

  test('/direct/command-status：终态结果与不认识的状态各按一头处理', () async {
    final done = await _Host.start(
      (host, frame, path) async => http.Response(
        jsonEncode(host.sealedFrame({'status': 'done', 'result': '已经打开了', 'taskId': 'task-1'})),
        200,
      ),
    );
    final state = await done.client.commandStatus('ph-1-abcdef');
    expect(state.status, AwBotCommandStatus.done);
    expect(state.result, '已经打开了');

    final weird = await _Host.start(
      (host, frame, path) async => http.Response(jsonEncode(host.sealedFrame({'status': 'exploded'})), 200),
    );
    await expectLater(weird.client.commandStatus('ph-1-abcdef'), throwsA(isA<StateError>()));
  });

  test('/direct/report：帧里是 taskId/status/text，空字段不塞', () async {
    final host = await _Host.start(
      (host, frame, path) async => http.Response(jsonEncode({'ok': true}), 200),
    );
    await host.client.reportTask(taskId: 'm-1', status: 'blocked', text: '等待在手机上的确认：camera');

    expect(host.paths, ['/direct/report']);
    expect(host.frames.single, {
      'taskId': 'm-1',
      'status': 'blocked',
      'text': '等待在手机上的确认：camera',
    });
  });

  test('刚配对成功就能发指令：本机公钥已进内存，不报缺少配对私钥', () async {
    final hostPair = await _x25519.newKeyPair();
    final hostPublic = await hostPair.extractPublicKey();
    late List<int> key;
    final frames = <Map<String, Object?>>[];
    final mock = MockClient((request) async {
      final body = (jsonDecode(request.body) as Map).cast<String, Object?>();
      if (request.url.path == '/direct/pair') {
        final phonePublic = SimplePublicKey(base64.decode(body['publicKey'] as String), type: KeyPairType.x25519);
        final shared = await _x25519.sharedSecretKey(keyPair: hostPair, remotePublicKey: phonePublic);
        final derived = await Hkdf(hmac: Hmac.sha256(), outputLength: 32).deriveKey(
          secretKey: shared,
          nonce: utf8.encode('host-1|peer-1'),
          info: utf8.encode('awbotdsh-direct-v1'),
        );
        key = await derived.extractBytes();
        return http.Response(
          jsonEncode({
            'ok': true,
            'peerId': 'peer-1',
            'hostId': 'host-1',
            'hostName': '测试主机',
            'hostPublicKey': base64.encode(hostPublic.bytes),
            'token': 'token-1',
          }),
          200,
          headers: const {'content-type': 'application/json; charset=utf-8'},
        );
      }
      expect(body['token'], 'token-1');
      if (request.url.path == '/direct/settings') {
        return http.Response(
          jsonEncode({'ok': true, 'frame': _seal(key, jsonEncode({'aipddApiKey': 'sk-test'}))}),
          200,
          headers: const {'content-type': 'application/json; charset=utf-8'},
        );
      }
      final frame = body['frame'] as Map;
      frames.add((jsonDecode(_open(key, frame.cast<String, Object?>())) as Map).cast<String, Object?>());
      return http.Response(
        jsonEncode({'ok': true, 'taskId': 'task-1'}),
        200,
        headers: const {'content-type': 'application/json; charset=utf-8'},
      );
    });
    SharedPreferences.setMockInitialValues({});
    final client = DirectLinkClient(_MemoryStorage(), mock);
    const payload = AWBotDirectPayload(hostId: 'host-1', hostName: '测试主机', endpoints: [_endpoint], code: 'AB12-CD34');
    await client.pair(payload, deviceName: '测试手机', platform: 'android');
    final accepted = await client.submitCommand(commandId: 'ph-1-abcdef', text: '打开小红书');
    expect(accepted.taskId, 'task-1');
    expect(frames.single['text'], '打开小红书');
    // 同一个配对会话立刻拉设置：AIPDD Key 能下发（此前会因内存缺本机公钥而整段失败）。
    final settings = await client.fetchSettings();
    expect(settings['aipddApiKey'], 'sk-test');
  });

  test('重新扫码配对可切到新电脑，并能通知旧电脑解除本机', () async {
    final hosts = <int, SimpleKeyPair>{9: await _x25519.newKeyPair(), 10: await _x25519.newKeyPair()};
    final unpairs = <Map<String, Object?>>[];
    final mock = MockClient((request) async {
      final body = (jsonDecode(request.body) as Map).cast<String, Object?>();
      if (request.url.path == '/direct/unpair') {
        unpairs.add(body);
        return http.Response('{"ok":true}', 200, headers: const {'content-type': 'application/json; charset=utf-8'});
      }
      final port = request.url.port;
      final hostPair = hosts[port];
      if (hostPair == null) return http.Response('{"ok":false,"error":"unknown"}', 200);
      if (request.url.path == '/direct/pair') {
        final hostPublic = await hostPair.extractPublicKey();
        return http.Response(
          jsonEncode({
            'ok': true,
            'peerId': 'peer-$port',
            'hostId': 'host-$port',
            'hostName': 'host-$port',
            'hostPublicKey': base64.encode(hostPublic.bytes),
            'token': 'token-$port',
          }),
          200,
          headers: const {'content-type': 'application/json; charset=utf-8'},
        );
      }
      return http.Response('{"ok":true,"taskId":"task-$port"}', 200, headers: const {'content-type': 'application/json; charset=utf-8'});
    });
    SharedPreferences.setMockInitialValues({});
    final client = DirectLinkClient(_MemoryStorage(), mock);
    await client.pair(
      const AWBotDirectPayload(hostId: 'host-9', hostName: 'A', endpoints: ['http://127.0.0.1:9'], code: 'AB12-CD34'),
      deviceName: '测试手机',
      platform: 'android',
    );
    final oldEndpoint = client.endpoint;
    final oldToken = client.token;
    expect(oldEndpoint, 'http://127.0.0.1:9');

    await client.pair(
      const AWBotDirectPayload(hostId: 'host-10', hostName: 'B', endpoints: ['http://127.0.0.1:10'], code: 'AB12-CD34'),
      deviceName: '测试手机',
      platform: 'android',
    );
    expect(client.endpoint, 'http://127.0.0.1:10');
    expect(client.token, 'token-10');

    await client.unpairRemote(oldEndpoint, oldToken);
    expect(unpairs.single['token'], 'token-9');
  });
}
