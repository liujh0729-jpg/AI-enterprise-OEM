// AI 视频指导 (video_guide): the page's own switches, kept between visits.
//
// The three models are not kept here: understanding is the conversation's
// model, speaking is 朗读's voice and listening is the phone's recognizer,
// each set where it already lives (see VideoGuideModels).

import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

class VideoGuideSettings {
  const VideoGuideSettings({this.promptInput = false, this.aiVoice = true, this.camera = false});

  /// The prompt field with its microphone is on under the page (the header's
  /// text key); the microphone itself always sits in the field.
  final bool promptInput;

  /// Replies are spoken aloud as they are written.
  final bool aiVoice;

  /// The camera preview is on.
  final bool camera;

  VideoGuideSettings copyWith({bool? promptInput, bool? aiVoice, bool? camera}) => VideoGuideSettings(
    promptInput: promptInput ?? this.promptInput,
    aiVoice: aiVoice ?? this.aiVoice,
    camera: camera ?? this.camera,
  );

  Map<String, Object?> toJson() => {'promptInput': promptInput, 'aiVoice': aiVoice, 'camera': camera};

  static VideoGuideSettings fromJson(Object? json) {
    if (json is! Map) return const VideoGuideSettings();
    bool read(String key, bool fallback) => json[key] is bool ? json[key] as bool : fallback;
    return VideoGuideSettings(
      promptInput: read('promptInput', false),
      aiVoice: read('aiVoice', true),
      camera: read('camera', false),
    );
  }
}

class VideoGuideSettingsController extends Notifier<VideoGuideSettings> {
  static const _key = 'video_guide_v1';

  late final Future<void> _loaded;

  @override
  VideoGuideSettings build() {
    _loaded = _load();
    return const VideoGuideSettings();
  }

  Future<void> _load() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_key);
    if (raw == null) return;
    try {
      state = VideoGuideSettings.fromJson(jsonDecode(raw));
    } on FormatException {
      // A corrupt entry is simply the defaults.
    }
  }

  /// The saved switches, once read (never a guess on the first visit).
  Future<VideoGuideSettings> ready() async {
    await _loaded;
    return state;
  }

  void update(VideoGuideSettings Function(VideoGuideSettings current) change) {
    state = change(state);
    _save(state);
  }

  Future<void> _save(VideoGuideSettings next) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_key, jsonEncode(next.toJson()));
  }
}

final videoGuideSettingsProvider = NotifierProvider<VideoGuideSettingsController, VideoGuideSettings>(
  VideoGuideSettingsController.new,
);
