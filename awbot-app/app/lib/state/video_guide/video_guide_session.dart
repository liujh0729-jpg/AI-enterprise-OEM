// AI 视频指导: one page's rounds of questions over the conversation.
//
// A question is what the person typed (or said) plus one frame of the
// camera, sent into the conversation like any message with an image
// (chat.send). The reply is every assistant step of the turn that follows,
// read in order: shown in the caption layer, and spoken aloud while it is
// written (朗读's voice, cut into sentences by SpeechOut) when AI 语音 is on.
//
// The understanding model is the conversation's own. Whether it reads images
// is not in the catalog: the Host says so in its answer to a question sent
// with an image (MODEL_DOES_NOT_SUPPORT_IMAGES), and that answer is what the
// settings check reports.

import 'dart:async';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../speech/speech_out.dart';
import '../../state/attachments.dart';
import '../../state/chat_state.dart';
import '../../state/models_state.dart';
import '../../video_guide/frame_source.dart';

/// Where the reply of the last question stands.
class GuideReply {
  const GuideReply({this.text = '', this.running = false});

  final String text;
  final bool running;

  GuideReply copyWith({String? text, bool? running}) =>
      GuideReply(text: text ?? this.text, running: running ?? this.running);
}

/// How the understanding model answered an image.
enum GuideProbe { unknown, accepted, refused }

class VideoGuideController extends ChangeNotifier {
  /// [session] gives the conversation's id (creating it for a new chat);
  /// [voice] makes one speaker for a reply, which [onVoice] is told of, when
  /// given (to follow or stop it from outside).
  VideoGuideController({
    required ProviderContainer container,
    required Future<String?> Function() session,
    required SpeechOut Function() voice,
    void Function(SpeechOut voice)? onVoice,
  }) : _container = container, // ignore: prefer_initializing_formals
       _session = session, // ignore: prefer_initializing_formals
       _voice = voice, // ignore: prefer_initializing_formals
       _onVoice = onVoice; // ignore: prefer_initializing_formals

  final ProviderContainer _container;
  final Future<String?> Function() _session;
  final SpeechOut Function() _voice;
  final void Function(SpeechOut voice)? _onVoice;

  GuideReply _reply = const GuideReply();
  GuideReply get reply => _reply;

  GuideProbe _probe = GuideProbe.unknown;
  GuideProbe get probe => _probe;

  /// The model [_probe] is about.
  ModelSelection? get probedModel => _probedModel;
  ModelSelection? _probedModel;

  String? _id;
  ProviderSubscription<ChatState>? _sub;
  StreamSubscription<SpeechOutEvent>? _speechSub;
  SpeechOut? _speaking;
  Set<String> _before = const {};
  bool _tracking = false;
  bool _sawRunning = false;
  String _last = '';
  bool _aiVoice = true;
  bool _disposed = false;

  void setAiVoice(bool on) {
    _aiVoice = on;
    if (!on) stopSpeaking();
  }

  /// Asks [text] with [frame] (the camera's picture now; null when the camera
  /// is off). False when it could not be sent.
  Future<bool> ask(String text, {GuideFrame? frame}) async {
    final id = await _session();
    if (id == null || _disposed) return false;
    _follow(id);
    final chat = _container.read(chatProvider(id).notifier);
    var state = _container.read(chatProvider(id));
    if (!state.controlReady && !await chat.waitForSync()) return false;
    if (_disposed) return false;
    state = _container.read(chatProvider(id));
    _before = {
      for (final item in state.items)
        if (item is AssistantChatItem) item.key,
    };
    _tracking = true;
    _sawRunning = state.running;
    _last = '';
    stopSpeaking();
    _reply = const GuideReply(running: true);
    notifyListeners();
    final attachments = [if (frame != null) DraftAttachment.sniff('camera.jpg', frame.bytes)];
    final ok = await chat.send(text, attachments: attachments);
    if (!ok && !_disposed) {
      // Not delivered at all (no host, lost control): nothing ran, so nothing
      // is said about the model either way.
      _tracking = false;
      _reply = const GuideReply(running: false);
      notifyListeners();
    }
    return ok && !_disposed;
  }

  void _follow(String id) {
    if (_id == id && _sub != null) return;
    _sub?.close();
    _id = id;
    _sub = _container.listen<ChatState>(chatProvider(id), (_, next) => _changed(next));
  }

  void _changed(ChatState state) {
    if (state.running) _sawRunning = true;
    final steps = [
      for (final item in state.items)
        if (item is AssistantChatItem && !_before.contains(item.key) && item.text.trim().isNotEmpty) item.text.trim(),
    ];
    final text = steps.join('\n');
    if (text != _last && text.startsWith(_last)) {
      final added = text.substring(_last.length);
      _last = text;
      _reply = _reply.copyWith(text: text);
      notifyListeners();
      if (_aiVoice && added.isNotEmpty) _speak(added);
    }
    // The Host's answer about the image of this question.
    if (_tracking) {
      if (_refused(state)) {
        _probe = GuideProbe.refused;
        _probedModel = state.model ?? _container.read(currentModelCatalogProvider)?.defaultSelection;
      } else if (steps.isNotEmpty) {
        _probe = GuideProbe.accepted;
        _probedModel = state.model ?? _container.read(currentModelCatalogProvider)?.defaultSelection;
      }
    }
    if (_tracking && _sawRunning && !state.running) _done();
  }

  /// The image was refused: the turn failed with it, or the chat re-sent the
  /// message as a file and said so.
  static bool _refused(ChatState state) {
    final error = state.error;
    if (error != null && error.contains('MODEL_DOES_NOT_SUPPORT_IMAGES')) return true;
    return state.notice == appL10n.stateChatTextOnlyModel;
  }

  void _speak(String added) {
    final speaking = _speaking ??= _startVoice();
    speaking.add(added);
  }

  SpeechOut _startVoice() {
    final out = _voice();
    _onVoice?.call(out);
    _speechSub = out.events.listen((event) {
      if ((event is SpeechOutDone || event is SpeechOutFailed) && identical(_speaking, out)) {
        _speaking = null;
      }
    });
    return out;
  }

  void _done() {
    if (!_tracking) return;
    _tracking = false;
    _reply = _reply.copyWith(running: false);
    _speaking?.finish();
    notifyListeners();
  }

  /// Stops the reply being spoken (the text stays).
  void stopSpeaking() {
    _speaking?.stop();
    _speaking = null;
    unawaited(_speechSub?.cancel());
    _speechSub = null;
  }

  /// Stops the turn (and what is being said of it).
  Future<void> interrupt() async {
    final id = _id;
    _tracking = false;
    stopSpeaking();
    if (id == null) return;
    await _container.read(chatProvider(id).notifier).cancel();
  }

  @override
  void dispose() {
    _disposed = true;
    _sub?.close();
    stopSpeaking();
    super.dispose();
  }
}
