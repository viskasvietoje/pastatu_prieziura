# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS base
WORKDIR /app
# python3 + pdfplumber: banko išrašų PDF lentelių skaitymas (scripts/extract-bank-payments.py).
# chromium + šriftai: sąskaitų PDF spausdinimas (src/lib/invoicing/pdf.ts).
RUN apt-get update && apt-get install -y --no-install-recommends openssl poppler-utils python3 python3-pip \
    chromium fonts-liberation fonts-dejavu-core \
    && pip3 install --no-cache-dir --break-system-packages pdfplumber==0.11.10 \
    && rm -rf /var/lib/apt/lists/*

FROM base AS deps
COPY package.json package-lock.json ./
# esbuild's install step can hit ETXTBSY on Docker's overlay filesystem (a race
# when it runs the binary it has just written); a retry gets past it.
RUN npm ci || (sleep 3 && npm ci) || (sleep 10 && npm ci)

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate
RUN npm run build

FROM base AS runner
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 AUTH_TRUST_HOST=true CHROMIUM_PATH=/usr/bin/chromium
COPY --from=builder /app ./
COPY docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh
EXPOSE 3000
ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["npm", "run", "start"]
