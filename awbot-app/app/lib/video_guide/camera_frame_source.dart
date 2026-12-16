// AI 视频指导: the camera, through the `camera` plugin (app/pubspec.yaml).
//
// Frames are taken on request (capture); the preview is its CameraPreview
// widget. The plugin's medium preset keeps the JPEG well inside what a prompt
// carries inline (maxImageBytes).
//
// The camera is a shared phone resource: it is released before another app
// can take it (the page goes to the background) and reopened after, and a
// capture never overlaps another one.

import 'dart:collection';

import 'package:camera/camera.dart';
import 'package:flutter/widgets.dart';

import 'frame_source.dart';

class CameraFrameSource implements GuideFrameSource {
  CameraController? _controller;
  Future<GuideFrame>? _capturing;

  @override
  Future<CameraOpenResult> open() async {
    if (_controller != null) return CameraOpenResult.opened;
    try {
      final cameras = await availableCameras();
      if (cameras.isEmpty) return CameraOpenResult.noCamera;
      final back = cameras.where((c) => c.lensDirection == CameraLensDirection.back).firstOrNull ?? cameras.first;
      final controller = CameraController(
        back,
        ResolutionPreset.medium,
        enableAudio: false,
        imageFormatGroup: ImageFormatGroup.jpeg,
      );
      await controller.initialize();
      _controller = controller;
      return CameraOpenResult.opened;
    } on CameraException catch (e) {
      // The plugin reports a refused permission as CameraAccessDenied.
      return switch (e.code) {
        'CameraAccessDenied' || 'CameraAccessDeniedWithoutPrompt' => CameraOpenResult.denied,
        _ => CameraOpenResult.failed,
      };
    }
  }

  @override
  Widget? get preview {
    final controller = _controller;
    return controller == null ? null : CameraPreview(controller);
  }

  @override
  Future<GuideFrame> capture() {
    // A second tap while the first frame is on its way joins it.
    return _capturing ??= _captureOnce().whenComplete(() => _capturing = null);
  }

  Future<GuideFrame> _captureOnce() async {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) {
      throw const GuideFrameUnavailable('camera closed');
    }
    try {
      final shot = await controller.takePicture();
      final bytes = await shot.readAsBytes();
      return GuideFrame(bytes);
    } on CameraException catch (e) {
      throw GuideFrameUnavailable(e.code);
    }
  }

  @override
  Future<void> close() async {
    final controller = _controller;
    _controller = null;
    await controller?.dispose();
  }
}
