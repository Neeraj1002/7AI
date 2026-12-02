import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { z } from 'zod';
import { env } from '../config/env';
import { DATA_DIR } from '../config/paths';
import { NonTransientStageError } from './retry-with-backoff';
import { renderProfileFor, type RenderProfile } from '../agents/video-generation/render-profile';
import { chapterSegmentPath, type ChapterSegmentPlan } from '../agents/video-generation/long-render';
import { buildSceneFramingHint, selectFramingMove, type FramingMove } from '../agents/video-generation/framing';
import { buildStyledScenePrompts, type SceneStyle } from '../agents/video-generation/scene-prompts';
import { ProductionPlanSchema, type ProductionPlan } from '../agents/video-generation/plan';
import { STILL_SIZE_LANDSCAPE, STILL_SIZE_PORTRAIT, type StillSize } from '../ai-visuals/sizes';
import type { FactualBaseline } from '../content-evidence/packet';

const exec = promisify(execFile);
const hex = z.string().regex(/^[a-f0-9]{64}$/);
export const VisualDefectSchema = z.object({
  sceneId: z.string().max(80).optional(),
  timestampSeconds: z.number().finite().nonnegative().optional(),
  kind: z.enum(['visual_mismatch', 'continuity', 'composition', 'artifact']),
  reason: z.string().min(1).max(500),
  expectedDetail: z.string().max(300).optional(),
  observedDetail: z.string().max(300).optional(),
  uncertain: z.boolean().optional(),
  requiredVisualConstraints: z.array(z.string().min(1).max(300)).max(4).default([]),
}).strict();
export type VisualDefect = z.infer<typeof VisualDefectSchema>;

const MappingSceneSchema = z.object({
  sceneId: z.string().min(1), chapterIndex: z.number().int().nonnegative(),
  imagePath: z.string().min(1), imageSha256: hex,
  promptSha256: hex, styledPromptSha256: hex,
  sourceSceneId: z.string().min(1), substituted: z.boolean(),
  frameStart: z.number().int().nonnegative(), frameEndExclusive: z.number().int().positive(),
  startSec: z.number().finite().nonnegative(), endSec: z.number().finite().positive(),
  anchor: z.string(),
}).passthrough();
export const SceneMappingSchema = z.object({
  version: z.literal(1), fps: z.number().positive(), scenes: z.array(MappingSceneSchema).min(1).max(300),
}).passthrough();
export type SceneMapping = z.infer<typeof SceneMappingSchema>;

export const RepairReceiptSchema = z.object({
  version: z.literal(1), runId: z.string().min(1), baselineAttempt: z.number().int().positive(),
  repairAttempt: z.number().int().positive(), sceneId: z.string().min(1), chapterIndex: z.number().int().nonnegative(),
  videoKind: z.enum(['short', 'long']).optional(),
  sceneIds: z.array(z.string().min(1)).min(1).max(5).optional(),
  defects: z.array(VisualDefectSchema).min(1).max(5).optional(),
  defectId: z.string().max(128).optional(),
  originalVideoSha256: hex.optional(),
  repairUsed: z.boolean().optional(),
  defect: VisualDefectSchema,
  baseline: z.object({ factualFingerprint: hex, planSha256: hex, mappingSha256: hex,
    voice: z.string(), renderSha256: hex, timingSha256: hex, videoSha256: hex,
    audioSha256: hex, subtitlesSha256: hex, transcriptSha256: hex, chapterSegmentsSha256: hex }).strict(),
  status: z.enum(['intent', 'replacement-ready', 'rendered']),
  replacement: z.object({ path: z.string().min(1), sha256: hex, provider: z.string(), costUsd: z.number().nonnegative() }).strict().optional(),
  replacements: z.array(z.object({ sceneId: z.string().min(1), path: z.string().min(1), sha256: hex, provider: z.string(), costUsd: z.number().nonnegative() }).strict()).optional(),
  videoSha256: hex.optional(),
}).strict();
export type RepairReceipt = z.infer<typeof RepairReceiptSchema>;

export function maxVisualDefectsForKind(videoKind: 'short' | 'long'): number {
  return videoKind === 'long' ? 5 : 3;
}

