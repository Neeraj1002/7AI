import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import type { EditorialCardPalette } from '../../editorial-cards/types';
import type { ExplainerCaptionCue } from '../types';

export const CaptionsLayer: React.FC<{
  cues: ExplainerCaptionCue[];
  palette: EditorialCardPalette;
}> = ({ cues, palette }) => {
  const frame = useCurrentFrame();
  const active = cues.find((c) => frame >= c.startFrame && frame < c.endFrame);
  if (!active || active.lines.length === 0) return null;

  return (
    <AbsoluteFill
      style={{
        justifyContent: 'flex-end',
        alignItems: 'center',
        paddingBottom: 56,
        pointerEvents: 'none',
      }}
    >
      <div
        style={{
          backgroundColor: 'rgba(30, 41, 59, 0.88)',
          border: `1.5px solid ${palette.border}`,
          borderRadius: 12,
          padding: '12px 28px',
          maxWidth: '78%',
          textAlign: 'center',
          boxShadow: '0 8px 24px rgba(15, 23, 42, 0.25)',
        }}
      >
        {active.lines.map((line, i) => (
          <div
            key={i}
            style={{
              color: palette.bg,
              fontFamily: `'Montserrat ExtraBold', 'Montserrat', 'Segoe UI', system-ui, sans-serif`,
              fontSize: 34,
              fontWeight: 800,
              lineHeight: 1.25,
              letterSpacing: '0.01em',
            }}
          >
            {line}
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};
