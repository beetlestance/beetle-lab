/** How long a refresh token that was just used still answers with what it already got. */
const GRACE_MS = 30_000;
const MAX_ENTRIES = 1024;

/** The pair a rotation issued, as it was sent. */
export interface Rotated {
  readonly access: string;
  readonly refresh: string;
  readonly accessExpiresAt: string;
  readonly expiresAt: string;
}
interface Entry {
  readonly clientId: string;
  readonly deadline: number;
  readonly outcome: Promise<Rotated | undefined>;
}

/**
 * Two refreshes at once, or one repeated because its reply was lost, are one rotation: for a short time the used token
 * is answered with the same pair. The pair is kept in memory only, so after a restart the repeat counts as reuse.
 */
export class Rotations {
  private readonly recent = new Map<string, Entry>();
  constructor(private readonly now: () => number) {}
  /** The rotation this token started a moment ago. */
  find(digest: string, clientId: string): Promise<Rotated | undefined> | undefined {
    for (const [key, entry] of this.recent) if (entry.deadline <= this.now()) this.recent.delete(key);
    const found = this.recent.get(digest);
    return found?.clientId === clientId ? found.outcome : undefined;
  }
  /** Notes the rotation before it runs, so that a second request cannot slip in; a refused one is forgotten. */
  async run(digest: string, clientId: string, rotate: () => Promise<Rotated | undefined>) {
    const outcome = rotate();
    if (this.recent.size >= MAX_ENTRIES) this.recent.delete(this.recent.keys().next().value!);
    const entry: Entry = { clientId, deadline: this.now() + GRACE_MS, outcome };
    this.recent.set(digest, entry);
    const forget = () => {
      if (this.recent.get(digest) === entry) this.recent.delete(digest);
    };
    try {
      const rotated = await outcome;
      if (!rotated) forget();
      return rotated;
    } catch (error) {
      forget();
      throw error;
    }
  }
}
