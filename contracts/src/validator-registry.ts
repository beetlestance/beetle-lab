import { lazyValidators, schemaValidator } from './schema-validator.js';
import { messageSchemas, schemas } from './generated/schemas.js';
import { schema as common } from './generated/common.js';
import type { Uuid, Cursor, ProtocolTypes, SecretReference, Artifact } from './generated/types.js';
export interface PrimitiveTypes {
  uuid: Uuid;
  cursor: Cursor;
  secretReference: SecretReference;
  artifact: Artifact;
}

/** Native runtime factory; web compilation substitutes static validators before bundling. */
export function createRunnerRegistry(source = false) {
  const ajv = schemaValidator(source);
  for (const schema of schemas) ajv.addSchema(schema);
  const references: Record<string, string> = Object.fromEntries(
    Object.entries(messageSchemas).map(([name, schema]) => [name, schema.$id]),
  );
  const validators = lazyValidators(ajv, references as Record<keyof ProtocolTypes, string>, 'Missing shipped schema');
  const primitiveReferences = Object.fromEntries(
    ['uuid', 'cursor', 'secretReference', 'artifact'].map((name) => [name, `${common.$id}#/$defs/${name}`]),
  ) as Record<keyof PrimitiveTypes, string>;
  for (const [name, reference] of Object.entries(primitiveReferences)) references[`primitive_${name}`] = reference;
  const primitives = lazyValidators(ajv, primitiveReferences, 'Missing shipped primitive');
  return { ajv, references, validators, primitives };
}
