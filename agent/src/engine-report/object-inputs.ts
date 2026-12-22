import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { encode, presignGet, signHeaders } from './sigv4.js';
import type { Credentials } from './sigv4.js';

/** The artefact store the installation is bound to (decision 044), as the agent reads it from `BEETLE_S3_*`. */
export interface ObjectStoreSettings {
  readonly bucket: string;
  readonly endpoint?: string;
  readonly region: string;
  readonly prefix: string;
  readonly forcePathStyle: boolean;
}
type Environment = Readonly<Record<string, string | undefined>>;
const set = (environment: Environment, name: string): string | undefined => environment[name] || undefined;
function validStore(bucket: string, region: string, style: string | undefined): boolean {
  return (
    /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u.test(bucket) &&
    /^[a-z0-9-]{1,32}$/u.test(region) &&
    (style === undefined || style === 'true' || style === 'false')
  );
}
/** The store the environment names, or undefined when none is configured. Settings the backend refuses are refused here too. */
export function objectStoreFromEnvironment(environment: Environment): ObjectStoreSettings | undefined {
  const bucket = set(environment, 'BEETLE_S3_BUCKET');
  if (!bucket) return undefined;
  const endpoint = set(environment, 'BEETLE_S3_ENDPOINT');
  const prefix = set(environment, 'BEETLE_S3_PREFIX')?.replace(/^\/+|\/+$/gu, '') ?? '';
  const region = set(environment, 'BEETLE_S3_REGION') ?? set(environment, 'AWS_REGION') ?? 'us-east-1';
  const style = set(environment, 'BEETLE_S3_FORCE_PATH_STYLE');
  if (!validStore(bucket, region, style)) throw new Error('object_store');
  return { bucket, ...(endpoint ? { endpoint } : {}), region, prefix, forcePathStyle: style === 'true' };
}
const URL_LIFETIME_SECONDS = 600;
const sha256Empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
interface Address {
  readonly scheme: string;
  readonly host: string;
  readonly path: string;
}
/** An input the backend published to the artefact store, as the offer names it. */
export interface StoredInput {
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly id: string;
  readonly sha256: string;
  readonly bytes: number;
}
/**
 * Engine inputs in the artefact store (decision 044). With a store bound the backend publishes each
 * input to `<prefix>/inputs/<organisation>/<workspace>/<input>/<sha256>` when it is uploaded, and the
 * agent never copies it: it hands the engine a short-lived signed read URL (inputs read from the
 * store) or streams the object itself (inputs read through the agent). Secrets never go here, and no
 * object belongs to a run, so none is left behind by one.
 */
export class StoredInputs {
  constructor(
    private readonly store: ObjectStoreSettings,
    private readonly credentials: () => Promise<Credentials>,
    private readonly now: () => Date = () => new Date(),
  ) {}
  private address(input: StoredInput): Address {
    const key = [this.store.prefix, 'inputs', input.organizationId, input.workspaceId, input.id, input.sha256]
      .filter(Boolean)
      .join('/');
    const encoded = encode(key, true);
    const endpoint = new URL(this.store.endpoint ?? `https://s3.${this.store.region}.amazonaws.com`);
    const virtual = !this.store.forcePathStyle && this.store.endpoint === undefined;
    return virtual
      ? { scheme: endpoint.protocol.slice(0, -1), host: `${this.store.bucket}.${endpoint.host}`, path: `/${encoded}` }
      : { scheme: endpoint.protocol.slice(0, -1), host: endpoint.host, path: `/${this.store.bucket}/${encoded}` };
  }
  private async signer() {
    return { credentials: await this.credentials(), region: this.store.region, now: this.now() };
  }
  private async send(method: 'GET' | 'HEAD', input: StoredInput): Promise<IncomingMessage> {
    const place = this.address(input);
    const headers = signHeaders({ method, host: place.host, path: place.path }, {}, sha256Empty, await this.signer());
    const open = place.scheme === 'https' ? httpsRequest : httpRequest;
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = open(`${place.scheme}://${place.host}${place.path}`, { method, headers, timeout: 30_000 }, resolve);
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end();
    });
    if (response.statusCode !== 200) {
      response.resume();
      throw new Error('object_store');
    }
    return response;
  }
  /** The object is there with the offered size and the SHA-256 the backend recorded; nothing is read. */
  async verify(input: StoredInput): Promise<void> {
    const response = await this.send('HEAD', input);
    response.resume();
    const recorded = response.headers['x-amz-meta-beetle-sha256'];
    if (Number(response.headers['content-length']) !== input.bytes || recorded !== input.sha256)
      throw new Error('object_store');
  }
  /** The URL the engine reads the object from, with no token. */
  async url(input: StoredInput): Promise<string> {
    const place = this.address(input);
    return presignGet({ host: place.host, path: place.path }, place.scheme, await this.signer(), URL_LIFETIME_SECONDS);
  }
  /** The object's bytes, for an engine that reads through the agent; the caller checks the SHA-256 as it streams. */
  open(input: StoredInput): Promise<IncomingMessage> {
    return this.send('GET', input);
  }
}
