/** Times and records each external store case; the first failure stops the cases after it. */
import { closedFacts } from './values.js';
import type { CaseName, CaseResult } from './values.js';

export class Recorder<Name extends string = CaseName> {
  readonly results: Partial<Record<Name, CaseResult>> = {};
  readonly roots: string[] = [];
  phase = 'startup';
  /** Private failure text per case, for the job log only. */
  readonly failures: string[] = [];
  private cleanups = 0;
  private cleanupFailures = 0;

  /** An evidence root whose container logs are printed when the profile fails. */
  root(path: string): void {
    this.roots.push(path);
  }
  async run<T>(name: Name, work: () => Promise<{ state: T; facts: Record<string, unknown> }>): Promise<T> {
    this.phase = name;
    const started = performance.now();
    const seconds = () => Math.round((performance.now() - started) / 100) / 10;
    try {
      const { state, facts } = await work();
      this.results[name] = { status: 'passed', seconds: seconds(), facts: closedFacts(facts) };
      console.log(JSON.stringify({ case: name, status: 'passed', seconds: seconds() }));
      return state;
    } catch (error) {
      this.results[name] = { status: 'failed', seconds: seconds(), facts: {} };
      this.failures.push(`${name}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      console.log(JSON.stringify({ case: name, status: 'failed', seconds: seconds() }));
      throw error;
    }
  }
  /** Runs one owned cleanup; a failure is counted, never thrown over the case's own failure. */
  async cleanup(work: () => Promise<unknown>): Promise<void> {
    this.cleanups++;
    try {
      await work();
    } catch (error) {
      this.cleanupFailures++;
      this.failures.push(`cleanup: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    }
  }
  /** True only when every owned cleanup ran and succeeded. */
  cleanupVerified(expected: number): boolean {
    return this.cleanups === expected && this.cleanupFailures === 0;
  }
}