export function stillSizeForKind(videoKind: 'short' | 'long'): StillSize {
  return videoKind === 'long' ? STILL_SIZE_LANDSCAPE : STILL_SIZE_PORTRAIT;
}

export function stillDimensionsForKind(videoKind: 'short' | 'long'): { width: number; height: number } {
  return videoKind === 'long' ? { width: 1536, height: 1024 } : { width: 1024, height: 1536 };
}

export const sha256Bytes = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const fail = (reason: string): never => { throw new NonTransientStageError(`Visual-only repair unavailable: ${reason}`); };
export function assertUnder(parent: string, child: string): string {
  const resolved = path.resolve(child);
  const rel = path.relative(path.resolve(parent), resolved);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) fail('asset path escapes the run work area');
  return resolved;
}
export async function assertActualUnder(parent: string, child: string): Promise<string> {
  const resolved = assertUnder(parent, child);
  try { assertUnder(await fs.realpath(parent), await fs.realpath(resolved)); }
  catch { return fail('asset symlink or path escapes the run work area'); }
  return resolved;
}
async function bytes(file: string): Promise<Buffer> {
  try {
    const value = await fs.readFile(file);
    if (!value.length) fail(`required baseline asset is empty: ${path.basename(file)}`);
    return value;
  } catch (error) {
    if (error instanceof NonTransientStageError) throw error;
    return fail(`required baseline asset is missing: ${path.basename(file)}`);
  }
}

export function resolveDefects(
  mapping: SceneMapping,
  defects: VisualDefect[],
  maxDefects = 5,
): Array<{ defect: VisualDefect; scene: SceneMapping['scenes'][number] }> {
  if (defects.length < 1 || defects.length > maxDefects) {
    fail(maxDefects === 1 ? 'exactly one located visual defect is required' : `between 1 and ${maxDefects} located visual defects are required`);
  }
  const seenSceneIds = new Set<string>();
  return defects.map((raw) => {
    const parsed = VisualDefectSchema.parse(raw);
    const instructions = [parsed.reason, ...parsed.requiredVisualConstraints].join(' ');
    if (/\b(script|narration|voice|audio|caption|subtitle|wording|fact|claim|quote|year|date)\b|\b\d{3,4}\b/i.test(instructions)) {
      fail('defect may require a factual, narration or timing correction');
    }
    if (!parsed.sceneId && parsed.timestampSeconds === undefined) fail('a scene ID or sampled timestamp is required');
    const byId = parsed.sceneId ? mapping.scenes.find(s => s.sceneId === parsed.sceneId) : undefined;
    const byTime = parsed.timestampSeconds !== undefined
      ? mapping.scenes.find(s => s.startSec <= parsed.timestampSeconds! && parsed.timestampSeconds! < s.endSec) : undefined;
    if (parsed.sceneId && !byId) fail(`unknown scene ID ${parsed.sceneId}`);
    if (parsed.timestampSeconds !== undefined && !byTime) fail('sampled timestamp is outside the mapped scenes');
    if (byId && byTime && byId.sceneId !== byTime.sceneId) fail('scene ID conflicts with sampled timestamp');
    const scene = byId ?? byTime!;
    if (mapping.scenes.filter(s => s.sceneId === scene.sceneId).length !== 1) fail('duplicate scene ID in baseline map');
    if (seenSceneIds.has(scene.sceneId)) fail(`duplicate defect scene ID ${scene.sceneId}`);
    seenSceneIds.add(scene.sceneId);
    if (scene.substituted) fail('moderation-substituted scene is unresolved');
    return { defect: { ...parsed, sceneId: scene.sceneId }, scene };
  });
}

export function resolveDefect(mapping: SceneMapping, defects: VisualDefect[]): { defect: VisualDefect; scene: SceneMapping['scenes'][number] } {
  if (defects.length !== 1) fail('exactly one located visual defect is required');
  return resolveDefects(mapping, defects, 1)[0];
}

