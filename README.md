# Pastatai. — pastatų priežiūros administravimo sistema

Centralizuota SaaS sistema kelių objektų (pastatų) priežiūrai: objektų ir
patalpų valdymas, skaitliukų rodmenų (šalto/karšto vandens, šildymo,
elektros) pildymas per mėnesius, vartotojų rolės ir teisės. Kiekviena
registruota įmonė (organizacija) turi visiškai atskirtus duomenis.

## Technologijos

- **Next.js 16** (App Router, React 19, TypeScript) — pilnas full-stack viename repo
- **PostgreSQL** (gamyboje — 17 versija per Docker; vietinei plėtrai gali būti ir 16)
- **Prisma 6** ORM
- **Auth.js (NextAuth v5)** — el. paštas + slaptažodis (JWT sesijos)
- Paprastas, be papildomų CSS karkasų stilius (pritaikytas iš patvirtinto maketo)

## Duomenų modelis / architektūra

```
Organization (įmonė/klientas — tenant izoliacija)
 ├─ Role (Administratorius / Pastato valdytojas / Atsakingas asmuo / Skaitytojas
 │        + galima redaguoti teises kiekvienai nesisteminei rolei)
 ├─ User (vartotojas, priklauso 1 organizacijai, turi 1 rolę)
 │   └─ BuildingAccess (kuriuos objektus konkretus vartotojas gali matyti/valdyti —
 │        Administratoriaus rolė turi prieigą prie visų objektų automatiškai)
 └─ Building (objektas/pastatas)
     └─ Unit (patalpa/butas, turi atsakingą asmenį)
         └─ MeterReading (1 įrašas = 1 patalpa + 1 metai + 1 mėnuo,
              4 kaupiamieji skaitliukų rodmenys: šaltas/karštas vanduo,
              šildymas, elektra)
```

Teisės (`Role`) yra **galimybės** (ką gali daryti: pildyti rodmenis, valdyti
patalpas, valdyti vartotojus, valdyti roles, eksportuoti, tvirtinti rodmenis).
Objektų **prieiga** (kuriuos konkrečius pastatus vartotojas mato) yra atskira,
priskiriama kiekvienam vartotojui individualiai (`BuildingAccess`) — lygiai
taip, kaip patvirtintame makete.

## Vietinė plėtra

Reikalavimai: Node.js 22+, PostgreSQL (16 arba 17).

```bash
npm install
cp .env.example .env
# įsirašykite savo DATABASE_URL ir AUTH_SECRET į .env

npx prisma migrate dev
npm run db:seed        # pridės demonstracinę organizaciją su testiniais duomenimis
npm run dev
```

Prisijungimo duomenys po `db:seed`:

| El. paštas | Slaptažodis | Rolė |
|---|---|---|
| `admin@demo.lt` | `Demo12345!` | Administratorius |
| `jonas@demo.lt` | `Demo12345!` | Pastato valdytojas |
| `rasa@demo.lt` | `Demo12345!` | Atsakingas asmuo |

Naują organizaciją (savo klientą) galima susikurti ir per `/register` puslapį
— tai pilnas „susikurk paskyrą" SaaS registracijos srautas.

## Diegimas savame serveryje (VPS + Docker)

```bash
cp .env.example .env
# įrašykite stiprų AUTH_SECRET (openssl rand -base64 32),
# tikrą NEXTAUTH_URL (https://jusu-domenas.lt) ir POSTGRES_PASSWORD

docker compose up -d --build
```

`docker-compose.yml` paleidžia tris servisus:

1. **`db`** — `postgres:17-alpine`, duomenys laikomi Docker tome `db_data`.
2. **`migrate`** — vienkartinis konteineris, paleidžia `prisma migrate deploy`
   prieš pradedant programą (automatiškai pritaiko naujas migracijas).
3. **`app`** — Next.js programa „standalone" režime (minimalus runtime image).

Pirmą kartą paleidus, duomenų bazė bus tuščia — susikurkite pirmą organizaciją
per `https://jusu-domenas.lt/register`.

### Atsarginės kopijos

```bash
docker compose exec db pg_dump -U pastatai pastatu_prieziura > backup.sql
```

## Komandos

```bash
npm run dev        # plėtros serveris
npm run build      # gamybinė versija
npm run start      # paleisti sukompiliuotą versiją
npm run lint        # ESLint
npx prisma studio   # duomenų bazės peržiūra naršyklėje
npx prisma migrate dev --name <pavadinimas>   # nauja migracija po schema.prisma pakeitimo
```

## Žinomi apribojimai / tolesni žingsniai

- Vartotojų kvietimai šiuo metu kuria laikiną atsitiktinį slaptažodį —
  tikram paleidimui reikės el. pašto siuntimo (pvz. Resend/SMTP) su
  nuoroda slaptažodžio nustatymui.
- Nėra slaptažodžio atstatymo („pamiršau slaptažodį") srauto.
- `canManageRoles` leidžia redaguoti esamų rolių teises, bet naujų rolių
  kūrimo/pervadinimo UI kol kas nėra (galima pridėti pagal poreikį).
- Mėnesio rodmenų „tvirtinimas" (`canApproveReadings`, `APPROVED` statusas)
  modelyje numatytas, bet UI veiksmas kol kas neįgyvendintas.
