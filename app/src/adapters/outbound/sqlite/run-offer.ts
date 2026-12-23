import { encodeJson, RUNNER_MAXIMUM_OFFER_BYTES, validate } from '@beetle/contracts';
import type { Offer } from '@beetle/contracts';
import { K6_INPUT_TOTAL_BYTES, k6InputBytes, prepareK6SecretReferences } from '@beetle/contracts/engine-config/k6';
import type { Run, SuiteRevision } from '@beetle/contracts/api';
import { chosenRecordings } from '@beetle/contracts/recordings';
import { digestMutationIntent } from '../../../application/namespaces/index.js';
import { requireRule } from '../../../domain/namespaces/index.js';
import type { RunProfilePin } from '../execution-profiles/index.js';
import { k6ConfigSchema } from '../execution-profiles/index.js';
import { sha256 } from './input-values.js';
import { StorageError } from './protocol.js';

/** The engine refuses more while it prepares the run; here the user learns it before one is queued. */
export function requireInputTotal(config: SuiteRevision['config']): void {
  if (k6InputBytes(config) > K6_INPUT_TOTAL_BYTES) throw new StorageError('suite_input_total');
}

/** Only a run that records carries the field, so other runs' offers are unchanged. */
function offeredRecordings(run: Run): Pick<Offer, 'recordings'> {
  const chosen = chosenRecordings(run.recordings);
  return chosen.length ? { recordings: Object.fromEntries(chosen.map((name) => [name, true])) } : {};
}
/** The same immutable revision and pins own both public snapshot and private Offer. */
export function makeRunOffer(run: Run, revision: SuiteRevision, profile: RunProfilePin): string {
  requireRule(k6ConfigSchema.validate(revision.config));
  requireInputTotal(revision.config);
  const secrets = prepareK6SecretReferences(revision.config.secrets);
  requireRule(secrets.ok);
  const intent = {
    protocolVersion: '1.0' as const,
    organizationId: run.scope.organizationId,
    workspaceId: run.scope.workspaceId,
    attemptId: run.activeAttemptId,
    engine: {
      id: profile.engine.id,
      imageDigest: profile.engine.imageDigest,
      configVersion: profile.engine.configVersion,
    },
    installedIdentity: profile.installedIdentity,
    inputs: revision.inputManifest,
    budget: run.budget,
    executionPolicy: run.executionPolicy,
    requiredCapabilities: profile.requiredCapabilities,
    ...offeredRecordings(run),
    secretReferences: secrets.value,
    config: revision.config,
  };
  const intentDigest = digestMutationIntent(intent, (text) => sha256(`beetle-lab.run-offer.v1\n${text}`));
  const offer: Offer = {
    ...intent,
    requiredCapabilities: [...profile.requiredCapabilities],
    secretReferences: [...secrets.value],
    intentDigest,
  };
  requireRule(validate('Offer', offer).ok);
  return encodeJson(offer, RUNNER_MAXIMUM_OFFER_BYTES);
}
