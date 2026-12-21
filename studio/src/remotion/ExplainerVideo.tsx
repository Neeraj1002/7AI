import React from 'react';
import { AbsoluteFill, Audio, Sequence, useVideoConfig } from 'remotion';
import {
  computeBedVolumeAtFrame,
  dbToLinear,
  resolveSceneSequenceFrames,
  resolveSfxCueFrames,
  shouldCrossfadeSceneTransition,
} from './math';
import type { ExplainerCompositionProps } from './types';
import { CaptionsLayer } from './components/CaptionsLayer';
import { SceneLayer } from './components/SceneLayer';

export const ExplainerVideo: React.FC<ExplainerCompositionProps> = ({
  width,
  height,
  fps,
  durationInFrames,
  palette,
  visualSkin,
  scenes,
  narrationUrl,
  narrationDurationSec,
  bedUrl,
  bedGainDb = -15,
  bedSegments,
  sfxCues,
  silenceWindows,
  speechWindows,
  muteCompositionAudio = false,
  captions,
  fontUrls,
}) => {
  const { durationInFrames: compFrames } = useVideoConfig();
  const totalSec = Math.max(narrationDurationSec, (compFrames || durationInFrames) / Math.max(1, fps));
  const defaultCrossfadeFrames = Math.min(6, Math.max(2, Math.round(fps * 0.18)));

  return (
    <AbsoluteFill style={{ backgroundColor: palette.bg }}>
      {fontUrls?.primary && (
        <style>
          {`@font-face {
            font-family: 'Montserrat ExtraBold';
            src: url('${fontUrls.primary}') format('truetype');
            font-weight: 700 900;
            font-style: normal;
            font-display: block;
          }`}
        </style>
      )}

      {/* Visual timeline: each scene stays anchored at its exact frameStart, cross-dissolving only when non-cut & non-card */}
      {scenes.map((scene, idx) => {
        const prevScene = idx > 0 ? scenes[idx - 1] : undefined;
        const nextScene = scenes[idx + 1];
        const isLast = idx === scenes.length - 1;
        const crossfade = shouldCrossfadeSceneTransition(prevScene, scene) ? defaultCrossfadeFrames : 0;
        const trailingOverlap =
          !isLast && nextScene && shouldCrossfadeSceneTransition(scene, nextScene)
            ? defaultCrossfadeFrames
            : 0;
        const seqFrames = resolveSceneSequenceFrames({
          frameCount: scene.frameCount,
          trailingOverlapFrames: trailingOverlap,
        });

        return (
          <Sequence
            key={`${scene.sceneId}-${scene.sceneIndex}`}
            from={scene.frameStart}
            durationInFrames={seqFrames}
          >
            <SceneLayer
              scene={scene}
              palette={palette}
              visualSkin={visualSkin}
              width={width}
              height={height}
              crossfadeFrames={crossfade}
              sequenceDurationInFrames={seqFrames}
            />
          </Sequence>
        );
      })}

      {/* Optional burnt-in captions layer */}
      {captions?.enabled && captions.cues.length > 0 && (
        <CaptionsLayer cues={captions.cues} palette={palette} />
      )}

      {/* Multi-track audio mix: narration + ducked background bed + synced SFX cues */}
      {!muteCompositionAudio && (
        <>
          {narrationUrl && <Audio src={narrationUrl} volume={1} />}

          {bedSegments && bedSegments.length > 0 ? (
            bedSegments.map((seg, idx) => (
              <Sequence
                key={`bed-${idx}-${seg.startFrame}`}
                from={seg.startFrame}
                durationInFrames={Math.max(1, seg.durationInFrames)}
              >
                <Audio
                  src={seg.url}
                  loop
                  volume={(localFrame) => {
                    const absFrame = seg.startFrame + localFrame;
                    const baseVol = computeBedVolumeAtFrame({
                      frame: absFrame,
                      fps,
                      bedGainDb: seg.gainDb,
                      narrationDurationSec,
                      totalDurationSec: totalSec,
                      speechWindows,
                      silenceWindows,
                    });
                    const fadeIn =
                      seg.fadeInFrames && seg.fadeInFrames > 0
                        ? Math.min(1, localFrame / seg.fadeInFrames)
                        : 1;
                    const rem = seg.durationInFrames - localFrame;
                    const fadeOut =
                      seg.fadeOutFrames && seg.fadeOutFrames > 0
                        ? Math.min(1, Math.max(0, rem / seg.fadeOutFrames))
                        : 1;
                    return baseVol * fadeIn * fadeOut;
                  }}
                />
              </Sequence>
            ))
          ) : (
            bedUrl && (
              <Audio
                src={bedUrl}
                loop
                volume={(frame) =>
                  computeBedVolumeAtFrame({
                    frame,
                    fps,
                    bedGainDb,
                    narrationDurationSec,
                    totalDurationSec: totalSec,
                    speechWindows,
                    silenceWindows,
                  })
                }
              />
            )
          )}

          {(sfxCues ?? []).map((cue, idx) => {
            const cueFrames = resolveSfxCueFrames(cue.durationSeconds, fps);
            if (cue.startFrame >= compFrames) return null;
            return (
              <Sequence
                key={`sfx-${idx}-${cue.startFrame}`}
                from={cue.startFrame}
                durationInFrames={Math.min(cueFrames, compFrames - cue.startFrame)}
              >
                <Audio src={cue.url} volume={dbToLinear(cue.gainDb)} />
              </Sequence>
            );
          })}
        </>
      )}
    </AbsoluteFill>
  );
};
