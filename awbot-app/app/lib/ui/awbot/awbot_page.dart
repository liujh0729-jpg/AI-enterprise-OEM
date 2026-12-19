import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:awbot_link/awbot_link.dart';

import '../../l10n/l10n.dart';
import '../../awbot/awbot_command.dart';
import '../../awbot/awbot_state.dart';
import '../../awbot/direct_link.dart' show DirectMessage;
import '../../link/peer_link.dart';
import '../common/app_dialog.dart';
import '../common/app_sheet.dart';
import '../common/brief_notice.dart';
import '../common/overview_card.dart';
import '../common/sheet_title_bar.dart';
import '../settings/settings_widgets.dart';
import '../shell/page_frame.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';
import 'awbot_pair_page.dart';
import 'awbot_scan_page.dart';

/// AWBot 手机: this phone's link to the platform — the site, the account, the
/// pairing and what the link is doing.
///
/// Pairing is code-first: the platform generates the code, this phone scans it or
/// types site + code, and an approval a command runs into still waits on this screen.
class AWBotPage extends ConsumerWidget {
  const AWBotPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final state = ref.watch(awbotProvider);
    final colors = DshColors.of(context);
    final status = _status(state, l10n, colors);
    final reports = state.link.reports;
    return AppPage.list(
      title: l10n.awbotTitle,
      subtitle: Text(l10n.awbotSubtitle),
      children: [
        if (!state.ready)
          const Padding(
            padding: EdgeInsets.fromLTRB(0, 24, 0, 0),
            child: Center(child: CircularProgressIndicator()),
          )
        else ...[
          OverviewCard(
            leading: const OverviewGlyph(AppIcons.phoneControl),
            // 三徽标：平台 / 电脑 / 互通，各通道亮了才亮，替代原来的单一状态词。
            title: Row(
              children: [
                _LinkBadge(label: l10n.awbotBadgePlatform, on: state.platformLinked, colors: colors),
                const SizedBox(width: 10),
                _LinkBadge(label: l10n.awbotBadgeComputer, on: state.computerLinked, colors: colors),
                const SizedBox(width: 10),
                _LinkBadge(label: l10n.awbotBadgeReachable, on: state.interconnectLinked, colors: colors),
              ],
            ),
            subtitle: Text(state.link.detail.isNotEmpty ? state.link.detail : status.hint),
            trailing: state.hasDeviceToken
                ? Switch.adaptive(
                    value: state.running,
                    onChanged: (linked) => unawaited(ref.read(awbotProvider.notifier).setLinked(linked)),
                  )
                : null,
          ),
          SettingsSection(
            title: l10n.awbotSectionLink,
            footer: Text(l10n.awbotSiteHint),
            children: [
              SettingsTile(
                icon: AppIcons.cloud,
                title: l10n.awbotSiteAddress,
                value: Text(
                  state.baseUrl.isEmpty ? l10n.commonNotSet : (Uri.tryParse(state.baseUrl)?.host ?? state.baseUrl),
                  style: state.baseUrl.isEmpty ? TextStyle(color: colors.textTertiary) : null,
                ),
                onTap: () => unawaited(_editSite(context, ref)),
              ),
              if (!state.hasDeviceToken)
                SettingsTile(
                  icon: AppIcons.qrCode,
                  title: l10n.awbotPairAction,
                  onTap: () => unawaited(_openPair(context)),
                ),
              if (state.desktopHost.isNotEmpty)
                SettingsTile(
                  icon: AppIcons.computer,
                  title: l10n.awbotDesktopHost,
                  value: Text(state.desktopHost),
                  chevron: false,
                ),
            ],
          ),
          _DirectSection(state: state),
          if (state.hasDeviceToken)
            SettingsSection(
              title: l10n.awbotSectionDevice,
              children: [
                SettingsSwitchTile(
                  icon: AppIcons.power,
                  title: l10n.awbotAllowWake,
                  subtitle: l10n.awbotAllowWakeHint,
                  value: state.allowWake,
                  onChanged: (allowed) => unawaited(ref.read(awbotProvider.notifier).setAllowWake(allowed)),
                ),
                SettingsTile(
                  icon: AppIcons.logout,
                  danger: true,
                  title: l10n.awbotUnbind,
                  onTap: () => unawaited(_confirmUnbind(context, ref)),
                ),
              ],
            ),
          if (state.link.runningTitle.isNotEmpty || state.link.queued > 0 || reports.isNotEmpty || state.hasDeviceToken)
            SettingsSection(
              title: l10n.awbotSectionCommands,
              children: [
                if (state.link.runningTitle.isNotEmpty)
                  SettingsTile(
                    icon: AppIcons.running,
                    title: l10n.awbotRunning(state.link.runningTitle),
                    chevron: false,
                  ),
                if (state.link.queued > 0)
                  SettingsTile(icon: AppIcons.queued, title: l10n.awbotQueued(state.link.queued), chevron: false),
                if (reports.isEmpty && state.link.runningTitle.isEmpty)
                  SettingsTile(title: l10n.awbotCommandsEmpty, chevron: false)
                else
                  for (final report in reports)
                    SettingsTile(
                      icon: switch (report.status) {
                        'done' => AppIcons.completed,
                        'canceled' => AppIcons.stopped,
                        _ => AppIcons.failed,
                      },
                      title: switch (report.status) {
                        'done' => l10n.commonCompleted,
                        'canceled' => l10n.commonCancelled,
                        _ => l10n.commonFailed,
                      },
                      subtitle: report.detail.isEmpty ? null : report.detail,
                      chevron: false,
                    ),
              ],
            ),
        ],
      ],
    );
  }

  static ({String label, String hint, Color color}) _status(AWBotUiState state, L10n l10n, DshColors colors) =>
      switch (state.link.status) {
        _ when !state.hasDeviceToken => (
          label: l10n.awbotStatusUnpaired,
          hint: l10n.awbotStatusUnpairedHint,
          color: colors.textTertiary,
        ),
        AWBotLinkStatus.starting => (
          label: l10n.awbotStatusStarting,
          hint: l10n.awbotStatusOnlineHint,
          color: colors.warning,
        ),
        AWBotLinkStatus.online => (
          label: l10n.awbotStatusOnline,
          hint: l10n.awbotStatusOnlineHint,
          color: colors.success,
        ),
        AWBotLinkStatus.retrying => (
          label: l10n.awbotStatusRetrying,
          hint: l10n.awbotStatusOnlineHint,
          color: colors.warning,
        ),
        AWBotLinkStatus.stopped => (
          label: l10n.awbotStatusStopped,
          hint: l10n.awbotStatusOnlineHint,
          color: colors.textTertiary,
        ),
        AWBotLinkStatus.unpaired => (
          label: l10n.awbotStatusUnpaired,
          hint: l10n.awbotStatusUnpairedHint,
          color: colors.textTertiary,
        ),
      };

  static Future<void> _openPair(BuildContext context) =>
      Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const AWBotPairPage()));

  static Future<void> _editSite(BuildContext context, WidgetRef ref) async {
    final saved = await showAppSheet<String>(
      context,
      isScrollControlled: true,
      dismissal: SheetDismissal.button,
      builder: (_) => _SiteSheet(initial: ref.read(awbotProvider).baseUrl),
    );
    if (saved == null || !context.mounted) return;
    final l10n = context.l10n;
    try {
      await ref.read(awbotProvider.notifier).setBaseUrl(saved);
      if (context.mounted) showBriefNotice(context, l10n.commonSaved);
    } on Object catch (error) {
      if (context.mounted) showBriefNotice(context, _describe(error));
    }
  }

  static Future<void> _confirmUnbind(BuildContext context, WidgetRef ref) async {
    final l10n = context.l10n;
    final ok = await showAppDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(l10n.awbotUnbindTitle),
        content: Text(l10n.awbotUnbindBody),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialog, false), child: Text(l10n.commonCancel)),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: DshColors.of(dialog).danger,
              foregroundColor: DshColors.of(dialog).onDanger,
            ),
            onPressed: () => Navigator.pop(dialog, true),
            child: Text(l10n.awbotUnbind),
          ),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    await ref.read(awbotProvider.notifier).unbind();
    if (context.mounted) showBriefNotice(context, l10n.awbotUnbound);
  }
}

