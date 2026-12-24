import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import common from '../../engines/k6/v1/common.schema.json' with { type: 'json' };
import datasets from '../../engines/k6/v1/datasets.schema.json' with { type: 'json' };
import suiteCommon from '../../engines/k6/v1/suite-common.schema.json' with { type: 'json' };

/**
 * The editor's validators for single parts of a suite. Compiling needs code generation, which the browser's CSP
 * forbids, so the web build replaces this module with the same validators compiled ahead (web/scripts).
 */
export function createK6DraftRegistry(source = false) {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: false,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
    code: { source },
  });
  for (const schema of [common, suiteCommon, datasets]) ajv.addSchema(schema);
  const references = {
    dataset: datasets.$id,
    secret: `${suiteCommon.$id}#/$defs/secret`,
    scalar: `${suiteCommon.$id}#/$defs/scalar`,
  };
  const compiled = (id: string): ValidateFunction => {
    const found = ajv.getSchema(id);
    if (!found) throw Error('Missing bundled k6 draft schema');
    return found;
  };
  return {
    ajv,
    references,
    validators: {
      dataset: compiled(references.dataset),
      secret: compiled(references.secret),
      scalar: compiled(references.scalar),
    },
  };
}
