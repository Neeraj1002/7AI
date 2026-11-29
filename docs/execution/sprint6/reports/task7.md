# Task 7 Report — Approved script to verifiable scene assets

## Summary

Task 7 delivers durable spend reservations, at-cap fallback allowance & creator-consent guards, a shared scene text-policy resolver, deterministic overlay composition and verification, critical-scene asset binding, and defect-scoped repair telemetry across both Short and long-form paths.

## What Was Built

1. **Durable Spend Reservations & At-Cap Fallback Protection**
   - Added `SpendReservation` (`spend_reservations`) and `VisualRepairRecord` (`visual_repair_records`) in `studio/src/models/schema.prisma` with migration `20261129000000_sprint6_task7_spend_reservations_and_repair_records`.
   - Implemented `studio/src/run-pipeline/spend-reservations.ts` (`prismaSpendReservationStore` with serializable transactions, `InMemorySpendReservationStore`, `createStillDispatchHooks`, `buildOperationKey`, `buildApprovedInputRevision`, and `UncertainSpendError`).
   - Wired `sumOutstandingReservationsForRun` / `sumOutstandingReservationsForTenantPlatform` / `sumOutstandingReservationsForTenantChannelPlatform` into `budget-gate.ts`, `run-budget.ts`, and `llm-retry-guard.ts` while keeping `UsageEvent` as the single source of actual cost.
   - Wired `idempotencyKeys` and `onBeforeStillDispatch` into `studio/src/ai-visuals/client.ts` and `types.ts`, and connected `prismaSpendReservationStore` + `createStillDispatchHooks` in `state-machine.ts`, `long-form.ts`, `index.ts`, and `visual-repair-render.ts`.
   - Closed the at-cap `retryAllowanceUsd` bypass in `state-machine.ts` (`runVideoReviewStage`) and routed stock-to-AI-stills source switches to `needs_attention` unless `authorizedSourceSwitch === 'ai-stills'` is explicitly set.

2. **Policy Resolver, Typed Scene Requirements, Prompt Updates & Overlay Composition**
   - Added `studio/src/agents/video-generation/text-policy.ts` (`extractChannelTextRestrictions`, `resolveSceneTextPolicy`, `resolveAllScenePolicies`, `TextPolicyConflictError`, `SceneRequirementSchema`) and extended `ProductionPlanSchema` in `plan.ts` with optional `sceneRequirements`.
   - Wired `extractChannelTextRestrictions` and `resolveAllScenePolicies` into `planVideoProduction` (`plan.ts`), `planLongVideoProduction` (`plan-long.ts`), and `runVideoGenerationStage` (`state-machine.ts`), passing `visualNegativePrompt` and `safetyNegatives`.
   - Updated `longPlanningInputHash` in `plan-long.ts` and `reusableLongPlanningCheckpoint` in `state-machine.ts` so edits to script, chapters, or negative/safety policy invalidate incompatible plan checkpoints.
   - Replaced contradictory blanket text-ban wording in `studio/src/prompts/system-prompts.ts`, `scene-prompts.ts`, and `still-check.ts`, and updated `studio/src/agents/prompt-goldens.json`.
   - Added `@napi-rs/canvas` deterministic overlay rendering and safe-zone/caption-clearance verification in `studio/src/agents/video-generation/text-overlay.ts`, wired into both Short (`index.ts`) and long-form (`long-form.ts`) generation and overlay repair (`visual-repair-render.ts`).

3. **Critical Asset Binding & Repair Records**
   - Updated `bindSceneAssets` and `createSceneMapping` in `studio/src/agents/video-generation/scene-mapping.ts` to prohibit neighbour substitution for critical scenes (any scene with an `editorialRole !== 'none'` or required `exactText`), throwing `UnresolvedCriticalSceneError` before final render while preserving ordinary-scene fallback.
   - Added `studio/src/models/repositories/visual-repair-record.repository.ts` (`prismaVisualRepairRecordStore` and `InMemoryVisualRepairRecordStore`).
   - **Pre-render vs. Targeted Repair Telemetry**: Both pre-render still-check repairs (`long-form.ts`) and post-render targeted repairs (`visual-repair-render.ts`) persist a `VisualRepairRecord` at dispatch time with `resolvedTextMode` (`none | generated | overlay`), `briefRevision`, `presetKey`, `sceneId`, `defectCategory`, `repairReason`, `operationKey`, and settled `actualCostUsd` (keeping `null` for unknown/uncertain spend distinct from `0`).

## Verification

- `npm run typecheck`: passed (`tsc --noEmit`).
- `npm run lint`: passed (`eslint .`).
- `npm run build`: passed (`tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json`).
- `npm test` (`vitest run`): 207 test files passed, 14 skipped (221 total); 1789 tests passed, 85 skipped (1874 total), including `src/run-pipeline/task7.acceptance.test.ts` (9 tests covering all 5 acceptance scenarios + production-path wiring).
- `prisma migrate deploy` + full CI check job verified on GitHub Actions PR.
