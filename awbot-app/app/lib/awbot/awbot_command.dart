// 双工作区指令路由的手机侧用语：instruction id、状态闭集与手机上的指令记录。
//
// 两端共用（方案 §3 / §3.2）：
//   commandId ^[A-Za-z0-9._-]{8,64}$，来源端生成，执行端按「来源 + commandId」去重；
//   text 1–4000 字；状态 queued | running | blocked | done | failed | canceled。

import 'dart:math';

import 'package:flutter/foundation.dart';

/// 一条指令的正文字数上限，与电脑端同一口径。
const int awbotCommandMaxChars = 4000;

/// 一条指令此刻在两端眼里的状态。
enum AwBotCommandStatus {
  /// 已提交 / 已排队，执行端还没开始。
  queued,

  /// 执行端正在跑。
  running,

  /// 停在审批上：手机侧等人在屏幕上确认，电脑侧等手机确认。
  blocked,

  /// 执行结束，结果可用。
  done,

  /// 执行端失败，[AwBotCommand.detail] 是原因。
  failed,

  /// 被取消或没能送达。
  canceled;

  /// 终态之后不会再变，轮询与事件都可以收尾。
  bool get terminal => this == done || this == failed || this == canceled;

  /// 线上用语（`awbot.*` 帧与 RPC 的 `status` 字段）。
  String get wire => name;

  /// 解析线上状态；不认识的一律 null，由调用方丢弃整条消息。
  static AwBotCommandStatus? parse(Object? raw) => raw is String
      ? switch (raw) {
          'queued' => queued,
          'running' => running,
          'blocked' => blocked,
          'done' => done,
          'failed' => failed,
          'canceled' => canceled,
          _ => null,
        }
      : null;
}

/// 一条指令的手机侧记录：手机发给电脑的指令，以及电脑发来、由这台手机执行的
/// 任务，共用这个形状；两个方向各存一份，界面分开显示。
@immutable
class AwBotCommand {
  const AwBotCommand({
    required this.commandId,
    required this.text,
    required this.status,
    required this.at,
    this.detail = '',
    this.taskId = '',
    this.sessionId = '',
    this.workspaceId = '',
  });

  /// 指令 id：两端共用的幂等键（手机发出的指令由本机生成）。
  final String commandId;

  /// 指令正文（手机发出的）或电脑发来的原文。
  final String text;

  final AwBotCommandStatus status;

  /// 手机侧记录这条指令的时刻。
  final DateTime at;

  /// 最近一条进度，或终态的结果摘要 / 失败原因。
  final String detail;

  /// 执行端的任务号：手机执行电脑任务时是消息 id，电脑执行手机指令时是它给的任务号。
  final String taskId;

  final String sessionId;

  /// 目标电脑工作区；空串表示电脑最近工作区。重启后重投沿用同一个目标。
  final String workspaceId;

  AwBotCommand copyWith({
    AwBotCommandStatus? status,
    String? detail,
    String? taskId,
    String? sessionId,
    String? workspaceId,
  }) => AwBotCommand(
    commandId: commandId,
    text: text,
    status: status ?? this.status,
    at: at,
    detail: detail ?? this.detail,
    taskId: taskId ?? this.taskId,
    sessionId: sessionId ?? this.sessionId,
    workspaceId: workspaceId ?? this.workspaceId,
  );

  /// 落盘形状：只放恢复需要的字段，正文与结果都截断，避免偏好文件无限增长。
  Map<String, Object?> toJson() => {
    'commandId': commandId,
    'text': text.length <= awbotCommandMaxChars ? text : text.substring(0, awbotCommandMaxChars),
    'status': status.wire,
    'at': at.toIso8601String(),
    if (detail.isNotEmpty) 'detail': detail.length <= 500 ? detail : detail.substring(0, 500),
    if (taskId.isNotEmpty) 'taskId': taskId,
    if (sessionId.isNotEmpty) 'sessionId': sessionId,
    if (workspaceId.isNotEmpty) 'workspaceId': workspaceId,
  };

  /// 读回一条落盘记录；缺字段或状态不认识时返回 null。
  static AwBotCommand? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final commandId = raw['commandId'];
    final text = raw['text'];
    final status = AwBotCommandStatus.parse(raw['status']);
    final at = raw['at'] is String ? DateTime.tryParse(raw['at'] as String) : null;
    if (commandId is! String || !isAwBotCommandId(commandId) || text is! String || status == null || at == null) {
      return null;
    }
    String field(String name) => raw[name] is String ? raw[name] as String : '';
    return AwBotCommand(
      commandId: commandId,
      text: text,
      status: status,
      at: at,
      detail: field('detail'),
      taskId: field('taskId'),
      sessionId: field('sessionId'),
      workspaceId: field('workspaceId'),
    );
  }
}

/// 指令 id 的字符集与长度（方案 §3.2），两端校验同一份规则。
final RegExp _commandIdPattern = RegExp(r'^[A-Za-z0-9._-]+$');

bool isAwBotCommandId(String value) =>
    value.length >= 8 && value.length <= 64 && _commandIdPattern.hasMatch(value);

/// 生成一条手机侧指令 id：`ph-` + 毫秒时间的 36 进制 + 8 位随机十六进制。
///
/// 只用 `[a-z0-9-]`，长度固定 20 左右，落在契约字符集里；时间前缀让日志里一眼能
/// 对上是哪一轮。
String newAwBotCommandId([Random? random]) {
  final rng = random ?? Random.secure();
  final stamp = DateTime.now().millisecondsSinceEpoch.toRadixString(36);
  final salt = List<int>.generate(4, (_) => rng.nextInt(256))
      .map((byte) => byte.toRadixString(16).padLeft(2, '0'))
      .join();
  return 'ph-$stamp-$salt';
}

/// 回报进度时带的那段文本：只留最近的 [max] 字，前面的用省略号收住。
///
/// 电脑的任务板显示的是一行摘要，整段回复走 `awbot.message.send` / 终态结果。
String awbotProgressTail(String text, {int max = 200}) {
  final trimmed = text.trim();
  return trimmed.length <= max ? trimmed : '…${trimmed.substring(trimmed.length - max)}';
}

/// 指令失败时留给界面与日志的一句话：`StateError` 只取它带的话（已经是给人看的
/// 文案），其它异常保留原文。
String awbotCommandFailure(Object error) => error is StateError ? error.message.toString() : '$error';
