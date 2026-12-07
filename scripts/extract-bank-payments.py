#!/usr/bin/env python3
# Banko išrašo (PDF) mokėjimo eilučių ištraukimas (pdfplumber) — perimta iš
# komunalinių sąskaitų sistemos, kur gerai veikia su tikrais išrašais.
# Skaito PDF baitus iš stdin, į stdout rašo vieną JSON eilutę:
# {"payments": [{"data": "2026.09.15", "moketojas": "...", "suma": "12.11"}, ...],
#  "accounts": ["LT..."]}
# accounts — išrašo sąskaita(-os) iš pirmo puslapio antraštės (iki pirmos
# mokėjimo eilutės), pagal ją atpažįstama įmonė.
#
# Sąmoningai be jokios verslo logikos — butų priskyrimą atlieka Node pusė
# (src/lib/bank/). Node pusėje pdfjs moka tik tekstą, ne lentelių stulpelius.

import sys
import json
import re
import io

import pdfplumber


def is_date(val: str) -> bool:
    return bool(re.match(r"\d{4}\.\d{2}\.\d{2}", val or ""))


def clean_suma(val) -> str:
    if val is None:
        return ""
    val = val.replace("\n", " ").strip()
    # "+1 234,56": a space may separate thousands.
    match = re.match(r"([+-]?\d[\d.,\u00a0 ]*)", val)
    return match.group(1).strip() if match else val


def clean_moketojas(moketojas: str) -> str:
    moketojas = re.sub(r",\s*:\s*\?.*$", "", moketojas)
    moketojas = re.sub(r",\s*[IĮ]mon[eė]s\s+registracijos.*$", "", moketojas, flags=re.IGNORECASE)
    # Luminor PDFs set names so tightly that the space is lost: "VytarasValatkevičius".
    moketojas = re.sub(r"(?<=[a-ząčęėįšųūž])(?=[A-ZĄČĘĖĮŠŲŪŽ])", " ", moketojas)
    moketojas = re.sub(r",(?=\S)", ", ", moketojas)
    return moketojas.strip()


def extract_payments_from_tables(pdf) -> list:
    payments = []
    seen = set()
    for page in pdf.pages:
        tables = page.extract_tables()
        for table in tables:
            for row in table:
                if not row or not is_date(row[0]):
                    continue
                data = (row[0] or "").strip()
                moketojas = clean_moketojas((row[3] or "").replace("\n", " ").strip())
                suma = clean_suma(row[6])
                key = (data, moketojas, suma)
                if key in seen:
                    continue
                seen.add(key)
                payments.append({"data": data, "moketojas": moketojas, "suma": suma})
    return payments


# Kai PDF neturi realių lentelės linijų (tik antraštės eilutėje, žr.
# ištirtą tikrą Luminor banko išrašą) — page.extract_tables() tada randa
# TIK antraštę, o pačių mokėjimo eilučių neatpažįsta kaip lentelės struktūros
# (grąžina 0 eilučių). Šiuo atveju ištraukiame eilutes pagal žodžių
# koordinates (x0 stulpelių ribos empiriškai nustatytos iš "1 2 3 4 5 6 7"
# antraštės stulpelių numeracijos realiame Luminor išraše):
#   1 Data | 2 Pavadinimas | 3 Numeris/kodas | 4 Mokėtojo vardas |
#   5 Sąskaitos nr. | 6 Išlaidos | 7 Įplaukos
# Rūpi tik 1/4/7 (data/mokėtojas/suma) — kitos nenaudojamos šiame projekte.
# Kiekviena mokėjimo eilutė PDF'e gali užimti KELIAS fizines sub-eilutes
# (ROW_HEIGHT), bet mokėtojo stulpelyje TIK PIRMOJI iš jų yra pats vardas —
# tolesnės realiai yra mokėtojo ADRESAS (gatvė, miestas, pašto kodas), kurį
# anksčiau čia klaidingai prijungdavome prie vardo be jokio skyriklio (realus
# pavyzdys: "AustejaKiaudaite,Karvelynog.11Palanga,KlaipedosApskritis,00186,"
# — tai vardas + visas adresas sulipę į vieną eilutę, nes buvo imami VISI
# sub-eilučių žodžiai, ne tik pirmosios). Todėl žemiau payer_words apribojami
# TIK iki pirmosios fizinės sub-eilutės (min "top" mokėtojo stulpelyje).
LUMINOR_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
LUMINOR_COL_DATA = (35, 86)
LUMINOR_COL_PAYER = (206, 337)
LUMINOR_COL_CREDIT = (523, 561)
LUMINOR_ROW_HEIGHT = 10.0


