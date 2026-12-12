import 'dart:convert';

import 'package:awbot_link/awbot_link.dart';
import 'package:test/test.dart';

void main() {
  group('AWBotDirectPayload', () {
    Map<String, Object?> payload({Object? endpoints = const ['http://192.168.1.5:47655'], String code = 'AB12-CD34'}) =>
        {
          'v': 1,
          'type': 'awbotdsh-direct',
          'host': {'id': 'peer-1', 'name': '工作室电脑', 'endpoint': endpoints},
          'code': code,
        };

    test('parses host identity, endpoints and code', () {
      final parsed = AWBotDirectPayload.parse(jsonEncode(payload()));
      expect(parsed.hostId, 'peer-1');
      expect(parsed.hostName, '工作室电脑');
      expect(parsed.endpoints, ['http://192.168.1.5:47655']);
      expect(parsed.code, 'AB12-CD34');
      expect(AWBotDirectPayload.matches(jsonDecode(jsonEncode(payload()))), isTrue);
    });

    test('rejects other payload types and broken JSON', () {
      expect(() => AWBotDirectPayload.parse(jsonEncode({'type': 'awbot-pair', 'site': 'x', 'code': 'y'})),
          throwsFormatException);
      expect(() => AWBotDirectPayload.parse('not json'), throwsFormatException);
    });

    test('rejects a payload without endpoints or code', () {
      expect(() => AWBotDirectPayload.parse(jsonEncode(payload(endpoints: const []))), throwsFormatException);
      expect(() => AWBotDirectPayload.parse(jsonEncode(payload(code: ''))), throwsFormatException);
    });

    test('keeps every endpoint in order, dropping empty entries', () {
      final parsed = AWBotDirectPayload.parse(jsonEncode(payload(
          endpoints: const ['http://192.168.1.5:47655', '', 'https://host.example.com'])));
      expect(parsed.endpoints, ['http://192.168.1.5:47655', 'https://host.example.com']);
    });
  });
}
