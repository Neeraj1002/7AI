import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { router, publicProcedure } from '../trpc';
import {
  listActiveChannelsByTenant,
  findChannelById,
  updateChannel,
  updateChannelBrandAssets,
  updateChannelApprovalGateConfig,
  archiveChannel,
} from '../../models/repositories/channel.repository';
import { listRuns, updatePipelineRun } from '../../models/repositories/pipeline-run.repository';
import { hasPendingApproval, resolvePendingApproval } from '../../notifications';
import type { Context } from '../trpc';
import { PrivacyStatusSchema } from '../../agents/publishing';
import { listPlaylistsViaProvider } from '../../agents/publishing/youtube-client';
import { env } from '../../config/env';
import { deleteForChannel, findByChannel } from '../../models/repositories/agent-credential.repository';
import { buildYoutubeConnectUrl } from '../../manage-channels/youtube-oauth-connect';
import { canResolveGate } from '../../run-pipeline/gate-ownership';
import { loadChannelBudgetView, validateBudgetOverride, budgetDilutionWarning, NoBudgetConfiguredError } from '../../run-pipeline/budget-gate';
import { createChannelWithCapCheck, ChannelCapExceededError } from '../../manage-channels/channel-cap';
import { CreateChannelInputSchema } from '../../types';
import type { Channel } from '../../types';
import { ChannelProfileDataSchema, resolveChannelConfig, type ChannelProfileData } from '../../channel-profile';
import {
  ART_STYLE_KEYS,
  STYLE_TWIST_MAX,
  compileVisualStylePrompts,
  visualPresetsCatalog,
} from '../../channel-profile/visual-presets';
import { VISUAL_SKIN_KEYS } from '../../motion-diagrams/skins';
import { DEFAULT_YOUTUBE_CATEGORY_ID, YOUTUBE_CATEGORIES } from '../../long-form/youtube-categories';
import { PostgresChannelMemoryStore } from '../../channel-memory/store';
import { toChannelMemorySummary } from '../../channel-memory/summary';
import type { VisualSource } from '../../agents/video-generation/plan';
import { DIRECTION_PRESETS, DIRECTION_PART_KEYS, DIRECTION_PART_LABELS } from '../../channel-direction/presets';
import { profileDirectionWarnings } from '../../channel-direction/warnings';
import { CONTENT_FORMATS, findFormat, type ContentFormat } from '../../formats/manifest';
import {
  insertProfileVersion,
  findActiveProfileForChannel,
  findActiveProfileDataByChannelIds,
  listProfileVersionsForChannel,
} from '../../models/repositories/channel-profile-version.repository';

// Sprint 4 Task 1: tenant-scoped read access (any member of the tenant), same
// rule as channels.get. Another tenant's channel reads as NOT_FOUND.
async function loadReadableChannel(channelId: string, ctx: Context): Promise<Channel> {
  const channel = await findChannelById(channelId);
  if (!channel || channel.tenantId !== ctx.tenantId) {
    throw new TRPCError({ code: 'NOT_FOUND', message: `Channel ${channelId} not found` });
  }
  return channel;
}

// Sprint 3 Task 6 (N2) — a plain existence check against Task 5's
// agent_credentials table, not a validity check (a revoked-but-still-present
// token is Task 5's own failure-handling concern, surfaced at publish/poll
// time, not here). Shared by list/get/create so all three report the exact
// same derived field the same way.
// `defaultVoice` keeps its old name so installed app builds keep working, but its value comes from the
// channel's active profile (audio.defaultVoice, else the platform default), never from a Channel column.
// Sprint 7 Task 8: also exposes `defaultVisualSource`, `defaultAudioLayer`, and `defaultShortLength`
// from `resolveChannelConfig({ profile })` so New brief pre-selects channel defaults directly.
async function withHasYoutubeCredential(
  channel: Channel,
  profile: ChannelProfileData | null,
): Promise<
  Channel & {
    hasYoutubeCredential: boolean;
    youtubeNeedsReconnect: boolean;
    defaultVoice: string;
    defaultVisualSource: VisualSource | null;
    defaultAudioLayer: string | null;
    defaultShortLength: number;
  }
