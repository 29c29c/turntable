-- AlterTable
ALTER TABLE "DailyItem" ADD COLUMN     "planId" TEXT,
ADD COLUMN     "projectKey" TEXT,
ADD COLUMN     "review" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "taskId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "Planner" (
    "userId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "layout" JSONB NOT NULL,

    CONSTRAINT "Planner_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "PlanEntry" (
    "userId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "content" JSONB NOT NULL,

    CONSTRAINT "PlanEntry_pkey" PRIMARY KEY ("userId","id")
);

-- CreateIndex
CREATE INDEX "PlanEntry_userId_date_idx" ON "PlanEntry"("userId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "DailyItem_dayId_planId_key" ON "DailyItem"("dayId", "planId");

-- AddForeignKey
ALTER TABLE "Planner" ADD CONSTRAINT "Planner_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanEntry" ADD CONSTRAINT "PlanEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

