import type { StagingSeam } from '../files/outputs/index.js';
import { s3Target } from './config.js';
import type { S3StoreConfig } from './config.js';
import { S3Client } from './client.js';
import { credentialChain, processEnvironment } from './credentials.js';
import type { CredentialEnvironment } from './credentials.js';
import { nativeIo } from './transport.js';
import type { HttpIo } from './transport.js';

/** Private fault seam for `app/test/object-store`; production passes none. */
export interface S3Seam extends Partial<StagingSeam> {
  readonly io?: HttpIo;
  readonly environment?: CredentialEnvironment;
  readonly now?: () => Date;
  readonly partBytes?: number;
}
/** A client for one bound store and the sockets it owns; the caller closes `io`. */
export function connect(store: S3StoreConfig, seam: S3Seam | undefined): { client: S3Client; io: HttpIo } {
  const target = s3Target(store);
  const io = seam?.io ?? nativeIo();
  const credentials = credentialChain(seam?.environment ?? processEnvironment(), io, Date.now);
  return { client: new S3Client(target, credentials, io, seam?.now), io };
}