/// The message the person can act on, not the exception's type name.
String _describe(Object error) => error is AWBotApiException ? error.message : '$error';

/// 指令状态的说法：手机发给电脑的（[inbound] 为 false）与电脑发来在手机执行的
/// 各用一套——`blocked` 在前者是等电脑确认，在后者是等这块屏幕确认。
String _commandLabel(AwBotCommandStatus status, L10n l10n, {bool inbound = false}) => switch (status) {
  AwBotCommandStatus.queued => l10n.awbotCommandSubmitted,
  AwBotCommandStatus.running => l10n.awbotCommandRunning,
  AwBotCommandStatus.blocked => inbound ? l10n.awbotCommandBlocked : l10n.awbotCommandWaiting,
  AwBotCommandStatus.done => l10n.commonCompleted,
  AwBotCommandStatus.failed => l10n.commonFailed,
  AwBotCommandStatus.canceled => l10n.commonCancelled,
};

IconData _commandIcon(AwBotCommandStatus status) => switch (status) {
  AwBotCommandStatus.queued => AppIcons.queued,
  AwBotCommandStatus.running => AppIcons.running,
  AwBotCommandStatus.blocked => AppIcons.blocked,
  AwBotCommandStatus.done => AppIcons.completed,
  AwBotCommandStatus.failed => AppIcons.failed,
  AwBotCommandStatus.canceled => AppIcons.stopped,
};

