# syntax=docker/dockerfile:1
#
# CrackPay's two servers in one image: the website (landing page plus the built docs) and the
# demo API. deploy/docker-compose.yml runs both on a server.
#
#   docker build --platform linux/amd64 -t crackpay .
#
# The servers run from TypeScript through tsx, as they do in development. Two things are built:
# the docs, a Docusaurus site built to static files in its own stage so its toolchain stays out of
# the final image, and the pay page's browser wallet, a single bundle.
# Node 22.13 or newer: the session store uses node:sqlite.
FROM node:22-bookworm-slim AS docs
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/docs apps/docs
RUN pnpm install --frozen-lockfile --filter @crackpay/docs
RUN pnpm --filter @crackpay/docs build

FROM node:22-bookworm-slim
ENV NODE_ENV=production CRACKPAY_HOME=/var/data NODE_OPTIONS="--no-deprecation --no-warnings"
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN pnpm install --frozen-lockfile --filter '!@crackpay/docs' && pnpm store prune
# The pay page's wallet runs in the browser: bundle it, with the SDK's WebAssembly beside it.
RUN pnpm --filter @crackpay/web build
COPY --from=docs /app/apps/docs/build apps/docs/build
RUN mkdir -p /var/data && chown node:node /var/data
USER node
# Each service sets its own working directory and file: see deploy/docker-compose.yml.
CMD ["node", "--import", "tsx", "src/server.ts"]
