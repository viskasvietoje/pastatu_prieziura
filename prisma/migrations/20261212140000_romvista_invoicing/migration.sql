-- UAB Romvista (Romvista Ka29) — kaip komunalinių sąskaitų sistemoje: serija ROM, visiems 21 % PVM,
-- siunčiama iš saskaitos@romvista.lt (SMTP_ROMVISTA_*), klausimams — romvista@monopolionamai.lt.
-- Tik jei dar nenustatyta ranka.
UPDATE "Company" SET
  "legalCode" = '302979575',
  "vatCode" = 'LT100007491414',
  "email" = 'romvista@monopolionamai.lt',
  "senderEmail" = 'saskaitos@romvista.lt',
  "bankAccount" = 'AB Luminor bankas LT06 2140 0300 0296 6575',
  "logoUrl" = '/invoice/romvista-ka29-logo.svg',
  "filePrefix" = 'SF ROM',
  "seriesRented" = 'ROM',
  "seriesSold" = 'ROM',
  "vatRented" = 21,
  "vatSold" = 21
WHERE "name" = 'UAB Romvista' AND "seriesRented" IS NULL AND "seriesSold" IS NULL;
