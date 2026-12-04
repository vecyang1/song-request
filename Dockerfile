# Multi-stage minimal production image for song-request v3.0 (Node 22 + built-in node:sqlite)
FROM node:22-alpine AS deps
WORKDIR /app
RUN apk add --no-cache git
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:22-alpine AS assets
WORKDIR /app
RUN apk add --no-cache git
COPY package.json package-lock.json ./
COPY scripts/stage_pdfjs.mjs ./scripts/stage_pdfjs.mjs
RUN npm ci && node scripts/stage_pdfjs.mjs

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    BIND=0.0.0.0 \
    DATA_DIR=/data

COPY --from=deps /app/node_modules ./node_modules
COPY package.json server.js ./
COPY src ./src
COPY public ./public
COPY --from=assets /app/public/vendor/pdfjs ./public/vendor/pdfjs
COPY data/songs.json data/songs.sample.json ./data/
COPY data/templates ./data/templates

RUN mkdir -p /data && chown -R node:node /app /data

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then(r => r.json()).then(d => process.exit(d && d.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--no-warnings=ExperimentalWarning", "server.js"]
