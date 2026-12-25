# Static frontend container

web/Dockerfile bundles the current React application and serves it with a pinned
unprivileged NGINX image. Port8080, uid/gid 101, read-only rootfs and bounded writable
/tmp belong to deployment. No Node/backend/agent runtime shares this container.

/api/v2/, /mcp, the OAuth paths and their three metadata documents (decision 082) proxy to private backend:4311
through Docker DNS, all with backend-proxy.conf. /agent, the remote agents' WebSocket (decision 102), proxies
there too, with upgrade headers, an hour's read and send timeouts and the same X-Beetle-Client; the backend ignores its Host. worker_connections (2048)
is sized for 95 remote agents with 8 connections each, and request header buffers are bounded. Original Host,
Origin, Cookie and CSRF headers reach existing backend authorization. No automatic
upstream retries or proxy/request buffering; native HTTP transfer failures retain
their meaning. Backend deadlines remain authoritative. /healthz proves only the
static server is reachable, not installation/agent readiness.

SPA routes fall back to index.html. Assets are bundled locally. CSP permits the
existing React inline style attributes; scripts stay same-origin and connections add only
https://api.github.com, for the browser's optional daily release check (release-notice).
/docs/ adds the docs pages' inline scripts by sha256 hash only (docs-csp.conf, generated
by the docs build), never 'unsafe-inline'.
No credential/config/token enters the image. Pin changes require source/platform
verification and image scanning. Current recipes are rewrite components; published
legacy defaults stay unchanged until R0-R4 qualification.
