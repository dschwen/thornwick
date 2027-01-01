# syntax=docker/dockerfile:1
# One Dockerfile, three targets:
#   dev   – toolchain image; source is bind-mounted by docker-compose
#   build – content bundle, typecheck, tests, then client (Vite) + server (esbuild) builds
#   prod  – minimal runtime: Node serves the built client + WebSocket game server

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/content/package.json packages/content/
COPY apps/client/package.json apps/client/
COPY apps/server/package.json apps/server/
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

FROM deps AS dev
# Run as the unprivileged "node" user (uid 1000) so files created in the
# bind-mounted source tree are owned by the host user.
RUN chown -R node:node /app
USER node
ENV NODE_ENV=development
EXPOSE 5173 8080

FROM deps AS build
COPY . .
RUN npm run content && npm run typecheck && npm test && npm run build && npx tsx tools/pipeline/budget.ts apps/client/dist

FROM node:${NODE_VERSION}-alpine AS prod
WORKDIR /app
ENV NODE_ENV=production PORT=8080 CLIENT_DIST=/app/public DATA_DIR=/data CONTENT_ROOT=/app/content
RUN mkdir -p /data && chown node:node /data
COPY --from=build /app/apps/server/dist/main.js ./server.js
# QuickJS for mod packs (DESIGN.md §12.3): the bundle loads it from beside server.js.
COPY --from=build /app/node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm ./emscripten-module.wasm
COPY --from=build /app/apps/client/dist ./public
# The versioned content bundle the server loads and checks (DESIGN.md §12.1).
COPY --from=build /app/packages/content/dist/content-*.json ./content/dist/
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "--no-warnings=ExperimentalWarning", "server.js"]
