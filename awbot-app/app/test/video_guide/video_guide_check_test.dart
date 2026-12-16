// The verdicts AI 视频指导 gives its three models, and nothing of the Host:
// the rules are pure, so every combination is checked here.

import 'package:dsh_app/companion/companion_voice_source.dart';
import 'package:dsh_app/speech/speech_settings.dart';
import 'package:dsh_app/state/video_guide/video_guide_models.dart';
import 'package:dsh_app/state/video_guide/video_guide_session.dart' show GuideProbe;
import 'package:flutter_test/flutter_test.dart';

const _deepseek = CompanionVoiceSettings(source: CompanionVoiceSource.deepseek);
const _voices = GuideModels(voice: _deepseek);
const _asrReady = CloudAsrSettings(base: 'https://asr.example', key: 'k', model: 'm');

void main() {
  test('all set and the model took an image: ready', () {
    final check = judgeGuide(models: _voices, mic: true, aiVoice: true, probe: GuideProbe.accepted);
    expect(check.overall, GuideCheckOverall.ready);
    expect(check.verdicts.every((v) => v.ok), isTrue);
  });

  test('before any question: the model reading images is unconfirmed', () {
    final check = judgeGuide(models: _voices, mic: false, aiVoice: true, probe: GuideProbe.unknown);
    expect(check.overall, GuideCheckOverall.partial);
    expect(check.of(GuideRole.understand).problem, 'understand-unconfirmed');
  });

  test('the model refused an image: blocked, with a suggestion', () {
    final check = judgeGuide(models: _voices, mic: false, aiVoice: true, probe: GuideProbe.refused);
    expect(check.overall, GuideCheckOverall.blocked);
    expect(check.of(GuideRole.understand).ok, isFalse);
    expect(check.of(GuideRole.understand).suggestion, 'understand-suggest');
  });

  test('microphone on with no recognizer anywhere: listening is out', () {
    final check = judgeGuide(
      models: const GuideModels(voice: _deepseek, streamingAsr: false),
      mic: true,
      aiVoice: false,
      probe: GuideProbe.accepted,
      phoneRecognizerLikely: false,
    );
    expect(check.overall, GuideCheckOverall.blocked);
    expect(check.of(GuideRole.listen).problem, 'listen-unset');
  });

  test('the cloud recognizer configured counts as listening', () {
    final check = judgeGuide(
      models: const GuideModels(voice: _deepseek, streamingAsr: false, cloudAsr: _asrReady),
      mic: true,
      aiVoice: false,
      probe: GuideProbe.accepted,
      phoneRecognizerLikely: false,
    );
    expect(check.of(GuideRole.listen).ok, isTrue);
  });

  test('the on-phone model installed counts as listening', () {
    final check = judgeGuide(
      models: const GuideModels(voice: _deepseek, streamingAsr: true),
      mic: true,
      aiVoice: false,
      probe: GuideProbe.accepted,
      phoneRecognizerLikely: false,
    );
    expect(check.of(GuideRole.listen).ok, isTrue);
  });

  test('roles not in use are not judged', () {
    final check = judgeGuide(models: _voices, mic: false, aiVoice: false, probe: GuideProbe.accepted);
    expect(check.verdicts.map((v) => v.role), [GuideRole.understand]);
  });

  test('HarmonyOS does not assume a system recognizer', () {
    expect(phoneRecognizerOn('android'), isTrue);
    expect(phoneRecognizerOn('ios'), isTrue);
    expect(phoneRecognizerOn('ohos'), isFalse);
    // Mic on, nothing else set up: on HarmonyOS listening is reported out.
    final check = judgeGuide(
      models: _voices,
      mic: true,
      aiVoice: false,
      probe: GuideProbe.accepted,
      phoneRecognizerLikely: phoneRecognizerOn('ohos'),
    );
    expect(check.of(GuideRole.listen).ok, isFalse);
  });

  test('no reading voice: speak is out with a suggestion', () {
    final check = judgeGuide(models: const GuideModels(), mic: false, aiVoice: true, probe: GuideProbe.accepted);
    expect(check.of(GuideRole.speak).ok, isFalse);
    expect(check.of(GuideRole.speak).suggestion, 'speak-suggest');
  });
}
