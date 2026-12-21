/*
 * Multi-frame Remotion render QA guard (`pixelStd >= 4.5`, `maxMotionDiff >= 1.2`).
 * Verification pattern adapted from MIT-licensed `doorlessai/explainer-video`
 * (`core/render/readcheck.mjs`); uses @remotion/renderer `renderStill` + Chromium.
 */
import zlib from 'node:zlib';
import { renderStill, selectComposition } from '@remotion/renderer';
import {
  resolveSkinCardPalette,
  validateDetailLoupeLayout,
  validateMotionDiagramLayout,
  type DetailLoupeSpec,
  type MotionDiagramSpec,
  type VisualSkinKey,
} from '../motion-diagrams';
import { getRemotionServeUrl } from './render';
import {
  REMOTION_COMPOSITION_ID,
  resolveExplainerPalette,
  type ExplainerCompositionProps,
  type ExplainerSceneInput,
} from './types';

export const DEFAULT_MIN_PIXEL_STD = 4.5;
export const DEFAULT_MIN_MOTION_DIFF = 1.2;

export type DecodedRgbaFrame = {
  width: number;
  height: number;
  rgba: Uint8Array;
};

export type FrameLumaStats = {
  width: number;
  height: number;
  meanLuma: number;
  pixelStd: number;
};

export type FrameMotionDelta = {
  meanDiff: number;
  maxMotionDiff: number;
  changedPixelRatio: number;
};

export type MotionDiagramReadcheckResult = {
  passed: boolean;
  frameStats: Array<{ progress: number; stats: FrameLumaStats }>;
  pairwiseDeltas: Array<{ fromProgress: number; toProgress: number; delta: FrameMotionDelta }>;
  maxMotionDiff: number;
  minObservedStd: number;
  failures: string[];
};

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Minimal synchronous PNG RGBA decoder (supports 8-bit RGB, RGBA, and Grayscale+Alpha/Grayscale).
 * Keeps test/QA tooling self-contained without pulling canvas binaries into Remotion paths.
 */
