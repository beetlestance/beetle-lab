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
COPY tools/build-api.ts ./tools/build-api.ts
COPY contracts/src ./contracts/src
COPY contracts/engines ./contracts/engines
COPY contracts/runner/v1/target-runtime-units.schema.json ./contracts/runner/v1/target-runtime-units.schema.json
COPY app/src ./app/src
RUN npm run build:api

FROM ${NODE_IMAGE} AS backend
# Runtime uses bundled code and installed engine dependencies, never package managers.
RUN rm -rf /usr/local/lib/node_modules/npm /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg
# Take the base Alpine branch's latest busybox (security fixes reach the index before the Node
# base is rebuilt). Upgrading in place stays within the base's Alpine release; exact pins broke
# builds whenever Alpine withdrew a revision.
RUN apk upgrade --no-cache busybox busybox-binsh ssl_client
WORKDIR /beetle
ARG VCS_REF=unknown
LABEL org.opencontainers.image.source="https://github.com/beetlestance/beetle-lab" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.revision=$VCS_REF
ENV NODE_ENV=production
COPY --from=bundle /build/app/dist ./backend
COPY app/package.json ./package.json
COPY LICENSE ./LICENSE
USER 1000:1000
EXPOSE 4311
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=3 CMD ["node", "/beetle/backend/health.js"]
STOPSIGNAL SIGTERM
ENTRYPOINT ["node", "/beetle/backend/main.js"]
