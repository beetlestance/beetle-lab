import { isAbsolute } from 'node:path';
import type { Offer } from '@beetle/contracts';
import type { SealedSecret, SecretBinding, SecretStore } from '../../../ports/secrets.js';
import type { RunSecrets, SecretVault } from '../../../ports/secret-vault.js';
import { createSecretKey, readSecretKey, seal, unseal } from './key.js';
import type { SecretKey } from './key.js';

export interface VaultOptions {
  readonly store: SecretStore;
  readonly path: string;
  /** The operator named the file, so Lab never makes one there. */
  readonly provided: boolean;
  log(line: string): void;
}
const MISSING = 'The secrets key is missing';
const BROKEN = 'The secrets key file cannot be used';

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
      log(JSON.stringify({ component: 'backend', event: 'secrets_unavailable', reason }));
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
      await this.making;
    }
    return this.key && seal(this.key, place, value);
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
    for (const { name, reference, version } of wanted) {
      const row = rows.find((item) => item.id === reference);
      // The destination the run was admitted with must still be the one the secret allows.
      const allowed = row && row.name === name && version?.slice(version.indexOf('@') + 1) === row.destination;
      const value = allowed && this.key ? unseal(this.key, row, row) : null;
      if (value === null) missing.push(name);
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
