FROM node:20.19-bookworm-slim AS deps
WORKDIR /app

COPY server/package*.json ./server/
COPY server/prisma ./server/prisma
RUN cd server && npm ci && npx prisma generate

COPY web/package*.json ./web/
RUN cd web && npm ci

FROM node:20.19-bookworm-slim AS build
WORKDIR /app

COPY --from=deps /app/server/node_modules ./server/node_modules
COPY --from=deps /app/web/node_modules ./web/node_modules
COPY server ./server
COPY web ./web

RUN cd web && npm run build
RUN cd server && npm run build

FROM node:20.19-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3001

COPY --from=build /app/server/package*.json ./server/
COPY --from=build /app/server/node_modules ./server/node_modules
COPY --from=build /app/server/prisma ./server/prisma
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/web/dist ./web/dist

EXPOSE 3001
CMD ["node", "server/dist/index.js"]
