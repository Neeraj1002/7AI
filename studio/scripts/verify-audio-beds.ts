import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../src/config/env';
import { DATA_DIR } from '../src/config/paths';
import { AUDIO_BED_MANIFEST } from '../src/audio-bed/manifest';
import { parseEbur128Summary } from '../src/agents/video-intelligence/quality-metrics';

const execFileAsync = promisify(execFile);
const AUDIO_BEDS_DIR = path.resolve(DATA_DIR, 'audio-beds');
const DURATION_SEC = 30;

type BedRecipe = {
  filename: string;
  filter: string;
};

/**
 * Rich, multi-voice procedural CC0 ambient/musical beds for each mood slot.
 * Each recipe layers harmonic chords, subtle movement (LFO/tremolo/echo),
 * and gentle low-pass shaping before 2-pass loudnorm to -18 LUFS / -1.5 dBTP.
 */
const EXTRA_BEDS: BedRecipe[] = [
  {
    filename: 'upbeat-2.mp3',
    filter:
      "aevalsrc='0.35*sin(2*PI*261.63*t)*(0.6+0.4*sin(2*PI*2.5*t))+0.30*sin(2*PI*329.63*t)*(0.6+0.4*cos(2*PI*5*t))+0.25*sin(2*PI*392.00*t)+0.20*sin(2*PI*523.25*t)*(0.5+0.5*sin(2*PI*3.75*t))':s=48000:d=30,lowpass=f=2400,aecho=0.8:0.7:60|120:0.25|0.15",
  },
  {
    filename: 'upbeat-3.mp3',
    filter:
      "aevalsrc='0.35*sin(2*PI*293.66*t)*(0.6+0.4*sin(2*PI*3*t))+0.30*sin(2*PI*369.99*t)+0.25*sin(2*PI*440.00*t)*(0.6+0.4*sin(2*PI*6*t))+0.20*sin(2*PI*587.33*t)*(0.5+0.5*cos(2*PI*4*t))':s=48000:d=30,lowpass=f=2600,aecho=0.8:0.75:50|100:0.25|0.15",
  },
  {
    filename: 'calm-2.mp3',
    filter:
      "aevalsrc='0.40*sin(2*PI*174.61*t)+0.30*sin(2*PI*220.00*t)*(0.75+0.25*sin(2*PI*0.18*t))+0.25*sin(2*PI*261.63*t)*(0.75+0.25*cos(2*PI*0.13*t))+0.15*sin(2*PI*329.63*t)':s=48000:d=30,lowpass=f=1200,aecho=0.8:0.88:90|180:0.35|0.25",
  },
  {
    filename: 'calm-3.mp3',
    filter:
      "aevalsrc='0.40*sin(2*PI*196.00*t)+0.30*sin(2*PI*246.94*t)*(0.75+0.25*sin(2*PI*0.15*t))+0.25*sin(2*PI*293.66*t)*(0.75+0.25*cos(2*PI*0.11*t))+0.15*sin(2*PI*392.00*t)':s=48000:d=30,lowpass=f=1100,aecho=0.8:0.88:110|210:0.35|0.25",
  },
  {
    filename: 'mysterious-2.mp3',
    filter:
      "aevalsrc='0.42*sin(2*PI*110.00*t)+0.30*sin(2*PI*130.81*t)*(0.65+0.35*sin(2*PI*0.25*t))+0.25*sin(2*PI*164.81*t)*(0.7+0.3*cos(2*PI*0.17*t))+0.18*sin(2*PI*207.65*t)*(0.6+0.4*sin(2*PI*0.33*t))':s=48000:d=30,lowpass=f=950,aecho=0.8:0.85:120|240:0.4|0.25",
  },
  {
    filename: 'mysterious-3.mp3',
    filter:
      "aevalsrc='0.42*sin(2*PI*98.00*t)+0.32*sin(2*PI*116.54*t)*(0.65+0.35*sin(2*PI*0.21*t))+0.24*sin(2*PI*146.83*t)+0.16*sin(2*PI*185.00*t)*(0.6+0.4*cos(2*PI*0.29*t))':s=48000:d=30,lowpass=f=900,aecho=0.8:0.85:140|260:0.4|0.25",
  },
  {
    filename: 'inspirational-2.mp3',
    filter:
      "aevalsrc='0.38*sin(2*PI*220.00*t)+0.32*sin(2*PI*277.18*t)*(0.75+0.25*sin(2*PI*0.25*t))+0.28*sin(2*PI*329.63*t)+0.22*sin(2*PI*440.00*t)*(0.7+0.3*cos(2*PI*0.35*t))':s=48000:d=30,lowpass=f=1800,aecho=0.8:0.85:80|160:0.35|0.2",
  },
  {
    filename: 'inspirational-3.mp3',
    filter:
      "aevalsrc='0.38*sin(2*PI*246.94*t)+0.32*sin(2*PI*311.13*t)*(0.75+0.25*sin(2*PI*0.22*t))+0.28*sin(2*PI*369.99*t)+0.22*sin(2*PI*493.88*t)*(0.7+0.3*cos(2*PI*0.30*t))':s=48000:d=30,lowpass=f=1900,aecho=0.8:0.85:75|150:0.35|0.2",
  },
  {
    filename: 'tense-2.mp3',
    filter:
      "aevalsrc='0.45*sin(2*PI*82.41*t)*(0.6+0.4*sin(2*PI*1.8*t))+0.32*sin(2*PI*87.31*t)*(0.6+0.4*cos(2*PI*1.8*t))+0.24*sin(2*PI*123.47*t)+0.18*sin(2*PI*164.81*t)*(0.5+0.5*sin(2*PI*3.6*t))':s=48000:d=30,lowpass=f=1100,aecho=0.8:0.7:65|130:0.3|0.18",
  },
  {
    filename: 'tense-3.mp3',
    filter:
      "aevalsrc='0.45*sin(2*PI*73.42*t)*(0.6+0.4*sin(2*PI*2.2*t))+0.32*sin(2*PI*77.78*t)*(0.6+0.4*cos(2*PI*2.2*t))+0.24*sin(2*PI*110.00*t)+0.18*sin(2*PI*146.83*t)*(0.5+0.5*sin(2*PI*4.4*t))':s=48000:d=30,lowpass=f=1050,aecho=0.8:0.7:70|140:0.3|0.18",
  },
];

