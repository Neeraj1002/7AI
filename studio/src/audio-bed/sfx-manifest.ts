import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../config/env';

const execFileAsync = promisify(execFile);

export type SfxCueKind = 'chapter-slate' | 'card-tick' | 'reveal-swell' | 'room-tone';

export type SfxAsset = {
  id: string;
  kind: SfxCueKind;
  label: string;
  license: string;
  attribution?: string;
  durationSec: number;
  defaultGainDb: number;
  /** Deterministic FFmpeg lavfi filtergraph generating clean CC0 procedural audio. */
  lavfiSource: string;
};

const LICENSE_PROCEDURAL_CC0 = '7AI Procedural Audio (CC0 / in-house generated; no attribution required)';

export const SFX_MANIFEST: SfxAsset[] = [
  {
    id: 'sfx-chapter-slate',
    kind: 'chapter-slate',
    label: 'Subtle Chapter Slate Chime',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 0.65,
    defaultGainDb: -22,
    lavfiSource: 'sine=frequency=528:duration=0.65,afade=t=in:st=0:d=0.04,afade=t=out:st=0.18:d=0.47,volume=-18dB',
  },
  {
    id: 'sfx-card-tick',
    kind: 'card-tick',
    label: 'Editorial Card Soft Tick',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 0.14,
    defaultGainDb: -24,
    lavfiSource: 'sine=frequency=880:duration=0.14,afade=t=in:st=0:d=0.005,afade=t=out:st=0.02:d=0.12,volume=-20dB',
  },
  {
    id: 'sfx-reveal-swell',
    kind: 'reveal-swell',
    label: 'Restrained Reveal Swell',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 0.9,
    defaultGainDb: -21,
    lavfiSource: 'sine=frequency=220:duration=0.9,afade=t=in:st=0:d=0.35,afade=t=out:st=0.55:d=0.35,volume=-18dB',
  },
  {
    id: 'amb-room-tone',
    kind: 'room-tone',
    label: 'Quiet Documentary Room Tone',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 2.0,
    defaultGainDb: -34,
    lavfiSource: 'anoisesrc=color=pink:amplitude=0.015:duration=2.0,lowpass=f=450',
  },
];

export function findSfxAsset(kind: SfxCueKind): SfxAsset | undefined {
  return SFX_MANIFEST.find((a) => a.kind === kind);
}

export function creditLinesForSfx(assets: SfxAsset[]): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const a of assets) {
    if (!a.attribution) continue;
    const line = `${a.label}: ${a.attribution}`;
    if (!seen.has(line)) {
      seen.add(line);
      lines.push(line);
    }
  }
  return lines;
}

export async function ensureSfxAssetFile(asset: SfxAsset, cacheDir: string): Promise<string> {
  await fs.mkdir(cacheDir, { recursive: true });
  const filePath = path.join(cacheDir, `${asset.id}.wav`);
  try {
    const st = await fs.stat(filePath);
    if (st.size > 0) return filePath;
  } catch {
    // Generate below.
  }
  await execFileAsync(env.FFMPEG_PATH, [
    '-y',
    '-f',
    'lavfi',
    '-i',
    asset.lavfiSource,
    '-ar',
    '48000',
    '-ac',
    '2',
    '-c:a',
    'pcm_s16le',
    filePath,
  ]);
  return filePath;
}