export async function inspectImage(file: string, expected: { width: number; height: number }): Promise<string> {
  const data = await bytes(file);
  let width: number; let height: number;
  try {
    const probe = await exec(env.FFPROBE_PATH, ['-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height', '-of', 'json', file]);
    const parsed = JSON.parse(probe.stdout) as { streams?: Array<{ width?: number; height?: number }> };
    width = parsed.streams?.[0]?.width ?? 0; height = parsed.streams?.[0]?.height ?? 0;
    await exec(env.FFMPEG_PATH, ['-v', 'error', '-i', file, '-frames:v', '1', '-f', 'null', '-']);
  } catch { return fail(`image cannot be decoded: ${path.basename(file)}`); }
  if (width !== expected.width || height !== expected.height) fail(`image dimensions changed: ${path.basename(file)}`);
  return sha256Bytes(data);
}

export async function inspectChapterSegment(file: string, expected: { profile: RenderProfile; frames: number }): Promise<void> {
  try {
    const probe = await exec(env.FFPROBE_PATH, ['-v', 'error', '-select_streams', 'v:0', '-count_frames',
      '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'json', file]);
    const parsed = JSON.parse(probe.stdout) as { streams?: Array<{ width?: number; height?: number; nb_read_frames?: string }> };
    const stream = parsed.streams?.[0];
    if (stream?.width !== expected.profile.width || stream.height !== expected.profile.height ||
      Number(stream.nb_read_frames) !== expected.frames) fail(`cached chapter frames or dimensions changed: ${path.basename(file)}`);
    await exec(env.FFMPEG_PATH, ['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-']);
  } catch (error) {
    if (error instanceof NonTransientStageError) throw error;
    fail(`cached chapter cannot be decoded: ${path.basename(file)}`);
  }
}

export type RepairBaselineInput = {
  runId: string; baselineAttempt: number; repairAttempt: number;
  videoKind?: 'short' | 'long';
  previousInput: { factualBaseline?: FactualBaseline; resolvedVoice?: string };
  currentInput: { factualBaseline?: FactualBaseline; resolvedVoice?: string };
  previousOutput: { plan?: ProductionPlan; chapterTimings?: unknown; videoKind?: string;
    frameCount?: number | null; fps?: number; width?: number; height?: number; videoPath?: string };
  defect?: VisualDefect;
  defects?: VisualDefect[];
  rootDir?: string;
  inspect?: typeof inspectImage;
  inspectChapter?: typeof inspectChapterSegment;
  sceneStyle?: SceneStyle;
};
export type PreparedRepair = { receipt: RepairReceipt; mapping: SceneMapping; outputDir: string;
  audioPath: string; subtitlesPath: string; transcriptPath: string; receiptPath: string;
  ffmpegArgsPath?: string;
  unchangedChapters: Array<{ path: string; sha256: string; frames: number }> };

export function buildLongRepairChapterPlans(params: {
  mapping: SceneMapping;
  plan: ProductionPlan;
}): ChapterSegmentPlan[] {
  const chapterIndexes = [...new Set(params.mapping.scenes.map(s => s.chapterIndex))];
  const chapterCount = chapterIndexes.length;
  let prevMove: FramingMove | undefined;
  const moveByScene = new Map<number, FramingMove>();
  const hintByScene = new Map<number, ReturnType<typeof buildSceneFramingHint>>();
  for (let i = 0; i < params.mapping.scenes.length; i += 1) {
    const hint = buildSceneFramingHint({
      sceneMeaning: params.plan.sceneMeanings?.scenes[i],
      sceneRequirement: params.plan.sceneRequirements?.[i],
      editorialCard: params.plan.editorialCards?.[i],
    });
    const move = selectFramingMove(i, hint, prevMove);
    prevMove = move;
    hintByScene.set(i, hint);
    moveByScene.set(i, move);
  }
  return chapterIndexes.map((chapterIndex, pos) => ({
    chapterIndex,
    transitionIn: pos > 0 ? (params.plan.chapterTransitions?.[pos] ?? 'dip-to-black') : 'hard-cut',
    transitionOut: pos < chapterCount - 1 ? (params.plan.chapterTransitions?.[pos + 1] ?? 'dip-to-black') : 'hard-cut',
    scenes: params.mapping.scenes.flatMap((mapped, sceneIndex) => {
      if (mapped.chapterIndex !== chapterIndex) return [];
      const focalBox = params.plan.focalBoxes?.[sceneIndex] ?? undefined;
      return [{
        sceneIndex,
        imagePath: mapped.imagePath,
        imageSha256: mapped.imageSha256,
        frames: mapped.frameEndExclusive - mapped.frameStart,
        move: moveByScene.get(sceneIndex),
        framingHint: hintByScene.get(sceneIndex),
        ...(focalBox && { focalBox }),
        visualKind: params.plan.longScenes?.[sceneIndex]?.visualKind ?? 'ai-still',
        harmonizeEditorial: params.plan.visualSource === 'hybrid',
      }];
    }),
  }));
}

export async function prepareVisualRepair(input: RepairBaselineInput): Promise<PreparedRepair> {
  if (input.repairAttempt <= input.baselineAttempt || input.repairAttempt > input.baselineAttempt + 2) fail('repair exceeds the bounded revision attempt window');
  const former = input.previousInput.factualBaseline;
  const current = input.currentInput.factualBaseline;
  if (!former || !current || former.fingerprint !== current.fingerprint) return fail('evidence or approved script fingerprint changed or is missing');
  const voice = input.currentInput.resolvedVoice;
  if (!voice || input.previousInput.resolvedVoice !== voice) return fail('resolved voice changed or is missing');
  const plan = input.previousOutput.plan;
  const videoKind: 'short' | 'long' = input.videoKind ?? (input.previousOutput.videoKind === 'long' ? 'long' : plan?.longScenes?.length ? 'long' : 'short');
  const isLong = videoKind === 'long';
  if (isLong) {
    if (input.previousOutput.videoKind !== 'long' || !plan || plan.visualSource !== 'ai-stills' || !plan.longScenes?.length) return fail('baseline is not a long-form AI-stills render');
    if (!ProductionPlanSchema.safeParse(plan).success || !plan.sceneMeanings) return fail('baseline lacks a valid stable scene contract');
  } else {
    if (!plan || (plan.visualSource !== 'ai-stills' && plan.visualSource !== 'hybrid') || !(plan.stillScenePrompts?.length ?? 0)) return fail('baseline is not a short AI-stills render');
    if (plan.shortScenes?.some(s => s.visualKind === 'stock-clip') || plan.editorialCards?.some(c => c && c.kind !== 'place-date-lower-third')) {
      return fail('baseline contains non-still segments unsupported by targeted visual repair');
    }
    if (!ProductionPlanSchema.safeParse(plan).success) return fail('baseline lacks a valid stable scene contract');
  }
  const inputDefects = input.defects ?? (input.defect ? [input.defect] : []);
  const maxDefects = maxVisualDefectsForKind(videoKind);
  const planPrompts = isLong ? plan.longScenes!.map(s => s.prompt) : plan.stillScenePrompts!;
  const styledPrompts = buildStyledScenePrompts(planPrompts, input.sceneStyle ?? {});
  const outputDir = path.resolve(input.rootDir ?? path.join(DATA_DIR, 'videos'), input.runId);
  const mappingPath = path.join(outputDir, `${input.baselineAttempt}.scene-mapping.json`);
  let mapping: SceneMapping;
  try { mapping = SceneMappingSchema.parse(JSON.parse((await bytes(mappingPath)).toString('utf8'))); }
  catch { return fail('Task 3 scene mapping is absent or invalid'); }
  if (mapping.scenes.length !== planPrompts.length) fail('scene mapping no longer matches the plan');
  if (new Set(mapping.scenes.map(s => s.sceneId)).size !== mapping.scenes.length) fail('baseline mapping has duplicate scene IDs');
  const resolved = resolveDefects(mapping, inputDefects, maxDefects);
  for (const { scene } of resolved) {
    if (isLong && plan.sceneMeanings?.scenes?.[mapping.scenes.indexOf(scene)]?.sceneId !== scene.sceneId) fail('scene ID no longer matches the approved plan');
  }
  const primary = resolved[0];
  const profile = renderProfileFor(videoKind);
  if (isLong) {
    if (mapping.fps !== profile.fps || input.previousOutput.fps !== profile.fps ||
      input.previousOutput.width !== profile.width || input.previousOutput.height !== profile.height) fail('render profile changed');
  } else {
    if (mapping.fps !== profile.fps ||
      (input.previousOutput.fps !== undefined && input.previousOutput.fps !== profile.fps) ||
      (input.previousOutput.width !== undefined && input.previousOutput.width !== profile.width) ||
      (input.previousOutput.height !== undefined && input.previousOutput.height !== profile.height)) fail('render profile changed');
  }
  let lastFrame = 0;
  for (const [i, mapped] of mapping.scenes.entries()) {
    if (mapped.frameStart !== lastFrame || mapped.frameEndExclusive <= mapped.frameStart ||
      (isLong && (mapped.chapterIndex !== plan.longScenes![i].chapterIndex || mapped.anchor !== plan.longScenes![i].words)) ||
      mapped.promptSha256 !== sha256Bytes(planPrompts[i]) ||
      mapped.styledPromptSha256 !== sha256Bytes(styledPrompts[i])) fail('baseline scene timing, style or prompt is incompatible');
    lastFrame = mapped.frameEndExclusive;
  }
  if (isLong && input.previousOutput.frameCount !== lastFrame) fail('baseline frame total changed');
  const baselineVideo = input.previousOutput.videoPath;
  if (!baselineVideo || await assertActualUnder(input.rootDir ?? DATA_DIR, baselineVideo) !== path.join(outputDir, `${input.baselineAttempt}.mp4`)) {
    return fail('completed baseline video path is missing or unexpected');
  }
  const videoSha256 = sha256Bytes(await bytes(baselineVideo));
  const inspect = input.inspect ?? inspectImage;
  const imgDims = stillDimensionsForKind(videoKind);
  for (const mapped of mapping.scenes) {
    const p = await assertActualUnder(input.rootDir ?? DATA_DIR, mapped.imagePath);
    const hash = await inspect(p, imgDims);
    if (hash !== mapped.imageSha256) fail(`baseline image changed: ${mapped.sceneId}`);
  }
  const unchangedChapters: PreparedRepair['unchangedChapters'] = [];
  if (isLong) {
    const repairedChapters = new Set(resolved.map(r => r.scene.chapterIndex));
    const fullChapterPlans = buildLongRepairChapterPlans({ mapping, plan });
    const segmentsDir = path.join(outputDir, 'work', 'segments');
    for (const fullChapter of fullChapterPlans) {
      const chapterIndex = fullChapter.chapterIndex;
      if (repairedChapters.has(chapterIndex)) continue;
      const bareChapter: ChapterSegmentPlan = {
        chapterIndex,
        scenes: fullChapter.scenes.map(({ sceneIndex, imagePath, imageSha256, frames }) => ({
          sceneIndex, imagePath, imageSha256, frames,
        })),
      };
      const fullPath = chapterSegmentPath(fullChapter, segmentsDir, profile);
      const barePath = chapterSegmentPath(bareChapter, segmentsDir, profile);
      let segmentPath = fullPath;
      try {
        await fs.lstat(fullPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        try {
          await fs.lstat(barePath);
          segmentPath = barePath;
        } catch (bareError) {
          if ((bareError as NodeJS.ErrnoException).code === 'ENOENT') fail(`cached unchanged chapter is missing: ${chapterIndex}`);
          throw bareError;
        }
      }
      const safePath = await assertActualUnder(input.rootDir ?? DATA_DIR, segmentPath);
      const sha256 = sha256Bytes(await bytes(safePath));
      const chapterFrames = fullChapter.scenes.reduce((total, item) => total + item.frames, 0);
      await (input.inspectChapter ?? inspectChapterSegment)(safePath, {
        profile, frames: chapterFrames });
      unchangedChapters.push({ path: safePath, sha256, frames: chapterFrames });
    }
  }
  const audioPath = isLong ? path.join(outputDir, 'work', `mixed-${input.baselineAttempt}.m4a`) : baselineVideo;
  const assPath = path.join(outputDir, `${input.baselineAttempt}.ass`);
  const hasAss = !isLong && await fs.lstat(assPath).then(() => true).catch(() => false);
  const subtitlesPath = isLong ? path.join(outputDir, `${input.baselineAttempt}.srt`) : (hasAss ? assPath : '');
  const transcriptPath = path.join(outputDir, `${input.baselineAttempt}.transcript.json`);
  const ffmpegArgsPath = !isLong ? path.join(outputDir, `${input.baselineAttempt}.ffmpeg-args.json`) : undefined;
  const audioSha256 = isLong ? sha256Bytes(await bytes(audioPath)) : videoSha256;
  const subtitlesSha256 = subtitlesPath ? sha256Bytes(await bytes(subtitlesPath)) : sha256Bytes('');
  const transcriptSha256 = sha256Bytes(await bytes(transcriptPath));
  const defectId = sha256Bytes(JSON.stringify({
    originalVideoSha256: videoSha256,
    ...(resolved.length === 1
      ? { sceneId: primary.scene.sceneId, kind: primary.defect.kind, timestampSeconds: primary.defect.timestampSeconds ?? null }
      : { defects: resolved.map(r => ({ sceneId: r.scene.sceneId, kind: r.defect.kind, timestampSeconds: r.defect.timestampSeconds ?? null })) }),
  }));
  const receipt: RepairReceipt = {
    version: 1, runId: input.runId, baselineAttempt: input.baselineAttempt,
    repairAttempt: input.repairAttempt, sceneId: primary.scene.sceneId, chapterIndex: primary.scene.chapterIndex,
    ...(resolved.length > 1 || !isLong ? { videoKind, sceneIds: resolved.map(r => r.scene.sceneId), defects: resolved.map(r => r.defect) } : {}),
    defectId,
    originalVideoSha256: videoSha256,
    repairUsed: true,
    defect: primary.defect,
    baseline: { factualFingerprint: current.fingerprint, planSha256: sha256Bytes(JSON.stringify(plan)),
      mappingSha256: sha256Bytes(await bytes(mappingPath)), voice,
      renderSha256: sha256Bytes(JSON.stringify(profile)), videoSha256,
      timingSha256: sha256Bytes(JSON.stringify({ scenes: mapping.scenes.map(s => [s.sceneId, s.frameStart, s.frameEndExclusive]),
        chapters: input.previousOutput.chapterTimings })), audioSha256, subtitlesSha256, transcriptSha256,
      chapterSegmentsSha256: sha256Bytes(JSON.stringify(unchangedChapters.map(({ path: segmentPath, sha256, frames }) =>
        [segmentPath, sha256, frames]))) },
    status: 'intent',
  };
  return { receipt, mapping, outputDir, audioPath, subtitlesPath, transcriptPath, unchangedChapters,
    ...(ffmpegArgsPath && { ffmpegArgsPath }),
    receiptPath: path.join(outputDir, 'work', `repair-${input.repairAttempt}.json`) };
}

export function hasUsedLocalRepair(stageOutputs: Array<{ visualRepairReceipt?: unknown } | null | undefined>): boolean {
  return stageOutputs.some((out) => {
    const parsed = RepairReceiptSchema.safeParse(out?.visualRepairReceipt);
    return parsed.success && (parsed.data.repairUsed === true || parsed.data.status === 'rendered' || parsed.data.status === 'replacement-ready');
  });
}

export async function saveRepairReceipt(file: string, receipt: RepairReceipt): Promise<void> {
  const value = RepairReceiptSchema.parse(receipt);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.partial`;
  await fs.writeFile(temp, JSON.stringify(value, null, 2), { flag: 'wx' });
  await fs.rename(temp, file);
}
export async function recoverRepairReceipt(file: string, intent: RepairReceipt): Promise<RepairReceipt> {
  let raw: string;
  try { raw = await fs.readFile(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return intent;
    return fail('stored repair receipt cannot be read');
  }
  const parsed = RepairReceiptSchema.safeParse((() => {
    try { return JSON.parse(raw) as unknown; } catch { return undefined; }
  })());
  if (!parsed.success) return fail('stored repair receipt is corrupt or incompatible');
  const saved = parsed.data;
  if (!isDeepStrictEqual({ ...saved, status: 'intent', replacement: undefined, replacements: undefined, videoSha256: undefined },
      { ...intent, status: 'intent', replacement: undefined, replacements: undefined, videoSha256: undefined })) {
    return fail('stored repair receipt does not match the current baseline');
  }
  return saved;
}
