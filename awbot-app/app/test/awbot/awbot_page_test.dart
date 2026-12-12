import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/awbot/awbot_command.dart';
import 'package:dsh_app/awbot/awbot_state.dart';
import 'package:dsh_app/awbot/awbot_stores.dart';
import 'package:dsh_app/awbot/direct_link.dart';
import 'package:dsh_app/link/peer_link.dart';
import 'package:dsh_app/ui/awbot/awbot_page.dart';
import 'package:dsh_app/ui/theme/app_icons.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:awbot_link/awbot_link.dart';

import '../chat/support/harness.dart';

/// The page over a settled state: boot would read the keystore, which a widget
/// test has no channel for, and the states are what this test is about.
class _Settled extends AWBotController {
  _Settled(this._settled);

  final AWBotUiState _settled;

  /// 只读镜像的内容由状态自己演出来：这里不联网，也不改已落定的状态。
  @override
  Future<void> loadWorkspaces() async {}

  @override
  Future<void> loadSessions({String? workspaceId}) async {}

  @override
  Future<void> loadTranscript(String sessionId) async {}

  @override
  AWBotUiState build() => _settled;
}

Future<void> _pump(WidgetTester tester, AWBotUiState state) async {
  usePhoneView(tester);
  await tester.pumpWidget(testApp(const AWBotPage(), overrides: [awbotProvider.overrideWith(() => _Settled(state))]));
  await pumpFrames(tester);
}

/// 三徽标里点亮的个数：绿✓ 只数 done 字形，未通的一律 close。
int _litBadges(WidgetTester tester) => tester.widgetList(find.byIcon(AppIcons.done)).length;

