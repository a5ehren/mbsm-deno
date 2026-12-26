# syntax=docker/dockerfile:1

FROM denoland/deno:debian AS builder
WORKDIR /app
COPY package.json deno.json deno.lock ./
RUN deno ci
COPY . .
RUN deno task web:build

FROM denoland/deno:alpine AS runtime
WORKDIR /app
COPY package.json deno.json deno.lock ./
RUN deno ci --prod
COPY --from=builder /app/src ./src
COPY --from=builder /app/web/dist ./web/dist
RUN deno cache src/main.ts
ENV DATA_DIR=/app/minecraft-data \
    NODE_ENV=production \
    PORT=3001
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD deno eval "try { const r = await fetch('http://127.0.0.1:3001/api/health'); if (!r.ok) Deno.exit(1); } catch { Deno.exit(1); }"
CMD ["deno", "run", "--allow-env", "--allow-read", "--allow-write", "--allow-net", "src/main.ts"]
