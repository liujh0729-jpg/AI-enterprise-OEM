/**
 * Unrender 算法移植的公开入口（MIT，见 README.md）。
 */

export {
  cameraFromIntrinsic, focalFromLens, focalY, horizontalFovDegrees, intrinsicMatrix, invertRigid, projectPoints, unproject, pixelRays,
  verticalFovDegrees, verticalFovFromLens,
  type Matrix, type PinholeCamera,
} from './camera.ts'
export {
  fitOrientation, orthonormalize, rotationToEuler, rotationVector,
  type AxisSegments, type Mat3, type OrientationFit, type Segment, type SegmentsByAxis,
} from './orientation.ts'
export {
  assertSameGrid, compareImages, findResidualHotspot, maskLandmarks, regionMeanFlicker,
  type CompareInput, type CompareMetrics, type FlickerResult, type Image, type ResidualHotspot, type SilhouetteLandmarks,
} from './compare.ts'
export {
  LUMA, fitResponse, pchip, sampleBoxesMedian, srgbDecode, srgbEncode,
  type ColorChip, type LinearImage, type ResponseConfig, type ResponseFit, type SrgbImage,
} from './response.ts'
