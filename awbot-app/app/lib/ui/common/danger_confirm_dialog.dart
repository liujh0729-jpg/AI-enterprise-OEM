import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';
import '../theme/theme.dart';

/// 危险操作确认框：统一的「取消 + 危险色操作」按钮样式。
///
/// 取消返回 false，确认返回 true；内容过长时可滚动。只承载确认，
/// 不替调用方执行操作。
class DangerConfirmDialog extends StatelessWidget {
  const DangerConfirmDialog({
    super.key,
    required this.title,
    required this.content,
    required this.confirmLabel,
    this.cancelLabel,
    this.confirmKey,
    this.confirmEnabled = true,
  });

  final String title;
  final String content;
  final String confirmLabel;
  final String? cancelLabel;
  final Key? confirmKey;
  final bool confirmEnabled;

  @override
  Widget build(BuildContext context) {
    final colors = DshColors.of(context);
    return AlertDialog(
      title: Text(title),
      content: SingleChildScrollView(child: Text(content)),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context, false),
          child: Text(cancelLabel ?? context.l10n.commonCancel),
        ),
        FilledButton(
          key: confirmKey,
          style: FilledButton.styleFrom(backgroundColor: colors.danger, foregroundColor: colors.onDanger),
          onPressed: confirmEnabled ? () => Navigator.pop(context, true) : null,
          child: Text(confirmLabel),
        ),
      ],
    );
  }
}