# syntax=docker/dockerfile:1
FROM node:22-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/sdk/package.json packages/sdk/
COPY packages/api-client/package.json packages/api-client/
COPY packages/ui/package.json packages/ui/
COPY services/aligner/package.json services/aligner/
COPY server/package.json server/
COPY web/package.json web/
RUN npm install --global npm@11.20.0 --no-audit --no-fund \
    && npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages packages
COPY services services
COPY server server
COPY web web
RUN npm run build && npm prune --omit=dev

FROM node:22-trixie-slim
ENV NODE_ENV=production \
    PORT=3333 \
    DB_DIALECT=sqlite \
    DB_STORAGE=/data/biblionox.db \
    CACHE_DIR=/data/cache
# ffmpeg checks and converts downloaded audiobooks (acquisition imports).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages packages
COPY --from=build /app/server/package.json server/
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/web/dist web/dist
COPY LICENSE THIRD-PARTY-NOTICES.md ./
# /books exists so a named volume mounted there (as in the demo) is writable by the server.
RUN mkdir -p /data /app/plugins /books && chown node:node /data /app/plugins /books
USER node
VOLUME ["/data", "/app/plugins"]
EXPOSE 3333
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