export function decodePngRgba(pngBuffer: Buffer): DecodedRgbaFrame {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i += 1) {
    if (pngBuffer[i] !== sig[i]) {
      throw new Error('Invalid PNG signature');
    }
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  const idatChunks: Buffer[] = [];

  while (offset + 8 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBuffer.length) break;
    const data = pngBuffer.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || idatChunks.length === 0) {
    throw new Error('Malformed PNG missing IHDR or IDAT');
  }
  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bit depth ${bitDepth} (expected 8)`);
  }

  const channels =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (channels === 0) {
    throw new Error(`Unsupported PNG colorType ${colorType}`);
  }

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const rawExpected = height * (stride + 1);
  if (raw.length < rawExpected) {
    throw new Error(`Inflated PNG length ${raw.length} < expected ${rawExpected}`);
  }

  const reconstructed = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    const destRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 0; x < stride; x += 1) {
      const val = raw[rowStart + 1 + x];
      const a = x >= channels ? reconstructed[destRow + x - channels] : 0;
      const b = y > 0 ? reconstructed[prevRow + x] : 0;
      const c = y > 0 && x >= channels ? reconstructed[prevRow + x - channels] : 0;
      let out = val;
      if (filter === 1) out = (val + a) & 0xff;
      else if (filter === 2) out = (val + b) & 0xff;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paethPredictor(a, b, c)) & 0xff;
      reconstructed[destRow + x] = out;
    }
  }

  if (channels === 4) {
    return { width, height, rgba: reconstructed };
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    if (channels === 3) {
      rgba[i * 4] = reconstructed[i * 3];
      rgba[i * 4 + 1] = reconstructed[i * 3 + 1];
      rgba[i * 4 + 2] = reconstructed[i * 3 + 2];
      rgba[i * 4 + 3] = 255;
    } else if (channels === 2) {
      rgba[i * 4] = reconstructed[i * 2];
      rgba[i * 4 + 1] = reconstructed[i * 2];
      rgba[i * 4 + 2] = reconstructed[i * 2];
      rgba[i * 4 + 3] = reconstructed[i * 2 + 1];
    } else {
      rgba[i * 4] = reconstructed[i];
      rgba[i * 4 + 1] = reconstructed[i];
      rgba[i * 4 + 2] = reconstructed[i];
      rgba[i * 4 + 3] = 255;
    }
  }
  return { width, height, rgba };
}

export function encodeTestPngRgba(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.subarray(y * stride, (y + 1) * stride)).copy(raw, y * (stride + 1) + 1);
  }
  const compressed = zlib.deflateSync(raw);

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function computeFrameLumaStats(frame: DecodedRgbaFrame): FrameLumaStats {
  const pixelCount = frame.width * frame.height;
  if (pixelCount === 0) {
    return { width: frame.width, height: frame.height, meanLuma: 0, pixelStd: 0 };
  }
  let sum = 0;
  let sumSq = 0;
  const rgba = frame.rgba;
  for (let i = 0; i < pixelCount; i += 1) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += luma;
    sumSq += luma * luma;
  }
  const meanLuma = sum / pixelCount;
  const variance = Math.max(0, sumSq / pixelCount - meanLuma * meanLuma);
  return {
    width: frame.width,
    height: frame.height,
    meanLuma: Number(meanLuma.toFixed(3)),
    pixelStd: Number(Math.sqrt(variance).toFixed(3)),
  };
}

export function computeFrameMotionDiff(a: DecodedRgbaFrame, b: DecodedRgbaFrame): FrameMotionDelta {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`Frame dimension mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  }
  const pixelCount = a.width * a.height;
  if (pixelCount === 0) {
    return { meanDiff: 0, maxMotionDiff: 0, changedPixelRatio: 0 };
  }
  let totalDiff = 0;
  let maxMotionDiff = 0;
  let changed = 0;
  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const dr = Math.abs(a.rgba[idx] - b.rgba[idx]);
    const dg = Math.abs(a.rgba[idx + 1] - b.rgba[idx + 1]);
    const db = Math.abs(a.rgba[idx + 2] - b.rgba[idx + 2]);
    const avg = (dr + dg + db) / 3;
    totalDiff += avg;
    if (avg > maxMotionDiff) maxMotionDiff = avg;
    if (avg >= 2.0) changed += 1;
  }
  return {
    meanDiff: Number((totalDiff / pixelCount).toFixed(3)),
    maxMotionDiff: Number(maxMotionDiff.toFixed(3)),
    changedPixelRatio: Number((changed / pixelCount).toFixed(4)),
  };
}

export function verifyRenderedMotionDiagramFrames(
  samples: Array<{ progress: number; pngBuffer: Buffer }>,
  options: {
    minPixelStd?: number;
    minMotionDiff?: number;
  } = {},
): MotionDiagramReadcheckResult {
  const minPixelStd = options.minPixelStd ?? DEFAULT_MIN_PIXEL_STD;
  const minMotionDiff = options.minMotionDiff ?? DEFAULT_MIN_MOTION_DIFF;
  const failures: string[] = [];

  if (samples.length < 2) {
    return {
      passed: false,
      frameStats: [],
      pairwiseDeltas: [],
      maxMotionDiff: 0,
      minObservedStd: 0,
      failures: ['Need at least 2 rendered frame samples to verify motion deltas'],
    };
  }

  const decoded = samples.map((s) => ({
    progress: s.progress,
    frame: decodePngRgba(s.pngBuffer),
  }));

  const frameStats = decoded.map((d) => ({
    progress: d.progress,
    stats: computeFrameLumaStats(d.frame),
  }));

  let minObservedStd = Infinity;
  for (const fs of frameStats) {
    if (fs.stats.pixelStd < minObservedStd) minObservedStd = fs.stats.pixelStd;
    if (fs.stats.pixelStd < minPixelStd) {
      failures.push(
        `Frame t=${fs.progress.toFixed(2)} luminance pixelStd=${fs.stats.pixelStd.toFixed(2)} < ${minPixelStd.toFixed(2)} (blank or near-flat frame)`,
      );
    }
  }
  if (!Number.isFinite(minObservedStd)) minObservedStd = 0;

  const pairwiseDeltas: Array<{ fromProgress: number; toProgress: number; delta: FrameMotionDelta }> = [];
  let maxPairMotionDiff = 0;

  for (let i = 1; i < decoded.length; i += 1) {
    const prev = decoded[i - 1];
    const curr = decoded[i];
    const delta = computeFrameMotionDiff(prev.frame, curr.frame);
    pairwiseDeltas.push({
      fromProgress: prev.progress,
      toProgress: curr.progress,
      delta,
    });
    if (delta.maxMotionDiff > maxPairMotionDiff) {
      maxPairMotionDiff = delta.maxMotionDiff;
    }
  }

  if (maxPairMotionDiff < minMotionDiff) {
    failures.push(
      `Static render stall detected: maxMotionDiff=${maxPairMotionDiff.toFixed(2)} < ${minMotionDiff.toFixed(2)} across sampled progress frames`,
    );
  }

  return {
    passed: failures.length === 0,
    frameStats,
    pairwiseDeltas,
    maxMotionDiff: Number(maxPairMotionDiff.toFixed(3)),
    minObservedStd: Number(minObservedStd.toFixed(3)),
    failures,
  };
}

