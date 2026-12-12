// 直连隧道的通道：一条能收能发文本帧的双向通道。
//
// App 里它就是 [DirectRtc] 的 DataChannel；测试给一个内存双工的实现，这样
// carrier 的帧映射不需要真的 WebRTC 或网络。
//
// 这条通道同时跑着 AWBot 的消息与这里的隧道帧：隧道帧都带 `awbotTunnel` 标记，
// 两边各自跳过对方的帧。

import 'dart:async';
import 'dart:convert';

/// 隧道帧的版本标记；每帧 JSON 都带 `awbotTunnel: <version>`。
const int directTunnelProtocol = 1;

/// 这条文本是不是直连隧道的帧。
///
/// 本侧编码固定把 `awbotTunnel` 放在最前，先用前缀挡掉普通消息，免得为每条
/// 指令消息整段解码。
bool isDirectTunnelFrame(String text) {
  if (!text.startsWith('{"awbotTunnel":')) return false;
  try {
    final decoded = jsonDecode(text);
    return decoded is Map && decoded['awbotTunnel'] == directTunnelProtocol;
  } on FormatException {
    return false;
  }
}

abstract class TunnelChannel {
  /// 通道上收到的文本消息（分片已还原）；通道关掉后结束。
  Stream<String> get messages;

  /// 通道打开；打不开时以错误收尾。
  Future<void> get opened;

  bool get isOpen;

  Future<void> send(String text);

  /// 关闭通道；幂等。
  Future<void> close();
}

/// 借来的通道：由别人持有（AWBot 的消息通道），隧道关链路时不把它一起关掉。
class BorrowedTunnelChannel implements TunnelChannel {
  const BorrowedTunnelChannel(this.channel);

  final TunnelChannel channel;

  @override
  Stream<String> get messages => channel.messages;

  @override
  Future<void> get opened => channel.opened;

  @override
  bool get isOpen => channel.isOpen;

  @override
  Future<void> send(String text) => channel.send(text);

  @override
  Future<void> close() async {}
}
