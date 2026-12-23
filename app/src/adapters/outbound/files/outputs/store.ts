import type { OutputBinding } from '../../../../domain/output-owner/index.js';
import { OutputByteError } from '../../../../ports/output-bytes.js';
import type {
  OutputByteStore,
  OutputFileContext,
  OutputFileJob,
  OutputFileRecord,
  OutputFileReceipt,
} from '../../../../ports/output-bytes.js';
import type { NativePort } from '../custody/index.js';
import { fields, runRecord } from './capture.js';
import { prepare, publish } from './mutations.js';
import type {
  OutputDeletionStore,
  OutputDeletionIntent,
  OutputDeletionRequest,
  OutputDeletionReceipt,
} from '../../../../ports/output-deletion.js';
import { captureDeletion, captureDeletionIntent, prepareRemoval, remove } from './removal.js';
import { read } from './content.js';
import { fail } from './errors.js';
import { LocalStaging, ownProcess } from './staging.js';
import type { Capture, StagingOptions } from './staging.js';

export type StoreOptions = StagingOptions;
/** Local publication on top of the shared staging half: promotion into the sibling published root. */
class LocalOutputStore extends LocalStaging implements OutputByteStore<OutputBinding>, OutputDeletionStore {
  override prepare(
    input: OutputFileRecord<OutputBinding>,
    context: OutputFileContext,
  ): OutputFileJob<OutputFileReceipt> {
    return this.run(context, (job, claim) => {
      const value = claim(input);
      return () => prepare(job, this.roots, value);
    });
  }
  publish(input: OutputFileRecord<OutputBinding>, context: OutputFileContext): OutputFileJob<OutputFileReceipt> {
    return this.run(context, (job, claim) => {
      const value = claim(input);
      return () => publish(job, this.roots, value);
    });
  }
  read(input: Parameters<OutputByteStore<OutputBinding>['read']>[0], context: OutputFileContext): OutputFileJob<void> {
    const paced = input.paced === true;
    const names = ['record', 'start', 'endExclusive', 'sink', ...(paced ? ['paced'] : [])];
    const capture: Capture<void> = (job, claim) => {
      const request = fields(input, names);
      const value = claim(request.record, 'shared');
      const sink = fields(request.sink, ['write']);
      if (typeof sink.write !== 'function') fail('invalid_input');
      if (typeof request.start !== 'number' || typeof request.endExclusive !== 'number') fail('invalid_input');
      const range = {
        start: request.start,
        endExclusive: request.endExclusive,
        write: (bytes: Uint8Array) =>
          Reflect.apply(sink.write as (bytes: Uint8Array) => Promise<void>, request.sink, [bytes]) as Promise<void>,
      };
      return () => read(job, this.roots, value, range);
    };
    return this.run(context, capture, paced);
  }
  prepareRemoval(input: OutputDeletionIntent, context: OutputFileContext): OutputFileJob<OutputDeletionRequest> {
    return this.run(context, (job, claim) => {
      const intent = captureDeletionIntent(input, (raw) => runRecord(claim(raw)));
      return () => prepareRemoval(job, this.roots, intent, this.movedAtNs);
    });
  }
  remove(input: OutputDeletionRequest, context: OutputFileContext): OutputFileJob<OutputDeletionReceipt> {
    return this.run(context, (job, claim) => {
      const request = captureDeletion(input, (raw) => runRecord(claim(raw)), this.roots);
      return () => remove(job, this.roots, request, this.movedAtNs);
    });
  }
}
/** Private native/clock fault seam; production callers use index.ts only. */
export function openStore(
  options: StoreOptions,
  seam?: { nativePort: NativePort; clock?: () => number },
): Promise<OutputByteStore<OutputBinding> & OutputDeletionStore> {
  const owner = new LocalOutputStore();
  if (!ownProcess(owner)) return Promise.reject(new OutputByteError('busy'));
  return owner.initialize(options, seam).then(() => owner);
}
