# syntax=docker/dockerfile:1

# Official Node 24 Alpine base; NODE_IMAGE can be overridden at build time.
ARG NODE_IMAGE=node:24-alpine

FROM ${NODE_IMAGE} AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# Plan 002 adds prisma/schema.prisma; the guard keeps this image buildable
# before and after the schema lands, without a Dockerfile edit. The directory
# always exists so the runtime stage can copy it unconditionally.
RUN if [ -f prisma/schema.prisma ]; then pnpm prisma generate; fi \
    && mkdir -p node_modules/.prisma
RUN pnpm build

# One-shot migration/seed job. Dev dependencies and source are kept on purpose:
# the job needs the Prisma CLI and tsx.
FROM build AS migrator
CMD ["sh", "-c", "pnpm migrate && pnpm seed"]

FROM build AS prod-deps
# Drop dev dependencies. Scripts are skipped because the root postinstall calls
# the Prisma CLI, which pruning has just removed; the client is already
# generated in the build stage.
RUN pnpm prune --prod --ignore-scripts

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
# Prisma writes its generated client outside the package links; copy it
# explicitly so pruning can never drop it.
COPY --from=build --chown=node:node /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./package.json
# i18n catalogs live in src/i18n/locales and are loaded from process.cwd() at
# runtime (plan 003 revision 2); the dist-only runtime must carry them too.
COPY --from=build --chown=node:node /app/src/i18n/locales ./src/i18n/locales
# The runtime user writes rotating logs under LOG_DIR (default: logs).
RUN mkdir -p /app/logs && chown node:node /app/logs
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
