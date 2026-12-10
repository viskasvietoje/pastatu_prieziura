ALTER TABLE "Invoice" ADD COLUMN "emailId" TEXT,
  ADD COLUMN "deliveryStatus" TEXT,
  ADD COLUMN "deliveryDetail" TEXT,
  ADD COLUMN "deliveryRecipients" JSONB,
  ADD COLUMN "deliveryCheckedAt" TIMESTAMP(3);
