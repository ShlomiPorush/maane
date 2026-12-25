# syntax=docker/dockerfile:1
# Maane: the server (with the built web UI) and the worker in one image. Build context: repository root.
# The server runs by default; the worker runs with the command `node dist/worker/index.js`.

FROM node:26.14.0-bookworm-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# Node 25 and later no longer ship corepack; it reads the pnpm version from "packageManager".
RUN npm install --global corepack@0.36.0 && corepack enable
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY config config
COPY packages packages
COPY apps apps
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @maane/server --filter @maane/worker --filter @maane/web run build
# sharp (the email's images) is a native module, so the server bundle leaves it out (--external:sharp, as sharp
# documents for bundlers). pnpm's documented deploy writes the server's production dependencies from the lockfile,
# sharp with its prebuilt libvips for this platform among them, into a directory of their own.
RUN pnpm --filter @maane/server deploy --prod /runtime

# The bundles need no node_modules but sharp, from the deploy. Runs as node on a read-only root file system; only
# /tmp is written.
FROM node:26.14.0-bookworm-slim
ARG VERSION=dev
ENV NODE_ENV=production \
    MAANE_VERSION=${VERSION} \
    PORT=8080 \
    MAANE_MIGRATIONS_DIR=drizzle \
    MAANE_WEB_DIR=dist/web
WORKDIR /app
COPY --from=build /src/apps/server/dist/server ./dist/server
COPY --from=build /src/apps/worker/dist/worker ./dist/worker
COPY --from=build /src/apps/web/dist ./dist/web
COPY --from=build /runtime/node_modules ./node_modules
# sharp loads with its libvips here, or the build stops.
RUN node -e "require('sharp')"
COPY apps/server/drizzle ./drizzle
USER node
EXPOSE 8080
# docker rollout runs this in the old container before it stops it: the server's health check then fails, so Traefik
# drops it while it still serves (docs/deployment.md, section 8). Three failed checks 10 s apart take about 36 s.
LABEL docker-rollout.pre-stop-hook="touch /tmp/drain && sleep 45"
# One check for the server and the worker: a fresh worker heartbeat, which only the worker writes in its own /tmp, or
# else the server answering ready while it does not drain.
HEALTHCHECK --interval=10s --timeout=5s --start-period=90s --retries=3 CMD ["node", "dist/server/healthcheck.js"]
CMD ["node", "dist/server/index.js"]
