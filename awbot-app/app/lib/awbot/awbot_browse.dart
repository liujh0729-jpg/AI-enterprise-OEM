// 工作区与对话同步的手机侧（方案 §6 只读镜像）：电脑的工作区 → 会话 → 文本记录。
//
// 两端共用（方案 §3.2）：
//   RPC  awbot.workspace.list  {}                   → {ok: true, workspaces: [{id, title, path}]}
//   RPC  awbot.session.list    {workspaceId?, limit?} → {ok: true, sessions: [{id, title, createdAt}]}
//   RPC  awbot.session.transcript {sessionId, limit?} → {ok: true, session: {id, title?}, messages: [{role, text}]}
//   直连帧同理，只是外壳换成 {ok: true, frame: {...}}。
//
// 这里只有「看」：解析与状态都在这一侧，手机不会因为读了这些就改动电脑上的任何
// 东西——下发指令仍走 `awbot.command.submit`（awbot_state.dart）。
//
// 解析一律丢弃类型不对的条目：电脑新加字段不算错，缺关键字段的那一条不显示。

import 'package:flutter/foundation.dart';

/// 电脑上的一个工作区（`workspaces` 的一条）。
@immutable
class AwBotWorkspace {
  const AwBotWorkspace({required this.id, this.title = '', this.path = ''});

  /// 电脑 `workspaceRegistry` 里的 id：下发指令时按它选工作区。
  final String id;

  /// 电脑给工作区起的名字；没起名时为空串。
  final String title;

  /// 工作区目录；主机没给时为空串。
  final String path;

  /// 列表里显示的名字：优先标题，没有就用 id（总能认出来是哪一条）。
  String get label => title.isNotEmpty ? title : id;
}

/// 电脑上的一个会话（`sessions` 的一条）。
@immutable
class AwBotSession {
  const AwBotSession({required this.id, this.title = '', this.createdAt});

  final String id;

  /// 会话标题；电脑还没给它起名时为空串。
  final String title;

  /// 创建时间；电脑没给或读不懂时为 null。
  final DateTime? createdAt;

  String get label => title.isNotEmpty ? title : id;
}

/// 一条只读文本记录（`messages` 的一条）：只有谁说的与原文，没有工具调用细节。
@immutable
class AwBotTranscriptMessage {
  const AwBotTranscriptMessage({required this.role, required this.text});

  /// 线上用语：`user` / `assistant`，其它取值原样显示。
  final String role;

  final String text;
}

/// 一条会话的文本记录（`awbot.session.transcript` 的 `session` + `messages`）。
@immutable
class AwBotTranscript {
  const AwBotTranscript({required this.sessionId, this.title = '', this.messages = const []});

  final String sessionId;

  /// 电脑给的会话标题（可能与列表里不同）；没给时为空串。
  final String title;

  final List<AwBotTranscriptMessage> messages;
}

/// 解析 `workspaces`：缺 id 的条目丢弃，其余字段类型不对按空串。
List<AwBotWorkspace> parseAwBotWorkspaces(Object? raw) {
  if (raw is! List) return const [];
  final rows = <AwBotWorkspace>[];
  for (final row in raw) {
    if (row is! Map) continue;
    final id = row['id'];
    if (id is! String || id.isEmpty) continue;
    final title = row['title'];
    final path = row['path'];
    rows.add(AwBotWorkspace(id: id, title: title is String ? title : '', path: path is String ? path : ''));
  }
  return rows;
}

/// 解析 `sessions`：缺 id 的条目丢弃，顺序按电脑给的（最近在前）。
List<AwBotSession> parseAwBotSessions(Object? raw) {
  if (raw is! List) return const [];
  final rows = <AwBotSession>[];
  for (final row in raw) {
    if (row is! Map) continue;
    final id = row['id'];
    if (id is! String || id.isEmpty) continue;
    final title = row['title'];
    rows.add(AwBotSession(id: id, title: title is String ? title : '', createdAt: _sessionCreatedAt(row['createdAt'])));
  }
  return rows;
}

/// 创建时间：电脑按 `SessionHeader.createdAt` 的口径给 Unix 毫秒；ISO 文本也认。
///
/// 其它取值（负数、字段缺失、读不懂的文本）按没有时间处理，列表照常显示。
DateTime? _sessionCreatedAt(Object? raw) => switch (raw) {
  final num ms when ms > 0 => DateTime.fromMillisecondsSinceEpoch(ms.toInt()),
  final String text => DateTime.tryParse(text),
  _ => null,
};

/// 解析一份记录（RPC 结果或直连帧解开后的对象都带 `session` 与 `messages`）。
///
/// 缺 `session.id` 时返回 null（这份记录对不上任何会话，显示它没有意义）；单条
/// 消息缺 role 或缺文本就跳过，其余照常显示。
AwBotTranscript? parseAwBotTranscript(Object? raw) {
  if (raw is! Map) return null;
  final session = raw['session'];
  if (session is! Map) return null;
  final id = session['id'];
  if (id is! String || id.isEmpty) return null;
  final title = session['title'];
  final messages = <AwBotTranscriptMessage>[];
  final rows = raw['messages'];
  if (rows is List) {
    for (final row in rows) {
      if (row is! Map) continue;
      final role = row['role'];
      final text = row['text'];
      if (role is! String || role.isEmpty || text is! String) continue;
      messages.add(AwBotTranscriptMessage(role: role, text: text));
    }
  }
  return AwBotTranscript(sessionId: id, title: title is String ? title : '', messages: messages);
}

/// 只读镜像里一层列表此刻的样子：条目、是否在加载、失败原因。
@immutable
class AwBotBrowseSlice<T> {
  const AwBotBrowseSlice({this.items = const [], this.loading = false, this.error = ''});

  /// 电脑给出的这一层内容；空列表表示电脑那边也确实没有。
  final List<T> items;

  final bool loading;

  /// 失败原因（能直接给人看的一句话）；空串表示没有失败。
  final String error;
}

/// 手机看到的电脑只读镜像（方案 §6）：三层各自记着条目、加载与失败原因。
///
/// 允许滞后：电脑是唯一事实来源，这一份只是它最近一次的回答；刷新就再问一次。
@immutable
class AwBotBrowseState {
  const AwBotBrowseState({
    this.workspaces = const AwBotBrowseSlice<AwBotWorkspace>(),
    this.sessions = const AwBotBrowseSlice<AwBotSession>(),
    this.transcript = const AwBotBrowseSlice<AwBotTranscriptMessage>(),
    this.transcriptTitle = '',
  });

  final AwBotBrowseSlice<AwBotWorkspace> workspaces;
  final AwBotBrowseSlice<AwBotSession> sessions;
  final AwBotBrowseSlice<AwBotTranscriptMessage> transcript;

  /// 记录所属会话的标题（`awbot.session.transcript` 的 `session.title`）；空串时
  /// 界面退回列表里那条会话的名字。
  final String transcriptTitle;

  AwBotBrowseState copyWith({
    AwBotBrowseSlice<AwBotWorkspace>? workspaces,
    AwBotBrowseSlice<AwBotSession>? sessions,
    AwBotBrowseSlice<AwBotTranscriptMessage>? transcript,
    String? transcriptTitle,
  }) => AwBotBrowseState(
    workspaces: workspaces ?? this.workspaces,
    sessions: sessions ?? this.sessions,
    transcript: transcript ?? this.transcript,
    transcriptTitle: transcriptTitle ?? this.transcriptTitle,
  );
}
