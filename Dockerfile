# syntax=docker/dockerfile:1.24
#
# Multi-stage Dockerfile for Reborn Apps (reborn-task + reborn-notes).
#
# Targets:
#   - reborn-task  : production runtime for reborn-task (port 4200)
#   - reborn-notes : production runtime for reborn-notes (port 4201)
#
# Build examples:
#   docker build --target reborn-task  -t reborn-task  .
#   docker build --target reborn-notes -t reborn-notes .
#
# Used by docker-compose.prod.yml via `build.target`.

# ─── Base: shared Node + pnpm layer ────────────────────────────
FROM node:24.22.3-alpine AS base
WORKDIR /app
RUN npm install -g pnpm@11.1.2 --quiet

# ─── Deps: install workspace + build shared packages ───────────
# Kept separate from app builds so its cache is reused between task/notes.
FROM base AS deps
# Dummy DATABASE_URL so `prisma generate` (package postinstall) does not fail.
ENV DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy" \
    NX_DAEMON=false
COPY . .
RUN pnpm install --frozen-lockfile
# Each app's tsconfig.json extends its generated .svelte-kit/tsconfig.json, and
# the root tsconfig.json references both apps, so Vite resolves both of them while
# building either one ("Tsconfig not found .../reborn-task/.svelte-kit/..." in the
# notes build). Generate both here, as CI does before its build step. The builds
# used to pass only because .dockerignore let a .svelte-kit left on the host into
# the context. `vite build` syncs its own app again with the stage's env.
RUN cd apps/reborn-task && pnpm exec svelte-kit sync \
    && cd ../reborn-notes && pnpm exec svelte-kit sync
# @reborn/database ships as compiled dist (apps resolve via package.json main),
# so it must be built explicitly before building the SvelteKit apps.
RUN pnpm nx build @reborn/database

# ─── Build: reborn-task ────────────────────────────────────────
# SvelteKit bakes PUBLIC_* env vars and NODE_ENV at build time, so each app
# needs its own build stage with the correct env. PUBLIC_SITE_URL is a build
# ARG so non-reapps.eu deployments can override via --build-arg.
FROM deps AS build-task
ARG PUBLIC_SITE_URL=https://reapps.eu
ENV NODE_ENV=production \
    PUBLIC_BASE_PATH=/task \
    PUBLIC_SITE_URL=${PUBLIC_SITE_URL}
RUN pnpm nx build reborn-task

# ─── Build: reborn-notes ───────────────────────────────────────
FROM deps AS build-notes
ARG PUBLIC_SITE_URL=https://reapps.eu
ENV NODE_ENV=production \
    PUBLIC_BASE_PATH=/notes \
    PUBLIC_SITE_URL=${PUBLIC_SITE_URL}
RUN pnpm nx build reborn-notes

# ─── Runtime: reborn-task ──────────────────────────────────────
FROM base AS reborn-task
# Lift adapter-node's 512K body-size cap to 1 MiB so it matches the app's own
# request-body ceiling (MAX_BODY_BYTES in hooks.server.ts). The 512K default
# rejected legitimate large payloads (the client allows up to ~680 KB ciphertext
# bodies) with a 413 that API routes catch and surface as a 500, wedging sync.
ENV NODE_ENV=production \
    BODY_SIZE_LIMIT=1M
COPY --from=build-task --chown=node:node /app /app
USER node
EXPOSE 4200
# Prisma migrations run on boot (idempotent), as the owner of the schema
# (DATABASE_MIGRATION_URL, falling back to DATABASE_URL). Then the runtime role
# the applications connect as (DATABASE_URL) is created or updated and granted
# access: a no-op when no separate owner URL is set. Only reborn-task runs
# both - reborn-notes shares the same database.
CMD ["sh", "-c", "pnpm --filter @reborn/database exec prisma migrate deploy && node packages/database/dist/provision-app-role.js && exec node apps/reborn-task/build"]

# ─── Runtime: reborn-notes ─────────────────────────────────────
FROM base AS reborn-notes
# See reborn-task above: 1 MiB body limit to match MAX_BODY_BYTES and admit large
# notes (the 512K adapter-node default 413'd them, surfaced as 500, wedging sync).
ENV NODE_ENV=production \
    BODY_SIZE_LIMIT=1M
COPY --from=build-notes --chown=node:node /app /app
USER node
EXPOSE 4201
CMD ["node", "apps/reborn-notes/build"]
