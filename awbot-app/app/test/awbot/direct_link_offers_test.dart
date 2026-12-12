import 'package:dsh_app/awbot/direct_link.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('parseDirectPlatformOffer', () {
    test('带全字段时逐字段取出', () {
      final offer = parseDirectPlatformOffer({
        'site': 'https://awbot.example.com',
        'claimCode': 'AB12-CD34',
        'expiresAt': '2030-01-01T00:00:00Z',
      });
      expect(offer.site, 'https://awbot.example.com');
      expect(offer.claimCode, 'AB12-CD34');
      expect(offer.expiresAt, '2030-01-01T00:00:00Z');
      expect(offer.usable, isTrue);
    });

    test('应答里没有 platformOffer：字段全为空', () {
      const offer = DirectPlatformOffer();
      expect(offer.site, '');
      expect(offer.claimCode, '');
      expect(offer.expiresAt, '');
      expect(offer.usable, isFalse);
    });

    test('platformOffer 不是对象时按缺失处理', () {
      expect(parseDirectPlatformOffer(null).usable, isFalse);
      expect(parseDirectPlatformOffer('AB12-CD34').usable, isFalse);
      expect(parseDirectPlatformOffer(const <Object?>[]).usable, isFalse);
    });

    test('字段类型不对只影响该字段，缺 claimCode 则不可用', () {
      final partial = parseDirectPlatformOffer({'site': 'https://awbot.example.com', 'expiresAt': 123});
      expect(partial.site, 'https://awbot.example.com');
      expect(partial.claimCode, '');
      expect(partial.expiresAt, '');
      expect(partial.usable, isFalse);
      final badSite = parseDirectPlatformOffer({'site': 1, 'claimCode': 'AB12-CD34'});
      expect(badSite.site, '');
      expect(badSite.usable, isFalse);
    });
  });

  group('DirectPairResult', () {
    test('不带票据时 platformOffer 为 null', () {
      const result = DirectPairResult(hostId: 'h', hostName: 'c', peerId: 'p', endpoint: 'http://x');
      expect(result.platformOffer, isNull);
    });

    test('主机没说远程可用时 relayAvailable 为 false', () {
      const result = DirectPairResult(hostId: 'h', hostName: 'c', peerId: 'p', endpoint: 'http://x');
      expect(result.relayAvailable, isFalse);
    });
  });

  group('parseDirectRelayAvailable', () {
    test('reply relay.available == true 才算可用', () {
      expect(parseDirectRelayAvailable({'available': true}), isTrue);
    });

    test('缺字段、非 true 或不是对象都按不可用处理', () {
      expect(parseDirectRelayAvailable(null), isFalse);
      expect(parseDirectRelayAvailable(const <String, Object?>{}), isFalse);
      expect(parseDirectRelayAvailable({'available': false}), isFalse);
      expect(parseDirectRelayAvailable({'available': 'true'}), isFalse);
      expect(parseDirectRelayAvailable({'available': 1}), isFalse);
      expect(parseDirectRelayAvailable(const <Object?>[]), isFalse);
      expect(parseDirectRelayAvailable('true'), isFalse);
    });
  });
}
