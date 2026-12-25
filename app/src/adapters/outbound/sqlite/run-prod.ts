import { isOwnMachine, mappedAddress } from '@beetle/contracts/recordings';
import type { Environment, Suite, SuiteRevision, WorkspaceScope } from '@beetle/contracts/api';
import {
  addressKeys,
  fillText,
  hostOfAddress,
  mergeValues,
  originOf,
  parseValues,
  problem,
  protectedAddress,
} from '../../../domain/environments/index.js';
import type { RunProblem } from '../../../domain/environments/index.js';
import type { SqlConnection } from './connection.js';
import { listEnvironments, readWorkspaceValues } from './environments/records.js';

/** What is read of suites here. */
export interface SuiteSource {
  getSuite(query: { scope: WorkspaceScope; id: string }): Suite;
  getRevision(query: { scope: WorkspaceScope; id: string }, attribution: 'omit'): SuiteRevision;
}

/** The revision being run and the suite's current one: a prod address removed from the newest still counts. */
function revisionsToRead(suites: SuiteSource, scope: WorkspaceScope, revision: SuiteRevision): SuiteRevision[] {
  const current = suites.getSuite({ scope, id: revision.suiteId }).currentRevisionId;
  if (!current || current === revision.id) return [revision];
  return [revision, suites.getRevision({ scope, id: current }, 'omit')];
}
/** Every address a prod environment names: its organization and workspace values, and this suite's. */
function prodAddresses(
  db: SqlConnection,
  scope: WorkspaceScope,
  environment: Environment,
  revisions: readonly SuiteRevision[],
): Set<string> {
  const workspace = readWorkspaceValues(db, environment.id, scope.workspaceId).values;
  const written = [environment.values, workspace];
  const targets: string[] = [];
  for (const revision of revisions) {
    const entry = revision.environments?.environments.find(
      (item) => item.environmentId.toLowerCase() === environment.id,
    );
    if (!entry) continue;
    written.push(entry.values);
    // The target as this suite composes it there, since a prod environment may give only a host.
    const levels = { organization: environment.values, workspace, suite: entry.values, person: '' };
    if (typeof revision.config.target === 'string') targets.push(fillText(revision.config.target, mergeValues(levels)));
  }
  const values = written.flatMap((text) => parseValues(text).values.map((item) => item.value));
  return new Set([
    ...values.flatMap((value) => protectedAddress(value) ?? []),
    ...targets.flatMap((target) => originOf(target) ?? []),
  ]);
}
/**
 * A prod address is refused in every run that is not in a prod environment, one without an environment included.
 * Addresses are compared as written, with what `protectedAddress` reads in the organization's values, this
 * workspace's and this suite's. No other workspace is read.
 */
export function prodAddressProblems(
  db: SqlConnection,
  suites: SuiteSource,
  scope: WorkspaceScope,
  run: { revision: SuiteRevision; target: unknown; type: Environment['type'] | null },
): RunProblem[] {
  const origin = typeof run.target === 'string' ? originOf(run.target) : null;
  if (run.type === 'prod' || !origin) return [];
  const prod = listEnvironments(db, scope.organizationId).filter((item) => item.type === 'prod');
  if (!prod.length) return [];
  const revisions = revisionsToRead(suites, scope, run.revision);
  const keys = addressKeys(origin);
  const found = prod.find((environment) => {
    const protectedThere = prodAddresses(db, scope, environment, revisions);
    return keys.some((key) => protectedThere.has(key));
  });
  if (!found) return [];
  const message = `${origin} is an address of the prod environment ${found.name}; it can only be run there`;
  return [problem('prod_address', '/target', message)];
}

const plainHost = (address: string) => mappedAddress(hostOfAddress(address));
/**
 * Decision 098: whether a prod environment names the target's host, whatever the scheme or port. A snapshot holds a
 * service's data, so it is held to more than the traffic above. An agent's own machine is a host of many services;
 * there only the address itself counts.
 */
export function onProdHost(
  db: SqlConnection,
  suites: SuiteSource,
  scope: WorkspaceScope,
  run: { revision: SuiteRevision; target: unknown },
): boolean {
  const origin = typeof run.target === 'string' ? originOf(run.target) : null;
  if (!origin || isOwnMachine(origin)) return false;
  const prod = listEnvironments(db, scope.organizationId).filter((item) => item.type === 'prod');
  if (!prod.length) return false;
  const revisions = revisionsToRead(suites, scope, run.revision);
  const host = plainHost(origin);
  return prod.some((item) => [...prodAddresses(db, scope, item, revisions)].some((named) => plainHost(named) === host));
}