/**
 * Renders a `MotionDiagramSpec` at normalized progress points (default [0, 0.5, 1.0])
 * through Remotion + Chromium (`renderStill`), validates layout clearance, and asserts
 * non-blank luminance variance (`pixelStd >= 4.5`) and animated pixel deltas (`maxMotionDiff >= 1.2`).
 */
export async function runRemotionMotionDiagramReadcheck(params: {
  diagram: MotionDiagramSpec;
  visualSkin?: VisualSkinKey;
  detailLoupe?: DetailLoupeSpec;
  durationSeconds?: number;
  width?: number;
  height?: number;
  progressSamples?: readonly number[];
  minPixelStd?: number;
  minMotionDiff?: number;
}): Promise<MotionDiagramReadcheckResult> {
  const durationSeconds = params.durationSeconds ?? 5;
  const width = params.width ?? 1280;
  const height = params.height ?? 720;
  const fps = 30;
  const totalFrames = Math.max(30, Math.round(durationSeconds * fps));
  const progressSamples = params.progressSamples ?? [0, 0.5, 1.0];

  const layout = validateMotionDiagramLayout(params.diagram, {
    format: 'long',
    width: 1920,
    height: 1080,
    durationSeconds,
  });
  if (!layout.ok) {
    return {
      passed: false,
      frameStats: [],
      pairwiseDeltas: [],
      maxMotionDiff: 0,
      minObservedStd: 0,
      failures: [`Layout/collision guard failed before Chromium render: ${layout.reason ?? 'unknown'}`],
    };
  }

  if (params.detailLoupe) {
    const loupeLayout = validateDetailLoupeLayout(params.detailLoupe, {
      format: 'long',
      width: 1920,
      height: 1080,
      hasHeaderTitle: Boolean(params.diagram.title || params.diagram.subtitle),
      diagram: params.diagram,
    });
    if (!loupeLayout.ok) {
      return {
        passed: false,
        frameStats: [],
        pairwiseDeltas: [],
        maxMotionDiff: 0,
        minObservedStd: 0,
        failures: [`DetailLoupe layout guard failed: ${loupeLayout.reason}`],
      };
    }
  }

  const scene: ExplainerSceneInput = {
    sceneId: 'readcheck:0',
    sceneIndex: 0,
    chapterIndex: 0,
    visualKind: 'motion-diagram',
    assetPath: '',
    startSec: 0,
    endSec: durationSeconds,
    frameStart: 0,
    frameCount: totalFrames,
    move: 'hold',
    transitionOut: 'cut',
    motionDiagram: params.diagram,
    motionDiagramAdjustments: layout.resolvedAdjustments,
    ...(params.detailLoupe && { detailLoupe: params.detailLoupe }),
  };

  const inputProps: ExplainerCompositionProps = {
    width,
    height,
    fps,
    durationInFrames: totalFrames,
    palette: resolveExplainerPalette(null, params.visualSkin),
    ...(params.visualSkin && { visualSkin: params.visualSkin }),
    scenes: [scene],
    narrationDurationSec: durationSeconds,
    muteCompositionAudio: true,
  };

  const serveUrl = await getRemotionServeUrl();
  const composition = await selectComposition({
    serveUrl,
    id: REMOTION_COMPOSITION_ID,
    inputProps,
  });

  const samples: Array<{ progress: number; pngBuffer: Buffer }> = [];
  for (const progress of progressSamples) {
    const frame = Math.min(totalFrames - 1, Math.max(0, Math.round(progress * (totalFrames - 1))));
    const res = await renderStill({
      composition: {
        ...composition,
        width,
        height,
        fps,
        durationInFrames: totalFrames,
      },
      serveUrl,
      frame,
      inputProps,
      imageFormat: 'png',
      output: null,
    });
    if (!res.buffer) {
      throw new Error(`Remotion renderStill returned empty buffer at progress=${progress}`);
    }
    samples.push({ progress, pngBuffer: res.buffer });
  }

  return verifyRenderedMotionDiagramFrames(samples, {
    minPixelStd: params.minPixelStd,
    minMotionDiff: params.minMotionDiff,
  });
}

