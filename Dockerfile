# Overwinter service image. Build from the repository root:
#   docker build -t overwinter .
#   docker run --rm -p 4020:4020 overwinter                  # local mode
#   docker run --rm -p 4020:4020 --env-file .env overwinter  # testnet mode
FROM node:24-slim AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY service/package.json service/
RUN pnpm install --frozen-lockfile --filter @pq-apps/overwinter...
COPY service/ service/
RUN pnpm --filter @pq-apps/overwinter run build \
 && pnpm --filter @pq-apps/overwinter deploy --prod --legacy /out

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4020
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
USER node
EXPOSE 4020
HEALTHCHECK --interval=30s --timeout=6s CMD node -e "fetch('http://127.0.0.1:4020/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]
