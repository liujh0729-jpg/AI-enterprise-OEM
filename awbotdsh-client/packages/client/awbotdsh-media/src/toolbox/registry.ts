import type { ToolExecutor } from './fields.js'
import { articleVideoExecutor } from './impl/article-video.js'
import { audioEnhanceExecutor } from './impl/audio-enhance.js'
import { captionPolishExecutor, voiceoverEditExecutor } from './impl/caption-polish.js'
import { silenceCutExecutor } from './impl/silence-cut.js'
import { videoTrimmerExecutor } from './impl/video-trimmer.js'
import { rankBoardExecutor } from './impl/rank-board.js'
import { videoHealthExecutor } from './impl/video-health.js'
import { beatCutExecutor } from './impl/beat-cut.js'
import { commentStickerExecutor } from './impl/comment-sticker.js'
import { highlightClipExecutor } from './impl/highlight-clip.js'
import { brandingExecutor } from './impl/branding.js'
import { dynamicCaptionsExecutor } from './impl/dynamic-captions.js'
import { channelShortVideoExecutor } from './impl/channel-short-video.js'
import { explainerVideoExecutor } from './impl/explainer-video.js'
import { faceSwapLiveExecutor } from './impl/face-swap-live.js'
import { imageEditExecutor } from './impl/image-edit.js'
import { imageGenerateExecutor } from './impl/image-generate.js'
import { imageLayerSplitExecutor } from './impl/image-layer-split.js'
import { imageCutoutExecutor } from './impl/image-cutout.js'
import { imageExpandExecutor } from './impl/image-expand.js'
import { imageFaceSwapExecutor } from './impl/image-face-swap.js'
import { imageOutfitExecutor } from './impl/image-outfit.js'
import { imageInpaintExecutor } from './impl/image-inpaint.js'
import { imageStyleExecutor } from './impl/image-style.js'
import { imageBgReplaceExecutor } from './impl/image-bg-replace.js'
import { imageColorizeExecutor } from './impl/image-colorize.js'
import { imageDescribeExecutor } from './impl/image-describe.js'
import { imageProductShotExecutor } from './impl/image-product-shot.js'
import { imageIdPhotoExecutor } from './impl/image-id-photo.js'
import { imageSketchToImageExecutor } from './impl/image-sketch-to-image.js'
import { imageWatermarkBatchExecutor } from './impl/image-watermark-batch.js'
import { imageSliceExecutor } from './impl/image-slice.js'
import { imageCollageExecutor } from './impl/image-collage.js'
import { imageExpressionExecutor } from './impl/image-expression.js'
import { imageWatermarkStampExecutor } from './impl/image-watermark-stamp.js'
import { imageTextTranslateExecutor } from './impl/image-text-translate.js'
import { imageAskExecutor } from './impl/image-ask.js'
import { imageCompareExecutor } from './impl/image-compare.js'
import { posterExecutor } from './impl/poster.js'
import { shortVideoPlanExecutor } from './impl/short-video-plan.js'
import { charSheetExecutor } from './impl/char-sheet.js'
import { novelStoryboardExecutor } from './impl/novel-storyboard.js'
import { novelEvaluateExecutor } from './impl/novel-evaluate.js'
import { editWorkbenchExecutor } from './impl/edit-workbench.js'
import { colorMotionPresetExecutor } from './impl/color-motion-preset.js'
import { publishReviewExecutor } from './impl/publish-review.js'
import { pixelateExecutor } from './impl/pixelate.js'
import { depthStackExecutor } from './impl/depth-stack.js'
import { imageRestoreExecutor } from './impl/image-restore.js'
import { imageSmartEraseExecutor } from './impl/smart-erase.js'
import { imageWatermarkExecutor } from './impl/image-watermark.js'
import { mediaCopywriteExecutor } from './impl/media-copywrite.js'
import { motionBlockbusterExecutor } from './impl/motion-blockbuster.js'
import { musicCreateExecutor } from './impl/music-create.js'
import { narrationSmartEditExecutor } from './impl/narration-smart-edit.js'
import { oralScriptExecutor } from './impl/oral-script.js'
import { videoCloneExecutor } from './impl/video-clone.js'
import { videoDubbingExecutor } from './impl/video-dubbing.js'
import { videoIdeaExecutor } from './impl/video-idea.js'
import { videoMixExecutor } from './impl/video-mix.js'
import { lipSyncExecutor, replacePersonExecutor, replaceProductExecutor } from './impl/video-omni.js'
import { videoReverseScriptExecutor } from './impl/video-reverse-script.js'
import { viralTemplateExecutor } from './impl/viral-template.js'
import { videoRestoreExecutor } from './impl/video-restore.js'
import { videoSmartEraseExecutor } from './impl/video-smart-erase.js'
import { videoSubtitleEraseExecutor } from './impl/video-subtitle-erase.js'
import { videoWatermarkExecutor } from './impl/video-watermark.js'
import { voiceCloneExecutor } from './impl/voice-clone.js'
import { whiteboardAnimationExecutor } from './impl/whiteboard-animation.js'
import type { ToolKind } from './spec.js'

