import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { bundle } from '@remotion/bundler';
import { makeCancelSignal, openBrowser, renderMedia, selectComposition } from '@remotion/renderer';
import { env } from '../config/env';
import { DATA_DIR, STUDIO_ROOT } from '../config/paths';
import { execFileWithAbort, registerAbortCleanup } from '../run-pipeline/abort-exec';
import { RunCancelledError } from '../run-pipeline/cancellation-registry';
import {
  measureIntegratedLufs,
  computeBedGainDb,
  parseLoudnormJson,
  type MeasuredLoudness,
} from '../agents/video-generation/audio-mix';
import { audioTimelineProblem, probeAudioTimeline } from '../agents/video-generation/audio-guards';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';
import { END_TAIL_SECONDS, QUALITY_SPEC } from '../agents/video-generation/quality-spec';
import {
  buildCaptionCuesForFrames,
  buildSpeechWindows,
} from './math';
import {
  REMOTION_COMPOSITION_ID,
  REMOTION_VIDEO_FPS,
  REMOTION_VIDEO_HEIGHT,
  REMOTION_VIDEO_WIDTH,
  resolveExplainerPalette,
  type ExplainerBedSegment,
  type ExplainerCompositionProps,
  type ExplainerSceneInput,
  type RenderExplainerWithRemotionParams,
  type RenderExplainerWithRemotionResult,
} from './types';
import type { AudioBedTrack } from '../audio-bed';

const FFMPEG_BUFFER = 32 * 1024 * 1024;

let cachedBundlePromise: Promise<string> | null = null;

async function resolveRemotionEntryPath(): Promise<string> {
  const localEntry = path.resolve(__dirname, 'entry.ts');
  try {
    await fsp.access(localEntry);
    return localEntry;
  } catch {
    return path.resolve(STUDIO_ROOT, 'src', 'remotion', 'entry.ts');
  }
}

export async function getRemotionServeUrl(): Promise<string> {
  if (!cachedBundlePromise) {
    cachedBundlePromise = (async () => {
      const entryPoint = await resolveRemotionEntryPath();
      const outDir = path.join(os.tmpdir(), '7ai-remotion-bundle-v1');
      return bundle({
        entryPoint,
        outDir,
      });
    })().catch((err) => {
      cachedBundlePromise = null;
      throw err;
    });
  }
  return cachedBundlePromise;
}

function contentTypeFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    case '.mp4':
    case '.m4v':
      return 'video/mp4';
    case '.webm':
      return 'video/webm';
    case '.mp3':
      return 'audio/mpeg';
    case '.m4a':
    case '.aac':
      return 'audio/mp4';
    case '.wav':
      return 'audio/wav';
    case '.flac':
      return 'audio/flac';
    case '.ttf':
      return 'font/ttf';
    case '.woff':
      return 'font/woff';
    case '.woff2':
      return 'font/woff2';
    default:
      return 'application/octet-stream';
  }
}

type AssetRegistry = {
  baseUrl: string;
  register: (filePath: string) => string;
  close: () => Promise<void>;
};

async function startLocalAssetServer(): Promise<AssetRegistry> {
  const tokenToPath = new Map<string, string>();
  const pathToToken = new Map<string, string>();

  const server = http.createServer(async (req, res) => {
    try {
      const rawUrl = (req.url ?? '/').split('?')[0];
      const token = rawUrl.replace(/^\/+/, '');
      const filePath = tokenToPath.get(token);
      if (!filePath) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const stat = await fsp.stat(filePath);
      const total = stat.size;
      const mime = contentTypeFor(filePath);
      const rangeHeader = req.headers.range;

      if (rangeHeader) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
        if (!match) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        const start = Math.min(total - 1, Number(match[1]));
        const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Content-Type': mime,
          'Access-Control-Allow-Origin': '*',
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Accept-Ranges': 'bytes',
          'Content-Length': String(total),
          'Content-Type': mime,
          'Access-Control-Allow-Origin': '*',
        });
        fs.createReadStream(filePath).pipe(res);
      }
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind local Remotion asset server');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    register: (filePath: string) => {
      const abs = path.resolve(filePath);
      let token = pathToToken.get(abs);
      if (!token) {
        const ext = path.extname(abs);
        const hash = crypto.createHash('sha1').update(abs).digest('hex').slice(0, 12);
        token = `a-${hash}${ext}`;
        pathToToken.set(abs, token);
        tokenToPath.set(token, abs);
      }
      return `${baseUrl}/${token}`;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function probeMediaDuration(filePath: string, signal?: AbortSignal): Promise<number | undefined> {
  try {
    const { stdout } = await execFileWithAbort(
      env.FFPROBE_PATH,
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        filePath,
      ],
      { signal },
    );
    const val = parseFloat(stdout.trim());
    return Number.isFinite(val) && val > 0 ? val : undefined;
  } catch (err) {
    if (err instanceof RunCancelledError) throw err;
    return undefined;
  }
}

