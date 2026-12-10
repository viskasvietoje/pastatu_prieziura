-- B1-07 (Monopolio Namai, UAB Ka29) 2026-02..04: the old sheet printed these
-- KMN numbers as „MNK“, which pushed the next MNK number to 10298.
UPDATE "Invoice" i
SET "series" = 'KMN'
FROM "Unit" u, "Company" c
WHERE u."id" = i."unitId"
  AND c."id" = i."companyId"
  AND c."legalCode" = '305620047'
  AND coalesce(u."projectNumber", u."number") = 'B1-07'
  AND i."source" = 'SHEETS'
  AND i."series" = 'MNK'
  AND i."year" = 2026
  AND i."number" IN (10214, 10255, 10297)
  AND NOT EXISTS (
    SELECT 1 FROM "Invoice" o
    WHERE o."companyId" = i."companyId" AND o."series" = 'KMN' AND o."number" = i."number"
  );
