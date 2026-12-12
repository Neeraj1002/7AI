export {
  EXPLAINER_IVORY_PALETTE,
  REMOTION_COMPOSITION_ID,
  REMOTION_VIDEO_FPS,
  REMOTION_VIDEO_HEIGHT,
  REMOTION_VIDEO_WIDTH,
  resolveExplainerPalette,
  type ExplainerAudioStem,
  type ExplainerCaptionCue,
  type ExplainerCompositionProps,
  type ExplainerDuckingWindow,
  type ExplainerSceneInput,
  type ExplainerWordTiming,
  type RemotionVisualKind,
  type RenderExplainerWithRemotionParams,
  type RenderExplainerWithRemotionResult,
} from './types';

export {
  allocateSceneFrames,
  buildCaptionCuesForFrames,
  buildSpeechWindows,
  computeBedVolumeAtFrame,
  computeFocalFramingTransform,
  computeMapViewport,
  dbToLinear,
  fitFontSize,
  haversineKm,
  layoutMapLabels,
  projectToMapViewport,
  type FramingTransform,
  type MapLabelBox,
  type MapViewportBounds,
} from './math';

export { renderExplainerWithRemotion } from './render';