async function normalizeMuxedLoudness(params: {
  rawMp4Path: string;
  outputPath: string;
  signal?: AbortSignal;
}): Promise<void> {
  const { targetLufs, normalizeTruePeakDb, normalizeLra } = QUALITY_SPEC.loudness;
  const measureFilter = `aformat=channel_layouts=stereo,loudnorm=I=${targetLufs}:TP=${normalizeTruePeakDb}:LRA=${normalizeLra}:print_format=json`;
  let measured: MeasuredLoudness | undefined;
  try {
    const { stderr } = await execFileWithAbort(
      env.FFMPEG_PATH,
      ['-hide_banner', '-i', params.rawMp4Path, '-af', measureFilter, '-f', 'null', '-'],
      { maxBuffer: FFMPEG_BUFFER, signal: params.signal },
    );
    measured = parseLoudnormJson(stderr);
  } catch (err) {
    if (err instanceof RunCancelledError) throw err;
    // Fall back to single-pass loudnorm below
  }

  const baseNorm = `aformat=channel_layouts=stereo,loudnorm=I=${targetLufs}:TP=${normalizeTruePeakDb}:LRA=${normalizeLra}`;
  const finalFilter = measured
    ? `${baseNorm}:measured_I=${measured.inputI}:measured_TP=${measured.inputTp}:measured_LRA=${measured.inputLra}:measured_thresh=${measured.inputThresh}:offset=${measured.targetOffset}:linear=true,aresample=${QUALITY_SPEC.audio.sampleRate}`
    : `${baseNorm},aresample=${QUALITY_SPEC.audio.sampleRate}`;

  const partial = `${params.outputPath}.norm.partial.mp4`;
  try {
    await execFileWithAbort(
      env.FFMPEG_PATH,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        params.rawMp4Path,
        '-map',
        '0:v',
        '-map',
        '0:a',
        '-c:v',
        'copy',
        '-af',
        finalFilter,
        '-c:a',
        QUALITY_SPEC.audio.codec,
        '-b:a',
        `${QUALITY_SPEC.audio.bitrateKbps}k`,
        '-ar',
        String(QUALITY_SPEC.audio.sampleRate),
        '-ac',
        '2',
        '-movflags',
        '+faststart',
        partial,
      ],
      { maxBuffer: FFMPEG_BUFFER, signal: params.signal },
    );
    await fsp.rename(partial, params.outputPath);
  } finally {
    await fsp.unlink(partial).catch(() => undefined);
  }
}

/**
 * Commodity Remotion render engine adapter (`1920x1080`, `30fps`, `16:9`).
 * Decouples Stage 5 (`video`) and headless replay from rendering internals.
 */
