import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { canonicalDestination, SECRET_VALUE_BYTES, usableSecretValue } from '../../../../domain/environments/index.js';
import { requireRule, sameScope } from '../../../../domain/namespaces/index.js';
import type { SecretVault } from '../../../../ports/secret-vault.js';
import type { SecretLevel, SecretScope, SecretStore, SecretSummary } from '../../../../ports/secrets.js';
import { personKey } from '../../../outbound/sqlite/environments/person.js';
import { ApiFault, InvalidFields, SecretsUnavailable } from '../api-errors.js';
import { registerApiOperation } from '../api-route.js';
import type { Caller } from '../api-route.js';

interface Options {
  store: SecretStore;
  vault: SecretVault;
  newId(): string;
  authorize: onRequestAsyncHookHandler;
}
type Params = { organizationId: string; environmentId: string; workspaceId?: string; secretName?: string };
type SetBody = { scope: SecretScope; value: string; destination: string; expectedVersion: number };
type DeleteBody = { scope: SecretScope; expectedVersion: number };
/** Enough for the largest value, however JSON escapes it. */
const BODY = { bodyLimit: 8 * SECRET_VALUE_BYTES };
const scopeOf = ({ organizationId, workspaceId }: Params): SecretScope =>
  workspaceId
    ? { kind: 'workspace', organizationId, workspaceId }
    : { kind: 'organization', organizationId: organizationId };

async function list(options: Options, params: Params) {
  const scope = scopeOf(params);
  const items = await options.store.list(scope, params.environmentId);
  return { scope, environmentId: params.environmentId, ...options.vault.status(), items };
}
/** Whose secret a request is about: the organisation's, the workspace's or the caller's own. */
function ownerOf(level: SecretLevel, params: Params): string {
  if (level === 'organization') return '';
  if (level === 'workspace') return params.workspaceId!.toLowerCase();
  const person = personKey();
  if (!person) throw new ApiFault('forbidden');
  return person;
}
function checkedSet(body: SetBody): string {
  const destination = canonicalDestination(body.destination);
  if (!destination) throw new InvalidFields([{ path: '/destination', code: 'format' }]);
  if (!usableSecretValue(body.value)) throw new InvalidFields([{ path: '/value', code: 'range' }]);
  return destination;
}
/** The value is encrypted here and nowhere else holds it; the reply and the audit row name the secret only. */
async function set(options: Options, level: SecretLevel, params: Params, request: { body: SetBody } & Caller) {
  const { body, note } = request;
  requireRule(sameScope(scopeOf(params), body.scope), 'not_found');
  const destination = checkedSet(body);
  const name = params.secretName!;
  const place = {
    organizationId: params.organizationId.toLowerCase(),
    environmentId: params.environmentId.toLowerCase(),
    level,
    owner: ownerOf(level, params),
    name,
    destination,
  };
  const sealed = await options.vault.seal(place, body.value);
  if (!sealed) throw new SecretsUnavailable();
  const { expectedVersion, scope } = body;
  const change = { scope, level, name, destination, expectedVersion, sealed, newId: options.newId() };
  const saved = await options.store.set(params.environmentId, change);
  note?.(`${expectedVersion ? 'Replaced' : 'Set'} secret ${name} (${level})`);
  return saved;
}
async function remove(options: Options, level: SecretLevel, params: Params, request: { body: DeleteBody } & Caller) {
  const { body, note } = request;
  requireRule(sameScope(scopeOf(params), body.scope), 'not_found');
  const name = params.secretName!;
  const change = { scope: body.scope, level, name, destination: '', expectedVersion: body.expectedVersion };
  const removed: SecretSummary = await options.store.remove(params.environmentId, change);
  note?.(`Deleted secret ${name} (${level})`);
  return removed;
}
function registerShared(scoped: FastifyInstance, options: Options): void {
  registerApiOperation(scoped, 'listEnvironmentSecrets', ({ params }) => list(options, params));
  registerApiOperation(scoped, 'listWorkspaceSecrets', ({ params }) => list(options, params));
  registerApiOperation(
    scoped,
    'setEnvironmentSecret',
    (input) => set(options, 'organization', input.params, input),
    BODY,
  );
  registerApiOperation(scoped, 'setWorkspaceSecret', (input) => set(options, 'workspace', input.params, input), BODY);
  registerApiOperation(scoped, 'deleteEnvironmentSecret', (input) =>
    remove(options, 'organization', input.params, input),
  );
  registerApiOperation(scoped, 'deleteWorkspaceSecret', (input) => remove(options, 'workspace', input.params, input));
}
export function registerSecretRoutes(server: FastifyInstance, options: Options): void {
  if (typeof options.authorize !== 'function') throw new Error('Secret authorization guard required');
  server.register(async (scoped) => {
    scoped.addHook('onRequest', options.authorize);
    registerShared(scoped, options);
    registerApiOperation(scoped, 'setLocalSecret', (input) => set(options, 'person', input.params, input), BODY);
    registerApiOperation(scoped, 'deleteLocalSecret', (input) => remove(options, 'person', input.params, input));
  });
}
