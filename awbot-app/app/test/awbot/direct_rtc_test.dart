import 'dart:convert';
import 'dart:typed_data';

import 'package:dsh_remote/dsh_remote.dart' as remote;
import 'package:dsh_app/awbot/direct_rtc.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('小消息按原样发送，不额外加帧头', () {
    final frames = frameText('hello');
    expect(frames, hasLength(1));
    expect(utf8.decode(frames.single), 'hello');
  });

  test('大消息分片后能被对端编解码器还原', () {
    final text = List.generate(20000, (i) => String.fromCharCode(97 + i % 26)).join();
    final frames = frameText(text);
    expect(frames.length, greaterThan(1));
    final codec = remote.RtcChunkCodec();
    Uint8List? whole;
    for (final frame in frames) {
      whole = codec.decode(frame) ?? whole;
    }
    expect(whole, isNotNull);
    expect(utf8.decode(whole!), text);
  });
}
