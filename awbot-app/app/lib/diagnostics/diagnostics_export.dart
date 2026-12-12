// Hands the diagnostics bundle to Android — the share
// sheet or the phone's Downloads — the way artifacts and conversation logs
// go (`FilesChannel.saveToDownloads`, `SharePlus`).

import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import '../state/app_info.dart';
import '../state/artifacts.dart' show FilesChannel, filesChannelProvider;
import '../l10n/l10n.dart';
import 'diagnostics_bundle.dart';
import 'diagnostics_channel.dart';
import 'redact.dart';

/// Where an export is; the UI says it in words.
enum DiagnosticsStep { collecting, packing, sharing, saving }

class DiagnosticsExporter {
  DiagnosticsExporter({
    required this.collect,
    required this.files,
    Future<ShareResultStatus> Function(ShareParams params)? share,
    Future<Directory> Function()? cacheRoot,
    DateTime Function()? clock,
  }) : _share = share ?? _systemShare,
       _cacheRoot = cacheRoot ?? getTemporaryDirectory,
       _clock = clock ?? DateTime.now;

  final Future<DiagnosticsSnapshot> Function(DateTime at) collect;
  final FilesChannel files;
  final Future<ShareResultStatus> Function(ShareParams params) _share;
  final Future<Directory> Function() _cacheRoot;
  final DateTime Function() _clock;

  static Future<ShareResultStatus> _systemShare(ShareParams params) async =>
      (await SharePlus.instance.share(params)).status;

  /// Builds the bundle into the app cache (`diagnostics/`, older bundles
  /// replaced) and returns it.
  Future<File> build({void Function(DiagnosticsStep step)? onStep}) => _build(onStep: onStep);

  Future<File> _build({Directory? target, void Function(DiagnosticsStep step)? onStep}) async {
    final at = _clock();
    onStep?.call(DiagnosticsStep.collecting);
    final snapshot = await collect(at);
    onStep?.call(DiagnosticsStep.packing);
    final bytes = DiagnosticsBundle.build(snapshot);
    final dir = target ?? Directory('${(await _cacheRoot()).path}/diagnostics');
    await dir.create(recursive: true);
    if (target == null) {
      for (final old in dir.listSync().whereType<File>()) {
        if (old.path.endsWith('.zip')) old.deleteSync();
      }
    }
    final file = File('${dir.path}/${DiagnosticsBundle.fileName(at)}');
    await file.writeAsBytes(bytes, flush: true);
    return file;
  }

  /// The system share sheet with a fresh bundle; true when it was sent
  /// somewhere.
  Future<bool> share({void Function(DiagnosticsStep step)? onStep}) async {
    final file = await build(onStep: onStep);
    onStep?.call(DiagnosticsStep.sharing);
    final name = file.uri.pathSegments.last;
    final status = await _share(
      ShareParams(
        files: [XFile(file.path, mimeType: DiagnosticsBundle.mime, name: name)],
        fileNameOverrides: [name],
        subject: appL10n.stateDiagnosticsSubject,
      ),
    );
    return status == ShareResultStatus.success;
  }

  /// A fresh bundle in the phone's Downloads; returns where
  /// (`Download/DSH-Go/dsh-go-diagnostics-….zip`).
  Future<String> saveToDownloads({void Function(DiagnosticsStep step)? onStep}) async {
    final dir = await Directory('${(await _cacheRoot()).path}/diagnostics').create(recursive: true);
    // Another widget may build a bundle while the native worker still reads ours.
    final operation = await dir.createTemp('save-');
    try {
      final file = await _build(target: operation, onStep: onStep);
      onStep?.call(DiagnosticsStep.saving);
      return await files.saveToDownloads(file.path, name: file.uri.pathSegments.last, mime: DiagnosticsBundle.mime);
    } finally {
      // The native reply follows the copy; cleanup cannot replace its outcome.
      try {
        await operation.delete(recursive: true);
      } catch (_) {
        // Failed cleanup leaves this operation in the temporary cache.
      }
    }
  }
}

