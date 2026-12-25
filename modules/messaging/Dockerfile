# modules/messaging/Dockerfile
# D-P1-1 house pattern: build context is the REPO ROOT, NOT modules/messaging —
# pnpm-lock.yaml and pnpm-workspace.yaml live OUTSIDE this directory, so a
# modules/messaging-only context cannot resolve them. Build with:
#   docker build -f modules/messaging/Dockerfile -t gremion/messages:<tag> .
# Mirrors modules/files/Dockerfile. The messages leaf is stateless (no PG/NATS,
# no migrations) and has no workspace deps — it bundles via esbuild (node builtins
# + global fetch only).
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
COPY modules/messaging/package.json ./modules/messaging/
RUN pnpm install --frozen-lockfile

# Copy the service sources.
COPY modules/messaging ./modules/messaging/

# Compile + bundle TypeScript → modules/messaging/dist/index.js
WORKDIR /repo/modules/messaging
RUN pnpm build

# pnpm deploy resolves the prod dependency tree into a self-contained dir.
WORKDIR /repo
# This service has no patched package (patches/), and pnpm otherwise stops a deploy on a patch
# it did not use. scripts/check-dependency-patches.test.mjs holds which images carry the setting.
RUN pnpm --filter messages-service --config.allowUnusedPatches=true deploy --prod --legacy /deploy

# ---- runtime ----
FROM node:26-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

COPY --from=builder /deploy/node_modules ./node_modules
COPY --from=builder /deploy/package.json ./
COPY --from=builder /repo/modules/messaging/dist ./dist

# A-021: run as the image's built-in non-root `node` user (uid/gid 1000).
USER node

EXPOSE 8080

# Liveness/readiness probe. The health route is guard-exempt and answers
# {"status":"ok"} on :8080.
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/index.js"]