export async function renderExplainerWithRemotion(
  params: RenderExplainerWithRemotionParams,
): Promise<RenderExplainerWithRemotionResult> {
  const startedAt = Date.now();
  const width = params.width ?? REMOTION_VIDEO_WIDTH;
  const height = params.height ?? REMOTION_VIDEO_HEIGHT;
  const fps = params.fps ?? REMOTION_VIDEO_FPS;
  const tailSeconds = params.tailSeconds ?? END_TAIL_SECONDS;
  const visualSkin = params.visualSkin ?? undefined;
  const palette = resolveExplainerPalette(params.palette, visualSkin);

  await fsp.mkdir(params.workDir, { recursive: true });
  await fsp.mkdir(path.dirname(params.outputPath), { recursive: true });

  const totalFrames = Math.max(
    1,
    params.scenes.reduce((acc, s) => Math.max(acc, s.frameStart + s.frameCount), 0) ||
      Math.round((params.narrationDurationSeconds + tailSeconds) * fps),
  );

  const assetServer = await startLocalAssetServer();
  const rawMp4Path = path.join(params.workDir, `remotion-raw-${Date.now()}.mp4`);

  try {
    // Probe clip durations and map local disk paths to local HTTP URLs
    const resolvedScenes: ExplainerSceneInput[] = await Promise.all(
      params.scenes.map(async (s) => {
        const isVideo = s.visualKind === 'stock-clip' || s.visualKind === 'video-clip';
        const videoFile = s.videoClipPath ?? (isVideo ? s.assetPath : undefined);
        let clipDurationSec = s.clipDurationSec;
        if (isVideo && videoFile) {
          const probedSec = await probeMediaDuration(videoFile);
          if (probedSec !== undefined) {
            clipDurationSec = probedSec;
          }
        }
        const assetUrl = s.assetPath ? assetServer.register(s.assetPath) : undefined;
        const videoClipUrl = videoFile ? assetServer.register(videoFile) : undefined;
        const sceneWords =
          s.words ??
          (params.speechWords?.length
            ? params.speechWords.filter(
                (w) => w.endMs / 1000 >= s.startSec - 0.1 && w.startMs / 1000 <= s.endSec + 0.1,
              )
            : undefined);
        return {
          ...s,
          ...(assetUrl && { assetUrl }),
          ...(videoClipUrl && { videoClipUrl }),
          ...(clipDurationSec !== undefined && { clipDurationSec }),
          ...(sceneWords && sceneWords.length > 0 && { words: sceneWords }),
        };
      }),
    );

    const narrationUrl = assetServer.register(params.narrationAudioPath);

    let bedUrl: string | undefined;
    let bedGainDb = -15;
    let bedSegments: ExplainerBedSegment[] | undefined;
    const usedBedTracks: AudioBedTrack[] = [];

    if (params.chapterBedTracks && params.chapterBedTracks.length > 0) {
      const voiceLufs = await measureIntegratedLufs(params.narrationAudioPath);
      const coalesced: Array<{ startSec: number; endSec: number; track: AudioBedTrack }> = [];
      for (const item of params.chapterBedTracks) {
        const last = coalesced[coalesced.length - 1];
        if (last && path.resolve(last.track.filePath) === path.resolve(item.track.filePath)) {
          last.endSec = Math.max(last.endSec, item.endSec);
        } else {
          coalesced.push({ startSec: item.startSec, endSec: item.endSec, track: item.track });
        }
      }

      const seenTrackPaths = new Set<string>();
      const uniqueGainByPath = new Map<string, number>();
      for (const seg of coalesced) {
        const abs = path.resolve(seg.track.filePath);
        if (!seenTrackPaths.has(abs)) {
          seenTrackPaths.add(abs);
          usedBedTracks.push(seg.track);
          const bedLufs = await measureIntegratedLufs(seg.track.filePath, { cache: true });
          const computed = computeBedGainDb(voiceLufs, bedLufs);
          uniqueGainByPath.set(abs, voiceLufs !== null && bedLufs !== null ? computed : -15);
        }
      }

      const crossfadeSec = 1.5;
      const crossfadeFrames = Math.round(crossfadeSec * fps);
      bedSegments = coalesced.map((seg, idx) => {
        const isFirst = idx === 0;
        const isLast = idx === coalesced.length - 1;
        const startFrame = Math.max(0, Math.round(seg.startSec * fps) - (isFirst ? 0 : Math.round(crossfadeFrames / 2)));
        const rawEndFrame = isLast
          ? totalFrames
          : Math.min(totalFrames, Math.round(seg.endSec * fps) + Math.round(crossfadeFrames / 2));
        const durationInFrames = Math.max(1, rawEndFrame - startFrame);
        return {
          url: assetServer.register(seg.track.filePath),
          startFrame,
          durationInFrames,
          gainDb: uniqueGainByPath.get(path.resolve(seg.track.filePath)) ?? -15,
          ...(isFirst ? {} : { fadeInFrames: crossfadeFrames }),
          ...(isLast ? {} : { fadeOutFrames: crossfadeFrames }),
        };
      });
    } else if (params.bedTracks?.length) {
      usedBedTracks.push(params.bedTracks[0]);
      bedUrl = assetServer.register(usedBedTracks[0].filePath);
      const [voiceLufs, bedLufs] = await Promise.all([
        measureIntegratedLufs(params.narrationAudioPath),
        measureIntegratedLufs(usedBedTracks[0].filePath, { cache: true }),
      ]);
      const computed = computeBedGainDb(voiceLufs, bedLufs);
      bedGainDb = voiceLufs !== null && bedLufs !== null ? computed : -15;
    }

    const sfxCues = await Promise.all(
      (params.sfxCues ?? []).map(async (cue) => {
        const durationSeconds = cue.durationSeconds ?? (await probeMediaDuration(cue.filePath));
        return {
          url: assetServer.register(cue.filePath),
          startFrame: Math.max(0, Math.round((cue.delayMs / 1000) * fps)),
          gainDb: cue.gainDb,
          ...(durationSeconds !== undefined && { durationSeconds }),
        };
      }),
    );

    const primaryFontPath = path.resolve(DATA_DIR, 'fonts', 'Montserrat-ExtraBold.ttf');
    let primaryFontUrl: string | undefined;
    try {
      await fsp.access(primaryFontPath);
      primaryFontUrl = assetServer.register(primaryFontPath);
    } catch {
      primaryFontUrl = undefined;
    }

    const speechWindows = buildSpeechWindows(params.speechWords);
    const captionCues =
      params.captions?.enabled && params.captions.cues.length > 0
        ? buildCaptionCuesForFrames(params.captions.cues, fps)
        : [];

    const inputProps: ExplainerCompositionProps = {
      width,
      height,
      fps,
      durationInFrames: totalFrames,
      palette,
      ...(visualSkin && { visualSkin }),
      scenes: resolvedScenes,
      narrationUrl,
      narrationDurationSec: params.narrationDurationSeconds,
      ...(bedSegments && bedSegments.length > 0
        ? { bedSegments }
        : bedUrl
          ? { bedUrl, bedGainDb }
          : {}),
      ...(sfxCues.length > 0 && { sfxCues }),
      ...(params.silenceWindows?.length && { silenceWindows: params.silenceWindows }),
      ...(speechWindows.length > 0 && { speechWindows }),
      captions: {
        enabled: Boolean(params.captions?.enabled && captionCues.length > 0),
        cues: captionCues,
      },
      ...(primaryFontUrl && { fontUrls: { primary: primaryFontUrl } }),
    };

    if (params.signal?.aborted) {
      throw new RunCancelledError('Remotion render aborted before launch');
    }

    const serveUrl = await getRemotionServeUrl();
    const { cancelSignal, cancel } = makeCancelSignal();
    const browser = await openBrowser('chrome');
    const unregisterAbort = registerAbortCleanup(params.signal, () => {
      cancel();
      void browser.close({ silent: true });
    });

    const envConcurrency = Number(env.REMOTION_CONCURRENCY);
    const resolvedConcurrency =
      params.concurrency && Number.isInteger(params.concurrency) && params.concurrency > 0
        ? params.concurrency
        : Number.isInteger(envConcurrency) && envConcurrency > 0
          ? envConcurrency
          : undefined;

    let lastLoggedBucket = -1;
    try {
      const composition = await selectComposition({
        serveUrl,
        id: REMOTION_COMPOSITION_ID,
        inputProps,
        puppeteerInstance: browser,
      });

      await renderMedia({
        composition: {
          ...composition,
          width,
          height,
          fps,
          durationInFrames: totalFrames,
        },
        serveUrl,
        codec: 'h264',
        outputLocation: rawMp4Path,
        inputProps,
        puppeteerInstance: browser,
        pixelFormat: 'yuv420p',
        colorSpace: 'bt709',
        crf: QUALITY_SPEC.video.crf,
        x264Preset: 'fast',
        audioCodec: 'aac',
        audioBitrate: `${QUALITY_SPEC.audio.bitrateKbps}k`,
        sampleRate: QUALITY_SPEC.audio.sampleRate,
        enforceAudioTrack: true,
        timeoutInMilliseconds: 120_000,
        ...(resolvedConcurrency !== undefined && { concurrency: resolvedConcurrency }),
        cancelSignal,
        onProgress: ({ progress }) => {
          const bucket = Math.floor(progress * 5);
          if (bucket > lastLoggedBucket) {
            lastLoggedBucket = bucket;
            console.log(`[remotion] render ${Math.round(progress * 100)}% (${((Date.now() - startedAt) / 1000).toFixed(1)}s elapsed)`);
          }
          params.onProgress?.(progress);
        },
      });
    } catch (err) {
      if (params.signal?.aborted) {
        throw new RunCancelledError('Remotion render aborted via AbortSignal');
      }
      throw err;
    } finally {
      unregisterAbort();
      await browser.close({ silent: true }).catch(() => undefined);
    }

    if (params.signal?.aborted) {
      throw new RunCancelledError('Remotion render aborted before audio normalization');
    }

    // Two-pass EBU R128 broadcast loudness normalization (-14 LUFS, -1.5 dBTP, 48kHz stereo, +faststart)
    // Copies the H.264 video stream bit-for-bit (-c:v copy) so video render quality is untouched.
    await normalizeMuxedLoudness({
      rawMp4Path,
      outputPath: params.outputPath,
      signal: params.signal,
    });

    const audioProblem = audioTimelineProblem(await probeAudioTimeline(params.outputPath));
    if (audioProblem) {
      throw new NonTransientStageError(`Remotion render audio check failed: ${audioProblem}`);
    }

    const probedClipDurationSecBySceneId: Record<string, number> = {};
    for (const rs of resolvedScenes) {
      if (rs.clipDurationSec !== undefined) {
        probedClipDurationSecBySceneId[rs.sceneId] = rs.clipDurationSec;
      }
    }

    const probedDuration = (await probeMediaDuration(params.outputPath, params.signal)) ?? totalFrames / fps;
    return {
      videoPath: params.outputPath,
      durationSeconds: Number(probedDuration.toFixed(3)),
      frameCount: totalFrames,
      width,
      height,
      fps,
      renderDurationMs: Date.now() - startedAt,
      usedBedTracks,
      ...(Object.keys(probedClipDurationSecBySceneId).length > 0 && { probedClipDurationSecBySceneId }),
    };
  } finally {
    await fsp.unlink(rawMp4Path).catch(() => undefined);
    await assetServer.close().catch(() => undefined);
  }
}
