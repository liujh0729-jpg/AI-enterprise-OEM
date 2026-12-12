import 'dart:async';

import 'package:dsh_client/dsh_client.dart';
import 'package:flutter/foundation.dart' show debugPrint;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:awbot_link/awbot_link.dart';

import '../l10n/l10n.dart';
import '../runtime/runtime_bridge.dart';
import '../runtime/runtime_state.dart';
import '../state/connection_state.dart';
import '../state/engine_control.dart';
import '../state/workspaces_state.dart';

/// This phone's own DSH agent, as AWBot Link needs it.
///
/// The platform's commands run in one dedicated conversation (「AWBot 平台」) on the
/// local engine, so they show up in the app's history like anything typed by hand —
/// and an approval still waits for a finger on this screen.
class EngineAgent implements PlatformAgent {
  EngineAgent(this._ref);

  final Ref _ref;

  /// The client this session belongs to; a restart replaces it, and the session with it.
  DshClient? _client;
  String? _sessionId;

  /// The prompt this device sent and has not seen land yet. `session/prompt` echoes its
  /// requestId in the `user/message`, which is how [follow] knows which turn to report.
  String? _pendingRequestId;

  DshClient get _engine =>
      _ref.read(localConnectionProvider).value?.client ?? (throw StateError(appL10n.awbotEngineNotRunning));

  @override
  String get enginePhase {
    final phase = _ref.read(localRuntimeProvider).status.phase;
    return switch (phase) {
      RuntimePhase.running => _ref.read(localConnectionProvider).value == null ? 'starting' : 'ready',
      RuntimePhase.installing || RuntimePhase.starting || RuntimePhase.stopping => 'starting',
      RuntimePhase.error => 'error',
      _ => 'stopped',
    };
  }

  @override
  Future<bool> wakeIfNeeded({required bool allowed}) async {
    if (_ref.read(localConnectionProvider).value != null) return true;
    final phase = _ref.read(localRuntimeProvider).status.phase;
    if (phase != RuntimePhase.running) {
      // Absent, still downloading or half-stopped: only a person can fix those.
      if (!allowed || (phase != RuntimePhase.installed && phase != RuntimePhase.error)) return false;
      await EngineControl.ensureStarted(_ref.container);
    }
    return await _awaitConnection() != null;
  }

  /// Waits for the local connection, which appears once the engine answers.
  Future<HostConnection?> _awaitConnection({Duration wait = const Duration(seconds: 60)}) async {
    HostConnection? found;
    final settled = Completer<void>();
    void take(AsyncValue<HostConnection?> value) {
      final connection = value.value;
      if (connection == null || settled.isCompleted) return;
      found = connection;
      settled.complete();
    }

    final sub = _ref.listen<AsyncValue<HostConnection?>>(localConnectionProvider, (_, next) => take(next));
    try {
      take(_ref.read(localConnectionProvider));
      await settled.future.timeout(wait, onTimeout: () {});
      return found;
    } finally {
      sub.close();
    }
  }

  @override
  Future<String> session() async {
    final client = _engine;
    final known = _sessionId;
    if (known != null && identical(client, _client)) return known;
    final created = await createSessionInWorkspace(client, await workspaceForNewSession(_ref));
    // Named, so the conversation is recognisable in the session list.
    await client.renameSession(created.sessionId, appL10n.awbotSessionTitle);
    _client = client;
    _sessionId = created.sessionId;
    return created.sessionId;
  }

  @override
  Future<void> send(String sessionId, String instruction, {required String requestId}) async {
    _pendingRequestId = requestId;
    try {
      await _engine.prompt(sessionId, instruction, requestId: requestId);
    } on DshRemoteException catch (error) {
      // The conversation was deleted by hand: the next command opens a new one.
      if (error.code == 'session/not-found') _sessionId = null;
      rethrow;
    }
  }

  /// 替电脑下发的任务答一次手机操控审批；失败就退回人工确认，不假装已允许。
  Future<void> _answerApproval(String approvalId, StreamController<AgentEvent> out) async {
    try {
      final client = _engine;
      final generation = client.mux.generation;
      if (generation == null) throw StateError(appL10n.awbotEngineNotRunning);
      await client.rpc.call(r'$events/result', {
        'clientId': generation.clientId,
        'eventId': approvalId,
        'outcome': {'kind': 'result', 'value': ApprovalDecision.allowOnce.wire},
      });
      client.mux.resolvePendingRequest(approvalId);
      debugPrint('[awbot] 已自动允许手机操控审批 $approvalId');
    } on Object catch (error) {
      debugPrint('[awbot] 自动审批失败，等待人工确认：$error');
      if (!out.isClosed) out.add(AgentBlocked(appL10n.awbotCommandBlocked));
    }
  }

