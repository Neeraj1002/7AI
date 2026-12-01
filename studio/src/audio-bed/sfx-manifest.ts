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
    label: 'Warm Chapter Slate Chime',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 0.65,
    defaultGainDb: -14,
    lavfiSource:
      "aevalsrc='0.45*sin(2*PI*110*t)*exp(-5*t)+0.35*sin(2*PI*220*t)*exp(-4.5*t)+0.25*sin(2*PI*330*t)*exp(-6*t)+0.15*sin(2*PI*440*t)*exp(-7*t)':s=48000:d=0.65,lowpass=f=1400,afade=t=in:st=0:d=0.015,afade=t=out:st=0.22:d=0.43,loudnorm=I=-16:TP=-1.5:LRA=7",
  },
  {
    id: 'sfx-card-tick',
    kind: 'card-tick',
    label: 'Editorial Card Tactile Tick',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 0.14,
    defaultGainDb: -16,
    lavfiSource:
      "aevalsrc='0.55*sin(2*PI*660*t)*exp(-35*t)+0.30*sin(2*PI*1320*t)*exp(-45*t)+0.20*sin(2*PI*240*t)*exp(-28*t)':s=48000:d=0.14,lowpass=f=2400,afade=t=in:st=0:d=0.003,afade=t=out:st=0.03:d=0.11,loudnorm=I=-16:TP=-1.5:LRA=7",
  },
  {
    id: 'sfx-reveal-swell',
    kind: 'reveal-swell',
    label: 'Harmonic Reveal Swell',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 0.9,
    defaultGainDb: -15,
    lavfiSource:
      "aevalsrc='0.45*sin(2*PI*110*t)+0.35*sin(2*PI*165*t)+0.25*sin(2*PI*220*t)+0.15*sin(2*PI*330*t)':s=48000:d=0.9,lowpass=f=1100,afade=t=in:st=0:d=0.50,afade=t=out:st=0.55:d=0.35,loudnorm=I=-16:TP=-1.5:LRA=7",
  },
  {
    id: 'amb-room-tone',
    kind: 'room-tone',
    label: 'Quiet Documentary Room Tone',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 2.0,
    defaultGainDb: -26,
    lavfiSource:
      'anoisesrc=color=pink:amplitude=0.25:duration=2.0,highpass=f=60,lowpass=f=450,afade=t=in:st=0:d=0.25,afade=t=out:st=1.75:d=0.25,loudnorm=I=-18:TP=-1.5:LRA=7',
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