> {
  const credential = await findByChannel(channel.id);
  const config = resolveChannelConfig({ profile });
  return {
    ...channel,
    defaultVoice: config.audioDefaultVoice,
    defaultVisualSource: config.visualDefaultSource,
    defaultAudioLayer: config.audioDefaultMoodTag,
    defaultShortLength: config.targetSeconds,
    hasYoutubeCredential: credential !== null,
    // Bugs Task 12 (R13): the credential exists but Google rejected it (invalid_grant) - show "Reconnect needed".
    youtubeNeedsReconnect: credential !== null && Boolean(channel.brandAssets.youtubeAuthError),
  };
}

// Sprint 3 Task 8 — shared by update/archive: NOT_FOUND for a missing channel
// or one on another tenant (never leak existence), FORBIDDEN unless the caller
// passes canResolveGate. Archived-channel handling stays with each caller.
async function loadManageableChannel(
  channelId: string,
  ctx: Context,
  options: { allowArchived?: boolean } = {},
): Promise<Channel> {
  const channel = await findChannelById(channelId);
  if (!channel || channel.tenantId !== ctx.tenantId) {
    throw new TRPCError({ code: 'NOT_FOUND', message: `Channel ${channelId} not found` });
  }
  if (!canResolveGate(ctx, channel)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: `You are not allowed to manage channel ${channelId}` });
  }
  if (!channel.isActive && !options.allowArchived) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `Channel ${channelId} is archived` });
  }
  return channel;
}

