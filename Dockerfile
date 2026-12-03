# Runs the API and durable matching engine as a single Render web service.
# frontend/ is deployed separately to Vercel.
FROM oven/bun:1

WORKDIR /app

COPY package.json bun.lock* ./
COPY backend/package.json backend/bun.lock* ./backend/
COPY engine/package.json engine/bun.lock* ./engine/

# Prisma's generator needs the schema before dependencies are installed.
COPY backend/prisma ./backend/prisma

RUN bun install --frozen-lockfile \
    && cd backend && bun install --frozen-lockfile \
    && cd ../engine && bun install --frozen-lockfile

COPY backend ./backend
COPY engine ./engine
COPY scripts/start-production.ts ./scripts/start-production.ts

RUN cd backend && bunx prisma generate

ENV NODE_ENV=production

# Startup applies additive Prisma migrations before starting the API and engine.
CMD ["bun", "run", "scripts/start-production.ts"]
