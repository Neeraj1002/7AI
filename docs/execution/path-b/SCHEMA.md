# Path B Schema Impact (`docs/execution/path-b/`)

**Rule (`TASK_TEMPLATE.md`):** This file records only the cumulative database schema delta introduced by the Path B implementation track against `studio/src/models/schema.prisma`.

---

## Phases 1 & 2 (Headless Benchmark R&D)

**No database schema changes.**  
Phases 1 and 2 execute headlessly via `studio/scripts/benchmark-explainer.ts` reading/writing typed `ProductionBible` JSON manifests under `studio/data/benchmarks/<runId>/` without modifying Postgres tables or breaking active `PipelineRun` / `PipelineStage` migrations.

---

## Phase 3 (Task 3.2 — Channel Memory & Retention Persistence)

### Tables Created (Phase 3 / Pre-Integration)
- `channel_memories` (`ChannelMemory` model in `studio/src/models/schema.prisma`):
  - `id`: `Uuid` PK (`gen_random_uuid()`)
  - `tenantId`: `Uuid` FK → `tenants.id`
  - `channelId`: `Uuid` unique FK → `channels.id`
  - `version`: `Int` (monotonic optimistic lock)
  - `memoryData`: `Json` (Zod-validated `ChannelMemorySchema`: `provenHookPatterns[]`, `dropOffHazards[]`, `visualMixStats`, `scorecardHistory[]`, `postMortems[]`)
  - `updatedAt`: `DateTime`

### Tables Modified (Phase 3 / Phase 4)
- `performance_snapshots` (`PerformanceSnapshot`): No migration strictly required—existing `retentionCurve` (`Json?`) and `longFormMetrics` (`Json?`) hold raw YouTube Analytics data; chapter-aligned attribution diagnostics can live inside `ChannelMemory.memoryData` or a new nullable `chapterAttribution` `Json?` column added with `nullable` default `null` (non-breaking for existing rows).

---

## Phase 4 (Task 4.1 — Production `studio/` Re-Integration)

### Tables Modified
- `pipeline_runs` (`PipelineRun`): Add optional `productionBibleKey` (`String? @db.VarChar(255)`) or `productionBibleVersion` (`Int?`) if storing large `ProductionBible` manifests in R2/disk while keeping summary metadata in Postgres, preserving full backwards compatibility (`nullable`) for pre-Path-B `PipelineRun` rows.
- Note on `pipeline_stages.stageName` `CHECK` constraint (`studio/src/run-pipeline/packaging-stage.ts`): Reuse existing stage names (`intake`, `script_generation`, `script_review`, `gate1`, `video_generation`, `video_review`, `gate2`, `publishing`, `analytics`) or migrate the `CHECK` constraint explicitly via Prisma migration if `story_architecture` / `research` become distinct DB stages in Task 4.1.

### Enum & Migration Strategy
Follow `studio/src/models/schema.prisma` convention strictly: **VARCHAR + `CHECK` constraints, never native Postgres `ENUM` types**, and **idempotent, additive nullable columns** so `deploy/deploy.sh` (`prisma migrate deploy`) remains non-destructive for in-flight rows.
