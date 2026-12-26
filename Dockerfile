# syntax=docker/dockerfile:1
#
# CrackPay's two servers in one image: the website with its playground, and the demo API.
# deploy/docker-compose.yml runs both on a server.
#
#   docker build --platform linux/amd64 -t crackpay .
#
# The code runs from TypeScript through tsx, as it does in development, so there is no build step.
# Node 22.13 or newer: the session store uses node:sqlite.
FROM node:22-bookworm-slim
ENV NODE_ENV=production CRACKPAY_HOME=/var/data NODE_OPTIONS="--no-deprecation --no-warnings"
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN pnpm install --frozen-lockfile && pnpm store prune
RUN mkdir -p /var/data && chown node:node /var/data
USER node
# Each service sets its own working directory and file: see deploy/docker-compose.yml.
CMD ["node", "--import", "tsx", "src/server.ts"]
