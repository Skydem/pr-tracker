FROM node:22-bookworm-slim AS builder

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY prisma ./prisma
RUN npx prisma generate

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim AS runner

ARG APP_UID=1000
ARG APP_GID=1000
ARG CLAUDE_CODE_VERSION=2.1.333
ARG GH_CLI_VERSION=2.104.0

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl git ca-certificates curl \
  && rm -rf /var/lib/apt/lists/* \
  && ARCH="$(dpkg --print-architecture)" \
  && curl -fsSL "https://github.com/cli/cli/releases/download/v${GH_CLI_VERSION}/gh_${GH_CLI_VERSION}_linux_${ARCH}.tar.gz" \
    | tar -xz -C /tmp \
  && mv "/tmp/gh_${GH_CLI_VERSION}_linux_${ARCH}/bin/gh" /usr/local/bin/gh \
  && rm -rf "/tmp/gh_${GH_CLI_VERSION}_linux_${ARCH}" \
  && gh --version \
  && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
  && mkdir -p /home/app \
  && chown -R "${APP_UID}:${APP_GID}" /home/app

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/prisma ./prisma
COPY ai-review ./ai-review
COPY package*.json ./

ENV NODE_ENV=production
ENV HOME=/home/app
ENV CLAUDE_CONFIG_DIR=/home/app/.claude

USER ${APP_UID}:${APP_GID}

EXPOSE 3000

CMD ["npm", "start"]