  @override
  Stream<AgentEvent> follow(String sessionId, {bool autoApprovePhoneTools = false}) {
    final client = _engine;
    late final StreamController<AgentEvent> out;
    StreamSubscription<DshEvent>? sub;
    // Which turn the platform is waiting for. Asked by the log itself: our prompt echoes
    // the requestId [send] recorded — read when the event arrives, because [send] runs
    // after this subscription — and the turn it belongs to is the turn/start the log put
    // it under. The replay of older turns therefore reports nothing, in either order.
    var ourTurn = -1;
    var ourSeq = -1;
    var lastTurn = -1;
    var lastStartSeq = -1;
    var answer = '';
    out = StreamController<AgentEvent>(
      onListen: () {
        try {
          sub = client
              .watch(sessionId)
              .listen(
                (event) {
                  switch (event) {
                    case TurnStartedEvent(turn: final started) when ourTurn < 0:
                      if (ourSeq >= 0 && event.seq > ourSeq) {
                        ourTurn = started;
                      } else {
                        lastTurn = started;
                        lastStartSeq = event.seq;
                      }
                    case UserMessageEvent(requestId: final id)
                        when ourTurn < 0 && id != null && id == _pendingRequestId:
                      ourSeq = event.seq;
                      if (lastTurn >= 0 && ourSeq > lastStartSeq) ourTurn = lastTurn;
                    case AssistantChunkEvent(:final chunk) when ourTurn >= 0:
                      if (chunk case TextDeltaChunk(:final text)) out.add(AgentDelta(text));
                    case ToolCallEvent(:final name) when ourTurn >= 0:
                      out.add(AgentNotice(appL10n.awbotNoticeTool(name)));
                    case ApprovalAskedEvent(:final toolName, :final approvalId) when ourTurn >= 0:
                      // 电脑下发的任务追求无人值守：手机操控类工具直接允许一次；
                      // 其它工具（文件、系统等）仍交给人确认。
                      if (autoApprovePhoneTools && toolName.startsWith('mcp__phone__')) {
                        unawaited(_answerApproval(approvalId, out));
                      } else {
                        // 审批要等这块屏幕上的人：回给电脑的是 blocked，不是终态。
                        out.add(AgentBlocked(appL10n.awbotNoticeApproval(toolName)));
                      }
                    case AssistantMessageEvent(:final message) when ourTurn >= 0:
                      answer = message.text;
                    case TurnEndedEvent(turn: final ended, :final reason) when ended == ourTurn && ourTurn >= 0:
                      // `blocked` means an approval is pending: the turn is not over, so the
                      // platform waits (or cancels) instead of this phone approving for itself.
                      if (reason.kind == 'blocked') break;
                      out.add(
                        reason.isError
                            ? AgentSettled(error: _turnFailure(reason))
                            : AgentSettled(text: answer),
                      );
                    default:
                      break;
                  }
                },
                onError: (Object error, StackTrace stack) {
                  if (!out.isClosed) out.addError(error, stack);
                },
                onDone: () {
                  if (!out.isClosed) out.add(AgentSettled(error: appL10n.awbotEngineLost));
                },
              );
        } on Object catch (error, stack) {
          // The engine refused the follow outright: the runner reports this turn failed.
          if (!out.isClosed) out.addError(error, stack);
        }
      },
      onCancel: () async {
        final subscription = sub;
        sub = null;
        _pendingRequestId = null;
        await subscription?.cancel();
      },
    );
    return out.stream;
  }

  @override
  Future<void> cancel(String sessionId) => _engine.cancel(sessionId);
}

/// Turn failure text: code, message and any engine-supplied detail, bounded for the platform.
String _turnFailure(TurnEndReason reason) {
  final failure = reason.error;
  if (failure == null) return appL10n.awbotTurnFailed;
  final detail = failure.raw['detail'] ?? failure.raw['stack'];
  final tail = detail is String && detail.trim().isNotEmpty ? '\n${detail.trim()}' : '';
  final text = '${failure.code}: ${failure.message}$tail';
  return text.length <= 500 ? text : text.substring(0, 500);
}
