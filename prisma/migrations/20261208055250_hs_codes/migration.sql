-- CreateEnum
CREATE TYPE "HsStatus" AS ENUM ('SUGGESTED', 'NEEDS_EXPERT', 'ACCEPTED', 'OVERRIDDEN', 'FAILED');

-- CreateTable
CREATE TABLE "TariffLine" (
    "code" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "parentCode" TEXT,
    "section" TEXT,
    "description" TEXT NOT NULL,
    "searchText" TEXT NOT NULL,
    "dutyRateMin" DOUBLE PRECISION,
    "dutyRateMax" DOUBLE PRECISION,
    "dutySource" TEXT,

    CONSTRAINT "TariffLine_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "HsSuggestion" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "lineIndex" INTEGER NOT NULL,
    "lineDescription" TEXT NOT NULL,
    "printedCode" TEXT,
    "status" "HsStatus" NOT NULL,
    "queries" JSONB NOT NULL,
    "candidates" JSONB NOT NULL,
    "suggestions" JSONB NOT NULL,
    "missingInfo" TEXT,
    "error" TEXT,
    "chosenCode" TEXT,
    "decisionNote" TEXT,
    "decidedAt" TIMESTAMP(3),
    "model" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "latencyMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HsSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TariffLine_level_idx" ON "TariffLine"("level");

-- CreateIndex
CREATE INDEX "TariffLine_parentCode_idx" ON "TariffLine"("parentCode");

-- CreateIndex
CREATE INDEX "HsSuggestion_documentId_lineIndex_createdAt_idx" ON "HsSuggestion"("documentId", "lineIndex", "createdAt");

-- AddForeignKey
ALTER TABLE "HsSuggestion" ADD CONSTRAINT "HsSuggestion_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