async function generateBed(recipe: BedRecipe): Promise<void> {
  const outPath = path.join(AUDIO_BEDS_DIR, recipe.filename);
  const fadeOutStart = DURATION_SEC - 1.5;
  const fullFilter = `${recipe.filter},aformat=channel_layouts=stereo,afade=t=in:st=0:d=1.0,afade=t=out:st=${fadeOutStart}:d=1.5,loudnorm=I=-18:TP=-1.5:LRA=7`;
  await execFileAsync(env.FFMPEG_PATH, [
    '-y',
    '-f',
    'lavfi',
    '-i',
    fullFilter,
    '-c:a',
    'libmp3lame',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    outPath,
  ]);
  console.log(`[audio-beds] generated ${recipe.filename}`);
}

async function verifyTrack(filePath: string): Promise<{ lufs: number | null; truePeak: number | null }> {
  const { stderr } = await execFileAsync(
    env.FFMPEG_PATH,
    ['-hide_banner', '-nostats', '-i', filePath, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  const summary = parseEbur128Summary(stderr);
  return { lufs: summary.integratedLufs, truePeak: summary.truePeakDb };
}

async function main(): Promise<void> {
  const shouldGenerate = process.argv.includes('--generate');
  if (shouldGenerate) {
    await fs.mkdir(AUDIO_BEDS_DIR, { recursive: true });
    for (const recipe of EXTRA_BEDS) {
      await generateBed(recipe);
    }
  }

  let failures = 0;
  for (const track of AUDIO_BED_MANIFEST) {
    try {
      await fs.access(track.filePath);
    } catch {
      console.error(`[FAIL] missing file: ${track.filePath}`);
      failures += 1;
      continue;
    }
    const { lufs, truePeak } = await verifyTrack(track.filePath);
    const lufsOk = lufs !== null && lufs >= -20.5 && lufs <= -16.0;
    const tpOk = truePeak !== null && truePeak <= -1.5;
    const status = lufsOk && tpOk ? 'PASS' : 'WARN';
    if (!lufsOk || !tpOk) failures += 1;
    console.log(
      `[${status}] ${track.moodTag.padEnd(14)} ${path.basename(track.filePath).padEnd(22)} I=${lufs?.toFixed(1) ?? 'null'} LUFS  TP=${truePeak?.toFixed(2) ?? 'null'} dBTP`,
    );
  }
  if (failures > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
