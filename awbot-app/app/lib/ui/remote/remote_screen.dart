import 'dart:async';

import 'package:awbot_link/awbot_link.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../awbot/awbot_state.dart';
import '../../l10n/l10n.dart';
import '../../link/peer_link.dart';
import '../awbot/awbot_scan_page.dart';
import '../common/app_dialog.dart';
import '../common/brief_notice.dart';
import '../settings/settings_widgets.dart';
import '../shell/page_frame.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';

/// The message the person can act on, not the exception's type name.
String _describe(Object error) => error is AWBotApiException ? error.message : '$error';

/// 远程主机：只列 AWBot 直连的电脑。可配对 N 台，选中的一台是当前主机。
class RemoteScreen extends ConsumerWidget {
  const RemoteScreen({super.key});

  Future<void> _scan(BuildContext context) async {
    final paired = await Navigator.of(context).push<bool>(AWBotScanPage.route());
    if (!context.mounted || paired != true) return;
    showBriefNotice(context, context.l10n.awbotPaired);
  }

  Future<void> _confirmUnpair(BuildContext context, WidgetRef ref, String hostId) async {
    final l10n = context.l10n;
    final ok = await showAppDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(l10n.awbotDirectUnpairTitle),
        content: Text(l10n.awbotDirectUnpairBody),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialog, false), child: Text(l10n.commonCancel)),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: DshColors.of(dialog).danger,
              foregroundColor: DshColors.of(dialog).onDanger,
            ),
            onPressed: () => Navigator.pop(dialog, true),
            child: Text(l10n.awbotDirectUnpair),
          ),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    await _unpair(context, ref, hostId);
  }

  Future<void> _unpair(BuildContext context, WidgetRef ref, String hostId) async {
    final l10n = context.l10n;
    try {
      await ref.read(awbotProvider.notifier).unpairDirectHost(hostId);
      if (context.mounted) showBriefNotice(context, l10n.awbotDirectUnpaired);
    } on Object catch (error) {
      final messenger = context.mounted ? ScaffoldMessenger.maybeOf(context) : null;
      if (messenger == null) return;
      messenger.removeCurrentSnackBar();
      messenger.showSnackBar(
        SnackBar(
          content: Text(l10n.awbotDirectUnpairFailed(_describe(error))),
          action: SnackBarAction(
            label: l10n.commonRetry,
            onPressed: () {
              if (context.mounted) unawaited(_unpair(context, ref, hostId));
            },
          ),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final awbot = ref.watch(awbotProvider);
    final hosts = awbot.directHosts;
    final peerPath = switch (awbot.peer.transport) {
      PeerTransport.lan => l10n.remotePathLan,
      PeerTransport.p2p => l10n.remotePathP2p,
      PeerTransport.turn => l10n.remotePathTurn,
      PeerTransport.relay => l10n.remotePathRelay,
      null => null,
    };
    final activeStatus = awbot.peer.online
        ? [l10n.awbotPeerLinked, ?peerPath].join(' · ')
        : awbot.peer.state == PeerLinkState.connecting || awbot.peer.state == PeerLinkState.reconnecting
            ? l10n.awbotPeerConnecting
            : l10n.remoteOffline;
    return AppPage.list(
      title: l10n.commonRemoteHost,
      subtitle: Text(l10n.remoteAwbotOnlyHint),
      children: [
        SettingsSection(
          title: l10n.remoteAwbotSection,
          // 多主机说明在页面副标题里，这里只在空列表时补一句引导。
          footer: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (hosts.isEmpty) Text(l10n.remoteAwbotEmpty),
              if (hosts.isEmpty) const SizedBox(height: 4),
              // 局域网直连走明文 HTTP，只提示风险，不阻止配对与使用。
              Text(l10n.remoteDirectPlaintextHint),
            ],
          ),
          children: [
            for (final host in hosts)
              SettingsTile(
                icon: AppIcons.computer,
                title: host.name,
                subtitle: host.active
                    ? '$activeStatus · ${l10n.remoteAwbotActive}'
                    : [
                        l10n.remoteAwbotPaired,
                        if (host.platform.isNotEmpty) host.platform,
                        if (host.version.isNotEmpty) host.version,
                      ].join(' · '),
                // 选中这台电脑：它既是 AWBot 的当前主机，也是聊天/会话的主机
                // （聊天经直连隧道跑在这台电脑自己的 dsh web 上）。
                onTap: () => unawaited(ref.read(awbotProvider.notifier).switchDirectHost(host.id)),
                trailing: IconButton(
                  tooltip: l10n.awbotDirectUnpair,
                  icon: const Icon(AppIcons.close, size: 18),
                  onPressed: () => unawaited(_confirmUnpair(context, ref, host.id)),
                ),
              ),
            SettingsTile(
              icon: AppIcons.qrCode,
              title: l10n.awbotDirectPair,
              subtitle: l10n.awbotDirectHint,
              onTap: () => unawaited(_scan(context)),
            ),
          ],
        ),
      ],
    );
  }
}