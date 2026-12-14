export const CRITIC_REPAIR_TARGETS = [
  'video_clip',
  'still',
  'card',
  'audio_line',
  'pacing',
  'script',
] as const;
export type CriticRepairTarget = (typeof CRITIC_REPAIR_TARGETS)[number];

export const CRITIC_DEFECT_SEVERITIES = ['blocking', 'acceptable'] as const;
export type CriticDefectSeverity = (typeof CRITIC_DEFECT_SEVERITIES)[number];

export const CRITIC_DIMENSION_KEYS = [
  'hookPull',
  'visualNarrationSync',
  'visualConsistency',
  'motionQuality',
  'cardLegibility',
  'narrationProsody',
  'musicSfxBalance',
  'pacingVariety',
  'factualConsistency',
  'overallCoherence',
] as const;
export type CriticDimensionKey = (typeof CRITIC_DIMENSION_KEYS)[number];