/** Native executors keyed by tool kind; a kind without an executor stays unavailable. */
export const EXECUTORS: Partial<Record<ToolKind, ToolExecutor>> = {
  'image-generate': imageGenerateExecutor,
  'image-edit': imageEditExecutor,
  'image-restore': imageRestoreExecutor,
  'image-smart-erase': imageSmartEraseExecutor,
  'image-layer-split': imageLayerSplitExecutor,
  'image-cutout': imageCutoutExecutor,
  'image-expand': imageExpandExecutor,
  'image-face-swap': imageFaceSwapExecutor,
  'image-outfit': imageOutfitExecutor,
  'image-inpaint': imageInpaintExecutor,
  'image-style': imageStyleExecutor,
  'image-bg-replace': imageBgReplaceExecutor,
  'image-colorize': imageColorizeExecutor,
  'image-describe': imageDescribeExecutor,
  'image-product-shot': imageProductShotExecutor,
  'image-id-photo': imageIdPhotoExecutor,
  'image-sketch-to-image': imageSketchToImageExecutor,
  'image-watermark-batch': imageWatermarkBatchExecutor,
  'image-slice': imageSliceExecutor,
  'image-collage': imageCollageExecutor,
  'image-expression': imageExpressionExecutor,
  'image-watermark-stamp': imageWatermarkStampExecutor,
  'image-text-translate': imageTextTranslateExecutor,
  'image-ask': imageAskExecutor,
  'image-compare': imageCompareExecutor,
  poster: posterExecutor,
  'short-video-plan': shortVideoPlanExecutor,
  'char-sheet': charSheetExecutor,
  'novel-storyboard': novelStoryboardExecutor,
  'novel-evaluate': novelEvaluateExecutor,
  'edit-workbench': editWorkbenchExecutor,
  'color-motion-preset': colorMotionPresetExecutor,
  'publish-review': publishReviewExecutor,
  pixelate: pixelateExecutor,
  'depth-stack': depthStackExecutor,
  'oral-script': oralScriptExecutor,
  'media-copywrite': mediaCopywriteExecutor,
  'image-watermark': imageWatermarkExecutor,
  'video-reverse-script': videoReverseScriptExecutor,
  'voice-clone': voiceCloneExecutor,
  'video-dubbing': videoDubbingExecutor,
  'video-watermark': videoWatermarkExecutor,
  'video-restore': videoRestoreExecutor,
  'video-smart-erase': videoSmartEraseExecutor,
  'video-subtitle-erase': videoSubtitleEraseExecutor,
  'dynamic-captions': dynamicCaptionsExecutor,
  'viral-template': viralTemplateExecutor,
  'video-clone': videoCloneExecutor,
  'video-idea': videoIdeaExecutor,
  'video-mix': videoMixExecutor,
  'lip-sync': lipSyncExecutor,
  'replace-person': replacePersonExecutor,
  'replace-product': replaceProductExecutor,
  'motion-blockbuster': motionBlockbusterExecutor,
  'music-create': musicCreateExecutor,
  'narration-smart-edit': narrationSmartEditExecutor,
  'explainer-video': explainerVideoExecutor,
  'whiteboard-animation': whiteboardAnimationExecutor,
  'article-video': articleVideoExecutor,
  'channel-short-video': channelShortVideoExecutor,
  'face-swap-live': faceSwapLiveExecutor,
  'caption-polish': captionPolishExecutor,
  'voiceover-edit': voiceoverEditExecutor,
  'silence-cut': silenceCutExecutor,
  'video-trimmer': videoTrimmerExecutor,
  'rank-board': rankBoardExecutor,
  'video-health': videoHealthExecutor,
  'beat-cut': beatCutExecutor,
  'comment-sticker': commentStickerExecutor,
  'highlight-clip': highlightClipExecutor,
  'branding': brandingExecutor,
  'audio-enhance': audioEnhanceExecutor,
}
