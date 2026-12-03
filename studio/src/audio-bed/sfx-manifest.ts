import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../config/env';

const execFileAsync = promisify(execFile);

export type SfxCueKind = 'chapter-slate' | 'card-tick' | 'reveal-swell' | 'transition-whoosh' | 'room-tone';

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
    durationSec: 0.75,
    defaultGainDb: -6,
    lavfiSource:
      "aevalsrc='0.42*sin(2*PI*220*t)*exp(-4.2*t)+0.32*sin(2*PI*330*t)*exp(-4.8*t)+0.24*sin(2*PI*440*t)*exp(-5.5*t)+0.16*sin(2*PI*660*t)*exp(-7*t)+0.10*sin(2*PI*880*t)*exp(-8.5*t)':s=48000:d=0.75,lowpass=f=3800,afade=t=in:st=0:d=0.015,afade=t=out:st=0.25:d=0.50,loudnorm=I=-16:TP=-1.5:LRA=7",
  },
  {
    id: 'sfx-card-tick',
    kind: 'card-tick',
    label: 'Editorial Card Tactile Tick',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 0.18,
    defaultGainDb: -7,
    lavfiSource:
      "aevalsrc='0.50*sin(2*PI*720*t)*exp(-30*t)+0.32*sin(2*PI*1440*t)*exp(-42*t)+0.22*sin(2*PI*260*t)*exp(-24*t)':s=48000:d=0.18,highpass=f=220,lowpass=f=4800,afade=t=in:st=0:d=0.003,afade=t=out:st=0.04:d=0.14,loudnorm=I=-16:TP=-1.5:LRA=7",
  },
  {
    id: 'sfx-reveal-swell',
    kind: 'reveal-swell',
    label: 'Harmonic Reveal Swell',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 1.2,
    defaultGainDb: -6,
    lavfiSource:
      "aevalsrc='0.40*sin(2*PI*110*t)+0.34*sin(2*PI*165*t)+0.28*sin(2*PI*220*t)+0.20*sin(2*PI*330*t)+0.12*sin(2*PI*440*t)':s=48000:d=1.2,lowpass=f=3200,afade=t=in:st=0:d=0.65,afade=t=out:st=0.72:d=0.48,loudnorm=I=-16:TP=-1.5:LRA=7",
  },
  {
    id: 'sfx-transition-whoosh',
    kind: 'transition-whoosh',
    label: 'Soft Air Transition Whoosh',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 0.55,
    defaultGainDb: -9,
    lavfiSource:
      'anoisesrc=color=pink:amplitude=0.35:duration=0.55,highpass=f=240,lowpass=f=2200,afade=t=in:st=0:d=0.20,afade=t=out:st=0.25:d=0.30,loudnorm=I=-16:TP=-1.5:LRA=7',
  },
  {
    id: 'amb-room-tone',
    kind: 'room-tone',
    label: 'Quiet Documentary Room Tone',
    license: LICENSE_PROCEDURAL_CC0,
    durationSec: 16.0,
    defaultGainDb: -18,
    lavfiSource:
      'anoisesrc=color=pink:amplitude=0.25:duration=16.0,highpass=f=80,lowpass=f=900,afade=t=in:st=0:d=0.80,afade=t=out:st=15.0:d=1.0,loudnorm=I=-18:TP=-1.5:LRA=7',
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
  const hash = crypto.createHash('sha1').update(`${asset.lavfiSource}|${asset.durationSec}`).digest('hex').slice(0, 8);
  const filePath = path.join(cacheDir, `${asset.id}-${hash}.wav`);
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
