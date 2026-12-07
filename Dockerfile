# Production images, built by .github/workflows/deploy.yml.
#
#   runtime   the API and the worker: one image, two commands. The default target, so it stays last.
#   tools     applies database migrations and runs the seed.

FROM node:22-bookworm-slim AS base
WORKDIR /app
# openssl is needed by the Prisma command line
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Every dependency, build tools included. "npm ci" also generates the Prisma client, so it needs the schema.
FROM base AS deps
COPY package.json package-lock.json prisma7.config.ts ./
COPY libs/database/prisma ./libs/database/prisma
RUN npm ci

FROM deps AS build
COPY . .
RUN npm run build

FROM build AS tools
ENV NODE_ENV=production CHECKPOINT_DISABLE=1
USER node
CMD ["npx", "prisma", "migrate", "deploy"]

# Production dependencies only. No install scripts: postinstall needs the Prisma command line, which is
# not a production dependency, and the native modules used here ship ready-built.
FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
CMD ["node", "dist/apps/api/main.js"]
