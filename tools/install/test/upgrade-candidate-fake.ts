import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import type { CandidateOperation, ProbeRound } from '../upgrade/index.js';

/** A candidate stack that passes unless a test scripts its probe rounds. */
export interface CandidateScript {
  round?: (base: ProbeRound, index: number) => ProbeRound;
  start?: () => Promise<void>;
  stop?: () => Promise<void>;
  readonly operations: CandidateOperation[];
  starts: number;
  stops: number;
}
const capabilities = JSON.parse(await readFile('contracts/fixtures/valid/capabilities.json', 'utf8')) as {
  journalAuthority: string;
  observation: Record<string, unknown>;
};
export function fakeCandidate(
  script: CandidateScript,
  expected: () => Promise<{ authority: string; installationId: string }>,
) {
  return (operation: CandidateOperation) => {
    script.operations.push(operation);
    return {
      async start() {
        script.starts += 1;
        await script.start?.();
        let index = 0;
        return {
          async probe(): Promise<ProbeRound> {
            const { authority, installationId } = await expected();
            const body = {
              ...capabilities,
              journalAuthority: authority,
              observation: { ...capabilities.observation, installationId },
            };
            const base: ProbeRound = {
              backendRunning: true,
              agentRunning: true,
              readiness: { status: 503, body: { status: 'not_ready', reason: 'upgrade_pending' } },
              agentHealth: { status: 200, body: { status: 'ok', storage: 'ready' } },
              capabilities: { status: 200, body },
            };
            return script.round ? script.round(base, index++) : base;
          },
          async stop() {
            script.stops += 1;
            await script.stop?.();
          },
        };
      },
    };
  };
}
export const fastTiming = { timeoutMs: 40, intervalMs: 1, now: () => performance.now(), sleep: async () => undefined };
