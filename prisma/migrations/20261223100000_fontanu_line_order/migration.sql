-- Fontanų Namai invoices: Administravimo paslaugos, Parkavimo vietos priežiūra,
-- Šaltas vanduo, Vandens kiekis karštam vandeniui ruošti, Skaitiklio mokestis.
UPDATE "CompanyService" cs
SET "sortOrder" = CASE cs."service"
  WHEN 'ADMINISTRATION' THEN 1
  WHEN 'PARKING' THEN 2
  WHEN 'COLD_WATER' THEN 3
  WHEN 'HOT_WATER' THEN 4
  WHEN 'METER_FEE' THEN 5
  ELSE cs."sortOrder" END
FROM "Company" c
JOIN "Building" b ON b."id" = c."buildingId"
WHERE c."id" = cs."companyId" AND NOT c."utilitiesRentedOnly" AND b."name" = 'Fontanų Namai'
  AND cs."service" IN ('ADMINISTRATION', 'PARKING', 'COLD_WATER', 'HOT_WATER', 'METER_FEE');
