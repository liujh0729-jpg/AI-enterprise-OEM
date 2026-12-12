// 直连主机在主机标识里的编解码与标签：远程主机页选中一台电脑之后，聊天与
// 会话按这个标识切到它。

import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/state/hosts_state.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('HostRef.direct 编解码往返，名字只用于展示', () {
    const ref = HostRef.direct('host-a', name: 'A 电脑');
    final decoded = HostRef.decode(ref.encode());
    expect(decoded, ref);
    expect(decoded.kind, HostKind.direct);
    expect(decoded.id, 'host-a');
    expect(decoded.name, 'A 电脑');
    expect(decoded.isLocal, isFalse);

    // 名字不参与相等：同一个 hostId 换了显示名还是同一台电脑。
    expect(HostRef.decode(const HostRef.direct('host-a', name: 'B').encode()), ref);
    expect(const HostRef.direct('host-a'), isNot(const HostRef.direct('host-b')));
    expect(const HostRef.direct('host-a'), isNot(HostRef.relay('host-a')));
  });

  test('老存档与坏数据仍回到本机', () {
    expect(HostRef.decode(null), HostRef.local);
    expect(HostRef.decode('{"kind":"direct"}'), HostRef.local, reason: '没有 id 不算一台主机');
    expect(HostRef.decode('{"kind":"nope","id":"x"}'), HostRef.local);
    expect(HostRef.decode(const HostRef.ssh('ssh-1').encode()), const HostRef.ssh('ssh-1'));
  });

  test('标签显示「直连」', () {
    expect(hostLabel(HostKind.direct, 'A 电脑'), appL10n.stateHostDirectLabel('A 电脑'));
    expect(hostLabel(HostKind.direct, 'A 电脑'), contains('直连'));
    expect(hostLabel(HostKind.local, null), appL10n.commonThisPhone);
  });
}