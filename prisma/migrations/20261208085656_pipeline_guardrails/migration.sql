-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DocumentStatus" ADD VALUE 'QUEUED';
ALTER TYPE "DocumentStatus" ADD VALUE 'CLASSIFYING';

-- AlterTable
ALTER TABLE "ExtractionRun" ADD COLUMN     "costUsd" DOUBLE PRECISION,
ADD COLUMN     "guardrailFlags" JSONB;

-- AlterTable
ALTER TABLE "HsSuggestion" ADD COLUMN     "costUsd" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "Shipment" ADD COLUMN     "escalatedAt" TIMESTAMP(3),
ADD COLUMN     "reviewDueAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "ExtractionRun_createdAt_idx" ON "ExtractionRun"("createdAt");

-- CreateIndex
CREATE INDEX "HsSuggestion_createdAt_idx" ON "HsSuggestion"("createdAt");
