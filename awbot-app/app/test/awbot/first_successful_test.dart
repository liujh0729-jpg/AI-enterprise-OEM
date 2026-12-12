import 'dart:async';
import 'dart:io';

import 'package:dsh_app/awbot/direct_link.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('firstSuccessful（配对并行探测）', () {
    test('先到先得：慢地址挂起时，快地址的结果立即返回', () async {
      final slow = Completer<String>();
      final result = await firstSuccessful<String>(['slow', 'fast'], (endpoint) {
        if (endpoint == 'slow') return slow.future; // 永不完成（模拟超时前）
        return Future.value('ok-$endpoint');
      });
      expect(result, 'ok-fast');
      slow.complete('late');
    });

    test('全部失败才报错，并带每个地址的原因', () async {
      await expectLater(
        firstSuccessful<String>(['a', 'b'], (endpoint) => Future.error(StateError('不可达 $endpoint'))),
        throwsA(isA<StateError>().having((error) => error.message, 'message', allOf(contains('a:'), contains('b:')))),
      );
    });

    test('失败原因分类：超时/连接失败/主机拒绝/解析失败各有提示', () {
      expect(describePairFailure('10.0.0.2:47655', TimeoutException('slow', const Duration(seconds: 20))),
        allOf(contains('无响应'), contains('20s 超时')));
      expect(describePairFailure('10.0.0.2:47655', const SocketException('connection refused')),
        allOf(contains('连接失败'), contains('connection refused')));
      expect(describePairFailure('10.0.0.2:47655', StateError('配对码无效或已过期')), contains('配对码无效或已过期'));
      expect(describePairFailure('10.0.0.2:47655', const FormatException('bad json')), contains('无法解析'));
    });

    test('abortOn 命中立即收尾：配对码被拒时不再等其它地址超时', () async {
      final slow = Completer<String>();
      final watch = Stopwatch()..start();
      await expectLater(
        firstSuccessful<String>(['rejected', 'slow'], (endpoint) {
          if (endpoint == 'rejected') return Future.error(const PairCodeRejected('配对码无效或已过期，请在电脑上重新生成'));
          return slow.future;
        }, abortOn: (error) => error is PairCodeRejected),
        throwsA(isA<StateError>().having((error) => error.message, 'message', '配对码无效或已过期，请在电脑上重新生成')),
      );
      watch.stop();
      expect(watch.elapsedMilliseconds, lessThan(1000));
      slow.complete('late');
    });

    test('没有地址直接报错', () async {
      await expectLater(firstSuccessful<String>(const [], (endpoint) => Future.value('x')), throwsA(isA<StateError>()));
    });
  });
}
