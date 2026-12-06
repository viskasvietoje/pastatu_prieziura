-- Sąskaitų rašymas ir siuntimas: įmonės rekvizitai, serijos, PVM.
ALTER TABLE "Company" ADD COLUMN "legalCode" TEXT;
ALTER TABLE "Company" ADD COLUMN "vatCode" TEXT;
ALTER TABLE "Company" ADD COLUMN "address" TEXT;
ALTER TABLE "Company" ADD COLUMN "email" TEXT;
ALTER TABLE "Company" ADD COLUMN "senderEmail" TEXT;
ALTER TABLE "Company" ADD COLUMN "bankAccount" TEXT;
ALTER TABLE "Company" ADD COLUMN "logoUrl" TEXT;
ALTER TABLE "Company" ADD COLUMN "bannerUrl" TEXT;
ALTER TABLE "Company" ADD COLUMN "filePrefix" TEXT;
ALTER TABLE "Company" ADD COLUMN "seriesRented" TEXT;
ALTER TABLE "Company" ADD COLUMN "seriesSold" TEXT;
ALTER TABLE "Company" ADD COLUMN "vatRented" INTEGER;
ALTER TABLE "Company" ADD COLUMN "vatSold" INTEGER;

-- UAB Ka29 (Monopolio namai) — kaip komunalinių sąskaitų sistemoje: nuoma MNK be PVM, parduoti KMN 21 %.
UPDATE "Company" SET
  "legalCode" = '305620047',
  "vatCode" = 'LT100013379714',
  "email" = 'admi@monopolionamai.lt',
  "senderEmail" = 'admi@monopolionamai.lt',
  "bankAccount" = 'UAB Urbo bankas LT76 7230 0000 1046 7761',
  "logoUrl" = '/invoice/ka29-logo.jpg',
  "bannerUrl" = '/invoice/ka29-banner.jpg',
  "filePrefix" = 'SF KMN',
  "seriesRented" = 'MNK',
  "seriesSold" = 'KMN',
  "vatRented" = 0,
  "vatSold" = 21
WHERE "name" = 'UAB Ka29';
