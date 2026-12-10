-- ESO and Enefit invoices since 2026-09 with the month's electricity price (why a price is missing):
--   docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -' < scripts/electricity-check.sql
SELECT b."name" AS objektas, s."year" || '-' || lpad(s."month"::text, 2, '0') AS men, s."supplier" AS tiekejas,
       s."number" AS nr, round(s."netMilli" / 1000.0, 2) AS be_pvm, round(s."powerFeeNetMilli" / 1000.0, 2) AS dedamoji,
       s."kwh", s."note",
       round(t."electricityMicro" / 1e6, 4) AS tarifas,
       e."apartmentsKwh" AS butu_kwh, e."commonKwh" AS bendros_kwh
FROM "SupplierInvoice" s
JOIN "Building" b ON b."id" = s."buildingId"
LEFT JOIN "TariffMonth" t ON t."buildingId" = s."buildingId" AND t."year" = s."year" AND t."month" = s."month"
LEFT JOIN "ElectricityMonth" e ON e."buildingId" = s."buildingId" AND e."year" = s."year" AND e."month" = s."month"
WHERE s."supplier" IN ('ESO', 'ENEFIT') AND s."year" * 12 + s."month" >= 2026 * 12 + 9
ORDER BY b."name", s."year", s."month", s."supplier";
