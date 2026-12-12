// 远程主机页只列 AWBot 直连的电脑：0 台给配对入口，1 台与 N 台都逐台列出，
// 当前主机带标记，点别的那台就切过去，叉掉就解除。

import 'package:dsh_app/awbot/awbot_state.dart';
import 'package:dsh_app/awbot/awbot_stores.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/ui/remote/remote_screen.dart';
import 'package:flutter_test/flutter_test.dart';

import '../chat/support/harness.dart';

/// 页面只读状态、把动作记下来：切换与解除的真身要联网与密钥库，这里不碰。
class _Recorder extends AWBotController {
  _Recorder(this._settled);

  final AWBotUiState _settled;
  final List<String> switched = [];
  final List<String> unpaired = [];

  @override
  AWBotUiState build() => _settled;

  @override
  Future<void> switchDirectHost(String hostId) async => switched.add(hostId);

  @override
  Future<void> unpairDirectHost(String hostId) async => unpaired.add(hostId);
}

Future<_Recorder> _pump(WidgetTester tester, AWBotUiState state) async {
  usePhoneView(tester);
  final controller = _Recorder(state);
  await tester.pumpWidget(testApp(const RemoteScreen(), overrides: [awbotProvider.overrideWith(() => controller)]));
  await pumpFrames(tester);
  return controller;
}

const _hostA = DirectHostView(id: 'host-a', name: 'A 电脑', active: true, platform: 'android', version: '0.3.2');
const _hostB = DirectHostView(id: 'host-b', name: 'B 电脑', active: false);
const _hosts = [_hostA, _hostB];

void main() {
  testWidgets('一台都没有：说明还没连电脑，只留扫码入口', (tester) async {
    await _pump(tester, const AWBotUiState(ready: true));

    expect(find.text(appL10n.remoteAwbotEmpty), findsOneWidget);
    expect(find.text(appL10n.awbotDirectPair), findsOneWidget);
    expect(find.byTooltip(appL10n.awbotDirectUnpair), findsNothing);
  });

  testWidgets('一台：标成当前主机，可以解除', (tester) async {
    final controller = await _pump(
      tester,
      const AWBotUiState(ready: true, directHost: 'A 电脑', computerLinked: true, directHosts: [_hostA]),
    );

    expect(find.text('A 电脑'), findsOneWidget);
    expect(find.text('${appL10n.remoteOffline} · ${appL10n.remoteAwbotActive}'), findsOneWidget);

    await tester.tap(find.byTooltip(appL10n.awbotDirectUnpair));
    await pumpFrames(tester);
    expect(controller.unpaired, ['host-a']);
  });

  testWidgets('多台：逐台列出，点另一台就切过去', (tester) async {
    final controller = await _pump(
      tester,
      const AWBotUiState(ready: true, directHost: 'A 电脑', computerLinked: true, directHosts: _hosts),
    );

    expect(find.text('A 电脑'), findsOneWidget);
    expect(find.text('B 电脑'), findsOneWidget);
    expect(find.textContaining(appL10n.remoteAwbotPaired), findsOneWidget, reason: '非当前主机标「已配对，点按切换」');
    expect(find.byTooltip(appL10n.awbotDirectUnpair), findsNWidgets(2));

    await tester.tap(find.text('B 电脑'));
    await pumpFrames(tester);
    expect(controller.switched, ['host-b']);

    await tester.tap(find.byTooltip(appL10n.awbotDirectUnpair).first);
    await pumpFrames(tester);
    expect(controller.unpaired, ['host-a']);
  });

  testWidgets('不再出现「只能连一台」的旧说法', (tester) async {
    await _pump(
      tester,
      const AWBotUiState(ready: true, directHost: 'A 电脑', computerLinked: true, directHosts: _hosts),
    );

    expect(find.textContaining('只连接一台'), findsNothing);
    expect(find.textContaining('多台'), findsWidgets, reason: '页面说明写明可配对多台');
  });
}