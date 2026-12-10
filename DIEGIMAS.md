# Diegimas serveryje: kaip veikia `./scripts/update.sh`

Šis dokumentas aprašo, kaip „Pastatai." atnaujinama serveryje. Principas
tas pats, kaip „Komunalinių sąskaitų sistemoje" — vienintelis skirtumas:
čia duomenų bazė yra atskiras PostgreSQL konteineris, ne SQLite failas.

## Trumpai

**Iš GitHub parsiunčiamas ne Docker image'as, o kodas.** Image'as
sukuriamas (build'inamas) pačiame serveryje.

```
Kūrėjas / Claude                GitHub                     Serveris (/opt/pastatai)
────────────────                ──────                     ───────────────────────
pakeitimai → git push  ──────►  šaka  ──── git pull ──────►  kodas
                                                              │
                                                              ▼
                                                  docker compose up -d --build
                                                              │  (image'as sukuriamas čia,
                                                              │   pagal Dockerfile)
                                                              ▼
                                                  naujas konteineris (app)
                                                              │  docker-entrypoint.sh:
                                                              │  1. prisma migrate deploy
                                                              │  2. npm run start
                                                              ▼
                                                  programa veikia :3000
                                                  (DB — atskiras `db` konteineris,
                                                   duomenys Docker tome `db_data`)
```

Nėra jokio image'ų registro (Docker Hub, GHCR) ir jokio GitHub Actions
žingsnio. Serveriui reikia tik `git`, `docker` ir prieigos prie repozitorijos
(ji privati — žr. „Pirmas įdiegimas" žemiau).

## Kas vyksta paleidus `./scripts/update.sh`

```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

BRANCH="claude/dreamy-gauss-fjyzh8"
HEALTH_URL="http://localhost:3000/api/health"

git pull --ff-only origin "$BRANCH"               # 1. parsiunčiamas naujausias kodas
docker compose up -d --build --remove-orphans     # 2. image'as + konteineris

docker image prune -af                             # 3. ištrinami seni image'ai
docker builder prune -af                            #    ir build cache

df -h /                                             # 4. kiek liko vietos diske
curl -fsS "$HEALTH_URL" || echo "Sveikatos patikra nepavyko — žr. docker compose logs app"
```

1. **`git pull --ff-only origin "$BRANCH"`** – parsiunčia naujausią kodą iš
   nurodytos šakos. `--ff-only` reiškia: jei serveryje kas nors buvo
   pakeista ranka ir kodas išsiskyrė su GitHub, komanda sustoja, o ne bando
   sujungti. Kai projektas pereis į `main`, pakeiskite `BRANCH` reikšmę šiame
   skripte.
2. **`docker compose up -d --build`** – pagal `Dockerfile` sukuria naują
   image'ą su ką tik parsiųstu kodu ir paleidžia naują `app` konteinerį
   vietoj seno. `db` konteineris (PostgreSQL) toliau veikia nepertraukiamai —
   atnaujinamas tik `app`. `--remove-orphans` pašalina konteinerius, kurių
   nebėra `docker-compose.yml`.
3. **`docker image prune -af` ir `docker builder prune -af`** – kiekvienas
   build'as palieka seną image'ą ir tarpinius sluoksnius. Be šio žingsnio
   serverio diskas per kelias savaites užsipildo. Duomenų bazės tai neliečia
   (žr. „Kur gyvena duomenys").
4. **`df -h /` ir `/api/health`** – parodo laisvą vietą ir patikrina, ar
   programa atsakė bei pasiekė duomenų bazę (`SELECT 1`).

## Failai, kurie tai padaro

| Failas | Vaidmuo |
|---|---|
| `scripts/update.sh` | Vienas atnaujinimo veiksmas (žr. aukščiau). |
| `docker-compose.yml` | Du servisai: `db` (PostgreSQL) ir `app`; portas, `.env`, `db_data` tomas. |
| `Dockerfile` | Kaip sukurti `app` image'ą: `npm ci`, `prisma generate`, `npm run build`. |
| `docker-entrypoint.sh` | Kiekvieną kartą paleidžiant `app` konteinerį, pirma pritaiko DB migracijas. |
| `.dockerignore` | Ko nekopijuoti į image'ą (`.env`, `node_modules`, `.git`…). |
| `.env` (tik serveryje) | Slaptažodžiai ir raktai. Niekada nekeliamas į GitHub. |
| `src/app/api/health/route.ts` | Sveikatos patikra: `SELECT 1` į DB. |

### `Dockerfile` – keturi etapai (multi-stage)

1. `base` – Node 22 (Debian `bookworm-slim`).
2. `deps` – `npm ci` (priklausomybės pagal `package-lock.json`). Kol
   `package.json`/`package-lock.json` nesikeičia, Docker šį sluoksnį paima iš
   cache, tad build'as greitesnis.
3. `builder` – nukopijuoja kodą, `prisma generate`, `npm run build`.
4. `runner` – galutinis image'as: visas `/app` iš `builder` + `docker-entrypoint.sh`.

### `docker-entrypoint.sh` – migracijos automatiškai

```sh
#!/bin/sh
set -e
npx prisma migrate deploy   # pritaiko naujas migracijas (jei yra)
exec "$@"                   # tada paleidžia serverį (CMD iš Dockerfile: npm run start)
```

Todėl duomenų bazės pakeitimai (naujos lentelės, stulpeliai) pritaikomi patys
— rankiniu būdu nieko leisti nereikia. Jei migracija nepavyksta, konteineris
nepasileidžia – tai matysite `docker compose logs app`.

## Kur gyvena duomenys

```yaml
volumes:
  - db_data:/var/lib/postgresql/data
```

`db_data` yra Docker tomas, ne `app` image'o dalis. Todėl perkuriant `app`
konteinerį ir valant senus image'us (`prune`) duomenys bazėje **nedingsta** —
jie priklauso `db` konteineriui, kuris per atnaujinimą net nesustoja.

## Pirmas įdiegimas naujame serveryje (LXC / VPS)

```bash
# 1. Docker ir git (Debian/Ubuntu)
curl -fsSL https://get.docker.com | sh
apt-get install -y git
```

Repozitorija **privati**, tad serveriui reikia prieigos. Naudojamas tas pats
būdas kaip ir kituose projektuose — **deploy key** (tik skaitymui):

```bash
ssh-keygen -t ed25519 -C "pastatai-server" -f ~/.ssh/pastatai_deploy -N ""
cat ~/.ssh/pastatai_deploy.pub
```

Nukopijuokite išvestį ir įdėkite: GitHub → `viskasvietoje/pastatu_prieziura`
→ Settings → Deploy keys → Add deploy key (palikite „Allow write access"
**neįjungtą** — pakanka skaitymo).

```bash
cat >> ~/.ssh/config <<'EOF'
Host github-pastatai
  HostName github.com
  User git
  IdentityFile ~/.ssh/pastatai_deploy
  IdentitiesOnly yes
EOF
```

```bash
git clone github-pastatai:viskasvietoje/pastatu_prieziura.git /opt/pastatai
cd /opt/pastatai
git checkout claude/dreamy-gauss-fjyzh8
```

```bash
# 3. Slaptažodžiai
cp .env.example .env
nano .env                       # AUTH_SECRET (openssl rand -base64 32),
                                 # NEXTAUTH_URL, POSTGRES_PASSWORD
```

**`POSTGRES_PASSWORD` naudokite TIK raidėmis ir skaičiais** (pvz.
sugeneruokite su `openssl rand -hex 16`). Jis patenka į `DATABASE_URL` kaip
tekstas be URL-encode'inimo — simboliai `@ : / # %` sulaužys adresą ir
Prisma mes `P1013: invalid port number`, net jei pats slaptažodis teisingas.

**`NEXTAUTH_URL` turi būti tikslus adresas, kuriuo atidaroma sistema**
(pvz. `https://pastatai.example.lt`). Pagal jį veikia prisijungimas su
Passkey: raktai susiejami su šiuo domenu, todėl jį pakeitus anksčiau sukurti
raktai nebeveiks (prisijungti slaptažodžiu bus galima ir toliau).

```bash
# 4. Paleidimas (tas pats skriptas kaip atnaujinimui)
./scripts/update.sh
```

Pirmą kartą `db` konteineriui užtrunka kelias sekundes pasiruošti
(`healthcheck`), tada `app` palaukia ir prisijungia — tai normalu.

## Kasdienės komandos serveryje

```bash
./scripts/update.sh                 # atnaujinti į naujausią šaką
docker compose logs -f app          # žiūrėti žurnalą gyvai
docker compose ps                   # ar konteineriai veikia
docker compose restart app          # perkrauti be perkūrimo (TIK jei .env nesikeitė)
docker system df                    # kiek vietos užima Docker
```

**Svarbu: pakeitus `.env`, `restart` NEVEIKIA.** Konteineris jau sukurtas
su senu environment'u — `restart` tik paleidžia iš naujo tą patį procesą,
neperskaito `.env`. Po bet kokio `.env` pakeitimo reikia:

```bash
docker compose up -d
```

(perkurs tik tuos konteinerius, kurių konfigūracija pasikeitė; `db`, jei jo
aplinka nepasikeitė, liks veikti netrikdomas).

## Jei kas nepavyko

- **`git pull` atsisako („Not possible to fast-forward")** – serveryje kas
  nors pakeista ranka. `git status` parodys ką; jei pakeitimai nereikalingi:
  `git reset --hard origin/<šaka>` (ištrins vietinius pakeitimus!).
- **Build'as nepavyksta** – senas konteineris toliau veikia, niekas nesugenda.
  Klaida matoma `update.sh` išvestyje.
- **Konteineris nepasileidžia po build'o** – dažniausiai migracijos klaida
  arba `db` dar nepasiekiamas: `docker compose logs app`.
- **„no space left on device"** – `docker system prune -af` ir
  `docker builder prune -af`; patikrinti `df -h /`.
- **`Error: P1013: invalid port number in database URL`** – `POSTGRES_PASSWORD`
  turi specialų simbolį (`@ : / # %`), kuris sulaužo `DATABASE_URL`. Pakeiskite
  į grynai raidinį-skaitmeninį slaptažodį (`openssl rand -hex 16`) ir, jei `db`
  tomas jau buvo inicializuotas su senu/blogu slaptažodžiu, paleiskite iš naujo
  švariai: `docker compose down -v && docker compose up -d --build` (**`-v`
  ištrina duomenų bazės turinį** — darykite tik kol dar nėra realių duomenų).
- **Naršyklėje „ERR_CONNECTION_REFUSED" per Tailscale IP, bet `localhost`
  LXC viduje irgi neatsako** – tai ne tinklo, o programos problema: `app`
  konteineris kriskta (`Restarting`). Žr. `docker compose logs app`.
- **Grįžti prie ankstesnės versijos** – `git log --oneline` (rasti commit'ą),
  `git checkout <commit>`, `docker compose up -d --build`. Pastaba: DB
  migracijos atgal neatšaukiamos, todėl grįžti saugu tik tol, kol nauja
  versija neįdiegė migracijų, kurių senasis kodas nesupranta.

## Rodmenų istorijos importas iš Google Sheets

Lentelė pasiekiama per Google service account (ta pati, kuriai lentelė
pasidalinta). Raktas laikomas tik serveryje:

```bash
mkdir -p /opt/pastatai/secrets
# įkelkite service account JSON raktą kaip:
#   /opt/pastatai/secrets/google-service-account.json
chmod 600 /opt/pastatai/secrets/google-service-account.json
docker compose up -d   # kad app konteineris pamatytų /app/secrets
```

Pirmiausia bandomasis paleidimas (nieko neįrašo, parodo ką rastų):

```bash
docker compose exec app npm run import:readings -- \
  --building "Monopolio Namai" \
  --sheet 1aajonVnUcbtJpMnDxY445RRdIIwfarZgNX_tvNaN_K8 \
  --tabs AA,BB,CC --dry-run
```

Jei skaičiai teisingi, tą pačią komandą be `--dry-run`. Butai atpažįstami
pagal Projektinį nr. Pakartotinis paleidimas perrašo tuos pačius mėnesius,
nesudubliuoja. Pradinis rodmuo su diena (pvz. `25-02-15`) įrašomas kaip
ankstesnio mėnesio (2025-01), kad vasario suvartojimas skaičiuotųsi teisingai.

### Elektra

Elektra imama iš atskiros lentelės (lapai `AA-E`, `BB-E`, `CC-E`), butai
atpažįstami pagal **skaitliuko nr.**. Ten saugomas mėnesio suvartojimas (kWh),
ne skaitliuko parodymas. Importas keičia tik elektros stulpelį, vandens ir
šildymo neliečia:

```bash
docker compose exec app npm run import:readings -- --kind electricity \
  --building "Monopolio Namai" \
  --sheet 1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo \
  --tabs AA-E,BB-E,CC-E --dry-run
```

Bandomasis paleidimas papildomai parodo skaitliukus, kurie sistemoje priskirti
kitam butui nei lentelėje.

Lentelėse yra tik mėnesio suvartojimas. Skaitliukų parodymai iš jo
suskaičiuojami (2024-10 – 0, toliau suvartojimo suma) ir įrašomi kaip tikri
parodymai. Jau esantys tikri parodymai (pvz. iš ESO ataskaitos) nekeičiami, o
palyginami su apskaičiuotais. Gale parodomi paskutinio mėnesio parodymai –
palyginkite su ESO sąskaita:

```bash
docker compose exec app npm run readings:electricity -- --building "Monopolio Namai" \
  --sheet 1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo
```

Tada ta pati komanda su `--apply`.

Skaitliukai startavo ne nuo 0, todėl istoriją reikia sulyginti su paskutine ESO
išklotine. Įkelkite PDF į `/opt/pastatai/import/` ir pridėkite `--eso`:

```bash
docker compose exec app npm run readings:electricity -- --building "Monopolio Namai" \
  --sheet 1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo --eso /app/import/eso-2026-10.pdf
```

Kiekvieno išklotinėje esančio buto visa istorija pastumiama taip, kad
ankstesnis mėnuo sutaptų su „Rodmuo nuo“, o išklotinės mėnuo – „Rodmuo iki“.
Butai, kurių išklotinėje nėra (sutartis perrašyta savininkui), lieka pagal
lapą. Ta pati `--eso` parinktis yra ir `import:common-meters` (laiptinės,
parkingas). Vėlesnius mėnesius įkelkite per Administratoriaus panelė → ESO:
ten priskiriami ir butai, ir laiptinės bei parkingas.

## Finansų perkėlimas iš komunalinių sąskaitų sistemos

Importas perkelia vieno objekto sąskaitų istoriją: iš senos sistemos (LXC 108,
`/opt/saskaitos/data/app.db`) — butų sąskaitų nustatymus (rašoma sąskaita,
el. paštai, adreso nr.), paslaugų eilutes, tarifus, visas išrašytas sąskaitas
su eilutėmis, mokėjimus ir mokėtojų sinonimus; iš **A/B/C Buh** lapų — ankstesnes
sąskaitų sumas ir mokėjimus, kurių senoje sistemoje nėra, ir K stulpelio likutį
patikrai.

### 1. Nukopijuokite seną duomenų bazę

Proxmox host'e (failas tik skaitomas, sena sistema toliau veikia):

```bash
pct pull 108 /opt/saskaitos/data/app.db /tmp/saskaitos-app.db
```

```bash
pct push <pastatų konteinerio nr.> /tmp/saskaitos-app.db /opt/pastatai/import/app.db
```

(`./import` aplankas prijungtas prie konteinerio kaip `/app/import`, tik skaitymui.)

### 2. Peržiūra ir bandomasis paleidimas

Pirmiausia pažiūrėkite, ką importas mato (projektai, tarifai, lapų antraštės):

```bash
docker compose exec app npm run import:billing -- --building "Monopolio Namai" \
  --legacy-db /app/import/app.db --buh-sheet <Buh lentelės ID> --inspect
```

Tada bandomasis paleidimas — nieko neįrašo, parodo suvestinę, neatitikimus tarp
senos sistemos ir Buh lapų bei kiekvieno buto likutį palyginus su K stulpeliu:

```bash
docker compose exec app npm run import:billing -- --building "Monopolio Namai" \
  --legacy-db /app/import/app.db --buh-sheet <Buh lentelės ID>
```

Buh lentelė turi būti pasidalinta su tuo pačiu service account kaip rodmenų
lentelės. Kiti projektai senoje sistemoje parenkami `--legacy-project <slug arba id>`
(numatytasis `monopolio-namai`).

### UAB Romvista (bendros paslaugos ir administravimas)

Finansuose kiekviena įmonė turi atskiras sąskaitas, mokėjimus ir likučius
(pasirinkimas „Sąskaitas išrašo“). Viskas, kas importuota iki šiol, priklauso
UAB Ka29. Romvistos istorija – iš tos pačios Buh lentelės lapo „Romvista“ ir
senos sistemos projekto `romvista-ka29`:

```bash
docker compose exec app npm run import:billing -- --building "Monopolio Namai" \
  --company "UAB Romvista" --legacy-db /app/import/app.db --legacy-project romvista-ka29 \
  --buh-sheet 1aajonVnUcbtJpMnDxY445RRdIIwfarZgNX_tvNaN_K8 --tabs Romvista --only-sheets \
  --payments-month-from 2025-09 --invoices-month-from 2026-10 --inspect
```

„Romvista“ lape mokėjimai įrašyti gavimo mėnesio stulpelyje
(`--payments-month-from 2025-09`), o sąskaitos iki 2026-08 – paslaugų mėnesio,
nuo 2026-10 – išrašymo mėnesio stulpelyje (2026-09 tuščias,
`--invoices-month-from 2026-10`).

`--inspect` parodo lapo pirmas eilutes: jei VISO ir likutis ne J ir K
stulpeliuose, nurodykite `--total-col <raidė> --balance-col <raidė>`. Tada be
`--inspect` (bandomasis) ir su `--apply`. Kitos įmonės importas keičia tik jos
sąskaitas, mokėjimus ir pataisas — butų nustatymai, paslaugos ir tarifai lieka.

### 3. Įrašymas

Kai suvestinė teisinga — ta pati komanda su `--apply`. Jei kai kurių butų
istorija prasideda anksčiau nei Buh lapo mėnesių stulpeliai ir likutis nesutampa,
pridėkite `--opening-balance`: skirtumas įrašomas kaip pradinis likutis.
Pakartotinis paleidimas ištrina tai, kas importuota anksčiau, ir įrašo iš naujo —
nesudubliuoja. Tarifų mėnesiai, kurie jau yra sistemoje, neperrašomi.

### Tik pagal Buh lapus (`--only-sheets`)

Su `--only-sheets` visos sumos imamos tik iš A/B/C Buh lapų: viršutinė buto
eilutė – išrašytos sąskaitos, apatinė – mokėjimai (`=a+b+c` išskaidoma į atskirus
mokėjimus). Sena sistema tik papildo detales, kur sumos sutampa: sąskaitos
numerį ir eilutes, tikslią mokėjimo datą ir mokėtoją. Senos sistemos mokėjimai,
kurių nėra lape, neimportuojami (parodomi ataskaitoje). Ataskaita palygina lapo
mėnesių sumas su J (VISO) stulpeliu ir likutį su K stulpeliu.

Sąskaita išrašoma už praėjusį mėnesį. Rankiniu būdu pildytuose lapo stulpeliuose
yra paslaugų mėnuo, o nuo tada, kai sąskaitas išrašė sena sistema, – išrašymo
mėnuo. Riba nustatoma pagal pirmą senos sistemos sąskaitą, ataskaitoje ji parodoma.

Mokėjimai rankiniu būdu pildytuose stulpeliuose buvo įrašomi prie paslaugų
mėnesio, nors gauti kitą mėnesį (kartu su sąskaita). Todėl jie perkeliami į kitą
mėnesį. Paskutinis rankinis stulpelis (prieš senos sistemos pradžią) tikrinamas
pagal senos sistemos banko mokėjimus: jei jie sutampa su tuo pačiu mėnesiu, jis
nepaslenkamas. Jei automatinis sprendimas netinka, ribą nurodykite patys:
`--payments-month-from 2026-09` reiškia, kad nuo 2026-09 stulpelio mokėjimai jau
įrašyti gavimo mėnesiu. Mokėjimai be tikslios datos (jos nėra senoje sistemoje)
datuojami gavimo mėnesio paskutine diena.

### Sąskaitų numeriai iš Drive archyvo

Sąskaitoms, kurios importuotos tik su suma iš Buh lapo, numeris, išrašymo data
ir PDF nuoroda paimami iš senų PDF sąskaitų Google Drive. Aplanką reikia
pasidalinti su service account (`client_email`, teisė „Viewer“), o Google Cloud
projekte turi būti įjungtas „Google Drive API“.

```bash
docker compose exec app npm run import:drive-invoices -- --building "Monopolio Namai" \
  --folder "<Drive aplanko nuoroda>" --inspect
```

UAB Romvista sąskaitos turi savo archyvą – tas pats su `--company "UAB Romvista"`
(atitinkamos tik Romvistos sąskaitos):

```bash
docker compose exec app npm run import:drive-invoices -- --building "Monopolio Namai" \
  --company "UAB Romvista" --folder 1hjDMFT138-We_d6UPW4Y8lYZKXgiv4hQ
```

Sena sistema PDF laikė savo serverio aplanke, todėl iš jos perkeltos sąskaitos PDF
gauna tik per šį Drive importą. Pakartotinis `import:billing` jau prisegtus
(Drive / B2) PDF palieka.

`--inspect` parodo kelių PDF nuskaitytą tekstą ir atpažintus laukus. Toliau ta pati
komanda be `--inspect` (bandomasis paleidimas), tada su `--apply`. Mėnuo imamas
iš PDF teksto („Už 2026 m. spalio mėn.“); sąskaita už kelis mėnesius („Už 2025m.
sausio - vasario mėn.“) priskiriama paskutiniam mėnesiui. Jei to mėnesio sąskaitos
nėra, PDF priskiriamas sąskaitai, išrašytai tą patį mėnesį kaip PDF (buhalterijoje
žiūrima išrašymo data). Kiekvienas paleidimas Buh lapo
sąskaitų numerius perskaičiuoja iš naujo, todėl jį galima kartoti; po
`import:billing` jį reikia paleisti dar kartą.

### Ranka pataisytos eilutės ir pakartotinis importas

Finansų lange kiekvieną eilutę galima pataisyti (pieštukas) arba ištrinti (šiukšliadėžė;
banko mokėjimas tik pažymimas „Ne mūsų“). `import:billing` su `--apply` atsisako
perrašyti, jei po paskutinio importo buvo tokių pataisymų (išvardija juos). Perrašyti
vis tiek: `--overwrite-edits`.

### Fontanų vandens rodmenys (lapai „Senas Rimo failas“)

Šalto (Š.V.) ir karšto (K.V.) vandens rodmenys pagal korpusus, nuo 2025-01.
Esami rodmenys sistemoje nekeičiami (skirtumai išvardijami; perrašyti: `--overwrite`).

```bash
docker compose exec app npm run import:water -- --building "Fontanų Namai" --sheet 1Reg5tBmPi9ZzyKj-W7oq147aPcYtIBHkEbWisXlx2vc
docker compose exec app npm run import:water -- --building "Fontanų Namai" --sheet 1idiLVt0TPgMqDFHI7bPExaKjf83u04OHZNxBf5XdL0g
```
Pirmas – C korpusas, antras – D. Patikrinus pridėti `--apply`.

Sujungti butai (D lape): `--alias D3-42=D3-41` — D3-42 skaitliukai priklauso D3-41;
`--extra-meters D2-32=D2-31` — D2-32 sukuriamas kaip D2-31 papildomi skaitliukai
(Rodmenyse pildomi, D2-31 sąskaitoje atskiros vandens eilutės). `--unit C2-41` parodo
buto lapo eilutes ir mėnesius greta sistemos.

## Banko išrašai ir mokėjimai

Finansuose, pasirinkus įmonę, **„Banko išrašas“** įkelia banko išrašą (PDF).
Skaitymas perimtas iš komunalinių sąskaitų sistemos (`scripts/extract-bank-payments.py`,
Python + pdfplumber — įdiegta Docker atvaizde). Prieš įrašant parodomas sąrašas:

- mokėtojai atpažįstami pagal išmoktus vardus (PayerAlias), tada pagal
  savininkų / nuomininkų vardus (be diakritikų, abiem žodžių tvarkom). Jei
  vardas tinka keliems butams — paliekama nepriskirta;
- jau įkeltos eilutės („Jau įkeltas“) ir senos sistemos mokėjimai (ta pati
  data, suma, mokėtojas) praleidžiami; Buh lape ar ranka įvestas tos pačios
  sumos to paties mėnesio mokėjimas pažymimas „Galimai jau yra“ (nepažymėtas);
- išrašo sąskaita (IBAN) įsimenama įmonei — kitos įmonės išrašo įkelti
  nebeleidžiama.

Neatpažinti mokėjimai lieka sąraše **„Nepriskirti mokėjimai“**: priskyrus butui
mokėtojas įsimenamas (ir kiti to paties mokėtojo mokėjimai priskiriami), o
„Ne mūsų“ pažymi eilutę, kuri nepriklauso nė vienam butui (neskaičiuojama).
Grynieji ir į kitą sąskaitą sumokėti — **„+ Mokėjimas“**.

Senos sistemos rankomis sukaupti mokėtojų sąrašai (`config/payer-aliases*.json`,
`{"Vardas banke": "A1-01"}`) perkeliami taip (nukopijuokite failą į `import/`):

```bash
docker compose exec app npm run import:payer-aliases -- --building "Monopolio Namai" \
  --file /app/import/payer-aliases.json
docker compose exec app npm run import:payer-aliases -- --building "Monopolio Namai" \
  --file /app/import/payer-aliases.json --apply
```

Jau esami (išmokti) vardai neperrašomi; `import:billing` jų irgi nebetrina.

### Įkeltų išrašų archyvas („Banko išrašai“)

Kiekvienas įkeltas išrašas išsaugomas: originalus PDF (B2, `bank-statements/…`)
ir visos nuskaitytos eilutės. Lape **„Banko išrašai“** (meniu) matomas visų
įkeltų išrašų sąrašas (laikotarpis, sąskaita, eilučių, įrašyta, kas ir kada
įkėlė), o atidarius išrašą — originalas šalia nuskaitymo rezultato: kiekviena
eilutė su dabartine būsena (Priskirta / Nepriskirta / Ne mūsų / Jau buvo
įkelta / Neįrašyta). Nepriskirtus galima priskirti iš čia. Išrašus galima
įkelti ir šiame lape. Tas pats failas antrą kartą įrašomas į tą patį įrašą
(įspėjama „Šis failas jau įkeltas“). Iki šio atnaujinimo įkelti išrašai
neišsaugoti — jų mokėjimai lieka finansuose, bet archyve jų nėra.

## Sąskaitų išrašymas ir siuntimas („Sąskaitos“)

Lapas **„Sąskaitos“** (meniu, prie „Finansai“) perima senos sistemos sąskaitų
siuntimą: pasirinkus įmonę ir mėnesį (numatytas — praėjęs) matomas kiekvieno
buto sąskaitos projektas, jo būsena ir problemos (trūkstami ar neigiami
rodmenys, nepatvirtinti rodmenys, nėra el. pašto). Galima:

- **Peržiūra** — sąskaita, kokia būtų išrašyta dabar (niekas neišsaugoma);
- **Išrašyti** — suteikiamas kitas serijos numeris (MNK nuomojamiems, 0 % PVM;
  KMN parduotiems, 21 % PVM), PDF išsaugomas B2 ir sąskaita įrašoma į finansus;
- **Siųsti** — PDF išsiunčiamas mokėtojo el. paštu (+ BCC kopijos iš buto
  nustatymų); neišrašyta sąskaita pirmiau išrašoma;
- **Perrašyti** — tas pats numeris, nauji skaičiai ir PDF (pvz. pataisius rodmenį);
- **Išrašyti ir siųsti visas** — visos mėnesio sąskaitos po vieną (~2,5 s
  tarp laiškų) fone; jau išsiųstos ir senoje sistemoje išrašytos praleidžiamos.
  Eigą matys ir kitas vartotojas, atsidaręs lapą.

Reikia:

1. `.env` faile `SMTP2GO_API_KEY="…"` (tas pats raktas, kurį naudojo sena
   sistema), tada `./scripts/update.sh`. Atvaizde dabar yra Chromium (PDF
   spausdinimui) — pirmas atnaujinimas užtruks ilgiau.
2. B2 nustatymai (žr. žemiau) — be jų produkcijoje sąskaitų išrašyti negalima.

**Perėjimas nuo senos sistemos.** Numeriai tęsia didžiausią jau įrašytą
serijos numerį, todėl prieš pirmą išrašymą čia paleiskite `import:billing`
(žr. „Finansų perkėlimas“), kad būtų perkeltos paskutinės senos sistemos
sąskaitos. To paties mėnesio sąskaitų nesiųskite iš abiejų sistemų — senoje
išrašytos čia rodomos kaip „Senoje sistemoje“ ir neperrašomos.

Įmonės rekvizitai sąskaitoje (įm. kodas, PVM kodas, banko sąskaita, logotipas,
serijos) laikomi lentelėje `Company`; abi įmonės užpildytos migracijomis:

- **UAB Ka29** (Monopolio namai) — MNK / KMN, logotipas ir apatinis baneris kaip
  senoje sistemoje, siunčiama per SMTP2GO API (`SMTP2GO_API_KEY`);
- **UAB Romvista** (Romvista Ka29) — serija ROM, visiems 21 % PVM, Romvista
  logotipas, failas „SF ROM A1-01 26.11.pdf“. Siunčiama iš
  `saskaitos@romvista.lt` **tiesiogiai per SMTP** (kaip senoje sistemoje — šis
  domenas patvirtintas kitoje SMTP2GO paskyroje), tad `.env` reikia:
  ```
  SMTP_HOST="mail-eu.smtp2go.com"
  SMTP_PORT="2525"
  SMTP_ROMVISTA_USER="…"
  SMTP_ROMVISTA_PASSWORD="…"
  SMTP_ROMVISTA_API_KEY="…"   # tik pristatymo būsenoms skaityti
  ```
  **Pristatymo būsenos.** Programa pati klausia SMTP2GO, ar laiškas pristatytas
  (POST /v3/activity/search): atidarius „Sąskaitos“ ir 2, 10, 60 min. po siuntimo.
  API raktų teisėse (SMTP2GO → Sending → API Keys → Permissions) turi būti
  įjungta „Activity“ / „Search Activity“. Patikrinti:
  `docker compose exec app npm run delivery:check -- --building "Monopolio Namai" --month 2026-11 --raw`.
  (tos pačios reikšmės, kaip senos sistemos `.env`). Elektros ir šildymo
  bendroms reikmėms kainos imamos iš „Tarifai“ (apskaičiuotos — Tab įrašo
  siūlomą). Numeriai tęsia didžiausią perkeltą ROM numerį.

**Numeracija.** Kita sąskaita gauna didesnį iš: didžiausio čia įrašytos
sąskaitos numerio ir „paskutinio panaudoto numerio“ (Sąskaitos →
„Numeracija“) + 1. Kad numeracija tęstųsi nuo senoje sistemoje paskutinių
**išsiųstų** sąskaitų (Ka29 MNK/KMN ir Romvista ROM), perkelkite ją iš senos
sistemos duomenų bazės (pirmiau be `--apply` — tik parodo):

```
docker compose exec app npm run import:numbering -- --legacy-db /app/import/app.db
docker compose exec app npm run import:numbering -- --legacy-db /app/import/app.db --apply
```

Tą patį skaičių galima įrašyti ir ranka „Numeracija“ lange.

**Fontanų Namai (UAB Romvista, senas projektas „Romvista E47“).** Įmonės
priklauso objektui: UAB Ka29 ir UAB Romvista, kaip sutvarkytos iki šiol, yra
Monopolio Namų (migracija jas priskiria objektui, kurio pavadinimas prasideda
„Monopolio“). Fontanų Namai turi **savo** UAB Romvista — kiti rekvizitai,
gavėjai, FON serija, butai ir skolos. Sąskaitos eilutės: administravimas
0,22 €/m² ir skaitiklio mokestis 1,75 € visiems, karštam vandeniui ruošti
2,05 €/m³, šaltas vanduo — mėnesio tarifas (Vilniaus vandenys), parkavimo vietos
priežiūra 4,13 € — butams su pažymėta „Parkavimo vieta“ (buto nustatymuose).

Objektą (jei jo dar nėra), įmonę, naujus butus (elektra jiems nesekama),
senos sistemos sąskaitas su numeriais, mokėjimus ir skolas (skola prieš pirmą
sąskaitą — jos „Pradinė skola“ — tampa pradiniu likučiu) perkelia, tarifus iš
Monopolio Namų nukopijuoja (jau įrašytų kainų nekeičia). Jau esantys butai
nekeičiami (`--update-units` — perrašo jų duomenis ir eilutes senos sistemos
duomenimis); `--no-finance` — be sąskaitų ir mokėjimų. Pakartojus — perkeltos
sąskaitos ir mokėjimai pakeičiami:

```
docker compose exec app npm run import:units -- --legacy-db /app/import/app.db \
  --legacy-project romvista --building "Fontanų Namai" --tariffs-from "Monopolio Namai"
docker compose exec app npm run import:units -- --legacy-db /app/import/app.db \
  --legacy-project romvista --building "Fontanų Namai" --tariffs-from "Monopolio Namai" --apply
```

Paskui `import:numbering` (žr. aukščiau) — FON tęs nuo paskutinės išsiųstos.

**Fontanų Namai istorija iš lapo (nuo 26-03).** Kaip Ka29: lapo sąskaitos
(išrašymo mėnesį) ir mokėjimai (gavimo mėnesį), „Likučiai“ — pradinė skola,
senos sistemos sąskaitos (FON nuo 2186) su eilutėmis ir tikslios mokėjimų datos
ten, kur sumos sutampa. Lapas turi būti pasidalintas su service account.
Mokėjimai, jau įkelti iš banko išrašo ar įvesti ranka, antrą kartą neimportuojami.
Po to — PDF iš Drive aplanko (numeriai, datos) ir perkėlimas į B2:

```
docker compose exec app npm run import:billing -- --building "Fontanų Namai" --company "UAB Romvista" \
  --legacy-db /app/import/app.db --legacy-project romvista \
  --buh-sheet 1hEccmX7DkQYqo_Dx3L6ZXAv0ripgr6kP0ZlivPdais4 --only-sheets \
  --invoices-month-from 2026-03 --payments-month-from 2026-03 --opening-balance \
  --residents scripts/data/fontanu-gyventojai.json --create-units
docker compose exec app npm run import:drive-invoices -- --building "Fontanų Namai" --company "UAB Romvista" \
  --folder 1B1IeT1L2IJbQF4h44a1QzIhrZlTr1huJ
docker compose exec app npm run migrate:invoice-pdfs -- --building "Fontanų Namai"
```

(kiekvieną — pirma be `--apply`, paskui su `--apply`).

`scripts/data/fontanu-gyventojai.json` — butai, kuriuose keitėsi gyventojai
(kas nuo kurio mėnesio ir kokį likutį kiekvienas turi dabar), ir kreditinės
sąskaitos, kurių nėra lape. Buto istorija lieka viena, o buto kortelėje
rodomi gyventojai su savo laikotarpiu ir likučiu (pataisa iki nurodyto
likučio įrašoma jų mėnesiais). Jau ranka įvesti gyventojų keitimai
naudojami, nauji sukuriami. Po šio importo
`import:units` istorijos nebekeičia.

**UAB E47 (Fontanų Namai).** Įmonės kortelė su rekvizitais iš senos sistemos
„E47“ projekto, kontaktai admi@fontanunamai.lt, E47 logotipas. Rašo **nuomos**
sąskaitas: NME47 (0 % PVM) ir NMKE47 (21 % PVM), numeriai „NME47 - 0001“ —
tik butams, kuriems nurodyta nuomos kaina (buto kortelėje „Nuomos kaina“ arba
Sąskaitos → Nuoma). Komunalinių sąskaitų ji nerašo.

```
docker compose exec app npm run import:company -- --legacy-db /app/import/app.db \
  --legacy-project E47 --building "Fontanų Namai" --apply
```

**Elektra** pagal nutylėjimą nesekama — įjungiama buto kortelėje „Elektra
sekama“ tiems keliems butams, kuriems jos reikia.

**Bendras banko išrašas.** Tos pačios įmonės (to paties įm. kodo) įmonės
skirtinguose objektuose turi vieną surenkamąją sąskaitą: UAB Romvista išrašą
užtenka įkelti viename objekte — mokėtojai atpažįstami abiejuose, mokėjimas
atitenka to buto objekto Romvistai, o išrašas matomas abiejų objektų „Banko
išrašai“ lape.

**Miesto gijos.** Kasdien 12:00 įrašoma einamojo mėnesio preliminari šildymo ir
karšto vandens kaina, o nuo 2 d. — praėjusio mėnesio galutinė. Jei automatika
nesuveikė, Tarifų lape „Atnaujinti iš Miesto gijos“ padaro tą patį iš karto.

**Nuomos sąskaitos (UAB Ka29).** Sąskaitos lape jungiklis „Komunalinės ↔
Nuoma“. Kiekvienam nuomojamam butui nustatomos nuomos sąlygos (nuomininkas,
juridiniam — įm. kodas, PVM kodas, adresas; el. paštas; kaina be PVM; PVM 0 %
arba 21 %; nuo / iki mėnesio). Dvi atskiros serijos — 0 % ir 21 % PVM —
nurodomos „Numeracija“ lange, numeriai prasideda nuo 1. Nuomos sąskaitos
rašomos už **einamąjį** mėnesį (komunalinės — už praėjusį).

Nuoma ir komunalinės — **atskiros skolos**: Finansuose tas pats jungiklis
(nuomoje rodomi tik nuomojami butai). Kiekvienas mokėjimas yra arba už
komunalines, arba už nuomą: įvedant ranka pasirenkama, keliant banko išrašą
pažymima „už nuomą“ (pasiūloma, kai suma lygi mėnesio nuomai su PVM), o
vėliau perkeliama sąskaitos įraše („→ nuoma“ / „→ komunalinės“). Komunalinių
sąskaitos „Pradinė skola“ — tik komunalinių, nuomos — tik nuomos.

## Backblaze B2 – sąskaitų PDF saugykla

Visi sąskaitų PDF saugomi **privačiame** B2 bucket'e. Naršyklė jų tiesiogiai
nepasiekia: paspaudus sąskaitą, PDF per `/app/invoices/<id>/pdf` atiduoda
pati sistema, prieš tai patikrinusi vartotojo teises (finansų peržiūra,
objekto prieiga). Failų vieta bucket'e:

```
invoices/<objekto id>/<metai>/<mėnuo>/<butas>_<SERIJA-NUMERIS>.pdf
```

### 1. Bucket'o paruošimas (Backblaze konsolėje)

1. **Buckets → Create a Bucket**
   - Bucket Unique Name: pvz. `pastatai-saskaitos` (unikalus visame B2).
   - Files in Bucket are: **Private**.
   - Default Encryption: **Enable** (SSE-B2).
   - Object Lock: neprivaloma. Įjungus (tik kuriant bucket'ą) ir nustačius
     pvz. 10 metų „Compliance“ terminą, sąskaitų negalima ištrinti ar perrašyti
     net turint raktą – tinka buhalteriniam saugojimui, bet klaidingai įkelto
     failo nebus galima pašalinti.
2. **Lifecycle Settings**: „Keep all versions of the file“ (numatyta) – perrašius
   failą senoji versija lieka.
3. Užsirašykite bucket'o **Endpoint** (pvz. `s3.eu-central-003.backblazeb2.com`).
4. **Application Keys → Add a New Application Key**
   - Name of Key: `pastatai-app`
   - Allow access to Bucket(s): **tik** sukurtas bucket'as
   - Type of Access: **Read and Write**
   - Nukopijuokite `keyID` ir `applicationKey` (antrasis rodomas tik kartą).
   - Master key sistemoje nenaudokite.

### 2. Nustatymai serveryje

`/opt/pastatai/.env` pridėkite:

```
B2_ENDPOINT="https://s3.eu-central-003.backblazeb2.com"
B2_BUCKET="pastatai-saskaitos"
B2_KEY_ID="<keyID>"
B2_APP_KEY="<applicationKey>"
```

Tada `./scripts/update.sh` (konteineris perkraunamas su naujais kintamaisiais) ir
patikrinkite ryšį:

```bash
docker compose exec app npm run storage:check
```

Turi būti ✓ įrašymas, ✓ skaitymas ir ✓ „bucket privatus“. Jei rodo „BUCKET
VIEŠAS“ – pakeiskite bucket'ą į Private.

### 3. Sąskaitų perkėlimas iš Drive

```bash
docker compose exec app npm run migrate:invoice-pdfs
docker compose exec app npm run migrate:invoice-pdfs -- --apply
```

Pirmoji komanda tik parodo, kiek sąskaitų bus perkelta (pagal objektą; vieną
objektą galima pasirinkti su `--building "Monopolio Namai"`). Su `--apply`
kiekvienas PDF atsisiunčiamas iš Drive, įkeliamas į B2 ir sąskaitai įrašoma
nauja nuoroda. Komandą galima kartoti – jau perkeltos praleidžiamos, nepavykusios
bandomos iš naujo. Drive failų skriptas neliečia.

Pakartotinai paleidus `import:drive-invoices`, jau B2 esantis PDF paliekamas,
jei sąskaitos numeris nepasikeitė; kitu atveju vėl paleiskite
`migrate:invoice-pdfs -- --apply`.

## Tarifai

Viršuje pasirenkama įmonė, kuri išrašo sąskaitas: kiekviena turi savo
**sąskaitos eilutes** (lentelė `CompanyService`, užpildo migracija) — kurios
paslaugos, kokia tvarka sąskaitoje, kam taikomos ir kokia kaina:

- **UAB Ka29**: 1. Elektra, 2. Galios dedamoji (fiksuota 27,45 €, butams, kuriems
  rašoma elektra), 3. Šaltas vanduo, 4. Karštas vanduo, 5. Šildymas (vanduo ir
  šildymas su „nuo … iki …“), 6. Skaitiklio mokestis. Butui rašomos tos, kurios
  nurodytos jo nustatymuose; kainos — iš mėnesio tarifų.
- **UAB Romvista**: visiems pagal plotą — Administravimo paslaugos 0,35 €/m²,
  Parko priežiūra ir ekspl. 0,12 €/m², Lifto priežiūra ir ekspl. 0,10 €/m²
  (fiksuotos), Elektra ir Šildymas bendroms reikmėms (mėnesio „Bendra elektra“ /
  „Bendras šildymas“ €/m²).

Fiksuotas kainas galima keisti pieštuku (taikoma nuo šiol išrašomoms
sąskaitoms). Mėnesių lentelėje rodomi tik tos įmonės tarifai.

Puslapis „Tarifai“ rodo kiekvieno mėnesio kainas be PVM nuo 2025-01:

- šildymas (€/kWh) ir karštas vanduo (€/m³) – Miesto gijos, kainos verslui;
- šaltas vanduo (€/m³) ir skaitiklio mokestis – Vilniaus vandenys (sąrašas
  `src/lib/tariffs/vilniaus-vandenys.ts`: šaltas vanduo 1,87 €, nuo 2026-02 – 2,05 €;
  skaitiklio mokestis 2025 m. 1,87 €, nuo 2026-01 – 0,89 €);
- elektra (€/kWh) – skaičiuojama iš mėnesio ESO ir Enefit sąskaitų (lapas
  „Tiekėjai“), sumos be PVM: (ESO − galios dedamoji + Enefit) ÷ visi ESO
  sąskaitos kWh (butai + laiptinės, parkingas, statyba), suapvalinta iki 3 skaitmenų.

Šildymo ir karšto vandens kainos atnaujinamos automatiškai: kiekvieno mėnesio
2 d. nuo 12:00 (Vilniaus laiku) programa nuskaito praėjusio mėnesio galutines
Miesto gijos kainas tiems objektams, kurie jas naudoja. Jei kaina dar
nepaskelbta, bandoma kitą dieną tuo pačiu metu (12:00). Einamojo mėnesio kaina preliminari. Visa
istorija iš karto:

```bash
docker compose exec app npm run import:tariffs -- --building "Monopolio Namai" --from 2025-01
docker compose exec app npm run import:tariffs -- --building "Monopolio Namai" --from 2025-01 --apply
```

Elektros kainos neliečia. Elektros sąskaitos ir kWh iš „Elektra“ lapo (sumos su PVM
paverčiamos į be PVM ir PVM; sąskaitos, įkeltos iš PDF, neperrašomos; kaina imama
lapo):

```bash
docker compose exec app npm run import:electricity -- --building "Monopolio Namai" \
  --sheet 1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo --from 2025-01
```

Tada ta pati komanda su `--apply`. Jei lape „EUR, skirti kWtams“ įvesta ranka
(ne ESO − dedamoji), dedamoji perskaičiuojama taip, kad kaina sutaptų, ir tai
parodoma ataskaitoje.

Lapo skaičiavimams peržiūrėti (reikšmės ir formulės):

```bash
docker compose exec app npm run sheet:dump -- --sheet 1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo --tab Elektra --rows 1-30 --cols 3
```

### Bendri skaitliukai (laiptinės, parkingas)

Rodmenų puslapyje po butais – „Bendri skaitliukai“: elektros skaitliuko
parodymas mėnesio pabaigoje ir suvartojimas. „Elektra“ lape yra tik
suvartojimas, todėl parodymai suskaičiuojami: 2024-10 – 0, toliau pridedamas
kiekvieno mėnesio suvartojimas. Kartu nustatomas bendras projekto plotas:

```bash
docker compose exec app npm run import:common-meters -- --building "Monopolio Namai" \
  --sheet 1uN7slL9H-XJgFn1QFRw0izzkwrPFCNO4_PXxiF4Jxbo --total-area 4320
```

Tada ta pati komanda su `--apply`. Bendrą plotą galima keisti ir objekto
redagavimo lange.

## Tiekėjų sąskaitos

Lapas „Tiekėjai“ saugo objekto tiekėjų sąskaitas – ESO, Enefit, Miesto gijos,
Vilniaus vandenys – po vieną kiekvieno tiekėjo per mėnesį (už kurį laikotarpį
išrašyta): suma be PVM, PVM, suma su PVM, PDF (Backblaze B2). Sumos rodomos
pagal mėnesius, ketvirčius ir metus.

- **Įkelti PDF** – nuskaitomos automatiškai: ESO sąskaita („PVM sąskaita
  faktūra už persiuntimo paslaugas“: sumos, galios dedamoji be PVM, kWh),
  Enefit, Miesto gijos (šiluma, kWh) ir Vilniaus vandenys (vanduo, m³). Tos
  pačios mėnesio sąskaitos įkėlimas ją pakeičia.
- **ESO išklotinė** – kontrolė: palyginama su ESO sąskaita (sumos, dedamoji,
  kWh), ir parodoma, ar sutampa. Jei sąskaitos dar nėra, laikinai įrašomos
  išklotinės sumos. Administratoriaus panelėje → ESO išklotinė dar įrašo kWh
  padalijimą (butai / bendros patalpos).
- **Nauja sąskaita** – ranka; užtenka dviejų iš trijų sumų.

Kai mėnesiui yra ir ESO, ir Enefit sąskaita, o tarifas dar neįrašytas, elektros
tarifas „Tarifuose“ apskaičiuojamas automatiškai. Istorija iš „Elektra“ lapo perkelta į ESO ir
Enefit sąskaitas (PVM apskaičiuotas, pažymėta „iš lapo“).

Visos sąskaitos iš Google Drive aplanko (poaplankiai „VV saskaitos“ – Vilniaus
vandenys, „VST saskaitos“ – Miesto gijos, „ESO saskaitos“, „Enefit Saskaitos“;
aplankas turi būti pasidalintas su service account):

```bash
docker compose exec app npm run import:supplier-invoices -- --building "Monopolio Namai" \
  --folder https://drive.google.com/drive/folders/1FC1PQz3Mj13wQP1FDPEZkpK5zWDPVLvV
```

Ataskaitoje – kiekviena sąskaita ir ką su ja darys, ESO išklotinių patikra,
neatpažinti PDF ir mėnesiai, kuriems rastos kelios skirtingos sąskaitos. Tada ta
pati komanda su `--apply` (PDF nukopijuojami į B2). Jau iš PDF įkeltos sąskaitos
nekeičiamos (`--replace` – pakeisti). ESO išklotinės ir sąskaitos skirtumai iki
5 ct laikomi sutapimu (apvalinimas). Neatpažintų PDF visą tekstą parodo `--dump`.

Elektros tarifas iš sąskaitų įrašomas tik tiems mėnesiams, kurie tarifo dar
neturi – jau įrašytų (pagal juos išrašytos sąskaitos butams) niekas automatiškai
nekeičia; prireikus jį galima pakeisti ranka Tarifų lange.
