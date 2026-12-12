// 「导出运行日志」的构建面：空日志不出文件，有日志时文件名、头部与脱敏正文
// 都是纯文本可直接查看的形式。

import 'dart:io';

import 'package:dsh_app/diagnostics/diagnostics_export.dart';
import 'package:dsh_app/state/artifacts.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late final Directory dir;
  setUpAll(() => dir = Directory.systemTemp.createTempSync('engine-log-export'));
  tearDownAll(() => dir.deleteSync(recursive: true));

  EngineLogExporter exporter(List<String> lines) => EngineLogExporter(
    engineLog: (_) async => lines,
    files: const FilesChannel(),
    cacheRoot: () async => dir,
    clock: () => DateTime(2026, 12, 12, 9, 30, 12),
  );

  test('no engine log yet means nothing to export', () async {
    expect(await exporter(const []).build(), isNull);
  });

  test('build writes an ASCII .log with a facts header', () async {
    final file = await exporter(['[dsh-app] launch method: proot', 'DSH exited with code 126']).build();
    final name = file!.uri.pathSegments.last;
    expect(name, 'dsh-go-engine-log-20261212-093012.log');
    final text = file.readAsStringSync();
    expect(text, startsWith('# AWBot '));
    expect(text, contains('DSH exited with code 126'));
  });

  test('exported lines are masked again before leaving the app', () async {
    final file = await exporter(['dsh web: http://127.0.0.1:3080/?token=super-secret-value']).build();
    final text = file!.readAsStringSync();
    expect(text, isNot(contains('super-secret-value')));
    expect(text, contains('127.0.0.1:3080'));
  });
}
