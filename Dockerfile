FROM node:24-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends mono-mcs libmono-system-windows-forms4.0-cil libmono-system-web-extensions4.0-cil && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md tsconfig.json vite.config.ts index.html portal.html ./
COPY bridge/ bridge/
COPY client/ client/
COPY gateway/ gateway/
COPY public/ public/
COPY scripts/ scripts/
COPY server/ server/
COPY shared/ shared/
COPY src/ src/
COPY test/ test/
ARG PORTAL_ORIGIN
RUN npm run client:pack && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORTAL_HOST=0.0.0.0 PORTAL_PORT=8080 PORTAL_DATA=/data
RUN mkdir /data && chown node:node /data
COPY --from=build /app/package.json /app/LICENSE /app/NOTICE /app/THIRD_PARTY_NOTICES.md ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/release/codex-hub-client-windows-*.zip ./release/
COPY --from=build /app/scripts/workbench-state.mjs ./scripts/
COPY --from=build /app/gateway ./gateway
COPY --from=build /app/shared ./shared
USER node
EXPOSE 8080
CMD ["node","gateway/index.ts"]
