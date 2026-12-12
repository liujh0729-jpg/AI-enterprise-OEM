import 'dart:async';

import 'package:dsh_app/awbot/relay_pairing.dart';
import 'package:dsh_app/remote/relay/relay_backend.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:dsh_app/state/remote_pairing_state.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

const _text = 'https://dsh.r2049.cn/pair#v1.AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const _fingerprint = '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0';

/// 远程配对的服务器那一半，由测试按脚本回答。
class _Backend extends UnavailableRelayBackend implements RelayPairingBackend {
  final resolved = <String>[];
  Object? resolveError;
  final phases = StreamController<RelayPairingPhase>.broadcast();
  final completed = Completer<RelayHost>();
  var cancels = 0;

  @override
  bool get available => true;

  @override
  Future<bool> supportsPairing() async => true;

  @override
  Future<RelayPairingOffer> resolvePairing(String scanned) async {
    resolved.add(scanned);
    if (resolveError case final error?) throw error;
    return const RelayPairingOffer(
      server: 'https://dsh.r2049.cn',
      hostName: 'Studio Mac',
      hostPlatform: 'desktop',
      fingerprint: _fingerprint,
      token: Object(),
    );
  }

  @override
  Future<RelayPairingSession> claimPairing(RelayPairingOffer offer, {String? deepseekUserId}) async {
    return RelayPairingSession(
      code: '00123456',
      codeExpiresAt: DateTime.now().add(const Duration(minutes: 3)),
      phases: phases.stream,
      completed: completed.future,
      onPause: (_) {},
      onCancel: () async {
        cancels++;
        if (!completed.isCompleted) {
          completed.completeError(const RelayPairingError(RelayPairingErrorKind.cancelled, '配对已取消'));
        }
      },
    );
  }
}

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));

  late _Backend backend;
  late ProviderContainer container;
  late ProviderSubscription<PairingFlowState> keepAlive;

  PairingFlowState read() => container.read(remotePairingProvider);
  PairingFlowController flow() => container.read(remotePairingProvider.notifier);

  setUp(() {
    backend = _Backend();
    container = ProviderContainer(overrides: [relayBackendProvider.overrideWithValue(backend)]);
    addTearDown(container.dispose);
    addTearDown(backend.phases.close);
    // 与生产一致：控制器是自动销毁的，配对期间由订阅钉住。
    keepAlive = container.listen(remotePairingProvider, (_, _) {}, fireImmediately: true);
    addTearDown(keepAlive.close);
  });

  Future<String?> claim() =>
      claimRelayCode(read, _text, onScanned: flow().scanned, onConfirm: flow().confirm);

  group('claimRelayCode', () {
    test('喂文本、等确认、认领，最后交出 8 位校验码', () async {
      final pending = claim();
      await pumpEventQueue();
      expect(backend.resolved, [_text]);
      expect(read().step, PairingStep.showingCode);

      expect(await pending, '00123456');
      expect(backend.resolved, [_text], reason: '只识别一次');
    });

    test('控制器不是扫描态就让开，不发任何请求', () async {
      await flow().scanned(_text);
      expect(read().step, PairingStep.confirming);

      expect(await claim(), isNull);
      expect(backend.resolved, [_text], reason: '别人手上的配对不受影响');
    });

    test('识别失败（码不对）返回 null，不认领', () async {
      backend.resolveError = const RelayPairingError(RelayPairingErrorKind.invalidCode, '不是配对码');
      expect(await claim(), isNull);
      expect(read().step, PairingStep.failed);
    });

    test('迟迟拿不到校验码时按超时放弃', () async {
      // 控制器停在 confirming：认领一直没有结果。
      final slow = _StuckBackend();
      final scoped = ProviderContainer(overrides: [relayBackendProvider.overrideWithValue(slow)]);
      final sub = scoped.listen(remotePairingProvider, (_, _) {}, fireImmediately: true);
      addTearDown(scoped.dispose);
      addTearDown(sub.close);

      final code = await claimRelayCode(
        () => scoped.read(remotePairingProvider),
        _text,
        onScanned: scoped.read(remotePairingProvider.notifier).scanned,
        onConfirm: scoped.read(remotePairingProvider.notifier).confirm,
        timeout: const Duration(milliseconds: 400),
      );
      expect(code, isNull);
    });
  });

  group('relayPairingDone', () {
    test('电脑提交校验码、服务器确认后为 true', () async {
      final pending = claim();
      await pumpEventQueue();
      await pending;

      final done = relayPairingDone(read);
      backend.completed.complete(const RelayHost(id: 'host-1', name: 'Studio Mac', online: true));
      expect(await done, isTrue);
      expect(read().step, PairingStep.done);
    });

    test('服务器拒绝时为 false', () async {
      final pending = claim();
      await pumpEventQueue();
      await pending;

      final done = relayPairingDone(read);
      backend.completed.completeError(
        const RelayPairingError(RelayPairingErrorKind.codeRejected, '电脑上输入的验证码不对'),
      );
      expect(await done, isFalse);
      expect(read().step, PairingStep.failed);
    });
  });
}

/// 识别得出来、认领却一直没有下文：用来看超时。
class _StuckBackend extends _Backend {
  final _never = Completer<RelayPairingSession>();

  @override
  Future<RelayPairingSession> claimPairing(RelayPairingOffer offer, {String? deepseekUserId}) => _never.future;
}