// AI 视频指导: where one frame of the camera comes from.
//
// The page asks this for a JPEG when a question goes out; nothing runs
// between questions (no free-running stream, no background sampling).

import 'dart:typed_data';

import 'package:flutter/widgets.dart';

/// One camera frame, as a JPEG the prompt can carry inline.
class GuideFrame {
  const GuideFrame(this.bytes);

  final Uint8List bytes;
}

/// Thrown when the camera cannot give a frame (no permission, not open,
/// a plugin that is not there).
class GuideFrameUnavailable implements Exception {
  const GuideFrameUnavailable([this.reason]);

  final String? reason;
}

/// What came of asking the camera to open.
enum CameraOpenResult { opened, denied, noCamera, failed }

/// What the guide needs of a camera.
abstract interface class GuideFrameSource {
  /// Opens the camera (asking for permission on the way).
  Future<CameraOpenResult> open();

  /// The live preview for the page, or null while closed.
  Widget? get preview;

  /// One frame right now.
  Future<GuideFrame> capture();

  Future<void> close();
}
