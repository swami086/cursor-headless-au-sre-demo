# syntax=docker/dockerfile:1
# sre-agent-runtime — Node 22 host for the SRE demo.
# No kubeconfig, no host ~/.orbit/graph.duckdb mount. Context graph is the sidecar.

FROM node:22-bookworm-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY scripts/build-web.mjs scripts/build-web.mjs
COPY scripts/build-workflows.mjs scripts/build-workflows.mjs
COPY web ./web
COPY src ./src
COPY config ./config
COPY scripts ./scripts
RUN npm run build

FROM node:22-bookworm-slim AS runtime

WORKDIR /app

# QUACK_TOKEN is set by Compose and cloudrun-service.yaml. The client
# falls back to the sidecar's baked demo token when the variable is unset.
ENV NODE_ENV=production \
    PORT=8080 \
    CONTEXT_GRAPH_QUACK_URL=http://127.0.0.1:9494 \
    RUNTIME_STATE_DRIVER=firestore \
    GOOGLE_CLOUD_PROJECT=propane-galaxy-498403-n8 \
    CONTROL_PLANE_BASE_URL=http://127.0.0.1:8080 \
    HOME=/home/node

RUN mkdir -p /app /home/node \
    && chown node:node /app /home/node

ARG TARGETARCH
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && case "${TARGETARCH}" in \
      amd64) HCLEDIT_SHA=f95214bae776e9b6bb1406189e438aaa592332e8bb10640099b6fee80b7930a2 ;; \
      arm64) HCLEDIT_SHA=82787da77998b6cbc0816a20ac3e0752987ffae899dfba47e015dff1d2ae6f12 ;; \
      *) echo "unsupported TARGETARCH ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
    && curl -fsSL "https://github.com/minamijoyo/hcledit/releases/download/v0.2.19/hcledit_0.2.19_linux_${TARGETARCH}.tar.gz" -o /tmp/hcledit.tar.gz \
    && echo "${HCLEDIT_SHA}  /tmp/hcledit.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/hcledit.tar.gz -C /tmp \
    && mv /tmp/hcledit /usr/local/bin/hcledit \
    && chmod 0755 /usr/local/bin/hcledit \
    && rm -f /tmp/hcledit.tar.gz \
    && apt-get purge -y curl \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/dist/web ./dist/web
COPY --from=build --chown=node:node /app/dist/workflow-bundle.js ./dist/workflow-bundle.js
COPY --from=build --chown=node:node /app/src ./src
COPY --from=build --chown=node:node /app/config ./config
COPY --from=build --chown=node:node /app/scripts ./scripts
COPY --chown=node:node ./scenarios ./scenarios
COPY --chown=node:node ./infra ./infra
COPY --chown=node:node ./agents/packed ./agents/packed

USER node

# Quack client ATTACH needs extensions pre-installed. Official builds
# reject unsigned install unless allow_unsigned_extensions is set at create().
RUN npm ci --omit=dev \
    && mkdir -p /app/data \
    && node --experimental-strip-types --input-type=module -e "import { DuckDBInstance } from '@duckdb/node-api'; const db = await DuckDBInstance.create(':memory:', { allow_unsigned_extensions: 'true' }); const conn = await db.connect(); await conn.run('INSTALL quack;'); await conn.run('LOAD quack;'); await conn.run('INSTALL duckpgq FROM community;'); await conn.run('INSTALL otlp FROM community;'); await conn.run('LOAD duckpgq;'); await conn.run('LOAD otlp;');"

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz/ready').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--experimental-strip-types", "src/server.ts"]
