# syntax=docker/dockerfile:1

# Build: installs dsh and packs the one product package, then initializes a
# Web profile for initial installs and offline upgrades. Build context is
# the repository root:
#   docker build -f docker/Dockerfile -t ds-superagent:local .
FROM node:24-bookworm-slim AS build

ARG NPM_REGISTRY=https://registry.npmjs.org/
ARG DSH_VERSION=0.3.0-rc.1

RUN corepack enable \
    && npm config set registry "$NPM_REGISTRY" --global \
    && COREPACK_NPM_REGISTRY="$NPM_REGISTRY" pnpm config set registry "$NPM_REGISTRY" --global \
    && npm install -g "@deepseek-ai/dsh@${DSH_VERSION}" \
        --allow-scripts=@deepseek-ai/dsh-subprocess-local,node-pty,koffi,@google/genai,protobufjs

COPY superagent/ /src/superagent/

# The client and Office bundles are committed. Build the package, then let
# `dsh plugin add` install its host, client and search provider together.
RUN cd /src/superagent \
    && npm ci --ignore-scripts --no-fund --no-audit \
    && npm run build

# pnpm 11 refuses lifecycle scripts until the exact dependency identities are
# allowed. These are the native runtime dependencies required by the package.
# Keep the profile at the same depth as /data so the pnpm file: reference
# still resolves to /opt/ds-superagent.tgz after installation.
RUN DSH_HOME=/dsh-template dsh plugin --profile web list \
    && printf '\nallowBuilds:\n  "@deepseek-ai/dsh-subprocess-local@%s": true\n  "koffi@3.1.1": true\n  "node-pty@1.2.0-beta.15": true\n' "$DSH_VERSION" \
        >> /dsh-template/profiles/web/pnpm-workspace.yaml
RUN cd /src/superagent \
    && npm pack --pack-destination /tmp \
    && mv /tmp/ds-superagent-*.tgz /opt/ds-superagent.tgz \
    && DSH_HOME=/dsh-template dsh plugin --profile web add /opt/ds-superagent.tgz \
    && chmod -R a+rX /dsh-template/profiles/web

FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash git curl ca-certificates \
        python3 python3-pip python3-venv \
        build-essential jq ripgrep unzip zip ffmpeg less procps gosu \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable

COPY --from=build /usr/local/ /usr/local/
COPY --from=build /dsh-template/profiles/web /opt/dsh-template/profiles/web
COPY --from=build /opt/ds-superagent.tgz /opt/ds-superagent.tgz
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY docker/docker.patch.yml /opt/ds-superagent/docker.patch.yml

ENV DSH_HOME=/data \
    DSH_PERMISSION_MODE=danger-full-access \
    DS_SUPERAGENT_WORKSPACE=/workspace

WORKDIR /workspace
EXPOSE 3080
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]

LABEL org.opencontainers.image.title="DS SuperAgent" \
      org.opencontainers.image.description="DS SuperAgent Main, Router and Workers served by dsh web" \
      org.opencontainers.image.source="https://github.com/IceFireIcer/DS-SuperAgent" \
      org.opencontainers.image.licenses="Apache-2.0"