export const channelsRouter = router({
  directionPresets: publicProcedure.query(() =>
    DIRECTION_PRESETS.map((preset) => ({
      key: preset.key,
      version: preset.version,
      label: preset.label,
      summary: preset.summary,
      parts: DIRECTION_PART_KEYS.flatMap((key) =>
        preset.parts[key] ? [{ key, label: DIRECTION_PART_LABELS[key], text: preset.parts[key] }] : [],
      ),
    })),
  ),
  // Path B P4-T3: the 2-axis Visual Style Composer's reference data (mirrors directionPresets): the 5 VisualSkins with
  // their swatches, the Art Mediums (plus 'custom') and the starter recipes. Plain reference data, any session.
  visualPresets: publicProcedure.query(() => visualPresetsCatalog()),

  // Path B P4-T3: the composer's live preview. Pure text compilation, no model call ($0.00); the same function the
  // resolver runs at production time, so the preview is exactly what the image/video models will read.
  compileVisualStyle: publicProcedure
    .input(
      z.object({
        visualSkin: z.enum(VISUAL_SKIN_KEYS).optional(),
        artStyle: z.enum(ART_STYLE_KEYS),
        styleTwist: z.string().max(STYLE_TWIST_MAX).optional(),
        customStylePrompt: z.string().max(4000).optional(),
        customNegativePrompt: z.string().max(4000).optional(),
      }),
    )
    .query(({ input }) => compileVisualStylePrompts(input)),

  // Path B P4-T3: human YouTube category names for the settings picker; the profile still stores the numeric id.
  youtubeCategories: publicProcedure.query(() => ({
    defaultId: DEFAULT_YOUTUBE_CATEGORY_ID,
    categories: YOUTUBE_CATEGORIES.map((c) => ({ ...c })),
  })),

  // Path B P4-T3: read-only "What This Channel Learned". Tenant-scoped like getActiveProfile; a channel with no memory
  // row yet (0 analyzed episodes) returns the empty summary, never an error.
  getMemorySummary: publicProcedure
    .input(z.object({ channelId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const channel = await loadReadableChannel(input.channelId, ctx);
      const memory = await new PostgresChannelMemoryStore().load(channel.id);
      return toChannelMemorySummary(memory);
    }),

  // GET /channels — Channel switcher (Task 2), wired from day one even with
  // a single channel active (MOBILE_APP_DESIGN.md Section 4).
  // Sprint 3 Task 1 (J3) — the real signed-in session's tenant, never
  // MVP_TENANT_ID.
  list: publicProcedure.query(async ({ ctx }) => {
    const channels = await listActiveChannelsByTenant(ctx.tenantId);
    const profiles = await findActiveProfileDataByChannelIds(channels.map((c) => c.id));
    return Promise.all(channels.map((c) => withHasYoutubeCredential(c, profiles.get(c.id) ?? null)));
  }),

  // GET /channels/:id — Sprint 3 Task 6 (N2). Same tenant-scoping as list —
  // a channel belonging to a different tenant reports NOT_FOUND, never leaks
  // its existence. Read access is tenant-wide (any signed-in member of the
  // tenant), not owner-only — matches list's existing behavior; ownership
  // only gates *mutating* a channel (create/connect/disconnect/gates).
  get: publicProcedure
    .input(z.object({ channelId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const channel = await findChannelById(input.channelId);
      if (!channel || channel.tenantId !== ctx.tenantId) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `Channel ${input.channelId} not found` });
      }
      const profiles = await findActiveProfileDataByChannelIds([channel.id]);
      return withHasYoutubeCredential(channel, profiles.get(channel.id) ?? null);
    }),

  // Sprint 4 Task 6: the static format list for the brief form's picker. Plain
  // reference data, so any valid session may read it.
  // Sprint 4 Task 9 (R1b): without input, every format as before (each now with videoKind). With
  // channelId, only the formats in that channel's active profile, in the profile's order (an empty
  // or missing list gives []). videoKind, when sent, filters after that. Freeform is not an entry:
  // it is "no formatKey" and the app adds it itself.
  listFormats: publicProcedure
    .input(
      z
        .object({ channelId: z.string().uuid().optional(), videoKind: z.enum(['short', 'long']).optional() })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      let formats: ContentFormat[] = CONTENT_FORMATS;
      if (input?.channelId) {
        const channel = await loadReadableChannel(input.channelId, ctx);
        const offered = (await findActiveProfileForChannel(channel.id))?.data.offeredFormatKeys ?? [];
        formats = offered.flatMap((key) => {
          const format = findFormat(key);
          return format ? [format] : [];
        });
      }
      return input?.videoKind ? formats.filter((f) => f.videoKind === input.videoKind) : formats;
    }),

  // Sprint 4 Task 1 (R2): channel profile versions. Creating one is a
  // channel-management action, so it is ownership-checked like connecting
  // YouTube (loadManageableChannel = canResolveGate). The new version becomes
  // the channel active one in the same transaction. Bad `data` is a
  // BAD_REQUEST with Zod's own message, before anything is written.
  createProfileVersion: publicProcedure
    .input(z.object({ channelId: z.string().uuid(), data: z.unknown() }))
    .mutation(async ({ input, ctx }) => {
      const channel = await loadManageableChannel(input.channelId, ctx);
      const parsed = ChannelProfileDataSchema.safeParse(input.data);
      if (!parsed.success) {
        const detail = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
          .join('; ');
        throw new TRPCError({ code: 'BAD_REQUEST', message: `Invalid channel profile: ${detail}` });
      }
      const saved = await insertProfileVersion({
        channelId: channel.id,
        data: parsed.data,
        createdByUserId: ctx.userId ?? null,
      });
      return { ...saved, warnings: profileDirectionWarnings(parsed.data) };
    }),

  // null when the channel has never had a profile: a valid, expected state.
  getActiveProfile: publicProcedure
    .input(z.object({ channelId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const channel = await loadReadableChannel(input.channelId, ctx);
      return findActiveProfileForChannel(channel.id);
    }),

  // Newest first.
  listProfileVersions: publicProcedure
    .input(z.object({ channelId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const channel = await loadReadableChannel(input.channelId, ctx);
      return listProfileVersionsForChannel(channel.id);
    }),

  // POST /channels — Sprint 3 Task 6 (N1). tenantId is never client-supplied
  // (taken from ctx.tenantId, same "never trust a client-supplied tenant id"
  // posture this sprint's auth work establishes everywhere else — J3,
  // runs.ts's ownership checks). ownerUserId defaults to the creating user
  // (ctx.userId) — the creating user owns what they create, per Task 2's own
  // "owner at creation time" note; the ops/script fallback (ctx.userId ===
  // null) leaves it unset, correctly degrading to "any owner-role user on
  // the tenant" per Channel's own documented null-owner behavior.
  create: publicProcedure
    .input(CreateChannelInputSchema.omit({ tenantId: true, ownerUserId: true }))
    .mutation(async ({ input, ctx }) => {
      try {
        const channel = await createChannelWithCapCheck({
          ...input,
          tenantId: ctx.tenantId,
          ownerUserId: ctx.userId ?? undefined,
        });
        // Bugs Closure R1 (D4) — a new active channel dilutes the others; warn, never block.
        const budgetWarning = await loadChannelBudgetView(ctx.tenantId, channel.platform)
          .then(budgetDilutionWarning)
          .catch(() => null);
        if (budgetWarning) console.warn(`[channels.create] tenant ${ctx.tenantId}: ${budgetWarning}`);
        return { ...(await withHasYoutubeCredential(channel, null)), budgetWarning };
      } catch (error) {
        if (error instanceof ChannelCapExceededError) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
        }
        throw error;
      }
    }),

  // GET /channels/:id/youtube/connect — Sprint 3 Task 5 (M2). Returns the
  // real Google consent URL for the app to open; the app itself calls this
  // as a normal authenticated request (this endpoint's own auth header),
  // then navigates the browser/webview to the *returned* Google URL, which
  // needs no header of ours at all. Ownership-checked via canResolveGate —
  // the exact same rule Task 2 (K1) established for gate resolution:
  // connecting a credential is at least as sensitive an action on a
  // channel as resolving one of its gates.
  getYoutubeConnectUrl: publicProcedure
    .input(z.object({ channelId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const channel = await findChannelById(input.channelId);
      if (!channel) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `Channel ${input.channelId} not found` });
      }
      if (!canResolveGate(ctx, channel)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: `You are not allowed to manage channel ${input.channelId}` });
      }
      if (!channel.isActive) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: `Channel ${input.channelId} is archived` });
      }
      if (!ctx.userId) {
        // The ops/script fallback has no real userId to bind the OAuth
        // state to — connecting a channel's real YouTube credential is a
        // real-user action, not something the ops token should trigger.
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Connecting a YouTube channel requires a real signed-in session' });
      }
      const authUrl = buildYoutubeConnectUrl({ channelId: channel.id, userId: ctx.userId });
      return { authUrl };
    }),

  // DELETE /channels/:id/youtube/connection — the design doc's own "a
  // clear disconnect path in the app" requirement, which did not exist in
  // any form before this task. Same ownership check as connecting.
  disconnectYoutube: publicProcedure
    .input(z.object({ channelId: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const channel = await findChannelById(input.channelId);
      if (!channel) {
        throw new TRPCError({ code: 'NOT_FOUND', message: `Channel ${input.channelId} not found` });
      }
      if (!canResolveGate(ctx, channel)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: `You are not allowed to manage channel ${input.channelId}` });
      }
      await deleteForChannel(channel.id);
      return { disconnected: true };
    }),

  // POST /channels.update — Sprint 3 Task 8 (R2). Same ownership check as
  // disconnectYoutube/getYoutubeConnectUrl; a channel on another tenant reads
  // as NOT_FOUND. Archived channels are rejected (R3 makes archiving
  // one-way). NOTE (product question, not decided here): every pipeline stage
  // re-reads the channel at execution time, so a niche edit affects the
  // not-yet-executed stages of runs already in progress.
  update: publicProcedure
    .input(
      z.object({
        channelId: z.string().uuid(),
        name: z.string().min(1).optional(),
        nicheDescription: z.string().min(1).optional(),
        defaultPrivacyStatus: PrivacyStatusSchema.optional(),
        captionsEnabled: z.boolean().optional(),
        budgetOverrideUsd: z.number().positive().multipleOf(0.01).nullable().optional(),
        // Sprint 3 Task 9 (R2) — Gate 1/Gate 2 toggles. Gate 1 has no
        // constraint (a founder can always choose to skip Gate 1 review);
        // Gate 2 does — see the invariant check below.
        gate1Enabled: z.boolean().optional(),
        gate2Enabled: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const channel = await loadManageableChannel(input.channelId, ctx);
      // Sprint 3 Task 9 (R2) — the invariant "gate2Enabled:false requires
      // defaultPrivacyStatus 'private'" must hold at rest, not just at the
      // instant gate2Enabled is set: computed against whichever value(s) this
      // call actually changes, falling back to the channel's current value
      // for whichever one it doesn't — so this also catches a call that
      // changes defaultPrivacyStatus away from 'private' while gate2Enabled
      // is already false from an earlier call, not just a call that sets
      // gate2Enabled:false directly.
      const effectiveGate2Enabled = input.gate2Enabled ?? channel.approvalGateConfig.gate2Enabled;
      const effectivePrivacyStatus = input.defaultPrivacyStatus ?? channel.defaultPrivacyStatus;
      if ((input.gate2Enabled !== undefined || input.defaultPrivacyStatus !== undefined) &&
        !effectiveGate2Enabled && effectivePrivacyStatus !== 'private') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: "gate2Enabled can only be false when defaultPrivacyStatus is 'private'",
        });
      }
      // Bugs Closure R1 (F9) — refuse an override that would silently leave
      // other active channels with a $0 share (or exceeds the weekly pool).
      if (typeof input.budgetOverrideUsd === 'number') {
        // No AgentQuota row means the gate itself will refuse; nothing to validate against.
        const view = await loadChannelBudgetView(channel.tenantId, channel.platform).catch((error) => {
          if (error instanceof NoBudgetConfiguredError) return null;
          throw error;
        });
        const verdict = view
          ? validateBudgetOverride({
              poolCeilingUsd: view.poolCeilingUsd,
              channelId: channel.id,
              newOverrideUsd: input.budgetOverrideUsd,
              channels: view.channels,
            })
          : { ok: true as const };
        if (!verdict.ok) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: verdict.message });
        }
      }
      let updated = await updateChannel(channel.id, {
        name: input.name,
        nicheDescription: input.nicheDescription,
        defaultPrivacyStatus: input.defaultPrivacyStatus,
        budgetOverrideUsd: input.budgetOverrideUsd !== undefined ? input.budgetOverrideUsd?.toString() ?? null : undefined,
      });
      // brandAssets is a shared JSON column (R3 also writes watermarkUrl into
      // it) — routed through the merge helper, never a direct column write,
      // so this can never clobber whatever the other feature stored there.
      if (input.captionsEnabled !== undefined) {
        updated = await updateChannelBrandAssets(channel.id, { captionsEnabled: input.captionsEnabled });
      }
      if (input.gate1Enabled !== undefined || input.gate2Enabled !== undefined) {
        const gatePatch: Partial<Channel['approvalGateConfig']> = {};
        if (input.gate1Enabled !== undefined) gatePatch.gate1Enabled = input.gate1Enabled;
        if (input.gate2Enabled !== undefined) gatePatch.gate2Enabled = input.gate2Enabled;
        updated = await updateChannelApprovalGateConfig(channel.id, gatePatch);
      }
      const profiles = await findActiveProfileDataByChannelIds([updated.id]);
      return withHasYoutubeCredential(updated, profiles.get(updated.id) ?? null);
    }),
  // POST /channels.archive — Sprint 3 Task 8 (R3). One-way soft delete: no
  // restore path by design. Steps run in order, each independently safe to
  // redo, so a crash midway is recovered by simply calling archive again
  // (already-archived channels skip straight to the sweep for that reason —
  // it only ever touches runs still in a non-terminal status).
  archive: publicProcedure
    .input(z.object({ channelId: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const channel = await loadManageableChannel(input.channelId, ctx, { allowArchived: true });
      const alreadyArchived = !channel.isActive;

      if (!alreadyArchived) {
        await archiveChannel(channel.id);
      }
      await deleteForChannel(channel.id);

      // A run sitting at a gate right now is released through the existing
      // reject path (sets status 'failed', lastError "Rejected at Gate N:
      // Channel deleted" — that template is the reject handler's own, not
      // special-cased here). Anything else non-terminal (mid automated
      // stage) is failed directly with the literal 'Channel deleted'.
      const inFlight = await listRuns({
        channelId: channel.id,
        statuses: ['pending', 'running', 'paused_angle', 'paused_gate1', 'paused_gate2'],
      });
      let cancelled = 0;
      for (const run of inFlight) {
        if (hasPendingApproval(run.id)) {
          resolvePendingApproval(run.id, { reply: 'reject Channel deleted', userId: ctx.userId });
        } else {
          await updatePipelineRun(run.id, { status: 'failed', lastError: 'Channel deleted' });
        }
        cancelled += 1;
      }
      return { archived: true, alreadyArchived, cancelledRuns: cancelled };
    }),
  listPlaylists: publicProcedure
    .input(z.object({ channelId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const channel = await loadReadableChannel(input.channelId, ctx);
      if (env.YOUTUBE_STUB === '1') {
        return { playlists: [] as Array<{ id: string; title: string }>, scopeMissing: false };
      }
      try {
        const playlists = await listPlaylistsViaProvider({ channelId: channel.id });
        return { playlists, scopeMissing: false };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const status = (err as { status?: number; response?: { status?: number } })?.status ??
          (err as { response?: { status?: number } })?.response?.status;
        if (
          status === 401 ||
          status === 403 ||
          /insufficientPermissions|insufficient authentication scopes|not connected|oauth|invalid_grant|403/i.test(msg)
        ) {
          return { playlists: [] as Array<{ id: string; title: string }>, scopeMissing: true };
        }
        throw err;
      }
    }),
});
