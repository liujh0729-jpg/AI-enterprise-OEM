// 远程主机页选中一台直连电脑之后：它既是 AWBot 的当前主机，也是聊天/会话的
// 主机（聊天经直连隧道跑在那台电脑上）；启动时仍按上次的主机选择，不抢占。

import 'dart:convert';

import 'package:dsh_app/awbot/awbot_state.dart';
import 'package:dsh_app/awbot/awbot_stores.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _secrets = MethodChannel('plugins.it_nomads.com/flutter_secure_storage');

DirectHostRecord _host(String id, String name) => DirectHostRecord(
  hostId: id,
  name: name,
  endpoint: 'http://127.0.0.1:1',
  hostKey: '$id-key',
  localKey: 'local-$id',
  peerId: 'peer-$id',
  token: 'token-$id',
  privateKey: 'private-$id',
  pairedAt: '2026-12-12T00:00:00.000Z',
);

void _installSecrets(Map<String, String> seed) {
  final store = Map<String, String>.from(seed);
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(_secrets, (call) async {
    final args = (call.arguments as Map?) ?? const {};
    final key = args['key'] as String?;
    switch (call.method) {
      case 'read':
        return key == null ? null : store[key];
      case 'write':
        final value = args['value'] as String?;
        if (key != null) {
          if (value == null) {
            store.remove(key);
          } else {
            store[key] = value;
          }
        }
        return null;
      case 'delete':
        if (key != null) store.remove(key);
        return null;
      case 'deleteAll':
        store.clear();
        return null;
      case 'readAll':
        return Map<String, String>.from(store);
      case 'containsKey':
        return key != null && store.containsKey(key);
    }
    return null;
  });
  addTearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(_secrets, null);
  });
}

Future<void> _boot(ProviderContainer container) async {
  container.read(awbotProvider);
  for (var attempt = 0; attempt < 200 && !container.read(awbotProvider).ready; attempt += 1) {
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
  expect(container.read(awbotProvider).ready, isTrue, reason: '启动读完了偏好与密钥库');
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({
      awbotActiveDirectHostKey: 'host-a',
    });
    _installSecrets({
      DirectHostStore.storageKey: jsonEncode([
        _host('host-a', 'A 电脑').toJson(),
        _host('host-b', 'B 电脑').toJson(),
      ]),
    });
  });

  test('启动时沿用上次的主机选择，不把聊天从本机抢走', () async {
    final container = ProviderContainer();
    addTearDown(container.dispose);

    await _boot(container);

    expect(container.read(awbotProvider).directHost, 'A 电脑');
    expect(container.read(activeHostProvider), HostRef.local, reason: '冷启动按上次的选择');
  });

  test('选中一台电脑：聊天跟着切到它，再点回来也收得回', () async {
    final container = ProviderContainer();
    addTearDown(container.dispose);
    await _boot(container);

    await container.read(awbotProvider.notifier).switchDirectHost('host-b');
    expect(container.read(activeHostProvider), const HostRef.direct('host-b', name: 'B 电脑'));

    // 已经在 B 上时再点一次：聊天若离开了它（例如手动切了本机），要能收回。
    container.read(activeHostProvider.notifier).select(HostRef.local);
    await container.read(awbotProvider.notifier).switchDirectHost('host-b');
    expect(container.read(activeHostProvider), const HostRef.direct('host-b', name: 'B 电脑'));
  });

  test('换到另一台电脑：聊天也跟着换', () async {
    final container = ProviderContainer();
    addTearDown(container.dispose);
    await _boot(container);

    await container.read(awbotProvider.notifier).switchDirectHost('host-b');
    await container.read(awbotProvider.notifier).switchDirectHost('host-a');
    expect(container.read(activeHostProvider), const HostRef.direct('host-a', name: 'A 电脑'));

    // 解除当前主机：聊天回到本机，不留在连不上的电脑上。
    await container.read(awbotProvider.notifier).unpairDirectHost('host-a');
    expect(container.read(activeHostProvider), HostRef.local);
  });
}