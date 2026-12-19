import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'models.dart';

/// One HTTP answer of the AWBot channel.
final class AWBotReply {
  const AWBotReply(this.status, this.json);

  final int status;
  final Map<String, Object?> json;
}

/// Transport seam: the app talks HTTPS, tests talk to a fake.
abstract interface class AWBotTransport {
  Future<AWBotReply> post(String path, {Map<String, Object?> body, String? sessionToken, String? hostToken});
}

/// Any channel failure, including a platform refusal (`ok: false`).
///
/// [status] is the HTTP code, or 0 when the request never got an answer.
final class AWBotApiException implements Exception {
  const AWBotApiException(this.status, this.message);

  final int status;
  final String message;

  /// Token revoked, device removed or account disabled: pairing is over.
  bool get unauthorized => status == 401;

  bool get unreachable => status == 0;

  @override
  String toString() => 'AWBotApiException($status): $message';
}

/// `dart:io` transport over plain HTTPS. No packages, so the whole module stays
/// testable with the bare Dart SDK.
final class HttpAWBotTransport implements AWBotTransport {
  HttpAWBotTransport(String baseUrl, {HttpClient? client, this.timeout = const Duration(seconds: 20)})
    : base = normalizeBaseUrl(baseUrl),
      _client = client ?? HttpClient();

  /// Origin without a trailing slash, e.g. `https://example.com`.
  final Uri base;
  final Duration timeout;
  final HttpClient _client;

  /// Only used by the app when it points the phone at a dev server on the LAN.
  ///
  /// Still restricted to loopback / private hosts so a mis-set base URL can never
  /// turn certificate checking off for a public host.
  void allowInsecureCertificates() {
    if (!isPrivateHost(base.host)) return;
    _client.badCertificateCallback = (_, _, _) => true;
  }

  void close() => _client.close(force: true);

  @override
  Future<AWBotReply> post(
    String path, {
    Map<String, Object?> body = const {},
    String? sessionToken,
    String? hostToken,
  }) async {
    final request = await _client
        .postUrl(base.replace(path: '${base.path}$path'))
        .timeout(timeout, onTimeout: () => throw AWBotApiException(0, '连接平台超时'));
    request.headers.contentType = ContentType.json;
    request.headers.contentLength = -1;
    if (sessionToken != null) request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $sessionToken');
    if (hostToken != null) request.headers.set('x-bot-token', hostToken);
    request.write(jsonEncode(body));
    final response = await request.close().timeout(timeout, onTimeout: () => throw AWBotApiException(0, '平台响应超时'));
    final text = await response
        .transform(utf8.decoder)
        .join()
        .timeout(timeout, onTimeout: () => throw AWBotApiException(0, '平台响应超时'));
    final Object? decoded;
    try {
      decoded = text.isEmpty ? null : jsonDecode(text);
    } on FormatException {
      throw AWBotApiException(response.statusCode, '平台返回了无法解析的内容');
    }
    return AWBotReply(response.statusCode, readMap(decoded));
  }
}

/// Validates what the connection page typed in: an origin with a host and http(s).
///
/// Plain `http` is only accepted for loopback / private hosts (LAN dev
/// servers); a public host must use `https`.
Uri normalizeBaseUrl(String raw) {
  final uri = Uri.tryParse(raw.trim());
  if (uri == null) {
    throw ArgumentError.value(raw, 'baseUrl', '站点地址格式不正确');
  }
  if (uri.scheme != 'https' && uri.scheme != 'http') {
    throw ArgumentError.value(raw, 'baseUrl', '站点地址必须以 http:// 或 https:// 开头');
  }
  if (uri.host.isEmpty) {
    throw ArgumentError.value(raw, 'baseUrl', '站点地址缺少域名');
  }
  if (uri.scheme == 'http' && !isPrivateHost(uri.host)) {
    throw ArgumentError.value(raw, 'baseUrl', '公网地址必须使用 https://，http:// 仅限本机或局域网');
  }
  return uri.replace(path: uri.path.endsWith('/') ? uri.path.substring(0, uri.path.length - 1) : uri.path);
}

/// Loopback, link-local or RFC 1918 private address, by literal or by host name.
///
/// Kept in sync with the private copy in `dsh_remote/lib/src/server/server_api.dart`
/// (`_isPrivateHost`): the two packages do not depend on each other, so a change
/// here must be mirrored there (and vice versa).
bool isPrivateHost(String host) {
  final literal = host.startsWith('[') && host.endsWith(']') ? host.substring(1, host.length - 1) : host;
  final address = InternetAddress.tryParse(literal);
  if (address == null) {
    // Only `localhost` is trustworthy by name: `.local` (mDNS) and `.test` can be
    // claimed by another host on the network or resolved to a public address.
    return host == 'localhost';
  }
  final bytes = address.rawAddress;
  if (address.type == InternetAddressType.IPv6) {
    return (bytes[0] & 0xfe) == 0xfc ||
        (bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80) ||
        (bytes.last == 1 && bytes.take(15).every((byte) => byte == 0));
  }
  final a = bytes[0];
  final b = bytes[1];
  return a == 10 ||
      a == 127 ||
      (a == 172 && b >= 16 && b <= 31) ||
      (a == 192 && b == 168) ||
      (a == 169 && b == 254) ||
      (a == 100 && b >= 64 && b <= 127);
}