/// What went wrong, in words.
String diagnosticsErrorText(Object error) => switch (error) {
  PlatformException(code: 'permission') => appL10n.stateStoragePermission,
  FileSystemException() => appL10n.stateDiagnosticsStorageFull,
  _ => appL10n.stateDiagnosticsExportFailed,
};

/// `已存到 下载/DSH-Go/…` for a saved bundle.
String diagnosticsSavedText(String where) =>
    appL10n.stateDiagnosticsSaved(where.replaceFirst(RegExp(r'^Download/'), appL10n.stateDownloadsPrefix));

final diagnosticsExporterProvider = Provider<DiagnosticsExporter>(
  (ref) => DiagnosticsExporter(
    collect: (at) => collectDiagnostics(ref, at, includeSystemIme: true),
    files: ref.watch(filesChannelProvider),
  ),
);

/// The engine's on-disk log (the `dsh.log` tail that survives app restarts) as a
/// plain-text `.log` file, for error reports. The native side already masks every
/// line at write time; [redactLines] masks again before the file leaves the app.
class EngineLogExporter {
  EngineLogExporter({
    required this.engineLog,
    required this.files,
    Future<Directory> Function()? cacheRoot,
    DateTime Function()? clock,
  }) : _cacheRoot = cacheRoot ?? getTemporaryDirectory,
       _clock = clock ?? DateTime.now;

  /// The native tail cap (`DiagnosticsPlugin.MAX_LOG_BYTES`).
  static const maxBytes = 4 * 1024 * 1024;
  static const mime = 'text/plain';

  final Future<List<String>> Function(int maxBytes) engineLog;
  final FilesChannel files;
  final Future<Directory> Function() _cacheRoot;
  final DateTime Function() _clock;

  /// `dsh-go-engine-log-20261212-093012.log` (ASCII, like the bundle name).
  static String fileName(DateTime at) {
    String two(int n) => n.toString().padLeft(2, '0');
    return 'dsh-go-engine-log-${at.year}${two(at.month)}${two(at.day)}-'
        '${two(at.hour)}${two(at.minute)}${two(at.second)}.log';
  }

  /// Null when no engine log has been written yet.
  Future<File?> build({Directory? target}) async {
    final lines = await engineLog(maxBytes);
    if (lines.isEmpty) return null;
    final at = _clock();
    final header = '# AWBot ${AppInfo.version} · exported ${at.toIso8601String()}\n'
        '# last ${lines.length} engine log lines, secrets masked\n';
    final dir = target ?? Directory('${(await _cacheRoot()).path}/diagnostics');
    await dir.create(recursive: true);
    final file = File('${dir.path}/${fileName(at)}');
    await file.writeAsString(header + redactLines(lines).join('\n'), flush: true);
    return file;
  }

  /// True when the share sheet took the log; false when there was none to send.
  Future<bool> share() async {
    final file = await build();
    if (file == null) return false;
    final name = file.uri.pathSegments.last;
    final status = await SharePlus.instance.share(
      ShareParams(files: [XFile(file.path, mimeType: mime, name: name)], fileNameOverrides: [name]),
    );
    return status.status == ShareResultStatus.success;
  }

  /// Where the copy landed (`Download/DSH-Go/…`); null when there was no log.
  Future<String?> saveToDownloads() async {
    final dir = await Directory('${(await _cacheRoot()).path}/diagnostics').create(recursive: true);
    // Another export may still be streaming from the previous temp file.
    final operation = await dir.createTemp('log-');
    try {
      final source = await build(target: operation);
      if (source == null) return null;
      return await files.saveToDownloads(source.path, name: source.uri.pathSegments.last, mime: mime);
    } finally {
      try {
        await operation.delete(recursive: true);
      } catch (_) {
        // Failed cleanup leaves this operation in the temporary cache.
      }
    }
  }
}

final engineLogExporterProvider = Provider<EngineLogExporter>(
  (ref) => EngineLogExporter(
    engineLog: (maxBytes) => ref.watch(diagnosticsChannelProvider).engineLog(maxBytes: maxBytes),
    files: ref.watch(filesChannelProvider),
  ),
);
