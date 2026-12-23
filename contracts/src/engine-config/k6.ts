import assertions from '../../engines/k6/v1/assertions.schema.json' with { type: 'json' };
import common from '../../engines/k6/v1/common.schema.json' with { type: 'json' };
import datasets from '../../engines/k6/v1/datasets.schema.json' with { type: 'json' };
import loadPlan from '../../engines/k6/v1/load-plan.schema.json' with { type: 'json' };
import requests from '../../engines/k6/v1/requests.schema.json' with { type: 'json' };
import scenarios from '../../engines/k6/v1/scenarios.schema.json' with { type: 'json' };
import suiteCommon from '../../engines/k6/v1/suite-common.schema.json' with { type: 'json' };
import suite from '../../engines/k6/v1/suite.schema.json' with { type: 'json' };
import targetUnits from '../../runner/v1/target-runtime-units.schema.json' with { type: 'json' };
import { createConfigSchema } from './index.js';
import type { ConfigSchema } from './index.js';
import type { ResultDigest } from '../result-seal.js';
import { freezeSchema } from '../freeze.js';
export const k6ConfigReference = freezeSchema({
  schemaId: suite.$id,
  schemas: [assertions, common, datasets, loadPlan, requests, scenarios, suiteCommon, suite, targetUnits],
} as const);

/** Same language-neutral sources used by engine generation; no engine implementation import. */
export function createK6ConfigSchema(digest: ResultDigest): ConfigSchema {
  return createConfigSchema({ schemas: k6ConfigReference.schemas, schemaId: k6ConfigReference.schemaId, digest });
}

export { prepareK6SecretReferences } from './k6-bindings.js';
export type { K6SecretBindings } from './k6-bindings.js';

export { validateK6DraftPart } from './k6-draft.js';
export { K6_DATASET_LIMITS, K6_INPUT_TOTAL_BYTES, k6InputBytes } from './k6-inputs.js';
