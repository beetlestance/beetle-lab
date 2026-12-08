import { lazyValidators, schemaValidator } from '../schema-validator.js';
import { apiMessageSchemas, apiSchemas } from './generated/schemas.js';
import type { ApiTypes } from './generated/types.js';

/** Browser builds replace this factory with the same schemas' standalone functions. */
export function createApiRegistry(source = false) {
  const ajv = schemaValidator(source);
  for (const schema of apiSchemas) ajv.addSchema(schema);
  const references = Object.fromEntries(Object.entries(apiMessageSchemas).map(([name, schema]) => [name, schema.$ref]));
  const validators = lazyValidators(ajv, references as Record<keyof ApiTypes, string>, 'Missing shipped API schema');
  return { ajv, references, validators };
}
