/**
 * A published release served by its own Compose files in the candidate's project, home and port,
 * as an operator who kept the previous release's download runs it: the floor's
 * `docker-compose.yml` alone (moves.ts), or the latest release's file with its own
 * `compose.stores.yml` and the store's settings (bound-upgrade.ts). The synthetic target and the
 * store host entry are the candidate's overrides; the release files name their images by digest.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { version } from '../../../../package.json';
import type { Fixture } from '../compose/fixture.js';
import { composeProcesses } from '../compose/process.js';
import { boundSourceRelease } from './source-release.js';
import type { BoundStoreKind } from './source-release.js';

export interface SourceRelease {
  readonly version: string;
  readonly compose: string;
  readonly stores: string;
}
/**
 * BEETLE_BOUND_SOURCE_RELEASE (the version) and BEETLE_BOUND_SOURCE_DIR (the absolute folder
 * holding that release's `docker-compose.yml` and `compose.stores.yml`). Anything missing fails.
 */
export async function boundSource(store: BoundStoreKind): Promise<SourceRelease> {
  const release = boundSourceRelease(process.env.BEETLE_BOUND_SOURCE_RELEASE, store, version);
  const directory = process.env.BEETLE_BOUND_SOURCE_DIR ?? '';
  assert(isAbsolute(directory), 'BEETLE_BOUND_SOURCE_DIR must name the source release folder (absolute path)');
  const source = {
    version: release,
    compose: join(directory, 'docker-compose.yml'),
    stores: join(directory, 'compose.stores.yml'),
  };
  await access(source.compose);
  await access(source.stores);
  return source;
}

export type ReleaseStack = Awaited<ReturnType<typeof releaseStack>>;
/**
 * `name` names its env file in the evidence root; `files` are the release's own; `overrides` the
 * candidate fixture's; `variables` the store settings passed to Compose.
 */
export async function releaseStack(
  f: Fixture,
  name: 'floor' | 'source',
  files: readonly string[],
  overrides: readonly string[] = [join(f.root, 'target.json')],
  variables: Readonly<Record<string, string>> = {},
) {
  const envFile = join(f.root, `${name}.env`);
  const settings = { BEETLE_HOME: f.home, BEETLE_INSTANCE: f.instance, BEETLE_PORT: new URL(f.origin).port };
  await writeFile(
    envFile,
    Object.entries({ ...settings, COMPOSE_PARALLEL_LIMIT: '1' })
      .map(([key, entry]) => `${key}='${entry}'`)
      .join('\n') + '\n',
    { mode: 0o600, flag: 'wx' },
  );
  const args = [
    'compose',
    '--project-name',
    f.project,
    '--env-file',
    envFile,
    ...files.flatMap((file) => ['--file', file]),
  ];
  const withOverrides = [...args, ...overrides.flatMap((file) => ['--file', file])];
  const { compose, composeWithin } = composeProcesses(f.context, withOverrides, f.root, variables);
  // Pulling six images exceeds the 60 s Compose step limit; give it its own bound. The overrides
  // are left out: the synthetic target runs the local candidate agent image, never pulled.
  const pull = () => {
    const environment: NodeJS.ProcessEnv = { ...process.env, ...variables, DOCKER_API_VERSION: '1.47' };
    delete environment.DOCKER_HOST;
    delete environment.DOCKER_CONTEXT;
    execFileSync('docker', ['--context', f.context, ...args, 'pull', '--quiet'], {
      env: environment,
      timeout: 600_000,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  };
  return { compose, composeWithin, pull };
}
