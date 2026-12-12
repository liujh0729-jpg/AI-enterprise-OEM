import 'package:dsh_app/awbot/awbot_command.dart';
import 'package:dsh_app/awbot/awbot_state.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/ui/awbot/host_command_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';

class _Settled extends AWBotController {
  _Settled(this.settled);

  final AWBotUiState settled;
  String? sent;

  @override
  Future<void> submitCommand(String text, {String? workspaceId, String? hostId}) async {
    sent = text;
  }

  @override
  AWBotUiState build() => settled;
}

Future<_Settled> _pump(WidgetTester tester, AWBotUiState state) async {
  usePhoneView(tester);
  final controller = _Settled(state);
  await tester.pumpWidget(testApp(const HostCommandPage(), overrides: [awbotProvider.overrideWith(() => controller)]));
  await pumpFrames(tester);
  return controller;
}

void main() {
  testWidgets('没有指令时给出空状态与输入框', (tester) async {
    await _pump(tester, const AWBotUiState(directHost: 'A 电脑'));
    expect(find.text(appL10n.awbotHostConversationEmpty), findsOneWidget);
    expect(find.text(appL10n.awbotHostConversationHint), findsOneWidget);
  });

  testWidgets('按时间展示指令、状态与失败原因，并能继续发送', (tester) async {
    final state = AWBotUiState(
      directHost: 'A 电脑',
      commands: [
        AwBotCommand(
          commandId: 'cmd-1',
          text: '你是什么模型',
          status: AwBotCommandStatus.failed,
          detail: '这台电脑还没有可用的模型选择',
          at: DateTime(2026, 12, 13, 0, 5),
        ),
      ],
    );
    final controller = await _pump(tester, state);
    expect(find.text('你是什么模型'), findsOneWidget);
    expect(find.text(appL10n.commonFailed), findsOneWidget);
    expect(find.text('这台电脑还没有可用的模型选择'), findsOneWidget);

    await tester.enterText(find.byType(EditableText), '继续执行');
    await tester.tap(find.text(appL10n.awbotDirectSend));
    await pumpFrames(tester);
    expect(controller.sent, '继续执行');
  });
}
