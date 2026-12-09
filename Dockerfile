# syntax=docker/dockerfile:1

# Node 24, pinned to the same image as Dockerfile.eval and Dockerfile.worker.
FROM public.ecr.aws/docker/library/node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20 AS development
WORKDIR /app

ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci

ENV NODE_ENV=development
COPY . .
EXPOSE 3000
CMD ["node", "scripts/docker/verify-dev-supabase.mjs"]
