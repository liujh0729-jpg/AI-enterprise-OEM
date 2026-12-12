import 'package:dsh_app/awbot/peer_settings.dart';
import 'package:dsh_app/link/peer_link.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('parsePeerLinkSettings', () {
    test('完整的一页设置都读出来', () {
      final settings = parsePeerLinkSettings({
        'ok': true,
        'aipddApiKey': ' sk-phone ',
        'model': {
          'baseUrl': 'https://api.example.com/v1',
          'protocol': 'anthropic',
          'apiKey': 'sk-model',
          'model': 'claude-x',
        },
      });
      expect(settings, isNotNull);
      expect(settings!.aipddApiKey, 'sk-phone');
      expect(settings.model?.baseUrl, 'https://api.example.com/v1');
      expect(settings.model?.protocol, 'anthropic');
      expect(settings.model?.apiKey, 'sk-model');
      expect(settings.model?.model, 'claude-x');
    });

    test('只有 Key、或只有模型，都算一份可用的设置', () {
      final onlyKey = parsePeerLinkSettings({'ok': true, 'aipddApiKey': 'sk-phone'});
      expect(onlyKey?.aipddApiKey, 'sk-phone');
      expect(onlyKey?.model, isNull);
      // 字段原样接收，不在手机侧按长度/前缀判断。
      expect(parsePeerLinkSettings({'ok': true, 'aipddApiKey': 'custom-format-key'})?.aipddApiKey, 'custom-format-key');

      final onlyModel = parsePeerLinkSettings({
        'ok': true,
        'model': {'baseUrl': 'https://api.example.com/v1', 'protocol': 'openai', 'model': 'gpt-x'},
      });
      expect(onlyModel?.aipddApiKey, '');
      // 模型自己没带 Key：留空，套用时回落到 AIPDD Key。
      expect(onlyModel?.model?.apiKey, '');
      expect(onlyModel?.model?.model, 'gpt-x');
    });

    test('不是对象、ok 不为真、字段类型不对、空配置都按没有设置处理', () {
      expect(parsePeerLinkSettings(null), isNull);
      expect(parsePeerLinkSettings('nope'), isNull);
      expect(parsePeerLinkSettings([1, 2]), isNull);
      expect(parsePeerLinkSettings({'ok': false, 'aipddApiKey': 'sk-phone'}), isNull);
      expect(parsePeerLinkSettings({'aipddApiKey': 'sk-phone'}), isNull);
      expect(parsePeerLinkSettings({'ok': true}), isNull);
      expect(parsePeerLinkSettings({'ok': true, 'aipddApiKey': 42, 'model': 'x'}), isNull);
      // 模型字段不全（缺 protocol / model）当作没有模型，剩下的 Key 仍然可用。
      final partial = parsePeerLinkSettings({
        'ok': true,
        'aipddApiKey': 'sk-phone',
        'model': {'baseUrl': 'https://api.example.com/v1'},
      });
      expect(partial?.aipddApiKey, 'sk-phone');
      expect(partial?.model, isNull);
    });
  });

  group('applyPeerLinkSettings', () {
    late List<String> keys;
    String current = '';

    Future<bool> apply(PeerLinkSettings settings) => applyPeerLinkSettings(
      settings,
      currentApiKey: () => current,
      setApiKey: (key) async {
        keys.add(key);
        current = key;
      },
    );

    setUp(() {
      keys = [];
      current = '';
    });

    test('只落下 AIPDD Key，电脑的模型配置被忽略', () async {
      final applied = await apply(
        const PeerLinkSettings(
          aipddApiKey: 'sk-phone',
          model: PlatformModelSpec(
            baseUrl: 'https://api.example.com/v1',
            protocol: 'anthropic',
            apiKey: 'sk-model',
            model: 'claude-x',
          ),
        ),
      );

      expect(applied, isTrue);
      expect(keys, ['sk-phone']);
    });

    test('和本机已有的 Key 一样就不再写一遍', () async {
      current = 'sk-phone';
      await apply(const PeerLinkSettings(aipddApiKey: 'sk-phone'));
      expect(keys, isEmpty);
    });

    test('写 Key 失败返回 false，供下一轮同步重试', () async {
      final applied = await applyPeerLinkSettings(
        const PeerLinkSettings(aipddApiKey: 'sk-phone'),
        currentApiKey: () => current,
        setApiKey: (key) async => throw StateError('engine not running'),
      );
      expect(current, '');
      expect(applied, isFalse);
    });

    test('日志里的密钥只留末四位', () {
      expect(maskSecret('sk-1234567890'), '*********7890');
      expect(maskSecret(''), '空');
      expect(maskSecret('ab'), '**');
    });
  });
}
