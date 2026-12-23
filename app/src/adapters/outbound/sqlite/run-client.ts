import type { RunMetadata } from '../../../ports/runs.js';
import type { Operation, Value } from './protocol.js';

/** The metadata client's run store and reader: each call is one worker operation. */
export function runClient(call: (operation: Operation) => Promise<Value>): RunMetadata {
  return {
    execute: (command) => call({ kind: 'run', command }) as ReturnType<RunMetadata['execute']>,
    retry: (command) => call({ kind: 'run', command }) as ReturnType<RunMetadata['retry']>,
    getRun: (key) => call({ kind: 'getRun', key }) as ReturnType<RunMetadata['getRun']>,
    getRunConfig: (key) => call({ kind: 'getRunConfig', key }) as ReturnType<RunMetadata['getRunConfig']>,
    previewRun: (request) => call({ kind: 'previewRun', request }) as ReturnType<RunMetadata['previewRun']>,
    listRuns: (query) => call({ kind: 'listRuns', query }) as ReturnType<RunMetadata['listRuns']>,
    cancel: (command) => call({ kind: 'cancelRun', command }) as ReturnType<RunMetadata['cancel']>,
    setNote: (command) => call({ kind: 'runNote', command }) as ReturnType<RunMetadata['setNote']>,
    pin: (command) => call({ kind: 'runPin', command }) as ReturnType<RunMetadata['pin']>,
    clearSetAside: (command) => call({ kind: 'clearRunSetAside', command }) as ReturnType<RunMetadata['clearSetAside']>,
  };
}
