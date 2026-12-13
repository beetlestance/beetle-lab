/**
 * One event read at a time across every open stream, so streams together hold at most one of
 * the metadata worker's two large-operation slots and never starve event ingestion.
 */
export class ReadLane {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
    const guarded = () => (signal.aborted ? Promise.reject(new Error('Stream closed')) : read());
    const result = this.tail.then(guarded, guarded);
    this.tail = result.catch(() => undefined);
    return result;
  }
}