/// 一行能看完的摘要：进度与结果都可能很长，列表里只给一句话的位置。
String _summary(String text, {int max = 160}) {
  final collapsed = text.replaceAll(RegExp(r'\s+'), ' ').trim();
  return collapsed.length <= max ? collapsed : '${collapsed.substring(0, max)}…';
}

/// 手机发给电脑的指令：状态 + 最近一条进度或结果。
String _sentSummary(AwBotCommand command, L10n l10n) {
  final detail = _summary(command.detail);
  final label = _commandLabel(command.status, l10n);
  return detail.isEmpty ? label : '$label · $detail';
}

/// 电脑发来的消息：执行状态（执行中 / 等待手机确认 / 完成 / 失败）、执行摘要与到达时间。
String? _inboundSummary(AwBotCommand? task, DirectMessage message, L10n l10n) {
  final parts = [
    if (task != null && task.status != AwBotCommandStatus.queued) _commandLabel(task.status, l10n, inbound: true),
    if (task != null && task.detail.isNotEmpty) _summary(task.detail),
    if (message.at.isNotEmpty) message.at,
  ];
  return parts.isEmpty ? null : parts.join(' · ');
}

/// 概览卡上的单通道徽标：绿✓ 只在该通道真的可用时点亮。
class _LinkBadge extends StatelessWidget {
  const _LinkBadge({required this.label, required this.on, required this.colors});

  final String label;
  final bool on;
  final DshColors colors;

  @override
  Widget build(BuildContext context) {
    final color = on ? colors.success : colors.textTertiary;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(on ? AppIcons.done : AppIcons.close, size: 16, color: color),
        const SizedBox(width: 4),
        Text(label, style: TextStyle(color: color, fontWeight: FontWeight.w600)),
      ],
    );
  }
}

/// 站点地址: one line, checked before it replaces what already works.
/// 配对电脑：不依赖平台；扫电脑上的直连码配对，已配对时显示消息并提供发送与断开。
class _DirectSection extends ConsumerStatefulWidget {
  const _DirectSection({required this.state});

  final AWBotUiState state;

  @override
  ConsumerState<_DirectSection> createState() => _DirectSectionState();
}

