-- CreateTable
CREATE TABLE "EvalRun" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dataset" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "rulesVersion" TEXT,
    "source" TEXT NOT NULL,
    "n" INTEGER NOT NULL,
    "metrics" JSONB NOT NULL,
    "slices" JSONB NOT NULL,
    "fields" JSONB NOT NULL,
    "failures" JSONB NOT NULL,
    "inputTokens" INTEGER NOT NULL,
    "outputTokens" INTEGER NOT NULL,
    "costUsd" DOUBLE PRECISION,
    "durationMs" INTEGER NOT NULL,
    "gitCommit" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvalRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EvalRun_kind_createdAt_idx" ON "EvalRun"("kind", "createdAt");
