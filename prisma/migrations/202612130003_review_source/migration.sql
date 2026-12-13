ALTER TABLE "PlanEntry" ADD COLUMN "sourceId" TEXT;
UPDATE "PlanEntry" SET "sourceId" = "content"->>'source' WHERE "content" ? 'source';
CREATE INDEX "PlanEntry_userId_sourceId_idx" ON "PlanEntry"("userId", "sourceId");
