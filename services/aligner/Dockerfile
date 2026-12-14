# syntax=docker/dockerfile:1
# The read-along alignment service. Build from the repository root:
#   docker build -f services/aligner/Dockerfile -t biblionox-aligner .
FROM node:24-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/sdk/package.json packages/sdk/
COPY packages/api-client/package.json packages/api-client/
COPY packages/ui/package.json packages/ui/
COPY services/aligner/package.json services/aligner/
COPY server/package.json server/
COPY web/package.json web/
RUN npm install --global npm@11.20.0 --no-audit --no-fund \
    && npm ci --no-audit --no-fund --ignore-scripts
COPY tsconfig.base.json ./
COPY packages/sdk packages/sdk
COPY services/aligner services/aligner
RUN npm run build -w @biblionox/sdk -w @biblionox/aligner && npm prune --omit=dev --ignore-scripts

FROM node:24-trixie-slim
# The alignment program and its speech models run on the CPU here. For a GPU, run an inference
# server on the GPU machine and set ALIGNER_CTC_SERVER_URL (see docs/read-along.md).
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY services/aligner/install-align.sh /tmp/install-align.sh
RUN sed -i 's/\r$//' /tmp/install-align.sh \
  && sh /tmp/install-align.sh /opt/align \
  && npm cache clean --force
ENV NODE_ENV=production \
    PORT=3334 \
    ALIGNER_WORK_DIR=/work \
    STALIGN_BIN=/opt/align/bin/align
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/sdk packages/sdk
COPY --from=build /app/services/aligner/package.json services/aligner/
COPY --from=build /app/services/aligner/dist services/aligner/dist
COPY LICENSE THIRD-PARTY-NOTICES.md ./
RUN mkdir -p /work /home/node/.local/share && chown -R node:node /work /home/node/.local
USER node
# /work holds intermediate files per book (about 4 GB for a 10 hour book while it runs);
# the speech models are downloaded on first use into the second volume.
VOLUME ["/work", "/home/node/.local/share"]
EXPOSE 3334
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "services/aligner/dist/index.js"]
