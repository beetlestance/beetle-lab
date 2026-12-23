import type { OutputBinding } from '../../../../domain/output-owner/index.js';
import type {
  OutputFileContext,
  OutputFileJob,
  OutputFileReceipt,
  OutputFileRecord,
} from '../../../../ports/output-bytes.js';
import { PhysicalFile, unlinkVerifiedFile } from '../custody/index.js';
import type { Location, Roots } from '../custody/index.js';
import type { FileJob } from './job.js';
import { locations, match, receipt } from './files.js';
import { prepare } from './mutations.js';
import { fail } from './errors.js';
import { LocalStaging } from './staging.js';
import type { Capture } from './staging.js';
import type { Claim } from './staging.js';

/** Verified staged bytes of one record, open for reading in chunks of at most 65536 bytes. */
export interface StagedSource {
  readonly bytes: number;
  read(position: number, length: number): Promise<Uint8Array>;
}
/** One admitted job of a remote publishing store, seen from outside the native port. */
export interface RemoteJob {
  /** Store close or the caller's signal; abort any network request with it. */
  readonly signal: AbortSignal;
  /** Throws `cancelled` or `deadline` once the job may not continue. */
  check(): void;
  /** A network operation returned: renews the caller's no-progress window. */
  progress(): void;
  remainingMs(): number;
  /** The local `prepare` of a transferring record: checked staging, created only when fresh. */
  prepareStaging(record: OutputFileRecord<OutputBinding>): Promise<OutputFileReceipt>;
  /** The staging receipt of the file `source` opened, flushed first, as local `prepare` returns it. */
  stagedReceipt(record: OutputFileRecord<OutputBinding>): Promise<OutputFileReceipt>;
  /** The staged file of a publishing record, matched to its staging identity; undefined when none. */
  source(record: OutputFileRecord<OutputBinding>): Promise<StagedSource | undefined>;
  /** Unlinks the staged file `source` opened; absence is rechecked after the job's closes. */
  discard(): Promise<void>;
  /** A published record must have no staged file left. */
  requireUnstaged(record: OutputFileRecord<OutputBinding>): Promise<void>;
}
export type RemoteCapture<T> = (claim: Claim) => (job: RemoteJob) => Promise<T>;

class StagedJob implements RemoteJob {
  readonly signal: AbortSignal;
  private staged?: { location: Location; file: PhysicalFile };
  constructor(
    private readonly job: FileJob<unknown>,
    private readonly roots: Roots,
  ) {
    this.signal = job.policy.signals();
  }
  check(): void {
    this.job.policy.check();
  }
  progress(): void {
    this.job.policy.progress();
  }
  remainingMs(): number {
    return this.job.policy.remainingMs();
  }
  prepareStaging(record: OutputFileRecord<OutputBinding>): Promise<OutputFileReceipt> {
    if (record.artifact.phase !== 'transferring') fail('invalid_input');
    return prepare(this.job, this.roots, record);
  }
  async stagedReceipt(record: OutputFileRecord<OutputBinding>): Promise<OutputFileReceipt> {
    const staged = this.staged;
    if (!staged) fail('invalid_input');
    await staged.file.sync();
    await this.job.tree.sync(staged.location.parent);
    return receipt(this.job, this.roots, record, staged.file, false);
  }
  async source(record: OutputFileRecord<OutputBinding>): Promise<StagedSource | undefined> {
    if (record.artifact.phase !== 'publishing' || record.artifact.identity === null) fail('invalid_input');
    const location = (await locations(this.job, this.roots, record, false)).stage;
    const file = await PhysicalFile.open(this.job.tree, location, false);
    if (!file) return undefined;
    file.requireLinks(1n);
    await match(file, this.roots, record, false);
    if (file.size !== BigInt(record.artifact.bytes)) fail('integrity');
    this.staged = { location, file };
    return { bytes: record.artifact.bytes, read: (position, length) => file.read(position, length) };
  }
  async discard(): Promise<void> {
    const staged = this.staged;
    if (!staged) fail('invalid_input');
    await staged.file.verify();
    await unlinkVerifiedFile(this.job.tree, staged.location, staged.file);
    await this.job.confirmAbsent([staged.location]);
  }
  async requireUnstaged(record: OutputFileRecord<OutputBinding>): Promise<void> {
    const location = (await locations(this.job, this.roots, record, false)).stage;
    await PhysicalFile.requireAbsent(this.job.tree, location.absentAncestor ?? location.path);
  }
}
/**
 * The staging half for a store that publishes elsewhere. Remote work runs inside an admitted
 * native job: the namespace lease, root checks, credits, deadline and close still apply, and
 * the job's own descriptors are closed and rechecked before its result escapes.
 */
export class RemoteStaging extends LocalStaging {
  remote<T>(context: OutputFileContext, capture: RemoteCapture<T>, paced = false): OutputFileJob<T> {
    const staged: Capture<T> = (job, claim) => {
      const work = capture(claim);
      return () => work(new StagedJob(job, this.roots));
    };
    return this.run(context, staged, paced);
  }
}
