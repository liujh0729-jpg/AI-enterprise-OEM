// 指令台账按主机分 key：每台电脑一份，切换当前主机时读写各自的那份，
// 首次升级时旧版单份 key 只迁给当前主机一次。

import 'dart:convert';

import 'package:awbot_link/awbot_link.dart';
import 'package:dsh_app/awbot/awbot_command.dart';
import 'package:dsh_app/awbot/awbot_stores.dart';
import 'package:flutter_test/flutter_test.dart';

/// 内存里的偏好：真实实现走 SharedPreferences，这一层只关心 key 与内容。
class _MemoryPrefs implements AWBotKeyValueStore {
  final Map<String, String> values = {};

  @override
  Future<String?> read(String key) async => values[key];

  @override
  Future<void> write(String key, String? value) async {
    if (value == null) {
      values.remove(key);
    } else {
      values[key] = value;
    }
  }
}

AwBotCommand _command(String id, {AwBotCommandStatus status = AwBotCommandStatus.queued}) => AwBotCommand(
  commandId: id,
  text: '指令 $id',
  status: status,
  at: DateTime.parse('2026-12-12T08:00:00.000Z'),
);

void main() {
  test('每台电脑各占一个 key：写一台不影响另一台', () async {
    final prefs = _MemoryPrefs();
    final store = AWBotHostLedgerStore(prefs);

    await store.writeCommands('host-a', [_command('cm-a-0001', status: AwBotCommandStatus.done)]);
    await store.writeInbound('host-a', [_command('in-a-0001')]);
    await store.writeCommands('host-b', [_command('cm-b-0001')]);

    expect(prefs.values.keys, containsAll([
      AWBotHostLedgerStore.commandsKey('host-a'),
      AWBotHostLedgerStore.inboundKey('host-a'),
      AWBotHostLedgerStore.commandsKey('host-b'),
    ]));

    final a = await store.read('host-a');
    final b = await store.read('host-b');
    expect(a.commands.map((command) => command.commandId), ['cm-a-0001']);
    expect(a.inbound.map((command) => command.commandId), ['in-a-0001']);
    expect(b.commands.map((command) => command.commandId), ['cm-b-0001']);
    expect(b.inbound, isEmpty, reason: 'B 主机没有电脑来任务');
  });

  test('指令与电脑来任务按状态原样读回', () async {
    final store = AWBotHostLedgerStore(_MemoryPrefs());
    final done = _command('cmd-0001', status: AwBotCommandStatus.done);
    await store.writeCommands('host-a', [done]);

    final restored = (await store.read('host-a')).commands.single;
    expect(restored.commandId, done.commandId);
    expect(restored.text, done.text);
    expect(restored.status, AwBotCommandStatus.done);
    expect(restored.at.toUtc(), done.at);
  });

  test('旧版单份 key 只迁给第一台被激活的电脑', () async {
    final prefs = _MemoryPrefs();
    prefs.values[awbotCommandsKey] = jsonEncode([
      _command('legacy-0001', status: AwBotCommandStatus.failed).toJson(),
    ]);
    prefs.values[awbotInboundTasksKey] = jsonEncode([_command('legacy-in-0001').toJson()]);
    final store = AWBotHostLedgerStore(prefs);

    final adopted = await store.adopt('host-a');
    expect(adopted.commands.map((command) => command.commandId), ['legacy-0001']);
    expect(adopted.inbound.map((command) => command.commandId), ['legacy-in-0001']);
    expect(prefs.values, isNot(contains(awbotCommandsKey)), reason: '迁移后旧 key 不再存在');
    expect(prefs.values, isNot(contains(awbotInboundTasksKey)));
    expect(prefs.values[AWBotHostLedgerStore.commandsKey('host-a')], isNotNull);

    final other = await store.adopt('host-b');
    expect(other.isEmpty, isTrue, reason: '旧记录已经归给 host-a，B 不会重复领取');
  });

  test('这台电脑已有记录时迁移不覆盖它', () async {
    final prefs = _MemoryPrefs();
    prefs.values[awbotCommandsKey] = jsonEncode([_command('legacy-0001').toJson()]);
    final store = AWBotHostLedgerStore(prefs);
    await store.writeCommands('host-a', [_command('own-0001')]);

    final adopted = await store.adopt('host-a');
    expect(adopted.commands.map((command) => command.commandId), ['own-0001']);
    expect(prefs.values[awbotCommandsKey], isNotNull, reason: '没迁移就不动旧 key');
  });

  test('没有当前主机时不落盘，也没有可读的记录', () async {
    final prefs = _MemoryPrefs();
    final store = AWBotHostLedgerStore(prefs);

    await store.writeCommands('', [_command('cmd-0001')]);
    await store.writeInbound('', [_command('in-0001')]);

    expect(prefs.values, isEmpty);
    expect((await store.read('')).isEmpty, isTrue);
  });

  test('解除配对的电脑那份台账被删掉，别的电脑不受影响', () async {
    final prefs = _MemoryPrefs();
    final store = AWBotHostLedgerStore(prefs);
    await store.writeCommands('host-a', [_command('cm-a-0001')]);
    await store.writeCommands('host-b', [_command('cm-b-0001')]);

    await store.clear('host-a');

    expect((await store.read('host-a')).isEmpty, isTrue);
    expect((await store.read('host-b')).commands.single.commandId, 'cm-b-0001');
  });

  test('只留最近若干条，最早的先丢', () async {
    final store = AWBotHostLedgerStore(_MemoryPrefs());
    final many = [for (var i = 0; i < AWBotHostLedgerStore.commandsKept + 5; i += 1) _command('cmd-${i.toString().padLeft(4, '0')}')];

    await store.writeCommands('host-a', many);

    final kept = (await store.read('host-a')).commands;
    expect(kept, hasLength(AWBotHostLedgerStore.commandsKept));
    expect(kept.first.commandId, 'cmd-0005');
    expect(kept.last.commandId, 'cmd-${(AWBotHostLedgerStore.commandsKept + 4).toString().padLeft(4, '0')}');
  });

  test('偏好的整段记录坏了按空台账处理', () async {
    final prefs = _MemoryPrefs();
    prefs.values[AWBotHostLedgerStore.commandsKey('host-a')] = '{not json';
    final store = AWBotHostLedgerStore(prefs);

    expect((await store.read('host-a')).isEmpty, isTrue);
  });
}
