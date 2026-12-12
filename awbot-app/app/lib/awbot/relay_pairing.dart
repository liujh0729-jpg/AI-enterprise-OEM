// 远程通道（DSH Remote）配对的驱动段：直连配对成功后，手机把主机给出的配对
// 准入文本喂进既有的 DSH Remote 配对控制器，拿到 8 位校验码交回主机，服务器
// 确认后这条经服务器的通道才算对上。
//
// 这里只认“步骤怎么走”：控制器由调用方以两个方法和一个读状态的函数给出，
// 测试里换成假的控制器也能验顺序。

import 'dart:async';

import '../state/remote_pairing_state.dart';

/// 每多久看一次控制器状态。
const _poll = Duration(milliseconds: 200);

/// 把 [pairingText] 走过 scanned → confirm，等到控制器显示 8 位校验码。
///
/// [read] 返回控制器当前状态；[onScanned] / [onConfirm] 就是
/// `PairingFlowController.scanned` 与 `confirm`。
///
/// 返回 null 表示没走到：流程失败、超时，或控制器正被另一次配对占用（只从
/// 扫描态接手，不打断用户手上的流程）。
Future<String?> claimRelayCode(
  PairingFlowState Function() read,
  String pairingText, {
  required Future<void> Function(String text) onScanned,
  required Future<void> Function() onConfirm,
  Duration timeout = const Duration(seconds: 90),
}) async {
  if (read().step != PairingStep.scanning) return null;
  await onScanned(pairingText);
  final resolved = await _awaitStep(read, timeout, (step) => step == PairingStep.confirming);
  if (resolved?.step != PairingStep.confirming) return null;
  // confirm 一直挂到电脑提交校验码，所以不在这里等它。
  unawaited(onConfirm());
  final claimed = await _awaitStep(read, timeout, (step) => step == PairingStep.showingCode);
  return claimed?.session?.code;
}

/// 等这次远程配对落到 [PairingStep.done]：电脑已提交校验码，服务器确认。
Future<bool> relayPairingDone(
  PairingFlowState Function() read, {
  Duration timeout = const Duration(seconds: 90),
}) async {
  final end = await _awaitStep(read, timeout, (step) => step == PairingStep.done);
  return end?.step == PairingStep.done;
}

/// 轮询 [read]，直到 [reached] 成立；流程失败或超时返回 null。
Future<PairingFlowState?> _awaitStep(
  PairingFlowState Function() read,
  Duration timeout,
  bool Function(PairingStep step) reached,
) async {
  final deadline = DateTime.now().add(timeout);
  while (true) {
    final now = read();
    if (reached(now.step)) return now;
    if (now.step == PairingStep.failed || !DateTime.now().isBefore(deadline)) return null;
    await Future<void>.delayed(_poll);
  }
}