-- Path B Phase 3 Task 2: Retention-backed ChannelMemory table (idempotent & strictly additive)

CREATE TABLE IF NOT EXISTS "channel_memories" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenantId" UUID NOT NULL,
  "channelId" UUID NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "memoryData" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "channel_memories_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'channel_memories_tenantId_fkey'
  ) THEN
    ALTER TABLE "channel_memories"
      ADD CONSTRAINT "channel_memories_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "tenants"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'channel_memories_channelId_fkey'
  ) THEN
    ALTER TABLE "channel_memories"
      ADD CONSTRAINT "channel_memories_channelId_fkey"
      FOREIGN KEY ("channelId") REFERENCES "channels"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "channel_memories_channelId_key"
  ON "channel_memories"("channelId");

CREATE INDEX IF NOT EXISTS "idx_channel_memories_tenant_updated"
  ON "channel_memories"("tenantId", "updatedAt");
