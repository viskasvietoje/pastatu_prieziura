-- CreateEnum
CREATE TYPE "UnitOwnerType" AS ENUM ('INDIVIDUAL', 'COMPANY');

-- AlterTable
ALTER TABLE "Unit" ADD COLUMN     "ownerCompanyCode" TEXT,
ADD COLUMN     "ownerType" "UnitOwnerType" NOT NULL DEFAULT 'INDIVIDUAL',
ADD COLUMN     "ownerVatCode" TEXT;
