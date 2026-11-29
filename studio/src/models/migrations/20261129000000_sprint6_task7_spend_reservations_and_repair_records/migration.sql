-- Sprint 6 Task 7: Spend reservations and visual repair telemetry records

CREATE TABLE "spend_reservations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "operationKey" VARCHAR(255) NOT NULL,
  "tenantId" UUID NOT NULL,
  "channelId" UUID NOT NULL,
  "pipelineRunId" UUID NOT NULL,
  "approvedInputRevision" VARCHAR(128) NOT NULL,
  "operationKind" VARCHAR(64) NOT NULL,
  "sceneKey" VARCHAR(80),
  "authorizedAttempt" INTEGER NOT NULL,
  "status" VARCHAR(32) NOT NULL CHECK ("status" IN ('reserved', 'dispatched', 'settled', 'released', 'uncertain')),
  "reservedUsd" DECIMAL(10, 6) NOT NULL,
  "actualUsd" DECIMAL(10, 6),
  "provider" VARCHAR(50),
  "model" VARCHAR(100),
  "providerRequestId" VARCHAR(255),
  "usageEventId" UUID,
  "errorMessage" TEXT,
  "dispatchedAt" TIMESTAMP(3),
  "settledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "spend_reservations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "spend_reservations_operationKey_key" UNIQUE ("operationKey"),
  CONSTRAINT "spend_reservations_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "spend_reservations_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "channels"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "spend_reservations_pipelineRunId_fkey" FOREIGN KEY ("pipelineRunId") REFERENCES "pipeline_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "spend_reservations_usageEventId_fkey" FOREIGN KEY ("usageEventId") REFERENCES "usage_events"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "idx_spend_reservations_run_status" ON "spend_reservations"("pipelineRunId", "status");
CREATE INDEX "idx_spend_reservations_tenant_status" ON "spend_reservations"("tenantId", "status", "createdAt");
CREATE INDEX "idx_spend_reservations_channel_status" ON "spend_reservations"("channelId", "status", "createdAt");

CREATE TABLE "visual_repair_records" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "pipelineRunId" UUID NOT NULL,
  "briefRevision" VARCHAR(128) NOT NULL,
  "presetKey" VARCHAR(64),
  "sceneId" VARCHAR(80) NOT NULL,
  "provider" VARCHAR(50),
  "model" VARCHAR(100),
  "defectCategory" VARCHAR(64) NOT NULL,
  "repairReason" TEXT NOT NULL,
  "operationKey" VARCHAR(255) NOT NULL,
  "resolvedTextMode" VARCHAR(20) NOT NULL CHECK ("resolvedTextMode" IN ('none', 'generated', 'overlay')),
  "outcome" VARCHAR(32) NOT NULL CHECK ("outcome" IN ('pending', 'repaired', 'unresolved', 'failed', 'uncertain')),
  "actualCostUsd" DECIMAL(10, 6),
  "usageEventId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "visual_repair_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "visual_repair_records_pipelineRunId_fkey" FOREIGN KEY ("pipelineRunId") REFERENCES "pipeline_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "visual_repair_records_usageEventId_fkey" FOREIGN KEY ("usageEventId") REFERENCES "usage_events"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "idx_visual_repair_run_op" ON "visual_repair_records"("pipelineRunId", "operationKey");
CREATE INDEX "idx_visual_repair_run_created" ON "visual_repair_records"("pipelineRunId", "createdAt");
