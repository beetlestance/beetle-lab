/**
 * Decision 088: the stored secrets the backend sends for one attempt, held in memory only until the attempt is retired.
 * A restart loses them; the backend sends them again while the attempt has not begun.
 */
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Offer } from '@beetle/contracts';
import type { RunSecretsBody } from '@beetle/contracts/agent-link';
import { runtimeName } from '../backends/docker/index.js';
import type { Scope } from '../admission/index.js';
import { ProviderError } from '../providers/index.js';
import type { Catalog } from '../catalog/index.js';
import type { Providers } from '../staging/index.js';

/** Attempts waiting to be staged at once; the oldest gives way, and is sent again. */
const ATTEMPTS = 64;
type Key = Pick<Scope, 'organizationId' | 'workspaceId' | 'attemptId'>;
const identity = (key: Key) => `${key.organizationId}/${key.workspaceId}/${key.attemptId}`;
interface Held {
  readonly values: Map<string, string>;
  readonly missing: Set<string>;
}

async function staged(catalog: Catalog, key: Scope): Promise<string[]> {
  const roots = new Map(catalog.engines.map(({ profile }) => [profile.stagingRoot, profile.installationId] as const));
  const found: string[] = [];
  for (const [stagingRoot, installationId] of roots) {
    const folder = join(stagingRoot, runtimeName({ ...key, installationId }), 'secrets');
    const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    found.push(...names.map((name) => join(folder, name)));
  }
  return found;
}

export class RunSecrets {
  private readonly attempts = new Map<string, Held>();

  put(key: Key, body: RunSecretsBody): void {
    const id = identity(key);
    this.attempts.delete(id);
    if (this.attempts.size >= ATTEMPTS) this.attempts.delete(this.attempts.keys().next().value!);
    const values = new Map(body.secrets.map((secret) => [secret.name, secret.value]));
    this.attempts.set(id, { values, missing: new Set(body.missing) });
  }
  /** True when what was sent for this attempt is still here. */
  has(key: Key): boolean {
    return this.attempts.has(identity(key));
  }
  /** True while a stored secret of this offer has not arrived; one said to be gone is not waited for. */
  awaited(offer: Offer): boolean {
    const held = this.attempts.get(identity(offer));
    return (offer.secretReferences ?? []).some(
      (reference) =>
        reference.provider === 'lab' && !held?.values.has(reference.name) && !held?.missing.has(reference.name),
    );
  }
  /** What the installation controller needs of these: whether to wait, and what to remove. */
  forInstallation(catalog: Catalog) {
    return {
      awaited: (offer: Offer) => this.awaited(offer),
      holds: (key: Scope) => this.holds(catalog, key),
      wipe: (key: Scope) => this.wipe(catalog, key),
    };
  }
  forget(key: Key): void {
    this.attempts.delete(identity(key));
  }
  /** The same options, with stored secrets read from here and everything else from the installed providers. */
  inOptions<T extends { readonly providers: Providers }>(options: T): T {
    return { ...options, providers: this.providers(options.providers) };
  }
  private providers(installed: Providers): Providers {
    return {
      input: (request) => installed.input(request),
      secret: async (request) => {
        if (request.secret.provider !== 'lab') return installed.secret(request);
        const value = this.attempts.get(identity(request.authority))?.values.get(request.secret.name);
        if (value === undefined) throw new ProviderError('invalid_input');
        return new Uint8Array(Buffer.from(value));
      },
    };
  }
  /** True while this attempt has values here or files staged, so there is something to remove. */
  async holds(catalog: Catalog, key: Scope): Promise<boolean> {
    return this.attempts.has(identity(key)) || (await staged(catalog, key)).length > 0;
  }
  /** Removes the staged secret files of an attempt that no longer runs, ahead of the rest of its cleanup. */
  async wipe(catalog: Catalog, key: Scope): Promise<void> {
    this.forget(key);
    for (const file of await staged(catalog, key)) await rm(file, { force: true });
  }
}
