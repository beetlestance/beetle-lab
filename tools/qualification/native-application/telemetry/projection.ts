import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readDeliveryJson } from '../../../delivery/files.js';
import { record } from '../../resources/values.js';
import { publicSnapshot } from './snapshot.js';
import { failureFacts } from './failure.js';
import { overall } from './verdict.js';
import type { AttemptVerdict } from './verdict.js';
/** The attempt folders the driver writes, in order; any other layout projects no attempt. */
export async function attemptDirectories(root: string) {
  const names = (await readdir(root)).filter((name) => /^attempt-[0-9]+$/.test(name)).sort();
  const expected = names.map((_, index) => 'attempt-' + (index + 1));
  return names.length >= 1 && names.length <= 2 && names.every((name, index) => name === expected[index])
    ? names.map((name) => join(root, name))
    : [];
}
interface Expected {
  revision: string;
  architecture: string;
  harnessNode: string;
}
/** Closed facts of one attempt; missing, malformed or failed execution never becomes evidence. */
export async function projectAttempt(directory: string, expected: Expected) {
  let facts: ReturnType<typeof publicSnapshot> | null = null;
  let failure: ReturnType<typeof failureFacts> = null;
  try {
    const raw = await readDeliveryJson(join(directory, 'outcome-private.json'));
    let component: unknown;
    try {
      component = await readDeliveryJson(join(directory, 'component-private.json'));
    } catch {
      /* No component report available. */
    }
    failure = failureFacts(raw, component, record(record(raw).results).startup, expected.revision);
    const owner = record(await readDeliveryJson(join(directory, 'installation-owner.json')));
    assert(typeof owner.installationId === 'string');
    assert.equal(record(raw).harnessNode, expected.harnessNode);
    facts = publicSnapshot(raw, component, { ...expected, installationId: owner.installationId });
  } catch {
    /* Missing, malformed or failed execution never becomes accepted evidence. */
  }
  const verdict: AttemptVerdict = facts?.measurementStatus ?? 'failed';
  return { verdict, facts, failure };
}
/** Every attempt is kept; the decision is recomputed here, never copied from the driver. */
export function decide(attempts: readonly { verdict: AttemptVerdict }[]) {
  const verdicts = attempts.map((attempt) => attempt.verdict);
  return { attempts: verdicts.length, verdicts, outcome: overall(verdicts) };
}
