/**
 * A unique number (Registrų centras) as written: 4400493775532330 or
 * „4400 4937 7553 2330“ → „4400-4937-7553:2330“. Anything not of 16 digits is
 * returned as typed (trimmed).
 */
export function formatUniqueNumber(raw: string): string {
  const text = raw.trim();
  const digits = text.replace(/\D/g, "");
  if (digits.length !== 16 || !/^[\d\s\-:.]+$/.test(text)) return text;
  return `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8, 12)}:${digits.slice(12)}`;
}
