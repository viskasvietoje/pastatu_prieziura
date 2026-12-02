# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
WORKDIR /app
RUN apk add --no-cache openssl

# ---- deps: install full node_modules (incl. devDependencies, needed for build) ----
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

# ---- build: compile Next.js + generate the Prisma client ----
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate
RUN npm run build

# ---- runtime: minimal image, only the standalone server output ----
FROM base AS runtime
ENV NODE_ENV=production
ENV AUTH_TRUST_HOST=true
RUN addgroup -S app && adduser -S app -G app

COPY --from=build /app/public ./public
COPY --from=build --chown=app:app /app/.next/standalone ./
COPY --from=build --chown=app:app /app/.next/static ./.next/static
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=build /app/node_modules/prisma ./node_modules/prisma
COPY --from=build /app/package.json ./package.json

USER app
EXPOSE 3000
ENV PORT=3000
CMD ["node", "server.js"]
