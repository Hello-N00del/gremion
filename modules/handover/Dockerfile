# modules/handover/Dockerfile
# House pattern: the build context is the REPO ROOT, NOT modules/handover: the
# pnpm-lock.yaml and pnpm-workspace.yaml live OUTSIDE this directory, so a
# modules/handover-only context cannot resolve the workspace. Build with:
#   docker build -f modules/handover/Dockerfile -t gremion/handover:<tag> .
# Mirrors modules/board/Dockerfile. The handover leaf bundles @gremion/tenant-store (per-tenant
# handover store). The tenant store's own workspace dependencies (the kernel database package,
# module-catalogue, generated-clients, retention) arrive transitively, and `pnpm install
# --frozen-lockfile` needs every one of them in the tree, so they are copied here; the leaf
# itself depends on none of them directly (test/no-phantom-stura-db.test.ts). NO @gremion/ports.
#
# Only the leaf's own package.json, migrations, src and scripts are copied from modules/handover:
# its app/ half is overlaid onto gremion-ui, never run here, and its tests and READMEs are not
# part of the image (test/deploy-drift.test.ts pins the four COPY lines).
FROM node:26-alpine AS builder
WORKDIR /repo

# node:26-alpine no longer bundles corepack (dropped from core in Node 25+);
# install it from npm first so `corepack enable pnpm` has a binary to enable.
# The pnpm version actually used is still pinned by package.json's
# "packageManager" field (read lazily on first `pnpm` invocation, i.e. after
# the COPY below), so this does not change which pnpm version builds the app.
RUN npm install -g corepack && corepack enable pnpm

# Install workspace deps (cache-friendly: package manifests first).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches/
COPY packages/db/package.json ./packages/db/
COPY packages/generated-clients/package.json ./packages/generated-clients/
COPY packages/module-catalogue/package.json ./packages/module-catalogue/
COPY packages/tenant-store/package.json ./packages/tenant-store/
COPY packages/storage/package.json ./packages/storage/
COPY packages/retention/package.json ./packages/retention/
COPY modules/handover/package.json ./modules/handover/
RUN pnpm install --frozen-lockfile

# Copy workspace package sources + the service sources.
COPY packages/db ./packages/db/
COPY packages/generated-clients ./packages/generated-clients/
COPY packages/module-catalogue ./packages/module-catalogue/
COPY packages/tenant-store ./packages/tenant-store/
COPY packages/storage ./packages/storage/
COPY packages/retention ./packages/retention/
COPY modules/handover/migrations ./modules/handover/migrations/
COPY modules/handover/src ./modules/handover/src/
COPY modules/handover/scripts ./modules/handover/scripts/

# Bundle TypeScript -> modules/handover/dist
WORKDIR /repo/modules/handover
RUN pnpm build

# pnpm deploy resolves the package into a self-contained dir.
WORKDIR /repo
RUN pnpm --filter handover-service deploy --prod --legacy /deploy

# ---- runtime ----
FROM node:26-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

COPY --from=builder /deploy/node_modules ./node_modules
COPY --from=builder /deploy/package.json ./
COPY --from=builder /repo/modules/handover/dist ./dist
COPY --from=builder /repo/modules/handover/migrations ./migrations

# Run as the image's built-in non-root `node` user (uid/gid 1000).
USER node

EXPOSE 8080

# Liveness/readiness probe. The health route is guard-exempt and answers
# {"status":"ok"} on :8080.
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/index.js"]
