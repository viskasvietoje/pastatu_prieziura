-- B1-07 (Monopolio Namai, UAB Ka29): rented to Equinox Europe from 2026-01
-- (MNK-10109 → KMN-10109), its invoices are 21 % VAT, KMN series, but carried
-- „MNK“; that took MNK numbers up to 10297 and the next MNK became 10298.
UPDATE "Invoice" i
SET "series" = 'KMN'
FROM "Unit" u, "Company" c
WHERE u."id" = i."unitId"
  AND c."id" = i."companyId"
  AND c."legalCode" = '305620047'
  AND coalesce(u."projectNumber", u."number") = 'B1-07'
  AND i."series" = 'MNK'
  AND i."year" >= 2026
  AND i."number" >= 10109
  AND NOT EXISTS (
    SELECT 1 FROM "Invoice" o
    WHERE o."companyId" = i."companyId" AND o."series" = 'KMN' AND o."number" = i."number"
  );
