// AI 视频指导's model settings: what each of the three roles uses now, and
// the verdict on the whole set (the same check shown in the caption layer).
//
// Every row follows a setting that already lives elsewhere (the conversation's
// model, 设置 › 语音, the recognizer): this sheet shows them and sends each
// change there, it keeps no copy of its own.

import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';
import '../../state/video_guide/video_guide_models.dart';
import '../common/app_sheet.dart';
import '../common/sheet_title_bar.dart';
import '../chat/model_sheet.dart' show showModelSheet;
import '../settings/voice_settings_page.dart' show speechVoiceLabel, VoiceSettingsPage;
import '../theme/app_icons.dart';
import '../theme/theme.dart';

Future<void> showVideoGuideSettings(BuildContext context, {required GuideModels models, required GuideCheck check}) {
  return showAppSheet<void>(
    context,
    isScrollControlled: true,
    builder: (_) => VideoGuideSettingsSheet(models: models, check: check),
  );
}

class VideoGuideSettingsSheet extends StatelessWidget {
  const VideoGuideSettingsSheet({super.key, required this.models, required this.check});

  final GuideModels models;
  final GuideCheck check;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    return SafeArea(
      top: false,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.86),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            SheetTitleBar(l10n.videoGuideModelSettings, maxLines: 1),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(SheetTitleBar.inset, 0, SheetTitleBar.inset, 24),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    _RoleRow(
                      icon: AppIcons.model,
                      title: l10n.videoGuideUnderstandRole,
                      value: models.understand == null
                          ? '—'
                          : '${models.understand!.provider} · ${models.understand!.model}',
                      verdict: check.of(GuideRole.understand),
                      hint: l10n.videoGuideUses,
                    ),
                    _RoleRow(
                      icon: AppIcons.readAloud,
                      title: l10n.videoGuideSpeakRole,
                      value: models.voice == null ? '—' : speechVoiceLabel(l10n, models.voice),
                      verdict: check.maybeOf(GuideRole.speak),
                      hint: l10n.videoGuideUses,
                    ),
                    _RoleRow(
                      icon: AppIcons.voice,
                      title: l10n.videoGuideListenRole,
                      value: _listenValue(l10n, models),
                      verdict: check.maybeOf(GuideRole.listen),
                      hint: l10n.videoGuideUses,
                    ),
                    const SizedBox(height: 8),
                    _OverallCard(check: check),
                    const SizedBox(height: 16),
                    // The settings that own these choices.
                    _LinkRow(
                      icon: AppIcons.model,
                      title: l10n.videoGuideOpenModelList,
                      onTap: () => showModelSheet(context, current: models.understand, onSelected: (_) {}),
                    ),
                    _LinkRow(
                      icon: AppIcons.settings,
                      title: l10n.videoGuideOpenVoiceSettings,
                      onTap: () =>
                          Navigator.of(context)
                              .push(MaterialPageRoute<void>(builder: (_) => const VoiceSettingsPage())),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  static String _listenValue(L10n l10n, GuideModels models) {
    if (models.streamingAsr == true) return l10n.videoGuideAsrOnPhone;
    if (models.cloudAsr?.configured ?? false) return l10n.videoGuideAsrCloud;
    if (models.streamingAsr == false) return '—';
    return l10n.videoGuideAsrPhone;
  }
}

class _RoleRow extends StatelessWidget {
  const _RoleRow({
    required this.icon,
    required this.title,
    required this.value,
    required this.verdict,
    required this.hint,
  });

  final IconData icon;
  final String title;
  final String value;

  /// Null when the role is not in use (its switch is off).
  final GuideVerdict? verdict;
  final String hint;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final dsh = DshColors.of(context);
    final (dot, label) = switch ((verdict?.ok, verdict?.problem)) {
      (null, _) => (dsh.textTertiary, l10n.videoGuideNotInUse),
      (true, null) => (colors.primary, l10n.videoGuideVerdictOk),
      (true, _) => (dsh.warning, l10n.videoGuideVerdictWarn),
      _ => (colors.error, l10n.videoGuideVerdictBad),
    };
    final detail = switch (verdict?.problem) {
      'understand-no-images' => l10n.videoGuideUnderstandNoImages,
      'understand-unconfirmed' => l10n.videoGuideUnderstandUnconfirmed,
      'speak-unset' => l10n.videoGuideSpeakUnset,
      'listen-unset' => l10n.videoGuideListenUnset,
      _ => null,
    };
    final suggestion = switch (verdict?.suggestion) {
      'understand-suggest' => l10n.videoGuideUnderstandSuggest,
      'speak-suggest' => l10n.videoGuideSpeakSuggest,
      'listen-suggest' => l10n.videoGuideListenSuggest,
      _ => null,
    };
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(icon, size: 20, color: colors.onSurface),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: theme.textTheme.titleSmall),
                    Text(
                      value,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodySmall?.copyWith(color: dsh.textTertiary),
                    ),
                    Text(hint, style: theme.textTheme.labelSmall?.copyWith(color: dsh.textTertiary)),
                  ],
                ),
              ),
              Container(
                width: 8,
                height: 8,
                decoration: BoxDecoration(color: dot, shape: BoxShape.circle),
              ),
              const SizedBox(width: 6),
              Text(label, style: theme.textTheme.labelSmall?.copyWith(color: dot)),
            ],
          ),
          if (detail != null)
            Padding(
              padding: const EdgeInsets.only(left: 32, top: 6),
              child: Text(detail, style: theme.textTheme.bodySmall?.copyWith(color: dsh.warning)),
            ),
          if (suggestion != null)
            Padding(
              padding: const EdgeInsets.only(left: 32, top: 2),
              child: Text(suggestion, style: theme.textTheme.bodySmall?.copyWith(color: dsh.textTertiary)),
            ),
        ],
      ),
    );
  }
}

class _OverallCard extends StatelessWidget {
  const _OverallCard({required this.check});

  final GuideCheck check;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final dsh = DshColors.of(context);
    final (text, color) = switch (check.overall) {
      GuideCheckOverall.ready => (l10n.videoGuideOverallReady, theme.colorScheme.primary),
      GuideCheckOverall.partial => (l10n.videoGuideOverallPartial, dsh.warning),
      GuideCheckOverall.blocked => (l10n.videoGuideOverallBlocked, theme.colorScheme.error),
    };
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.08), borderRadius: AppShape.radiusMd),
      child: Text(text, style: theme.textTheme.bodySmall?.copyWith(color: color)),
    );
  }
}

class _LinkRow extends StatelessWidget {
  const _LinkRow({required this.icon, required this.title, required this.onTap});

  final IconData icon;
  final String title;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return InkWell(
      borderRadius: AppShape.radiusMd,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: Row(
          children: [
            Icon(icon, size: 20),
            const SizedBox(width: 12),
            Expanded(child: Text(title, style: theme.textTheme.titleSmall)),
            const Icon(AppIcons.disclosure, size: 16),
          ],
        ),
      ),
    );
  }
}
