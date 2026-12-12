// 多主机切换：指令与电脑来任务按 hostId 分 key，换主机时先存当前那台、再载入
// 目标那台的一份——A 电脑的指令不会跟着到 B，也不会被重投给 B。

import 'dart:convert';

import 'package:dsh_app/awbot/awbot_command.dart';
import 'package:dsh_app/awbot/awbot_state.dart';
import 'package:dsh_app/awbot/awbot_stores.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _secrets = MethodChannel('plugins.it_nomads.com/flutter_secure_storage');

/// 手机上已配对的两台电脑：A 是当前主机，B 在列表里等切换。
List<DirectHostRecord> _hosts() => [
  DirectHostRecord(
    hostId: 'host-a',
    name: 'A 电脑',
    endpoint: 'http://127.0.0.1:1',
    hostKey: 'host-a-key',
    localKey: 'local-a',
    peerId: 'peer-a',
    token: 'token-a',
    privateKey: 'private-a',
    pairedAt: '2026-12-12T00:00:00.000Z',
  ),
  DirectHostRecord(
    hostId: 'host-b',
    name: 'B 电脑',
    endpoint: 'http://127.0.0.1:1',
    hostKey: 'host-b-key',
    localKey: 'local-b',
    peerId: 'peer-b',
    token: 'token-b',
    privateKey: 'private-b',
    pairedAt: '2026-12-12T00:00:00.000Z',
  ),
];

Map<String, Object?> _row(String id, {String status = 'queued'}) => AwBotCommand(
  commandId: id,
  text: '指令 $id',
  status: AwBotCommandStatus.parse(status)!,
  at: DateTime.parse('2026-12-12T00:00:00.000Z'),
).toJson();

/// 密钥库在单元测试里没有原生实现：用一张内存表顶上，顺带存住主机列表。
Map<String, String> _installSecrets(Map<String, String> seed) {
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
  return store;
}

Future<AWBotUiState> _boot(ProviderContainer container) async {
  container.read(awbotProvider);
  for (var attempt = 0; attempt < 200 && !container.read(awbotProvider).ready; attempt += 1) {
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
  final state = container.read(awbotProvider);
  expect(state.ready, isTrue, reason: '启动读完了偏好与密钥库');
  return state;
}

List<String> _ids(Iterable<AwBotCommand> commands) => [for (final command in commands) command.commandId];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('每台电脑的指令分成两份：启动只载入当前主机那份', () async {
    SharedPreferences.setMockInitialValues({
      awbotActiveDirectHostKey: 'host-a',
      AWBotHostLedgerStore.commandsKey('host-a'): jsonEncode([_row('cm-a-0001')]),
      AWBotHostLedgerStore.commandsKey('host-b'): jsonEncode([_row('cm-b-0001')]),
      AWBotHostLedgerStore.inboundKey('host-b'): jsonEncode([_row('in-b-0001', status: 'done')]),
    });
    _installSecrets({DirectHostStore.storageKey: jsonEncode([for (final host in _hosts()) host.toJson()])});
    final container = ProviderContainer();
    addTearDown(container.dispose);

    final state = await _boot(container);

    expect(state.directHost, 'A 电脑');
    expect(_ids(state.commands), ['cm-a-0001'], reason: 'B 电脑的指令不进来');
    expect(state.inboundTasks, isEmpty, reason: 'B 电脑的来任务也不进来');
  });

  test('切到另一台：当前那份存回原主机，界面上只留目标主机的记录', () async {
    SharedPreferences.setMockInitialValues({
      awbotActiveDirectHostKey: 'host-a',
      AWBotHostLedgerStore.commandsKey('host-a'): jsonEncode([_row('cm-a-0001')]),
      AWBotHostLedgerStore.commandsKey('host-b'): jsonEncode([_row('cm-b-0001')]),
      AWBotHostLedgerStore.inboundKey('host-b'): jsonEncode([_row('in-b-0001', status: 'done')]),
    });
    _installSecrets({DirectHostStore.storageKey: jsonEncode([for (final host in _hosts()) host.toJson()])});
    final container = ProviderContainer();
    addTearDown(container.dispose);
    await _boot(container);

    await container.read(awbotProvider.notifier).switchDirectHost('host-b');

    final state = container.read(awbotProvider);
    expect(state.directHost, 'B 电脑');
    expect([for (final host in state.directHosts) host.active ? host.id : ''], ['', 'host-b']);
    expect(_ids(state.commands), ['cm-b-0001']);
    expect(_ids(state.inboundTasks.values), ['in-b-0001']);

    // A 电脑那条没跑完的指令留在它自己的台账里，标成已取消：不会被当成还要重投。
    final left = await const AWBotHostLedgerStore().read('host-a');
    expect(left.commands.single.status, AwBotCommandStatus.canceled);
    final target = await const AWBotHostLedgerStore().read('host-b');
    expect(target.commands.single.status, AwBotCommandStatus.queued, reason: '目标主机那份原样保留');
  });

  test('解除当前主机后切到剩下那台，最后没有主机时状态清空', () async {
    SharedPreferences.setMockInitialValues({
      awbotActiveDirectHostKey: 'host-a',
      AWBotHostLedgerStore.commandsKey('host-a'): jsonEncode([_row('cm-a-0001')]),
      AWBotHostLedgerStore.commandsKey('host-b'): jsonEncode([_row('cm-b-0001')]),
    });
    _installSecrets({DirectHostStore.storageKey: jsonEncode([for (final host in _hosts()) host.toJson()])});
    final container = ProviderContainer();
    addTearDown(container.dispose);
    await _boot(container);

    final notifier = container.read(awbotProvider.notifier);
    await notifier.unpairDirectHost('host-a');
    expect(container.read(awbotProvider).directHost, 'B 电脑');
    expect(_ids(container.read(awbotProvider).commands), ['cm-b-0001']);
    expect(await const AWBotHostLedgerStore().read('host-a'), isA<AWBotHostLedger>().having((ledger) => ledger.isEmpty, 'empty', isTrue));

    await notifier.unpairDirectHost('host-b');
    final cleared = container.read(awbotProvider);
    expect(cleared.directHost, isEmpty);
    expect(cleared.directHosts, isEmpty);
    expect(cleared.computerLinked, isFalse);
    expect(cleared.commands, isEmpty);
    expect(cleared.inboundTasks, isEmpty);
  });

  test('旧版单份 key 在启动时迁给当前主机，之后不再重复领取', () async {
    SharedPreferences.setMockInitialValues({
      awbotActiveDirectHostKey: 'host-a',
      awbotCommandsKey: jsonEncode([_row('legacy-0001', status: 'done')]),
      awbotInboundTasksKey: jsonEncode([_row('legacy-in-0001')]),
    });
    _installSecrets({DirectHostStore.storageKey: jsonEncode([for (final host in _hosts()) host.toJson()])});
    final container = ProviderContainer();
    addTearDown(container.dispose);

    final state = await _boot(container);

    expect(_ids(state.commands), ['legacy-0001']);
    expect(_ids(state.inboundTasks.values), ['legacy-in-0001']);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(awbotCommandsKey), isNull, reason: '迁移后旧 key 删掉');
    expect(prefs.getString(AWBotHostLedgerStore.commandsKey('host-a')), isNotNull);

    await container.read(awbotProvider.notifier).switchDirectHost('host-b');
    expect(container.read(awbotProvider).commands, isEmpty, reason: '旧记录只归当前主机');
  });
}