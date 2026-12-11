import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import addFormatsModule from 'ajv-formats';
import { _ } from 'ajv/dist/compile/codegen/index.js';

/** Identical strict semantics for native validation and build-time browser compilation. */
// Standalone format expressions must use this registry’s AJV Code instance;
// workspace dependencies may otherwise resolve a second AJV installation.
export function schemaValidator(source = false): Ajv2020 {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: false,
    validateFormats: true,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
    ...(source
      ? { code: { source: true, formats: _`require("ajv-formats/dist/formats").fullFormats` }, inlineRefs: false }
      : {}),
  });
  const addFormats = addFormatsModule as unknown as (instance: Ajv2020) => void;
  addFormats(ajv);
  return ajv;
}

/**
 * Validators keyed by name, each compiled on first use and then reused. Compiling every shipped
 * schema up front dominated process and worker start; a missing schema still throws, on first use.
 */
export function lazyValidators<K extends string>(
  ajv: Ajv2020,
  references: Readonly<Record<K, string>>,
  missing: string,
): Record<K, ValidateFunction> {
  const validators = {} as Record<K, ValidateFunction>;
  for (const name of Object.keys(references) as K[]) {
    Object.defineProperty(validators, name, {
      enumerable: true,
      configurable: true,
      get() {
        const validator = ajv.getSchema(references[name]);
        if (!validator) throw new Error(`${missing}: ${name}`);
        Object.defineProperty(validators, name, { value: validator, enumerable: true });
        return validator;
      },
    });
  }
  return validators;
}
