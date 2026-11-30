FROM node:22-slim AS builder
WORKDIR /app

# Build frontend
COPY client/package*.json ./client/
RUN npm --prefix client ci
COPY client/ ./client/
RUN npm --prefix client run build

# Build backend
COPY server/package*.json ./server/
RUN npm --prefix server ci
COPY server/ ./server/
RUN npm --prefix server run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3001
ENV TRUST_PROXY=true

COPY --from=builder /app/server/package*.json ./server/
RUN npm --prefix server ci --omit=dev
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/server/db ./server/db
COPY --from=builder /app/client/dist ./client/dist

EXPOSE 3001
CMD ["node", "server/dist/index.js"]
