-- AlterTable
ALTER TABLE "LedgerAdjustment" ADD COLUMN     "kind" "InvoiceKind" NOT NULL DEFAULT 'UTILITIES';

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "kind" "InvoiceKind" NOT NULL DEFAULT 'UTILITIES';

