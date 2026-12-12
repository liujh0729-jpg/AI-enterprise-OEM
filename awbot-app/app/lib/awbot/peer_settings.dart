// 电脑同步过来的设置（`awbot.settings.get`）落到本机：AIPDD Key 交给
// settingsProvider，模型交给既有的 [EngineModelWriter]。
//
// 应用函数只认回调、不读 provider：AWBotController 把它接到 Riverpod 上，测试
// 直接给假的写入方，就能验「收到什么、写到哪里」。

import 'package:flutter/foundation.dart' show debugPrint;

import '../link/peer_link.dart';

/// 电脑同步下来的模型在模型列表里的名字。
const String peerSyncedModelName = 'AIPDD 电脑同步';

/// 日志里的密钥形式：一个字符一个 `*`，只留末四位。
String maskSecret(String value) {
  final key = value.trim();
  if (key.isEmpty) return '空';
  if (key.length <= 4) return '*' * key.length;
  return '${'*' * (key.length - 4)}${key.substring(key.length - 4)}';
}

/// 套用一份电脑设置：只同步 AIPDD Key；模型由手机本机决定，不接收电脑的模型配置。
///
/// 返回是否落下：写入失败（例如引擎还没启动）时返回 false，调用方可以在下一轮同步重试。
/// 失败只记日志，连接与已有的 Key 保持原样。
Future<bool> applyPeerLinkSettings(
  PeerLinkSettings settings, {
  required String Function() currentApiKey,
  required Future<void> Function(String key) setApiKey,
}) async {
  final key = settings.aipddApiKey;
  if (key.isEmpty || key == currentApiKey()) return true;
  try {
    await setApiKey(key);
    debugPrint('$peerLinkLogPrefix 已接收电脑的 AIPDD Key（掩码 ${maskSecret(key)}）');
    return true;
  } on Object catch (error) {
    debugPrint('$peerLinkLogPrefix AIPDD Key 应用失败：$error');
    return false;
  }
}
