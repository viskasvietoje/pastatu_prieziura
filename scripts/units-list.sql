-- All units of a building with their settings, as CSV:
--   docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" --csv -v building="Fontanų Namai" -f -' < scripts/units-list.sql > butai.csv
SELECT
  u."projectNumber" AS "Projektinis nr.",
  u."number" AS "Buto nr.",
  u."floor" AS "Aukštas",
  u."area" AS "Plotas m2",
  CASE u."type" WHEN 'COMMERCIAL' THEN 'Komercinė' ELSE 'Gyvenamoji' END AS "Tipas",
  CASE u."occupancyStatus" WHEN 'RENTED' THEN 'Nuoma' WHEN 'SOLD' THEN 'Parduotas' ELSE 'Laisvas' END AS "Būsena",
  u."ownerName" AS "Savininkas / nuomininkas",
  CASE u."ownerType" WHEN 'COMPANY' THEN 'Juridinis' ELSE 'Fizinis' END AS "Asmuo",
  u."ownerCompanyCode" AS "Įmonės kodas",
  u."ownerVatCode" AS "PVM kodas",
  u."ownerAddress" AS "Adresas",
  u."invoiceEmail" AS "El. paštas",
  array_to_string(u."bccEmails", ', ') AS "Kopija (BCC)",
  u."registryNumber" AS "Registro nr.",
  u."uniqueNumber" AS "Unikalus nr.",
  CASE WHEN u."issueInvoice" THEN 'Taip' ELSE 'Ne' END AS "Rašoma sąskaita",
  concat_ws(' – ',
    CASE WHEN u."invoiceFromYear" IS NOT NULL THEN u."invoiceFromYear" || '-' || lpad(u."invoiceFromMonth"::text, 2, '0') END,
    CASE WHEN u."invoiceToYear" IS NOT NULL THEN u."invoiceToYear" || '-' || lpad(u."invoiceToMonth"::text, 2, '0') END) AS "Sąskaitos nuo – iki",
  coalesce((SELECT string_agg(c."name", ', ') FROM "Company" c WHERE c."id" = ANY(u."invoiceCompanyIds")), 'įprastos') AS "Sąskaitą rašo",
  (SELECT string_agg(l."name" || CASE WHEN l."priceMicro" IS NOT NULL THEN ' (' || round(l."priceMicro" / 1e6, 4) || ' €)' ELSE '' END, '; ' ORDER BY l."sortOrder")
     FROM "UnitServiceLine" l WHERE l."unitId" = u."id" AND l."active") AS "Paslaugos",
  CASE WHEN u."trackElectricity" THEN 'Taip' ELSE 'Ne' END AS "Elektra sekama",
  CASE WHEN u."electricityTwoZone" THEN 'Taip' ELSE 'Ne' END AS "Dieninis/naktinis",
  u."meterNumber" AS "Elektros skaitiklio nr.",
  (SELECT coalesce(m."projectNumber", m."number") FROM "Unit" m WHERE m."id" = u."meterOfUnitId") AS "Papildomas skaitiklis buto",
  (SELECT coalesce(m."projectNumber", m."number") || ' ' || u."waterSharePercent" || ' %' FROM "Unit" m WHERE m."id" = u."waterShareOfUnitId") AS "Vandens dalis iš",
  (SELECT coalesce(m."projectNumber", m."number") FROM "Unit" m WHERE m."id" = u."electricityMinusUnitId") AS "Elektra minus",
  (SELECT round(r."amountMilli" / 1000.0, 2) FROM "RentAgreement" r WHERE r."unitId" = u."id" ORDER BY r."updatedAt" DESC LIMIT 1) AS "Nuoma € be PVM"
FROM "Unit" u
JOIN "Building" b ON b."id" = u."buildingId"
WHERE b."name" = :'building'
ORDER BY coalesce(u."projectNumber", u."number");
