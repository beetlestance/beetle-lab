import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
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
interface Address {
  readonly scheme: string;
  readonly host: string;
  readonly path: string;
}
/**
 * Engine inputs in the artefact store (decision 044, plan EP3). The agent puts each staged input under
 * `<prefix>/engine-inputs/<installation>/<run>/` and hands the engine a short-lived signed read URL, so
 * the engine fetches the bytes from the store and never carries store credentials. Secrets never go here.
 */
export class ObjectInputs {
  constructor(
    private readonly store: ObjectStoreSettings,
    private readonly installationId: string,
    private readonly credentials: () => Promise<Credentials>,
    private readonly now: () => Date = () => new Date(),
  ) {}
  private address(run: string, name: string): Address {
    const key = [this.store.prefix, 'engine-inputs', this.installationId, run, name].filter(Boolean).join('/');
    const encoded = encode(key, true);
    const endpoint = new URL(this.store.endpoint ?? `https://s3.${this.store.region}.amazonaws.com`);
    const virtual = !this.store.forcePathStyle && this.store.endpoint === undefined;
    return virtual
      ? { scheme: endpoint.protocol.slice(0, -1), host: `${this.store.bucket}.${endpoint.host}`, path: `/${encoded}` }
      : { scheme: endpoint.protocol.slice(0, -1), host: endpoint.host, path: `/${this.store.bucket}/${encoded}` };
  }
  private send(
    method: 'PUT' | 'DELETE',
    place: Address,
    headers: Record<string, string>,
    body?: Readable,
  ): Promise<number> {
    const open = place.scheme === 'https' ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const req = open(
        `${place.scheme}://${place.host}${place.path}`,
        { method, headers, timeout: 30_000 },
        (response) => {
          response.resume();
          response.on('end', () => resolve(response.statusCode ?? 0));
        },
      );
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      if (body) void pipeline(body, req).catch(reject);
      else req.end();
    });
  }
  /** Uploads one staged input and returns the URL the engine reads it from. */
  async publish(
    run: string,
    file: { readonly name: string; readonly size: number; readonly sha256: string },
    body: Readable,
  ): Promise<string> {
    const place = this.address(run, file.name);
    const credentials = await this.credentials();
    const signer = { credentials, region: this.store.region, now: this.now() };
    const headers = signHeaders(
      { method: 'PUT', host: place.host, path: place.path },
      {
        'content-length': String(file.size),
        'x-amz-checksum-sha256': Buffer.from(file.sha256, 'hex').toString('base64'),
      },
      file.sha256,
      signer,
    );
    const status = await this.send('PUT', place, headers, body);
    if (status !== 200) throw new Error('object_store');
    return presignGet({ host: place.host, path: place.path }, place.scheme, signer, URL_LIFETIME_SECONDS);
  }
  /** Best effort once the run is over; the operator's lifecycle rule on `engine-inputs/` is the backstop. */
  async remove(run: string, names: readonly string[]): Promise<void> {
    const credentials = await this.credentials();
    for (const name of names) {
      const place = this.address(run, name);
      const signer = { credentials, region: this.store.region, now: this.now() };
      const headers = signHeaders({ method: 'DELETE', host: place.host, path: place.path }, {}, sha256Empty, signer);
      await this.send('DELETE', place, headers).catch(() => undefined);
    }
  }
}
const sha256Empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
