/*
  Warnings:

  - You are about to drop the column `responsiblePersonId` on the `Unit` table. All the data in the column will be lost.

*/
-- CreateEnum
CREATE TYPE "UnitOccupancyStatus" AS ENUM ('VACANT', 'RENTED', 'SOLD');

-- DropForeignKey
ALTER TABLE "Unit" DROP CONSTRAINT "Unit_responsiblePersonId_fkey";

-- AlterTable
ALTER TABLE "Unit" DROP COLUMN "responsiblePersonId",
ADD COLUMN     "occupancyStatus" "UnitOccupancyStatus" NOT NULL DEFAULT 'VACANT',
ADD COLUMN     "ownerName" TEXT;
