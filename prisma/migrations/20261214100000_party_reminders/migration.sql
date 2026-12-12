-- AlterTable
ALTER TABLE "Party" ADD COLUMN     "phoneHash" TEXT,
ADD COLUMN     "remindOptOut" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "Party_phoneHash_idx" ON "Party"("phoneHash");
