-- Imported lines „Parkavimo vietos priežiūra“ / „Administravimo paslaugos“ were stored
-- as OTHER, so the unit's switch did not show them and ticking it added a second line.
-- Each becomes the unit's PARKING / ADMINISTRATION line (one per unit).

-- An active imported line switches on the unit's existing line of that service…
UPDATE "UnitServiceLine" p SET "active" = true
WHERE p."service" = 'PARKING' AND NOT p."active" AND EXISTS (
  SELECT 1 FROM "UnitServiceLine" o
  WHERE o."unitId" = p."unitId" AND o."service" = 'OTHER' AND o."active" AND o."name" ILIKE '%parkavim%');
UPDATE "UnitServiceLine" p SET "active" = true
WHERE p."service" = 'ADMINISTRATION' AND NOT p."active" AND EXISTS (
  SELECT 1 FROM "UnitServiceLine" o
  WHERE o."unitId" = p."unitId" AND o."service" = 'OTHER' AND o."active" AND o."name" ILIKE '%administr%');

-- …and is dropped where the unit has one.
DELETE FROM "UnitServiceLine" o
WHERE o."service" = 'OTHER' AND o."name" ILIKE '%parkavim%' AND EXISTS (
  SELECT 1 FROM "UnitServiceLine" p WHERE p."unitId" = o."unitId" AND p."service" = 'PARKING');
DELETE FROM "UnitServiceLine" o
WHERE o."service" = 'OTHER' AND o."name" ILIKE '%administr%' AND EXISTS (
  SELECT 1 FROM "UnitServiceLine" p WHERE p."unitId" = o."unitId" AND p."service" = 'ADMINISTRATION');

-- Of several imported lines of a unit, the active one (else the first) stays.
DELETE FROM "UnitServiceLine" o
WHERE o."service" = 'OTHER' AND o."name" ILIKE '%parkavim%' AND EXISTS (
  SELECT 1 FROM "UnitServiceLine" k
  WHERE k."unitId" = o."unitId" AND k."service" = 'OTHER' AND k."name" ILIKE '%parkavim%' AND k."id" <> o."id"
    AND (k."active", k."id") > (o."active", o."id"));
DELETE FROM "UnitServiceLine" o
WHERE o."service" = 'OTHER' AND o."name" ILIKE '%administr%' AND EXISTS (
  SELECT 1 FROM "UnitServiceLine" k
  WHERE k."unitId" = o."unitId" AND k."service" = 'OTHER' AND k."name" ILIKE '%administr%' AND k."id" <> o."id"
    AND (k."active", k."id") > (o."active", o."id"));

UPDATE "UnitServiceLine" SET "service" = 'PARKING' WHERE "service" = 'OTHER' AND "name" ILIKE '%parkavim%';
UPDATE "UnitServiceLine" SET "service" = 'ADMINISTRATION' WHERE "service" = 'OTHER' AND "name" ILIKE '%administr%';

-- Invoice lines of the history, for the same reports.
UPDATE "InvoiceLine" SET "service" = 'PARKING' WHERE "service" = 'OTHER' AND "name" ILIKE '%parkavim%';
UPDATE "InvoiceLine" SET "service" = 'ADMINISTRATION' WHERE "service" = 'OTHER' AND "name" ILIKE '%administr%';
