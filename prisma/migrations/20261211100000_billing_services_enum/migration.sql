-- Naujos paslaugos (UAB Romvista); atskira migracija — PostgreSQL naujų enum reikšmių toje pačioje transakcijoje naudoti neleidžia.
ALTER TYPE "BillingService" ADD VALUE 'ADMINISTRATION';
ALTER TYPE "BillingService" ADD VALUE 'PARK_MAINTENANCE';
ALTER TYPE "BillingService" ADD VALUE 'LIFT_MAINTENANCE';
ALTER TYPE "BillingService" ADD VALUE 'COMMON_ELECTRICITY';
ALTER TYPE "BillingService" ADD VALUE 'COMMON_HEATING';
