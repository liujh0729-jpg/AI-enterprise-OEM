// 「向主机发送指令」弹窗：目标电脑单选，默认当前主机；选别的那台就按那台发。

import 'package:dsh_app/awbot/awbot_state.dart';
import 'package:dsh_app/awbot/awbot_stores.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/ui/chat/widgets/plus_panel.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';

/// 记录发去哪台：真身要联网，这里只关心弹窗交给它的是哪台电脑。
class _Recorder extends AWBotController {
  _Recorder(this._settled);

  final AWBotUiState _settled;
  final List<String> sent = [];

  @override
  AWBotUiState build() => _settled;

  @override
  Future<void> submitCommand(String text, {String? workspaceId, String? hostId}) async {
    sent.add('${hostId ?? ''}|$text');
  }
}

const _hosts = [
  DirectHostView(id: 'host-a', name: 'A 电脑', active: true),
  DirectHostView(id: 'host-b', name: 'B 电脑', active: false),
];

Future<_Recorder> _openSheet(WidgetTester tester, AWBotUiState state) async {
  usePhoneView(tester);
  final controller = _Recorder(state);
  await tester.pumpWidget(
    testApp(
      Builder(
        builder: (context) => Scaffold(
          body: Center(
            child: TextButton(
              onPressed: () => showSendToHostSheet(context),
              child: const Text('open'),
            ),
          ),
        ),
      ),
      overrides: [awbotProvider.overrideWith(() => controller)],
    ),
  );
  await pumpFrames(tester);
  await tester.tap(find.text('open'));
  await pumpFrames(tester);
  return controller;
}

void main() {
  testWidgets('默认当前主机，单选一台就发过去', (tester) async {
    final controller = await _openSheet(
      tester,
      const AWBotUiState(ready: true, directHost: 'A 电脑', computerLinked: true, directHosts: _hosts),
    );

    final picker = tester.widget<DropdownButton<String>>(find.byType(DropdownButton<String>));
    expect(picker.value, 'host-a', reason: '默认发往当前主机');
    expect(picker.items, hasLength(2), reason: '每台电脑一个选项，不是多选');
    expect(find.text('A 电脑 · ${appL10n.remoteAwbotActive}'), findsOneWidget);

    await tester.enterText(find.byType(TextField), '打开小红书');
    await tester.tap(find.text(appL10n.awbotDirectSend));
    await pumpFrames(tester);

    expect(controller.sent, ['host-a|打开小红书']);
  });

  testWidgets('改选另一台就按那台发', (tester) async {
    final controller = await _openSheet(
      tester,
      const AWBotUiState(ready: true, directHost: 'A 电脑', computerLinked: true, directHosts: _hosts),
    );

    await tester.tap(find.byType(DropdownButton<String>));
    await pumpFrames(tester);
    await tester.tap(find.text('B 电脑').last);
    await pumpFrames(tester);
    await tester.enterText(find.byType(TextField), '把窗口整理一下');
    await tester.tap(find.text(appL10n.awbotDirectSend));
    await pumpFrames(tester);

    expect(controller.sent, ['host-b|把窗口整理一下']);
  });

  testWidgets('一台都没配对：说明先扫码，而不是发出去', (tester) async {
    final controller = await _openSheet(tester, const AWBotUiState(ready: true));

    await tester.enterText(find.byType(TextField), '打开小红书');
    await tester.tap(find.text(appL10n.awbotDirectSend));
    await pumpFrames(tester);

    expect(find.text(appL10n.awbotSendHostEmpty), findsWidgets);
    expect(controller.sent, isEmpty);
  });
}