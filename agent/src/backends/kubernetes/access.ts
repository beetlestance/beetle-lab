import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';

/** How the agent reaches and authenticates to one cluster's API server. */
export interface Access {
  readonly server: URL;
  readonly ca: Buffer;
  /** A bearer token, read again for each call so a rotated service account token is picked up. */
  readonly token?: () => string;
  readonly cert?: Buffer;
  readonly key?: Buffer;
}
const SERVICE_ACCOUNT = '/var/run/secrets/kubernetes.io/serviceaccount';
type Document = Record<string, unknown>;

const record = (value: unknown): Document | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Document) : undefined;
const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

/** The pod's own service account: the API server's address from the environment, its CA and token from the mount. */
export function inClusterAccess(environment: Readonly<Record<string, string | undefined>> = process.env): Access {
  const host = environment.KUBERNETES_SERVICE_HOST;
  const port = environment.KUBERNETES_SERVICE_PORT;
  if (!host || !port) throw new Error('kubernetes_access: not running in a cluster');
  const url = host.includes(':') ? `https://[${host}]:${port}` : `https://${host}:${port}`;
  const tokenPath = `${SERVICE_ACCOUNT}/token`;
  readFileSync(tokenPath);
  return {
    server: new URL(url),
    ca: readFileSync(`${SERVICE_ACCOUNT}/ca.crt`),
    token: () => readFileSync(tokenPath, 'utf8').trim(),
  };
}
function entry(list: unknown, name: string, field: string): Document {
  const items = Array.isArray(list) ? (list as unknown[]) : [];
  const found = items.map(record).find((item) => item?.name === name);
  const value = record(found?.[field]);
  if (!value) throw new Error(`kubernetes_access: ${field} "${name}" is not in the kubeconfig`);
  return value;
}
/** A value held inline as base64 `<field>-data` or in a file `<field>`, the file relative to the kubeconfig. */
function material(section: Document, field: string, base: string): Buffer | undefined {
  const inline = textOf(section[`${field}-data`]);
  if (inline) return Buffer.from(inline, 'base64');
  const file = textOf(section[field]);
  return file ? readFileSync(resolve(base, file)) : undefined;
}
function bearer(user: Document, base: string): Pick<Access, 'token'> {
  const token = textOf(user.token);
  const tokenFile = textOf(user.tokenFile);
  if (token) return { token: () => token };
  return tokenFile ? { token: () => readFileSync(resolve(base, tokenFile), 'utf8').trim() } : {};
}
function credentials(user: Document, base: string): Pick<Access, 'token' | 'cert' | 'key'> {
  if (user.exec || user['auth-provider'] || user.username || user.password)
    throw new Error('kubernetes_access: only token, tokenFile and client certificate users are supported');
  const cert = material(user, 'client-certificate', base);
  const key = material(user, 'client-key', base);
  const token = bearer(user, base);
  if (!token.token && !(cert && key)) throw new Error('kubernetes_access: the user has no credentials');
  return { ...token, ...(cert && key ? { cert, key } : {}) };
}
/** The current context of a kubeconfig file (YAML or JSON). TLS verification cannot be switched off. */
export function kubeconfigAccess(path: string): Access {
  const base = dirname(path);
  const config = record(parse(readFileSync(path, 'utf8')));
  const context = textOf(config?.['current-context']);
  if (!config || !context) throw new Error('kubernetes_access: the kubeconfig has no current-context');
  const selected = entry(config.contexts, context, 'context');
  const cluster = entry(config.clusters, textOf(selected.cluster) ?? '', 'cluster');
  const user = entry(config.users, textOf(selected.user) ?? '', 'user');
  if (cluster['insecure-skip-tls-verify'] === true) throw new Error('kubernetes_access: TLS verification is required');
  const server = textOf(cluster.server);
  const ca = material(cluster, 'certificate-authority', base);
  if (!server || !ca) throw new Error('kubernetes_access: the cluster needs a server and a certificate authority');
  const url = new URL(server);
  if (url.protocol !== 'https:') throw new Error('kubernetes_access: the API server must be https');
  return { server: url, ca, ...credentials(user, base) };
}
