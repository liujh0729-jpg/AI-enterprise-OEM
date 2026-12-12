// 手机下发指令的本地状态机：没有可用通道时如实标失败、超长指令直接拒绝。
// 通道本身（RPC 与直连帧）在 peer_link_test / direct_command_test 里各自覆盖。

import 'package:dsh_app/awbot/awbot_command.dart';
import 'package:dsh_app/awbot/awbot_state.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// 页面启动会读密钥库与偏好；指令状态机不需要，直接给一份落定的状态。
class _Settled extends AWBotController {
  _Settled(this._settled);

  final AWBotUiState _settled;

  @override
  AWBotUiState build() => _settled;
}

ProviderContainer _container() {
  final container = ProviderContainer(
    overrides: [awbotProvider.overrideWith(() => _Settled(const AWBotUiState(ready: true)))],
  );
  addTearDown(container.dispose);
  return container;
}

void main() {
  test('没有可用通道时指令如实标失败：先已提交，再写原因', () async {
    final container = _container();
    final notifier = container.read(awbotProvider.notifier);

    await expectLater(notifier.submitCommand('打开小红书'), throwsA(isA<StateError>()));

    final commands = container.read(awbotProvider).commands;
    expect(commands, hasLength(1));
    expect(commands.single.text, '打开小红书');
    expect(commands.single.status, AwBotCommandStatus.failed);
    expect(commands.single.detail, appL10n.awbotDirectMissing);
    expect(isAwBotCommandId(commands.single.commandId), isTrue, reason: '两端共用的幂等键');
  });

  test('超过 4000 字的指令直接拒绝，不留记录也不发出去', () async {
    final container = _container();
    final notifier = container.read(awbotProvider.notifier);

    await expectLater(
      notifier.submitCommand('字' * (awbotCommandMaxChars + 1)),
      throwsA(isA<StateError>().having((error) => error.message, 'message', appL10n.awbotCommandTooLong(awbotCommandMaxChars))),
    );
    expect(container.read(awbotProvider).commands, isEmpty);
  });

  test('空白文本不产生指令', () async {
    final container = _container();
    await container.read(awbotProvider.notifier).submitCommand('   ');
    expect(container.read(awbotProvider).commands, isEmpty);
  });

  test('下发时带上目标工作区，记录里保留它', () async {
    final container = _container();
    await expectLater(
      container.read(awbotProvider.notifier).submitCommand('打开小红书', workspaceId: 'ws-9'),
      throwsA(isA<StateError>()),
    );
    expect(container.read(awbotProvider).commands.single.workspaceId, 'ws-9');
  });

  test('指令记录可落盘再读回，保留状态、任务号与目标工作区', () {
    final command = AwBotCommand(
      commandId: 'ph-12345678-abcd1234',
      text: '打开小红书',
      status: AwBotCommandStatus.done,
      at: DateTime.parse('2026-12-12T08:00:00.000Z'),
      detail: '已打开',
      taskId: 'task-1',
      sessionId: 'session-1',
      workspaceId: 'ws-1',
    );
    final restored = AwBotCommand.fromJson(command.toJson());
    expect(restored, isNotNull);
    expect(restored!.commandId, command.commandId);
    expect(restored.text, '打开小红书');
    expect(restored.status, AwBotCommandStatus.done);
    expect(restored.detail, '已打开');
    expect(restored.taskId, 'task-1');
    expect(restored.sessionId, 'session-1');
    expect(restored.workspaceId, 'ws-1');
    expect(restored.at.toUtc(), command.at);
  });

  test('非法或损坏的落盘记录读回为 null', () {
    expect(AwBotCommand.fromJson(null), isNull);
    expect(AwBotCommand.fromJson({'commandId': 'x', 'text': 'a', 'status': 'done', 'at': '2026-12-12T00:00:00Z'}), isNull);
    expect(AwBotCommand.fromJson({'commandId': 'ph-12345678-abcd1234', 'text': 'a', 'status': 'weird', 'at': '2026-12-12T00:00:00Z'}), isNull);
  });
}