void main() {
  testWidgets('未配对：三个徽标都未点亮，并给出配对入口', (tester) async {
    await _pump(tester, const AWBotUiState(ready: true));
    expect(find.text(appL10n.awbotBadgePlatform), findsOneWidget);
    expect(find.text(appL10n.awbotBadgeComputer), findsOneWidget);
    expect(find.text(appL10n.awbotBadgeReachable), findsOneWidget);
    expect(_litBadges(tester), 0);
    expect(find.text(appL10n.awbotStatusUnpairedHint), findsOneWidget);
    expect(find.text(appL10n.awbotSiteAddress), findsOneWidget);
    expect(find.text(appL10n.awbotPairAction), findsOneWidget);
    // 配对电脑与登录平台互不为前置：没绑平台也能看到直连入口。
    expect(find.text(appL10n.awbotDirectSectionTitle), findsOneWidget);
    expect(find.text(appL10n.awbotDirectPair), findsOneWidget);
  });

  testWidgets('已连平台：模型与断开连接都在，平台徽标点亮', (tester) async {
    await _pump(
      tester,
      const AWBotUiState(
        ready: true,
        baseUrl: 'https://awbot.example.com',
        hasDeviceToken: true,
        link: AWBotLinkState(status: AWBotLinkStatus.online, pointsBalance: 88),
      ),
    );
    expect(_litBadges(tester), 2); // 平台 ✓ + 互通 ✓（经平台），电脑 ✗
    expect(find.text(appL10n.awbotAllowWake), findsOneWidget);
    expect(find.text(appL10n.awbotUnbind), findsOneWidget);
    expect(find.text(appL10n.awbotCommandsEmpty), findsOneWidget);
    expect(find.text(appL10n.awbotPairAction), findsNothing);
  });

  testWidgets('只有直连：电脑与互通点亮，平台仍未绑定', (tester) async {
    await _pump(tester, const AWBotUiState(ready: true, directHost: '工作室电脑', computerLinked: true));
    expect(_litBadges(tester), 2); // 电脑 ✓ + 互通 ✓（直连）
    expect(find.text(appL10n.awbotDirectSectionTitle), findsOneWidget);
    expect(find.text(appL10n.awbotDirectUnpair), findsOneWidget);
  });

  testWidgets('配对了多台：说明只属于当前主机，不再说「只能连一台」', (tester) async {
    await _pump(
      tester,
      const AWBotUiState(
        ready: true,
        directHost: '工作室电脑',
        computerLinked: true,
        directHosts: [
          DirectHostView(id: 'host-a', name: '工作室电脑', active: true),
          DirectHostView(id: 'host-b', name: '家里电脑', active: false),
        ],
      ),
    );
    expect(find.text(appL10n.awbotDirectMultiHost), findsOneWidget);
    expect(find.textContaining('只连接一台'), findsNothing);
    expect(find.text(appL10n.awbotDirectRepair), findsOneWidget);
  });

  testWidgets('两路都通：三徽标全亮，并显示已递出主机绑定票据', (tester) async {
    await _pump(
      tester,
      const AWBotUiState(
        ready: true,
        baseUrl: 'https://awbot.example.com',
        hasDeviceToken: true,
        link: AWBotLinkState(status: AWBotLinkStatus.online),
        directHost: '工作室电脑',
        computerLinked: true,
        hostClaimSent: true,
      ),
    );
    expect(_litBadges(tester), 3);
    expect(find.text(appL10n.awbotHostClaimSent), findsOneWidget);
  });

  testWidgets('连接在线：互通点亮，并说明消息走 DSH Remote（局域网）', (tester) async {
    await _pump(
      tester,
      const AWBotUiState(
        ready: true,
        directHost: '工作室电脑',
        computerLinked: true,
        peer: PeerLinkStatus(state: PeerLinkState.online, transport: PeerTransport.lan),
      ),
    );
    expect(_litBadges(tester), 2); // 电脑 ✓ + 互通 ✓（走连接）
    expect(find.text('${appL10n.awbotPeerLinked} · ${appL10n.remotePathLan}'), findsOneWidget);
  });

  testWidgets('主机附带平台登录票据：出现登录 / 忽略确认', (tester) async {
    await _pump(
      tester,
      const AWBotUiState(
        ready: true,
        directHost: '工作室电脑',
        computerLinked: true,
        pendingPlatformOffer: DirectPlatformOffer(
          site: 'https://awbot.example.com',
          claimCode: 'AB12-CD34',
          expiresAt: '2030-01-01T00:00:00Z',
        ),
      ),
    );
    expect(find.text(appL10n.awbotOfferTitle('awbot.example.com')), findsOneWidget);
    expect(find.text(appL10n.awbotOfferAccept), findsOneWidget);
    expect(find.text(appL10n.awbotOfferIgnore), findsOneWidget);
  });

  testWidgets('手机发给电脑的指令：状态与最近一条进度 / 结果都在', (tester) async {
    final at = DateTime(2026, 1, 1);
    await _pump(
      tester,
      AWBotUiState(
        ready: true,
        directHost: '工作室电脑',
        computerLinked: true,
        commands: [
          AwBotCommand(
            commandId: 'ph-3-abcdef',
            text: '发一条消息',
            status: AwBotCommandStatus.failed,
            at: at,
            detail: '手机不在线',
          ),
          AwBotCommand(
            commandId: 'ph-2-abcdef',
            text: '整理待办',
            status: AwBotCommandStatus.done,
            at: at,
            detail: '已经整理好',
          ),
          AwBotCommand(
            commandId: 'ph-1-abcdef',
            text: '打开小红书',
            status: AwBotCommandStatus.blocked,
            at: at,
            detail: '正在等审批',
          ),
        ],
      ),
    );
    expect(find.text(appL10n.awbotCommandsSent), findsOneWidget);
    expect(find.text('打开小红书'), findsOneWidget);
    // 手机发出的指令停在 blocked，等的是电脑那边确认。
    expect(find.text('${appL10n.awbotCommandWaiting} · 正在等审批'), findsOneWidget);
    expect(find.text('${appL10n.commonCompleted} · 已经整理好'), findsOneWidget);
    expect(find.text('${appL10n.commonFailed} · 手机不在线'), findsOneWidget);
  });

  testWidgets('电脑发来的任务：停在审批时显示「等待手机确认」', (tester) async {
    await _pump(
      tester,
      AWBotUiState(
        ready: true,
        directHost: '工作室电脑',
        computerLinked: true,
        directMessages: const [DirectMessage(id: 'm-1', at: '10:02', text: '打开相机')],
        inboundTasks: {
          'm-1': AwBotCommand(
            commandId: 'm-1',
            text: '打开相机',
            status: AwBotCommandStatus.blocked,
            at: DateTime(2026, 1, 1),
            detail: '等待在手机上的确认：camera',
          ),
        },
      ),
    );
    expect(find.text('打开相机'), findsOneWidget);
    expect(find.text('${appL10n.awbotCommandBlocked} · 等待在手机上的确认：camera · 10:02'), findsOneWidget);
  });


}
