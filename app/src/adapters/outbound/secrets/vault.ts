import { isAbsolute } from 'node:path';
import type { Offer } from '@beetle/contracts';
import type { SealedSecret, SealedSecretRow, SecretBinding, SecretStore } from '../../../ports/secrets.js';
import type { RunSecrets, SecretVault } from '../../../ports/secret-vault.js';
import { fitsHeader, headerSecretProblems } from '../../../domain/environments/index.js';
import { createSecretKey, readSecretKey, seal, unseal } from './key.js';
import type { SecretKey } from './key.js';

type Wanted = NonNullable<Offer['secretReferences']>[number];

export interface VaultOptions {
  readonly store: SecretStore;
  readonly path: string;
  /** The operator named the file, so Lab never makes one there. */
  readonly provided: boolean;
  log(line: string): void;
}
const MISSING = 'The secrets key is missing';
const BROKEN = 'The secrets key file cannot be used';
const unavailable = (reason: string, code?: string) =>
  JSON.stringify({ component: 'backend', event: 'secrets_unavailable', reason, ...(code ? { code } : {}) });
/** The system's name for a failure, such as ENOSPC: never its message, which holds a path. */
const systemCode = (error: unknown): string | undefined => {
  const code: unknown = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : undefined;
};

/** Replaced since the run was admitted with something its header cannot carry: the run then fails at setup. */
const unfit = (offer: Offer, name: string, value: string): boolean =>
  !fitsHeader(value) && headerSecretProblems(offer.config, [name]).length > 0;

/**
 * The one place a value is encrypted or decrypted. A missing or unusable key stops secrets only: nothing here is
 * needed to start the backend or to read the database.
 */
class Vault implements SecretVault {
  private key: SecretKey | null = null;
  private problem: string | null = null;
  private making: Promise<SecretKey | null> | undefined;
  constructor(private readonly options: VaultOptions) {}

  async start(): Promise<void> {
    const { store, path, provided, log } = this.options;
    try {
      if (!isAbsolute(path)) throw new Error('Secrets key path is not absolute');
      this.key = await readSecretKey(path);
      if (!this.key && (provided || (await store.count()) > 0)) this.problem = MISSING;
      await store.useKey(this.key?.id ?? null);
    } catch {
      this.problem = BROKEN;
    }
    if (this.problem) {
      const reason = this.problem === MISSING ? 'key_missing' : 'key_unusable';
      log(unavailable(reason));
    }
  }
  status(): { available: boolean; problem: string | null } {
    return { available: this.problem === null, problem: this.problem };
  }
  /** The first secret of an installation makes its key; a key is never made while secrets exist without it. */
  private async make(): Promise<SecretKey | null> {
    const { store, path } = this.options;
    if ((await store.count()) > 0) return null;
    const key = (await readSecretKey(path)) ?? (await createSecretKey(path));
    await store.useKey(key.id);
    return (this.key = key);
  }
  async seal(place: SecretBinding, value: string): Promise<SealedSecret | null> {
    if (this.problem) return null;
    if (!this.key) {
      this.making ??= this.make().finally(() => (this.making = undefined));
      // Nothing was left behind, so the next save tries again.
      await this.making.catch((error: unknown) => {
        this.options.log(unavailable('key_not_written', systemCode(error)));
      });
    }
    return this.key && seal(this.key, place, value);
  }
  async mark(offer: Offer): Promise<string | null> {
    const wanted = (offer.secretReferences ?? []).filter((reference) => reference.provider === 'lab');
    if (!wanted.length) return null;
    const ids = wanted.map((reference) => reference.reference);
    const rows = await this.options.store.sealed(offer.organizationId, ids);
    // Every write has its own nonce, so this is the values' identity without reading one.
    return JSON.stringify(ids.map((id) => rows.find((row) => row.id === id)?.nonce ?? null));
  }
  private open(rows: readonly SealedSecretRow[], wanted: Wanted): string | null {
    const { name, reference, version } = wanted;
    const row = rows.find((item) => item.id === reference);
    // The destination the run was admitted with must still be the one the secret allows.
    const allowed = row && row.name === name && version?.slice(version.indexOf('@') + 1) === row.destination;
    return allowed && this.key ? unseal(this.key, row, row) : null;
  }
  /** The values an offer's stored secrets have now. One that is gone, moved or unreadable is named, not filled. */
  async forOffer(offer: Offer): Promise<RunSecrets> {
    const wanted = (offer.secretReferences ?? []).filter((reference) => reference.provider === 'lab');
    const found: { name: string; value: string }[] = [];
    const missing: string[] = [];
    if (!wanted.length) return { values: found, missing };
    const rows = await this.options.store.sealed(
      offer.organizationId,
      wanted.map((reference) => reference.reference),
    );
    for (const asked of wanted) {
      const { name } = asked;
      const value = this.open(rows, asked);
      if (value === null || unfit(offer, name, value)) missing.push(name);
      else found.push({ name, value });
    }
    return { values: found, missing };
  }
}
export async function openSecretVault(options: VaultOptions): Promise<SecretVault> {
  const vault = new Vault(options);
  await vault.start();
  return vault;
}
