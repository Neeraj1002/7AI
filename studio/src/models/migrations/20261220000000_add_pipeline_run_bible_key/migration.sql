-- Phase 4 Task 1A: Additive nullable pointer to externalized ProductionBible
ALTER TABLE "pipeline_runs"
  ADD COLUMN IF NOT EXISTS "productionBibleKey" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "productionBibleVersion" INTEGER;
