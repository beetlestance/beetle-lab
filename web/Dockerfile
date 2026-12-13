ARG NODE_IMAGE=node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54
ARG NGINX_IMAGE=ghcr.io/nginx/nginx-unprivileged:1.30.7-alpine3.24-slim@sha256:8432c57ac86f178741af2b89948bd9087cb9df1c415bc1ab4d23735c4f0e3e61

FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS bundle
WORKDIR /build
COPY package.json package-lock.json ./
COPY app/package.json ./app/package.json
COPY agent/package.json ./agent/package.json
COPY contracts/package.json ./contracts/package.json
COPY web/package.json ./web/package.json
COPY engines/k6/package.json ./engines/k6/package.json
RUN npm ci --ignore-scripts --include=optional
COPY tsconfig.base.json ./
COPY contracts/src ./contracts/src
COPY contracts/engines/k6/v1 ./contracts/engines/k6/v1
COPY contracts/scripts/standalone.ts ./contracts/scripts/standalone.ts
# web/vite.config.ts loads the k6 engine config, which imports this schema.
COPY contracts/runner/v1/target-runtime-units.schema.json ./contracts/runner/v1/target-runtime-units.schema.json
COPY web ./web
COPY LICENSE ./LICENSE
RUN npm run build:web

FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS docs
WORKDIR /build/site
COPY site/package.json site/package-lock.json ./
RUN npm ci --ignore-scripts --include=optional
COPY site ./
# The API reference page reads the operation catalogue at build time.
COPY contracts/api/v2/http-operations.json /build/contracts/api/v2/http-operations.json
# The release notes page renders the repository changelog.
COPY CHANGELOG.md /build/CHANGELOG.md
RUN npm run build

FROM ${NGINX_IMAGE} AS frontend
ARG VCS_REF=unknown
LABEL org.opencontainers.image.source="https://github.com/beetlestance/beetle-lab" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.revision=$VCS_REF
COPY --from=bundle /build/web/dist /usr/share/nginx/html
COPY --from=docs /build/site/dist /usr/share/nginx/html/docs
COPY web/container/nginx.conf /etc/nginx/nginx.conf
COPY LICENSE /usr/share/licenses/beetle-lab/LICENSE
# The pinned base still ships busybox 1.37.0-r31 and OpenSSL 3.5.9 (so does 1.30.9-alpine3.24-slim).
# Take only the busybox and OpenSSL fixes (CVE-2026-140044, CVE-2026-107494, CVE-2026-124709) at
# exact versions, so the build never pulls whatever is newest; remove once the base ships them.
# Alpine keeps only the latest revision in its index: if one is withdrawn the build fails here,
# and the pins move to the new revisions after the image vulnerability gate passes on them.
USER root
RUN apk add --no-cache busybox=1.37.0-r32 busybox-binsh=1.37.0-r32 ssl_client=1.37.0-r32 \
      libcrypto3=3.5.10-r0 libssl3=3.5.10-r0
USER 101:101
EXPOSE 8080
HEALTHCHECK NONE
STOPSIGNAL SIGQUIT
ENTRYPOINT ["nginx", "-g", "daemon off;"]
