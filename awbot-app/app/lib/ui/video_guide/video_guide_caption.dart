// AI 视频指导: the reply, in a layer floating over the picture.
//
// It can be dragged up (to read more) or down (to give the picture back) and
// closed; the next reply brings it back.

import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../l10n/l10n.dart';
import '../../state/video_guide/video_guide_session.dart';
import '../theme/app_icons.dart';
import '../theme/theme.dart';

class VideoGuideCaption extends StatefulWidget {
  const VideoGuideCaption({super.key, required this.reply, required this.onClose, required this.onStop});

  final GuideReply reply;
  final VoidCallback onClose;
  final VoidCallback onStop;

  @override
  State<VideoGuideCaption> createState() => _VideoGuideCaptionState();
}

class _VideoGuideCaptionState extends State<VideoGuideCaption> {
  /// The height it was dragged to; null until the first drag (then the
  /// resting height). Kept clamped, so dragging back after reaching an end
  /// moves it at once.
  double? _dragged;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final theme = Theme.of(context);
    final height = MediaQuery.sizeOf(context).height;
    final min = height * 0.14;
    final max = height * 0.6;
    // Resting at a third of the screen, the drag moves it between min and max.
    final resting = math.min(max, math.max(min, height * 0.32));
    final shown = (_dragged ?? resting).clamp(min, max);
    return Align(
      alignment: Alignment.bottomCenter,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12),
        child: GestureDetector(
          onVerticalDragUpdate: (d) => setState(() => _dragged = (shown - d.delta.dy).clamp(min, max)),
          onVerticalDragEnd: (_) {
            // Dragged down past the small end: it closes.
            if (shown <= min + 1) widget.onClose();
          },
          child: GlassSurface(
            tier: GlassTier.sheet,
            child: SizedBox(
              height: shown,
              width: double.infinity,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // The handle: drag it, or the body anywhere.
                  Padding(
                    padding: const EdgeInsets.only(top: 8, bottom: 4),
                    child: Center(
                      child: Container(
                        width: 36,
                        height: 4,
                        decoration: BoxDecoration(
                          color: theme.colorScheme.onSurface.withValues(alpha: 0.25),
                          borderRadius: BorderRadius.circular(2),
                        ),
                      ),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 8, 0),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            l10n.videoGuideTitle,
                            style: theme.textTheme.labelMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                          ),
                        ),
                        if (widget.reply.running)
                          IconButton(
                            tooltip: l10n.videoGuideStop,
                            onPressed: widget.onStop,
                            icon: const Icon(AppIcons.stopGenerating, size: 18),
                          ),
                        IconButton(
                          tooltip: l10n.videoGuideClose,
                          onPressed: widget.onClose,
                          icon: const Icon(AppIcons.close, size: 18),
                        ),
                      ],
                    ),
                  ),
                  Expanded(
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                      child: Text(widget.reply.text, style: theme.textTheme.bodyMedium?.copyWith(height: 1.45)),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
