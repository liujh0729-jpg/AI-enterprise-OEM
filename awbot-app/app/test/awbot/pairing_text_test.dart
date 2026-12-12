import 'dart:convert';

import 'package:dsh_app/awbot/awbot_state.dart';
import 'package:flutter_test/flutter_test.dart';

String _json(Map<String, Object?> value) => jsonEncode(value);

void main() {
  group('isAWBotPairingText', () {
    test('平台码与 AWBotDSH 组合码都算 AWBot 的码', () {
      expect(isAWBotPairingText(_json({'type': 'awbot-pair', 'site': 'https://awbot.example.com', 'code': 'AB12-CD34'})), isTrue);
      expect(
        isAWBotPairingText(
          _json({
            'type': 'awbotdsh-pair',
            'site': 'https://awbot.example.com',
            'code': 'AB12-CD34',
            'host': {'id': 7, 'name': 'Studio Mac'},
          }),
        ),
        isTrue,
      );
    });

    test('直连码算 AWBot 的码', () {
      expect(
        isAWBotPairingText(
          _json({
            'type': 'awbotdsh-direct',
            'code': 'AB12-CD34',
            'host': {
              'id': 'host-1',
              'name': 'Studio Mac',
              'endpoint': ['http://192.168.1.5:47655'],
            },
          }),
        ),
        isTrue,
      );
    });

    test('电脑的远程配对准入不是 AWBot 的码', () {
      expect(isAWBotPairingText('https://dsh.r2049.cn/pair#v1.AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'), isFalse);
    });

    test('随便一段文本、别的 JSON 都不是 AWBot 的码', () {
      expect(isAWBotPairingText('hello'), isFalse);
      expect(isAWBotPairingText(''), isFalse);
      expect(isAWBotPairingText(_json({'type': 'other', 'site': 'https://x', 'code': 'AB12-CD34'})), isFalse);
      expect(isAWBotPairingText(_json({'site': 'https://x'})), isFalse);
    });

    test('缺站点或码的 AWBot 型 JSON 不算：配对流程照样会拒绝它', () {
      expect(isAWBotPairingText(_json({'type': 'awbot-pair', 'site': 'https://x'})), isFalse);
      expect(isAWBotPairingText(_json({'type': 'awbot-pair', 'code': 'AB12-CD34'})), isFalse);
    });

    test('码内中继文本：直连不可达时回退用；缺失或空白返回 null', () {
      final base = {'v': 1, 'type': 'awbotdsh-direct', 'host': {'id': 'h', 'name': 'PC', 'endpoint': ['http://10.0.0.2:47655']}, 'code': 'AB12-CD34'};
      expect(embeddedRelayText(_json({...base, 'relay': {'text': '{"type":"dsh.remote.pairing"}'}})), '{"type":"dsh.remote.pairing"}');
      expect(embeddedRelayText(_json(base)), isNull);
      expect(embeddedRelayText(_json({...base, 'relay': {'text': '   '}})), isNull);
      expect(embeddedRelayText(_json({...base, 'relay': 'not-a-map'})), isNull);
      expect(embeddedRelayText('plain text'), isNull);
    });
  });
}