import { afterEach, expect, it, vi } from 'vitest';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createRunnerRegistry } from '../src/validator-registry.js';
import { createApiRegistry } from '../src/api/validator-registry.js';
import { lazyValidators, schemaValidator } from '../src/schema-validator.js';

afterEach(() => vi.restoreAllMocks());

it('compiles no shipped validator until one is used, then reuses it', () => {
  // AJV also looks up its meta-schema while registering; count only shipped message references.
  const getSchema = vi.spyOn(Ajv2020.prototype, 'getSchema');
  const runner = createRunnerRegistry(); const api = createApiRegistry();
  const shipped = new Set([...Object.values(runner.references), ...Object.values(api.references)]);
  const compiled = () => getSchema.mock.calls.filter(([reference]) => shipped.has(String(reference))).length;
  expect(compiled()).toBe(0);
  const offer = runner.validators.Offer;
  expect(compiled()).toBe(1);
  expect(runner.validators.Offer).toBe(offer);
  expect(runner.primitives.uuid('not-a-uuid')).toBe(false);
  expect(compiled()).toBe(2);
  expect(Object.keys(api.validators).length).toBeGreaterThan(0);
  expect(compiled()).toBe(2);
});

it('resolves every shipped runner, primitive and API validator', () => {
  const runner = createRunnerRegistry(); const api = createApiRegistry();
  for (const set of [runner.validators, runner.primitives, api.validators])
    for (const [name, validator] of Object.entries(set)) expect(typeof validator, name).toBe('function');
  expect(Object.keys(runner.references)).toEqual(expect.arrayContaining(['primitive_uuid', 'primitive_artifact']));
});

it('still refuses a missing shipped schema, at first use and not at creation', () => {
  const runner = createRunnerRegistry();
  runner.ajv.removeSchema(runner.references.Offer);
  expect(() => runner.validators.Offer).toThrow('Missing shipped schema: Offer');
  const absent = lazyValidators(schemaValidator(), { cursor: 'https://beetle-lab.dev/absent' }, 'Missing shipped primitive');
  expect(() => absent.cursor).toThrow('Missing shipped primitive: cursor');
});
