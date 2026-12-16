// AI 视频指导: the three models one question needs, and what stands in the
// way before it is asked.
//
// Nothing here holds its own model settings: understanding is the
// conversation's model, speaking is 朗读's voice (设置 › 语音) and listening
// is the phone's recognizer (the streaming model, or the cloud one). This
// file only reads them and judges them against what the feature needs.

import 'dart:collection';

import 'package:dsh_client/dsh_client.dart';

import '../../companion/companion_voice_source.dart';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../speech/speech_settings.dart';
import '../../state/models_state.dart';
import '../../state/streaming_asr_model_state.dart';
import 'video_guide_session.dart' show GuideProbe;

/// The roles a question uses.
enum GuideRole { understand, speak, listen }

/// One role's verdict.
class GuideVerdict {
  const GuideVerdict(this.role, {this.ok = true, this.problem, this.suggestion});

  final GuideRole role;
  final bool ok;

  /// Why it cannot be used, or what could not be confirmed; null when ok.
  final String? problem;

  /// What to use instead (already set up), when there is one.
  final String? suggestion;
}

/// What the settings mean for the feature as a whole.
enum GuideCheckOverall { ready, partial, blocked }

class GuideCheck {
  const GuideCheck(this.verdicts, {this.probe = GuideProbe.unknown, this.probedModel});

  final List<GuideVerdict> verdicts;

  /// Whether the understanding model reads images: known from the Host's
  /// answer to the last question, unknown before one is asked.
  final GuideProbe probe;

  /// The model [probe] is about.
  final ModelSelection? probedModel;

  GuideVerdict of(GuideRole role) => verdicts.firstWhere((v) => v.role == role);

  /// The role's verdict, or null when it is not in use (its switch is off).
  GuideVerdict? maybeOf(GuideRole role) => verdicts.where((v) => v.role == role).firstOrNull;

  /// Ready when nothing stands in the way and the model has proven it reads
  /// images; blocked when a role is out or the model refused one; partial
  /// while reading images is still unconfirmed.
  GuideCheckOverall get overall {
    if (verdicts.any((v) => !v.ok)) return GuideCheckOverall.blocked;
    return switch (probe) {
      GuideProbe.refused => GuideCheckOverall.blocked,
      GuideProbe.accepted => GuideCheckOverall.ready,
      GuideProbe.unknown => GuideCheckOverall.partial,
    };
  }
}

/// The models in use right now (what the settings sheet shows).
class GuideModels {
  const GuideModels({this.understand, this.voice, this.streamingAsr, this.cloudAsr});

  final ModelSelection? understand;
  final CompanionVoiceSettings? voice;

  /// The on-phone streaming model: installed, missing, or unknown.
  final bool? streamingAsr;
  final CloudAsrSettings? cloudAsr;
}

final guideModelsProvider = FutureProvider<GuideModels>((ref) async {
  final catalog = ref.watch(currentModelCatalogProvider);
  final voice = ref.watch(speechVoiceSettingsProvider);
  final cloud = ref.watch(cloudAsrProvider);
  bool? onPhone;
  try {
    final store = await ref.watch(streamingAsrModelStoreProvider.future);
    onPhone = await store.installed() != null;
  } on Object {
    // No model store here: the cloud or the phone's own recognizer is what is left.
    onPhone = null;
  }
  return GuideModels(understand: catalog?.defaultSelection, voice: voice, streamingAsr: onPhone, cloudAsr: cloud);
});

/// Whether the phone's own recognizer can be counted on when nothing else is
/// set up: Android and iOS have a system service; HarmonyOS's is not assumed
/// (the engine or cloud recognizer must be set up there).
bool phoneRecognizerOn(String os) => os == 'android' || os == 'ios';

/// The verdict for each role, given what is set up and whether the options
/// are in use ([mic]: the microphone is on, [aiVoice]: replies are spoken).
///
/// Pure so the rules stay testable without a Host or a phone.
GuideCheck judgeGuide({
  required GuideModels models,
  required bool mic,
  required bool aiVoice,
  required GuideProbe probe,
  ModelSelection? probedModel,
  bool phoneRecognizerLikely = true,
}) {
  final verdicts = <GuideVerdict>[
    // Reading images is only known once a question with one was answered.
    GuideVerdict(
      GuideRole.understand,
      ok: probe != GuideProbe.refused,
      problem: switch (probe) {
        GuideProbe.refused => 'understand-no-images',
        GuideProbe.unknown => 'understand-unconfirmed',
        GuideProbe.accepted => null,
      },
      suggestion: probe == GuideProbe.refused ? 'understand-suggest' : null,
    ),
    if (aiVoice)
      GuideVerdict(
        GuideRole.speak,
        ok: models.voice != null,
        problem: models.voice == null ? 'speak-unset' : null,
        suggestion: models.voice == null ? 'speak-suggest' : null,
      ),
    if (mic)
      if (models.streamingAsr == true || (models.cloudAsr?.configured ?? false) || phoneRecognizerLikely)
        const GuideVerdict(GuideRole.listen)
      else
        const GuideVerdict(GuideRole.listen, ok: false, problem: 'listen-unset', suggestion: 'listen-suggest'),
  ];
  return GuideCheck(verdicts, probe: probe, probedModel: probedModel ?? models.understand);
}