def extract_payments_luminor(pdf) -> list:
    payments = []
    seen = set()
    for page in pdf.pages:
        words = page.extract_words(use_text_flow=False, keep_blank_chars=False)
        starts = sorted(
            {
                w["top"]
                for w in words
                if LUMINOR_COL_DATA[0] <= w["x0"] <= LUMINOR_COL_DATA[1] and LUMINOR_DATE_RE.match(w["text"])
            }
        )
        for i, top in enumerate(starts):
            next_top = starts[i + 1] if i + 1 < len(starts) else None
            band_top = top - 0.5
            band_bottom = top + LUMINOR_ROW_HEIGHT if next_top is None else min(top + LUMINOR_ROW_HEIGHT, next_top - 0.5)
            row_words = [w for w in words if band_top <= w["top"] <= band_bottom]

            date_words = [w for w in row_words if LUMINOR_COL_DATA[0] <= w["x0"] <= LUMINOR_COL_DATA[1]]
            if not date_words:
                continue
            data_dash = min(date_words, key=lambda w: w["top"])["text"]
            data = data_dash.replace("-", ".")

            payer_words_all = sorted(
                [w for w in row_words if LUMINOR_COL_PAYER[0] <= w["x0"] <= LUMINOR_COL_PAYER[1]],
                key=lambda w: (w["top"], w["x0"]),
            )
            payer_first_line_top = min((w["top"] for w in payer_words_all), default=None)
            payer_words = (
                [w for w in payer_words_all if abs(w["top"] - payer_first_line_top) < 1.0]
                if payer_first_line_top is not None
                else []
            )
            moketojas = clean_moketojas(" ".join(w["text"] for w in payer_words))

            credit_words = [w for w in row_words if LUMINOR_COL_CREDIT[0] <= w["x0"] <= LUMINOR_COL_CREDIT[1]]
            if not credit_words:
                continue  # išlaidų (ne gautų mokėjimų) eilutė — praleidžiame
            suma = clean_suma(credit_words[0]["text"])

            key = (data, moketojas, suma)
            if key in seen:
                continue
            seen.add(key)
            payments.append({"data": data, "moketojas": moketojas, "suma": suma})
    return payments


# Luminor eilučių juostų aptikimas (extract_payments_luminor) kartais tą
# PAČIĄ operaciją aptinka DU kartus skirtingose "top" pozicijose (pvz. kai
# PDF'e šalia datos stulpelio atsiranda dar viena datai panaši reikšmė —
# tarkim įskaitymo data greta operacijos datos), sukurdamas DVI persidengiančias
# eilutės juostas tai pačiai operacijai — kiekviena nuskaito SKIRTINGĄ
# (nepilną) mokėtojo teksto dalį. Rezultate ta pati data+suma pasikartoja su
# DVIEM skirtingo ilgio mokėtojo užrašymais, kur VIENAS yra KITO pradžia
# (realus pavyzdys: "AlinaYablonskaya,Eisiskiupl.47-304" ir
# "AlinaYablonskaya,Eisiskiupl.47-304 Vilnius,LT-02184,Lietuva" — TA PATI
# operacija, antroji tik pilnesnė). Sujungiame: toje pačioje (data, suma)
# grupėje, jei trumpesnysis mokėtojo užrašymas yra ILGESNIO PRADŽIA,
# paliekame TIK ilgesnį (pilnesnį) variantą.
def merge_duplicate_row_bands(payments: list) -> list:
    groups: dict[tuple[str, str], list[dict]] = {}
    for p in payments:
        groups.setdefault((p["data"], p["suma"]), []).append(p)

    result = []
    for group in groups.values():
        if len(group) == 1:
            result.append(group[0])
            continue
        group.sort(key=lambda p: len(p["moketojas"]), reverse=True)
        kept: list[dict] = []
        for p in group:
            if p["moketojas"] and any(kp["moketojas"].startswith(p["moketojas"]) for kp in kept):
                continue
            kept.append(p)
        result.extend(kept)
    return result


IBAN_RE = re.compile(r"\bLT\d{2}(?:\s?\d{4}){4}\b")
ROW_START_RE = re.compile(r"^\s*\d{4}[.-]\d{2}[.-]\d{2}\b")


def statement_accounts(pdf) -> list:
    """IBANs in the header of the first page (before the first payment row)."""
    if not pdf.pages:
        return []
    text = pdf.pages[0].extract_text() or ""
    found = []
    for line in text.splitlines():
        if ROW_START_RE.match(line):
            break
        for m in IBAN_RE.findall(line):
            iban = re.sub(r"\s", "", m)
            if iban not in found:
                found.append(iban)
    return found


def main():
    pdf_bytes = sys.stdin.buffer.read()
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        payments = extract_payments_from_tables(pdf)
        if not payments:
            payments = extract_payments_luminor(pdf)
            payments = merge_duplicate_row_bands(payments)
        accounts = statement_accounts(pdf)
    json.dump({"payments": payments, "accounts": accounts}, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
