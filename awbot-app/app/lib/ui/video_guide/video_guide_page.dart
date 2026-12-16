// AI 视频指导: the camera's picture, a question by text or voice, and the
// reply in a floating layer that can be dragged up or down and closed.
//
// Header: back, the title, then four keys: prompt field, microphone, AI voice,
// model settings. Under them the camera switch; with it on, the preview fills
// the page and each question carries one frame of it.

import 'dart:async';
import 'dart:io' show Platform;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../companion/companion_voice.dart';
import '../../l10n/l10n.dart';
import '../../speech/deepseek_speech.dart';
import '../../speech/speech_audio.dart';
import '../../speech/read_aloud.dart';
import '../../speech/speech_out.dart';
import '../../speech/speech_settings.dart';
import '../../state/connection_state.dart';
import '../../state/voice_settings.dart' show VoiceMode;
import '../../state/video_guide/video_guide_models.dart';
import '../../state/video_guide/video_guide_session.dart';
import '../../state/video_guide/video_guide_state.dart';
import '../../state/voice_state.dart';
import '../../video_guide/camera_frame_source.dart';
import '../../video_guide/frame_source.dart';
import '../chat/voice/voice_controller.dart';
import '../settings/voice_settings_page.dart' show VoiceSettingsPage;
import '../theme/app_icons.dart';
import '../theme/theme.dart';
import 'video_guide_caption.dart';
import 'video_guide_settings_sheet.dart';

/// Opens the page over the conversation.
Future<void> openVideoGuide(BuildContext context, {required Future<String?> Function() session}) {
  // One voice at a time: a reply being read aloud stops, as on a call.
  ProviderScope.containerOf(context, listen: false).read(readAloudProvider.notifier).stop();
  return Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => VideoGuidePage(session: session)));
}

class VideoGuidePage extends ConsumerStatefulWidget {
  const VideoGuidePage({super.key, required this.session});

  /// The conversation's id (created for a new chat).
  final Future<String?> Function() session;

  @override
  ConsumerState<VideoGuidePage> createState() => _VideoGuidePageState();
}

class _VideoGuidePageState extends ConsumerState<VideoGuidePage> with WidgetsBindingObserver {
  final _input = TextEditingController();
  final _focus = FocusNode();
  late final VideoGuideController _guide;
  final GuideFrameSource _camera = CameraFrameSource();
  VoiceInputController? _voice;
  bool _cameraOpen = false;

  /// What went wrong opening the camera, as a word for [_cameraMessage].
  String? _cameraProblem;

  /// The switch is on (also while the camera is released in the background).
  bool _cameraWanted = false;
  bool _sending = false;
  bool _captionHidden = false;
  bool _showCheck = false;

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    switch (state) {
      // Another app may need the camera: let go of it first.
      case AppLifecycleState.inactive || AppLifecycleState.hidden || AppLifecycleState.paused:
        if (_cameraOpen) {
          unawaited(_camera.close());
          setState(() => _cameraOpen = false);
        }
      case AppLifecycleState.resumed:
        // Reopened only when it was on before the system took it; a camera that
        // never opened (a refused permission) waits for the person to tap again,
        // so returning from the settings page does not loop on the prompt.
        if (_cameraWanted && !_cameraOpen) unawaited(_openCamera());
      default:
        break;
    }
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _guide = VideoGuideController(
      container: ref.container,
      session: widget.session,
      voice: () {
        final settings =
            ref.read(speechVoiceSettingsProvider) ?? ref.read(speechVoiceSettingsProvider.notifier).defaults;
        return speechOutFor(
          settings,
          deepseek: ref.read(deepSeekSpeechProvider),
          audio: ref.read(speechAudioProvider),
          speaker: ref.read(speechSpeakerProvider),
          levels: true,
          gap: ref.read(deepSeekSpeechGapProvider),
        );
      },
    )..addListener(_changed);
    // The saved switches arrive a moment after launch: apply them once read.
    unawaited(
      ref.read(videoGuideSettingsProvider.notifier).ready().then((saved) {
        if (!mounted) return;
        _guide.setAiVoice(saved.aiVoice);
        if (saved.camera && !_cameraOpen) unawaited(_setCamera(true));
      }),
    );
    // Local recognition only: the phone's own recognizer first, the on-phone
    // engine model as its fallback. No cloud recognizer is passed, so the
    // recording never leaves the phone.
    _voice = VoiceInputController(
      input: _input,
      bridge: ref.read(voiceBridgeProvider),
      client: () => ref.read(activeConnectionProvider).value?.client,
      mode: () async => VoiceMode.auto,
      observeLifecycle: false,
    )..onMessage = _voiceMessage;
    _voice!.addListener(_changed);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _guide
      ..removeListener(_changed)
      ..dispose();
    _voice
      ?..removeListener(_changed)
      ..dispose();
    unawaited(_camera.close());
    _input.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _changed() {
    final reply = _guide.reply;
    if (reply.text.isNotEmpty && !reply.running) _showCheck = false;
    if (mounted) setState(() {});
  }