class _DirectSectionState extends ConsumerState<_DirectSection> {
  Future<void> _acceptOffer() async {
    final messenger = ScaffoldMessenger.maybeOf(context);
    try {
      await ref.read(awbotProvider.notifier).acceptPlatformOffer();
    } on Object catch (error) {
      messenger?.showSnackBar(SnackBar(content: Text('$error')));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final colors = DshColors.of(context);
    final state = widget.state;
    final host = state.directHost;
    final linked = state.computerLinked || host.isNotEmpty;
    final messages = state.directMessages;
    final commands = state.commands;
    final offer = state.pendingPlatformOffer;
    final peer = state.peer;
    // 数据面用语沿用远程连接（局域网 / P2P / TURN / 中继），不另造词。
    final peerPath = switch (peer.transport) {
      PeerTransport.lan => l10n.remotePathLan,
      PeerTransport.p2p => l10n.remotePathP2p,
      PeerTransport.turn => l10n.remotePathTurn,
      PeerTransport.relay => l10n.remotePathRelay,
      null => null,
    };
    return SettingsSection(
      title: l10n.awbotDirectSectionTitle,
      footer: !linked
          ? null
          : Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(l10n.awbotDirectPaired),
                if (state.machineCode.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Text(
                      l10n.awbotMachineCode(state.machineCode),
                      style: TextStyle(color: colors.textTertiary),
                    ),
                  ),
                if (peer.online)
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Text(
                      [l10n.awbotPeerLinked, ?peerPath].join(' · '),
                      style: TextStyle(color: colors.success),
                    ),
                  )
                else if (peer.state == PeerLinkState.connecting || peer.state == PeerLinkState.reconnecting)
                  Padding(padding: const EdgeInsets.only(top: 4), child: Text(l10n.awbotPeerConnecting)),
                if (state.hostClaimSent)
                  Padding(padding: const EdgeInsets.only(top: 4), child: Text(l10n.awbotHostClaimSent)),
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(l10n.awbotDirectMultiHost, style: TextStyle(color: colors.textTertiary)),
                ),
              ],
            ),
      children: [
        if (!linked)
          SettingsTile(
            icon: AppIcons.qrCode,
            title: l10n.awbotDirectPair,
            subtitle: l10n.awbotDirectHint,
            onTap: () => unawaited(Navigator.of(context).push(AWBotScanPage.route())),
          )
        else ...[
          SettingsTile(icon: AppIcons.computer, title: l10n.awbotDirectHost, value: Text(host), chevron: false),
          if (offer != null)
            SettingsTile(
              icon: AppIcons.cloud,
              title: l10n.awbotOfferTitle(Uri.tryParse(offer.site)?.host ?? offer.site),
              subtitle: l10n.awbotOfferHint,
              trailing: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  TextButton(onPressed: () => unawaited(_acceptOffer()), child: Text(l10n.awbotOfferAccept)),
                  TextButton(
                    onPressed: () => ref.read(awbotProvider.notifier).rejectPlatformOffer(),
                    child: Text(l10n.awbotOfferIgnore),
                  ),
                ],
              ),
            ),
          if (commands.isNotEmpty) ...[
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
              child: Text(l10n.awbotCommandsSent, style: TextStyle(color: colors.textTertiary)),
            ),
            // 手机发给电脑的指令：状态（已提交 / 执行中 / 等待电脑确认 / 完成 / 失败）
            // 与最近一条进度或结果。
            for (final command in commands.take(5))
              SettingsTile(
                icon: _commandIcon(command.status),
                title: command.text,
                subtitle: _sentSummary(command, l10n),
                chevron: false,
              ),
          ],
          if (messages.isEmpty)
            SettingsTile(title: l10n.awbotDirectEmpty, chevron: false)
          else
            for (final message in messages.reversed.take(5))
              SettingsTile(
                title: message.text,
                subtitle: _inboundSummary(state.inboundTasks[message.id], message, l10n),
                chevron: false,
              ),
          SettingsTile(
            icon: AppIcons.qrCode,
            title: l10n.awbotDirectRepair,
            subtitle: l10n.awbotDirectHint,
            onTap: () => unawaited(Navigator.of(context).push(AWBotScanPage.route())),
          ),
          SettingsTile(
            icon: AppIcons.logout,
            danger: true,
            title: l10n.awbotDirectUnpair,
            onTap: () => unawaited(ref.read(awbotProvider.notifier).unpairDirect()),
          ),
        ],
      ],
    );
  }
}

class _SiteSheet extends StatefulWidget {
  const _SiteSheet({required this.initial});

  final String initial;

  @override
  State<_SiteSheet> createState() => _SiteSheetState();
}

class _SiteSheetState extends State<_SiteSheet> {
  late final _url = TextEditingController(text: widget.initial);
  String? _error;

  @override
  void dispose() {
    _url.dispose();
    super.dispose();
  }

  void _save() {
    final raw = _url.text.trim();
    try {
      normalizeBaseUrl(raw);
    } on ArgumentError catch (error) {
      setState(() => _error = '${error.message}');
      return;
    }
    Navigator.of(context).pop(raw);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final colors = DshColors.of(context);
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SafeArea(
        top: false,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SheetTitleBar(l10n.awbotSiteDialogTitle),
            Padding(
              padding: const EdgeInsets.fromLTRB(SheetTitleBar.inset, 0, SheetTitleBar.inset, 8),
              child: TextField(
                controller: _url,
                autofocus: true,
                keyboardType: TextInputType.url,
                textInputAction: TextInputAction.done,
                onSubmitted: (_) => _save(),
                decoration: InputDecoration(hintText: l10n.awbotSiteDialogHint, errorText: _error),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(SheetTitleBar.inset, 4, SheetTitleBar.inset, 0),
              child: Text(l10n.awbotSiteHint, style: TextStyle(color: colors.textTertiary)),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(SheetTitleBar.inset, 12, SheetTitleBar.inset, 16),
              child: FilledButton(onPressed: _save, child: Text(l10n.commonSave)),
            ),
          ],
        ),
      ),
    );
  }
}
