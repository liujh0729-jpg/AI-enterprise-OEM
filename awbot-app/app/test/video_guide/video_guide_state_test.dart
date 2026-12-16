// The switches of AI 视频指导 survive a restart, and a corrupt entry is
// simply the defaults.

import 'package:dsh_app/state/video_guide/video_guide_state.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('defaults: camera and prompt closed, AI voice on', () {
    const s = VideoGuideSettings();
    expect(s.camera, isFalse);
    expect(s.promptInput, isFalse);
    expect(s.aiVoice, isTrue);
  });

  test('a saved set reads back', () async {
    SharedPreferences.setMockInitialValues({
      // `mic` is an old key: no longer read, and not an error.
      'video_guide_v1': '{"promptInput":true,"mic":true,"aiVoice":false,"camera":true}',
    });
    final container = ProviderContainer();
    addTearDown(container.dispose);
    final saved = await container.read(videoGuideSettingsProvider.notifier).ready();
    expect(saved.promptInput, isTrue);
    expect(saved.aiVoice, isFalse);
    expect(saved.camera, isTrue);
  });

  test('a corrupt entry is the defaults', () async {
    SharedPreferences.setMockInitialValues({'video_guide_v1': 'not json'});
    final container = ProviderContainer();
    addTearDown(container.dispose);
    final saved = await container.read(videoGuideSettingsProvider.notifier).ready();
    expect(saved.camera, isFalse);
    expect(saved.aiVoice, isTrue);
  });
}
