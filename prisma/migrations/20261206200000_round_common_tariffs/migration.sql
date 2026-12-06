-- Bendros elektros ir bendro šildymo tarifai – 4 skaičiai po kablelio, kaip kiti tarifai.
UPDATE "TariffMonth" SET "commonElectricityMicro" = ROUND("commonElectricityMicro" / 100.0) * 100 WHERE "commonElectricityMicro" IS NOT NULL;
UPDATE "TariffMonth" SET "commonHeatingMicro" = ROUND("commonHeatingMicro" / 100.0) * 100 WHERE "commonHeatingMicro" IS NOT NULL;
