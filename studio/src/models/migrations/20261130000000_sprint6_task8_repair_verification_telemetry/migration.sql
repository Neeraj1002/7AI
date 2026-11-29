-- Sprint 6 Task 8: Extend visual_repair_records for targeted repair + verification linkage and spend breakdown
ALTER TABLE "visual_repair_records"
  ADD COLUMN IF NOT EXISTS "operationKind" VARCHAR(40) NOT NULL DEFAULT 'targeted_repair',
  ADD COLUMN IF NOT EXISTS "originalCutSha256" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "parentOperationKey" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "estimatedUsd" DECIMAL(10, 6),
  ADD COLUMN IF NOT EXISTS "reservedUsd" DECIMAL(10, 6);
