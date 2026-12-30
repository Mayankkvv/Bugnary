FROM node:24-bookworm-slim AS base
WORKDIR /srv
COPY package*.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY apps/extension/package.json apps/extension/
COPY packages/shared/package.json packages/shared/

FROM base AS dependencies
RUN npm ci --omit=dev -w @bugnary/api -w @bugnary/worker --no-audit --no-fund
COPY packages/shared/src packages/shared/src
ENV NODE_ENV=production
USER node

FROM dependencies AS api
COPY apps/api/src apps/api/src
CMD ["node","apps/api/src/server.js"]

FROM docker:29-cli AS cli
FROM dependencies AS worker
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
COPY sandbox/*.js sandbox/
COPY apps/worker/src apps/worker/src
CMD ["node","apps/worker/src/worker.js"]

FROM base AS ui
RUN npm ci -w @bugnary/web --no-audit --no-fund
COPY packages/shared/src packages/shared/src
COPY apps/web apps/web
ARG VITE_API_URL
RUN npm run build -w @bugnary/web

FROM caddy:2-alpine AS proxy
COPY --from=ui /srv/apps/web/dist /srv
COPY ops/Caddyfile /etc/caddy/Caddyfile
