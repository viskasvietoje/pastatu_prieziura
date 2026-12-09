-- Unique numbers stored as 16 digits (4400493775532330 or with spaces) → 4400-4937-7553:2330.
UPDATE "Unit"
SET "uniqueNumber" = regexp_replace(regexp_replace("uniqueNumber", '\D', '', 'g'), '^(\d{4})(\d{4})(\d{4})(\d{4})$', '\1-\2-\3:\4')
WHERE "uniqueNumber" ~ '^[\d\s\-:.]+$'
  AND length(regexp_replace("uniqueNumber", '\D', '', 'g')) = 16
  AND "uniqueNumber" !~ '^\d{4}-\d{4}-\d{4}:\d{4}$';