  void _voiceMessage(VoiceMessage message) {
    if (!mounted) return;
    ScaffoldMessenger.maybeOf(context)
      ?..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text(message.text),
          persist: false,
          // The same two ways out the chat composer offers: the system
          // settings for a permission, 设置 › 语音 for another way of listening.
          action: message.openSettings
              ? SnackBarAction(label: context.l10n.chatGoToSettings, onPressed: () => _openSystemSettings())
              : message.change
              ? SnackBarAction(
                  label: context.l10n.nearbyChange,
                  onPressed: () =>
                      Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const VoiceSettingsPage())),
                )
              : null,
        ),
      );
  }

  VideoGuideSettingsController get _settingsControl => ref.read(videoGuideSettingsProvider.notifier);

  Future<void> _setCamera(bool on) async {
    _settingsControl.update((s) => s.copyWith(camera: on));
    _cameraWanted = on;
    if (!on) {
      await _camera.close();
      if (mounted) setState(() => _cameraOpen = false);
      return;
    }
    await _openCamera();
  }

  Future<void> _openCamera() async {
    final result = await _camera.open();
    if (!mounted) return;
    setState(() {
      _cameraOpen = result == CameraOpenResult.opened;
      _cameraProblem = switch (result) {
        CameraOpenResult.opened => null,
        CameraOpenResult.denied => 'denied',
        CameraOpenResult.noCamera => 'noCamera',
        CameraOpenResult.failed => 'failed',
      };
      // A camera that will not open leaves the switch off; the person can retry.
      if (!_cameraOpen) _cameraWanted = false;
    });
  }

  /// The system settings page, for a refused permission.
  Future<void> _openSystemSettings() => ref.read(voiceBridgeProvider).openSettings();

  /// The field's microphone key: dictation into the field, the final words
  /// replacing the live ones (VoiceInputController). Tapping again sends what
  /// was heard, as the field's send key would.
  Future<void> _toggleDictation() async {
    final voice = _voice;
    if (voice == null) return;
    if (!voice.active) {
      _focus.requestFocus();
      await voice.start();
      return;
    }
    await voice.stop();
  }

  Future<void> _send() async {
    final text = _input.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() => _sending = true);
    try {
      GuideFrame? frame;
      if (_cameraOpen) {
        try {
          frame = await _camera.capture();
        } on GuideFrameUnavailable {
          frame = null;
        }
      }
      final ok = await _guide.ask(text, frame: frame);
      if (ok) {
        _input.clear();
        _captionHidden = false;
        _showCheck = false;
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  GuideCheck _check(GuideModels models) => judgeGuide(
    models: models,
    // The field's microphone is always there, so the listening role counts.
    mic: true,
    aiVoice: ref.read(videoGuideSettingsProvider).aiVoice,
    probe: _guide.probe,
    probedModel: _guide.probedModel,
    phoneRecognizerLikely: (_voice?.available ?? false) && phoneRecognizerOn(Platform.operatingSystem),
  );

  Future<void> _openModels(GuideModels models) async {
    await showVideoGuideSettings(context, models: models, check: _check(models));
    if (!mounted) return;
    // Submitted: the verdict shows in the layer below.
    setState(() => _showCheck = true);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final settings = ref.watch(videoGuideSettingsProvider);
    final reply = _guide.reply;
    final models = ref.watch(guideModelsProvider).value ?? const GuideModels();
    final check = _check(models);
    return Scaffold(
      backgroundColor: Colors.black,
      body: Stack(
        children: [
          Positioned.fill(
            child: _cameraOpen && _camera.preview != null
                ? FittedBox(fit: BoxFit.cover, child: _camera.preview!)
                : _CameraOff(problem: _cameraProblem, onOpenSettings: _openSystemSettings),
          ),
          SafeArea(
            child: Column(
              children: [
                _Header(
                  promptOn: settings.promptInput,
                  aiVoiceOn: settings.aiVoice,
                  onBack: () => Navigator.of(context).maybePop(),
                  onPrompt: () {
                    final on = !settings.promptInput;
                    _settingsControl.update((s) => s.copyWith(promptInput: on));
                    if (on) _focus.requestFocus();
                  },
                  onAiVoice: () {
                    final on = !settings.aiVoice;
                    _settingsControl.update((s) => s.copyWith(aiVoice: on));
                    _guide.setAiVoice(on);
                  },
                  onModels: () => unawaited(_openModels(models)),
                ),
                const SizedBox(height: 8),
                _CameraSwitch(
                  on: _cameraOpen,
                  label: l10n.videoGuideCameraToggle,
                  onChanged: (on) => unawaited(_setCamera(on)),
                ),
                const Spacer(),
                if (!_captionHidden && _showCheck && reply.text.isEmpty && !reply.running)
                  _VerdictLayer(
                    check: check,
                    onClose: () => setState(() => _showCheck = false),
                    onModels: () => unawaited(_openModels(models)),
                  )
                else if (!_captionHidden && (reply.text.isNotEmpty || reply.running))
                  VideoGuideCaption(
                    reply: reply,
                    onClose: () => setState(() => _captionHidden = true),
                    onStop: () => unawaited(_guide.interrupt()),
                  ),
                _PromptField(
                  input: _input,
                  focus: _focus,
                  listening: _voice?.active ?? false,
                  onSend: _send,
                  onDictate: () => unawaited(_toggleDictation()),
                ),
                const SizedBox(height: 12),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _Header extends StatelessWidget {
  const _Header({
    required this.onBack,
    required this.promptOn,
    required this.aiVoiceOn,
    required this.onPrompt,
    required this.onAiVoice,
    required this.onModels,
  });

  final VoidCallback onBack;
  final bool promptOn;
  final bool aiVoiceOn;
  final VoidCallback onPrompt;
  final VoidCallback onAiVoice;
  final VoidCallback onModels;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      child: SizedBox(
        height: 56,
        child: Row(
          children: [
            _Key(icon: AppIcons.back, label: l10n.commonBack, onTap: onBack),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                l10n.videoGuideTitle,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.titleSmall?.copyWith(fontSize: 15),
              ),
            ),
            _Key(icon: AppIcons.textField, label: l10n.videoGuidePromptToggle, on: promptOn, onTap: onPrompt),
            _Key(
              icon: aiVoiceOn ? AppIcons.readAloud : AppIcons.micMuted,
              label: l10n.videoGuideAiVoiceToggle,
              on: aiVoiceOn,
              onTap: onAiVoice,
            ),
            _Key(icon: AppIcons.configure, label: l10n.videoGuideModelSettings, onTap: onModels),
          ],
        ),
      ),
    );
  }
}

/// One round glass key of the header; on = the accent colour.
class _Key extends StatelessWidget {
  const _Key({required this.icon, required this.label, required this.onTap, this.on = false});

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool on;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Semantics(
      button: true,
      toggled: on,
      label: label,
      excludeSemantics: true,
      child: Padding(
        padding: const EdgeInsets.only(left: 8),
        child: GlassSurface(
          tier: GlassTier.chrome,
          circle: true,
          grouped: true,
          onTap: onTap,
          child: SizedBox.square(
            dimension: 44,
            child: Icon(icon, size: 20, color: on ? colors.primary : colors.onSurface),
          ),
        ),
      ),
    );
  }
}

class _CameraSwitch extends StatelessWidget {
  const _CameraSwitch({required this.on, required this.label, required this.onChanged});

  final bool on;
  final String label;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final quick = AppMotion.of(context, AppMotion.quick);
    return GlassSurface(
      tier: GlassTier.chrome,
      stadium: true,
      grouped: true,
      onTap: () => onChanged(!on),
      padding: const EdgeInsets.fromLTRB(14, 0, 10, 0),
      child: SizedBox(
        height: 40,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(AppIcons.camera, size: 18, color: on ? colors.primary : colors.onSurface),
            const SizedBox(width: 8),
            Text(label, style: Theme.of(context).textTheme.labelMedium),
            const SizedBox(width: 10),
            AnimatedContainer(
              duration: quick,
              width: 36,
              height: 22,
              decoration: BoxDecoration(
                color: on ? colors.primary : colors.surfaceContainerHighest,
                borderRadius: BorderRadius.circular(11),
              ),
              child: AnimatedAlign(
                duration: quick,
                alignment: on ? Alignment.centerRight : Alignment.centerLeft,
                child: Padding(
                  padding: const EdgeInsets.all(2),
                  child: Container(
                    width: 18,
                    height: 18,
                    decoration: BoxDecoration(color: colors.surface, shape: BoxShape.circle),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _CameraOff extends StatelessWidget {
  const _CameraOff({this.problem, required this.onOpenSettings});

  /// denied / noCamera / failed, or null when simply off.
  final String? problem;
  final VoidCallback onOpenSettings;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final text = switch (problem) {
      'denied' => l10n.videoGuideCameraDenied,
      'noCamera' => l10n.videoGuideCameraNoCamera,
      'failed' => l10n.videoGuideCameraFailed,
      _ => l10n.videoGuideCameraOff,
    };
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(AppIcons.camera, size: 48, color: Colors.white.withValues(alpha: 0.5)),
            const SizedBox(height: 12),
            Text(
              text,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: Colors.white70),
            ),
            if (problem == 'denied') ...[
              const SizedBox(height: 8),
              TextButton(onPressed: onOpenSettings, child: Text(l10n.videoGuideCameraOpenSettings)),
            ],
          ],
        ),
      ),
    );
  }
}

/// The verdict on the models, in the same floating place as a reply.
class _VerdictLayer extends StatelessWidget {
  const _VerdictLayer({required this.check, required this.onClose, required this.onModels});

  final GuideCheck check;
  final VoidCallback onClose;
  final VoidCallback onModels;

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
    final advice = [
      for (final v in check.verdicts)
        if (v.problem case final problem?)
          switch (problem) {
            'understand-no-images' => l10n.videoGuideUnderstandSuggest,
            'understand-unconfirmed' => l10n.videoGuideUnderstandUnconfirmed,
            'speak-unset' => l10n.videoGuideSpeakSuggest,
            'listen-unset' => l10n.videoGuideListenSuggest,
            _ => '',
          },
    ].where((s) => s.isNotEmpty);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      child: GlassSurface(
        tier: GlassTier.sheet,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 8, 16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Expanded(child: Text(l10n.videoGuideModelSettings, style: theme.textTheme.labelMedium)),
                  IconButton(
                    tooltip: l10n.videoGuideClose,
                    onPressed: onClose,
                    icon: const Icon(AppIcons.close, size: 18),
                  ),
                ],
              ),
              Text(text, style: theme.textTheme.bodyMedium?.copyWith(color: color)),
              for (final line in advice)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text('· $line', style: theme.textTheme.bodySmall?.copyWith(color: dsh.textTertiary)),
                ),
              const SizedBox(height: 8),
              TextButton.icon(
                onPressed: onModels,
                icon: const Icon(AppIcons.configure, size: 16),
                label: Text(l10n.videoGuideModelSettings),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _PromptField extends StatelessWidget {
  const _PromptField({
    required this.input,
    required this.focus,
    required this.listening,
    required this.onSend,
    required this.onDictate,
  });

  final TextEditingController input;
  final FocusNode focus;
  final bool listening;
  final VoidCallback onSend;
  final VoidCallback onDictate;

  @override
  Widget build(BuildContext context) {
    final l10n = context.l10n;
    final colors = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      child: GlassSurface(
        tier: GlassTier.chrome,
        borderRadius: AppShape.radiusXl,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            // The microphone at the left, as in Qoder's field: tap to dictate,
            // tap again to send what was heard.
            IconButton(
              tooltip: l10n.videoGuideMicToggle,
              onPressed: onDictate,
              icon: Icon(
                listening ? AppIcons.stopGenerating : AppIcons.voice,
                color: listening ? colors.primary : colors.onSurface,
              ),
            ),
            Expanded(
              child: TextField(
                controller: input,
                focusNode: focus,
                minLines: 1,
                maxLines: 4,
                textInputAction: TextInputAction.send,
                onSubmitted: (_) => onSend(),
                style: const TextStyle(fontSize: 15),
                decoration: InputDecoration(
                  hintText: l10n.videoGuidePromptHint,
                  border: InputBorder.none,
                  isDense: true,
                  contentPadding: const EdgeInsets.fromLTRB(16, 14, 8, 14),
                ),
              ),
            ),
            IconButton(
              tooltip: l10n.videoGuideSend,
              onPressed: onSend,
              icon: Icon(AppIcons.send, color: Theme.of(context).colorScheme.primary),
            ),
          ],
        ),
      ),
    );
  }
}
