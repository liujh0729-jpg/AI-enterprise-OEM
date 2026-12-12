import 'dart:convert';

import 'models.dart';

/// What the desktop's *direct* pairing QR carries: the host itself and a
/// one-time code, with no platform in between.
///
/// The host answers on several endpoints (LAN addresses first, an advertised
/// public address last), so the phone can pair on the same Wi-Fi or across the
/// internet without a relay.
class AWBotDirectPayload {
  const AWBotDirectPayload({
    required this.hostId,
    required this.hostName,
    required this.endpoints,
    required this.code,
  });

  final String hostId;
  final String hostName;

  /// Host origins to try in order, e.g. `http://192.168.1.5:47655`.
  final List<String> endpoints;

  /// The one-time XXXX-XXXX code the host generated.
  final String code;

  static const String type = 'awbotdsh-direct';

  /// Whether [decoded] is this payload's type (used to route a scan result).
  static bool matches(Object? decoded) => decoded is Map && decoded['type'] == type;

  /// Parses the JSON of a direct pairing QR.
  ///
  /// Throws [FormatException] when the payload is another kind of code or is
  /// missing the endpoints or the code.
  static AWBotDirectPayload parse(String raw) {
    final Object? decoded;
    try {
      decoded = jsonDecode(raw);
    } on FormatException {
      throw const FormatException('Not a direct pairing code');
    }
    if (decoded is! Map || decoded['type'] != type) {
      throw const FormatException('Not a direct pairing code');
    }
    final host = decoded['host'] is Map ? decoded['host'] as Map : const {};
    final endpoints = host['endpoint'] is List
        ? (host['endpoint'] as List).map(readString).where((item) => item.isNotEmpty).toList(growable: false)
        : const <String>[];
    final code = readString(decoded['code']);
    if (code.isEmpty || endpoints.isEmpty) {
      throw const FormatException('Direct pairing code is incomplete');
    }
    return AWBotDirectPayload(
      hostId: readString(host['id']),
      hostName: readString(host['name']),
      endpoints: endpoints,
      code: code,
    );
  }
}
