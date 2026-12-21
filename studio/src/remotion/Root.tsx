import React from 'react';
import { Composition, type CalculateMetadataFunction } from 'remotion';
import { ExplainerVideo } from './ExplainerVideo';
import { DEFAULT_VISUAL_SKIN } from '../motion-diagrams/skins';
import {
  EXPLAINER_IVORY_PALETTE,
  REMOTION_COMPOSITION_ID,
  REMOTION_VIDEO_FPS,
  REMOTION_VIDEO_HEIGHT,
  REMOTION_VIDEO_WIDTH,
  type ExplainerCompositionProps,
} from './types';

const DEFAULT_PROPS: ExplainerCompositionProps = {
  width: REMOTION_VIDEO_WIDTH,
  height: REMOTION_VIDEO_HEIGHT,
  fps: REMOTION_VIDEO_FPS,
  durationInFrames: REMOTION_VIDEO_FPS * 10,
  palette: EXPLAINER_IVORY_PALETTE,
  visualSkin: DEFAULT_VISUAL_SKIN,
  scenes: [],
  narrationDurationSec: 10,
};

const calculateMetadata: CalculateMetadataFunction<ExplainerCompositionProps> = ({ props }) => ({
  width: Number(props.width) || REMOTION_VIDEO_WIDTH,
  height: Number(props.height) || REMOTION_VIDEO_HEIGHT,
  fps: Number(props.fps) || REMOTION_VIDEO_FPS,
  durationInFrames: Math.max(1, Number(props.durationInFrames) || 1),
});

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id={REMOTION_COMPOSITION_ID}
      component={ExplainerVideo}
      width={REMOTION_VIDEO_WIDTH}
      height={REMOTION_VIDEO_HEIGHT}
      fps={REMOTION_VIDEO_FPS}
      durationInFrames={DEFAULT_PROPS.durationInFrames}
      defaultProps={DEFAULT_PROPS}
      calculateMetadata={calculateMetadata}
    />
  );
};
