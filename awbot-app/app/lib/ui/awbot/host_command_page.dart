import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../awbot/awbot_command.dart';
import '../../awbot/awbot_state.dart';
import '../../l10n/l10n.dart';
import '../shell/page_frame.dart';

/// 手机与当前电脑的会话：按时间展示手机发出的指令、电脑的执行状态、进度与结果，
/// 并允许继续发送下一条指令。
class HostCommandPage extends ConsumerStatefulWidget {
  const HostCommandPage({super.key});

  static Route<void> route() => MaterialPageRoute<void>(builder: (_) => const HostCommandPage());

  @override
  ConsumerState<HostCommandPage> createState() => _HostCommandPageState();
}

class _HostCommandPageState extends ConsumerState<HostCommandPage> {
  final _input = TextEditingController();
  bool _sending = false;

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _input.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() => _sending = true);
    try {
      await ref.read(awbotProvider.notifier).submitCommand(text);
      _input.clear();
    } on Object catch (error) {
      if (mounted) {
        final message = error is StateError ? error.message.toString() : context.l10n.commonFailedTryAgain;
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(content: Text(message)));
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final awbot = ref.watch(awbotProvider);
    final host = awbot.directHost.isEmpty ? l10n.awbotDirectHost : awbot.directHost;
    final commands = awbot.commands.reversed.toList();
    final colors = Theme.of(context).colorScheme;
    return AppPage.list(
      title: l10n.awbotHostConversationTitle(host),
      children: [
        if (commands.isEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 24, 16, 8),
            child: Text(l10n.awbotHostConversationEmpty, style: Theme.of(context).textTheme.bodyMedium),
          )
        else
          for (final command in commands) ...[
            Align(
              alignment: AlignmentDirectional.centerEnd,
              child: Container(
                margin: const EdgeInsets.fromLTRB(48, 6, 16, 2),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                decoration: BoxDecoration(color: colors.primary, borderRadius: BorderRadius.circular(14)),
                child: Text(command.text, style: TextStyle(color: colors.onPrimary)),
              ),
            ),
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: Container(
                margin: const EdgeInsets.fromLTRB(16, 2, 48, 10),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                decoration: BoxDecoration(
                  color: colors.surfaceContainerHighest,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      _statusLabel(command.status, l10n),
                      style: TextStyle(
                        fontWeight: FontWeight.w600,
                        color: command.status == AwBotCommandStatus.failed ? colors.error : null,
                      ),
                    ),
                    if (command.detail.trim().isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 4),
                        child: Text(command.detail),
                      ),
                  ],
                ),
              ),
            ),
          ],
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: TextField(
                  controller: _input,
                  minLines: 1,
                  maxLines: 4,
                  enabled: awbot.directHost.isNotEmpty,
                  decoration: InputDecoration(
                    hintText: l10n.awbotHostConversationHint,
                    border: const OutlineInputBorder(),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              FilledButton(
                onPressed: _sending || awbot.directHost.isEmpty ? null : () => unawaited(_send()),
                child: Text(_sending ? l10n.awbotSendToHostSending : l10n.awbotDirectSend),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

String _statusLabel(AwBotCommandStatus status, L10n l10n) => switch (status) {
  AwBotCommandStatus.queued => l10n.awbotCommandSubmitted,
  AwBotCommandStatus.running => l10n.awbotCommandRunning,
  AwBotCommandStatus.blocked => l10n.awbotCommandWaiting,
  AwBotCommandStatus.done => l10n.commonCompleted,
  AwBotCommandStatus.failed => l10n.commonFailed,
  AwBotCommandStatus.canceled => l10n.commonCancelled,
};