function makeSyntheticStillDataUrl(width = 320, height = 180): string {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const checker = ((Math.floor(x / 16) + Math.floor(y / 16)) & 1) === 0;
      rgba[idx] = checker ? 225 : 42;
      rgba[idx + 1] = checker ? 215 : 74;
      rgba[idx + 2] = checker ? 196 : 120;
      rgba[idx + 3] = 255;
    }
  }
  return `data:image/png;base64,${encodeTestPngRgba(width, height, rgba).toString('base64')}`;
}

export async function runRemotionDetailLoupeReadcheck(params: {
  loupe: DetailLoupeSpec;
  visualSkin?: VisualSkinKey;
  durationSeconds?: number;
  width?: number;
  height?: number;
  progressSamples?: readonly number[];
  minPixelStd?: number;
  minMotionDiff?: number;
}): Promise<MotionDiagramReadcheckResult> {
  const durationSeconds = params.durationSeconds ?? 4.5;
  const width = params.width ?? 1280;
  const height = params.height ?? 720;
  const fps = 30;
  const totalFrames = Math.max(30, Math.round(durationSeconds * fps));
  const progressSamples = params.progressSamples ?? [0, 0.5, 1.0];

  const loupeLayout = validateDetailLoupeLayout(params.loupe, {
    format: 'long',
    width: 1920,
    height: 1080,
  });
  if (!loupeLayout.ok) {
    return {
      passed: false,
      frameStats: [],
      pairwiseDeltas: [],
      maxMotionDiff: 0,
      minObservedStd: 0,
      failures: [`DetailLoupe layout guard failed: ${loupeLayout.reason}`],
    };
  }

  const scene: ExplainerSceneInput = {
    sceneId: 'loupe-readcheck:0',
    sceneIndex: 0,
    chapterIndex: 0,
    visualKind: 'ai-still',
    assetPath: '',
    assetUrl: makeSyntheticStillDataUrl(),
    startSec: 0,
    endSec: durationSeconds,
    frameStart: 0,
    frameCount: totalFrames,
    move: 'hold',
    transitionOut: 'cut',
    detailLoupe: params.loupe,
  };

  const inputProps: ExplainerCompositionProps = {
    width,
    height,
    fps,
    durationInFrames: totalFrames,
    palette: resolveSkinCardPalette(params.visualSkin),
    ...(params.visualSkin && { visualSkin: params.visualSkin }),
    scenes: [scene],
    narrationDurationSec: durationSeconds,
    muteCompositionAudio: true,
  };

  const serveUrl = await getRemotionServeUrl();
  const composition = await selectComposition({
    serveUrl,
    id: REMOTION_COMPOSITION_ID,
    inputProps,
  });

  const samples: Array<{ progress: number; pngBuffer: Buffer }> = [];
  for (const progress of progressSamples) {
    const frame = Math.min(totalFrames - 1, Math.max(0, Math.round(progress * (totalFrames - 1))));
    const res = await renderStill({
      composition: {
        ...composition,
        width,
        height,
        fps,
        durationInFrames: totalFrames,
      },
      serveUrl,
      frame,
      inputProps,
      imageFormat: 'png',
      output: null,
    });
    if (!res.buffer) {
      throw new Error(`Remotion renderStill returned empty buffer at progress=${progress}`);
    }
    samples.push({ progress, pngBuffer: res.buffer });
  }

  return verifyRenderedMotionDiagramFrames(samples, {
    minPixelStd: params.minPixelStd,
    minMotionDiff: params.minMotionDiff,
  });
}
