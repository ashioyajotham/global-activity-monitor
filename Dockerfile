# Multi-stage Node 22 Alpine image for Option B live hosted backend (Fly.io / Render / Railway / VPS)
FROM node:22-alpine AS builder
RUN apk add --no-cache python3 make g++
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-alpine
RUN apk add --no-cache ca-certificates su-exec && mkdir -p /data && chown -R node:node /data
WORKDIR /app
COPY --from=builder /app/node_modules ./node_modules
COPY --chown=node:node LICENSE NOTICE package.json server.js scan-worker.js pipeline.js storylines.js event-evidence.js event-record.js discovery.js feeds.js crisis-feeds.js llm-triage.js embeddings.js geo-engine.js geocoding.js countries-data.js observation.js db.js index.html ./
COPY --chown=node:node scripts/claim-shadow.js scripts/link-claims.js scripts/score-claims.js scripts/compare-scan.js scripts/export-history.js ./scripts/
COPY --chown=node:node data ./data
COPY --chown=node:node public ./public

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    DB_PATH=/data/monitor.db \
    CORS_ORIGINS=https://ashioyajotham.github.io

EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/api/health >/dev/null || exit 1

CMD ["sh", "-c", "chown -R node:node /data && exec su-exec node node server.js"]
