ARG NODE_IMAGE=node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54

FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS bundle
WORKDIR /build
COPY package.json package-lock.json ./
COPY app/package.json ./app/package.json
COPY agent/package.json ./agent/package.json
COPY contracts/package.json ./contracts/package.json
COPY web/package.json ./web/package.json
COPY engines/k6/package.json ./engines/k6/package.json
RUN npm ci --ignore-scripts --include=optional
COPY tsconfig.base.json tsconfig.node.json ./
COPY tools/build-install.ts ./tools/build-install.ts
COPY tools/install ./tools/install
COPY tools/recovery ./tools/recovery
COPY contracts/src ./contracts/src
COPY contracts/engines ./contracts/engines
COPY contracts/runner/v1/target-runtime-units.schema.json ./contracts/runner/v1/target-runtime-units.schema.json
COPY agent/src ./agent/src
COPY app/src ./app/src
RUN node --import tsx tools/build-install.ts

FROM ${NODE_IMAGE} AS installer
# Runtime uses bundled code and installed engine dependencies, never package managers.
RUN rm -rf /usr/local/lib/node_modules/npm /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg
# Alpine 3.25's busybox 1.38.0-r9 in the pinned Node base has CVE-2026-124747. amd64's index has
# the fixed 1.38.0-r13; arm64's still has only r9 (engineering exception E05). Pinned per
# TARGETARCH at exact versions so the build never pulls whatever is newest; any other
# architecture is refused. Remove once the base ships the fix on both architectures.
ARG TARGETARCH
RUN case "$TARGETARCH" in \
      amd64) busybox_version=1.38.0-r13 ;; \
      arm64) busybox_version=1.38.0-r9 ;; \
      *) echo "no Alpine package pins for TARGETARCH '$TARGETARCH'" >&2; exit 1 ;; \
    esac \
    && apk add --no-cache busybox="$busybox_version" busybox-binsh="$busybox_version" \
      ssl_client="$busybox_version"
WORKDIR /beetle
ARG VCS_REF=unknown
LABEL org.opencontainers.image.source="https://github.com/beetlestance/beetle-lab" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.revision=$VCS_REF
ENV NODE_ENV=production
COPY --from=bundle /build/tools/install/dist ./install
COPY LICENSE ./LICENSE
USER 1000:1000
HEALTHCHECK NONE
STOPSIGNAL SIGTERM
ENTRYPOINT ["node", "/beetle/install/main.js", "--agent-worker", "/beetle/install/agent-worker.js", "--backend-worker", "/beetle/install/backend-worker.js"]
