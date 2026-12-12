import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { ProvisionError } from './types.js';
import { parseCheckStorageOptions, parseLocalOptions } from './local/config.js';
import { localDataDirectory, prepareLocalDeployment } from './local/setup.js';
import { checkStorage, sqliteCommitProbe, storageResult } from './src/storage.js';
import type { CommitProbe } from './src/storage.js';

/**
 * Configuration and the warn-only storage probe, with fixed diagnostics and no daemon or
 * authority capability. `check-storage` only measures an existing deployment's `data/`.
 */
export async function runLocalSetupCli(
  argv: readonly string[],
  probe: CommitProbe = sqliteCommitProbe,
): Promise<number> {
  let command;
  try {
    command =
      argv[0] === 'check-storage'
        ? { storageOnly: true as const, identity: parseCheckStorageOptions(argv) }
        : { storageOnly: false as const, options: parseLocalOptions([...argv]) };
  } catch {
    process.stderr.write('invalid_input\n');
    return 2;
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    const operation = { signal: controller.signal, deadline: performance.now() + 30000 };
    if (command.storageOnly) {
      const parent = await localDataDirectory(command.identity, operation);
      process.stdout.write(JSON.stringify(storageResult(await checkStorage({ parent, operation, probe }))) + '\n');
      return 0;
    }
    const result = await prepareLocalDeployment(command.options, operation);
    // Warn-only, on standard error, after the exact-name checks have removed any stale probe.
    await checkStorage({ parent: join(command.options.directory, 'data'), operation, probe });
    process.stdout.write(result + '\n');
    return 0;
  } catch (cause) {
    process.stderr.write((cause instanceof ProvisionError ? cause.code : 'io') + '\n');
    return 1;
  } finally {
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runLocalSetupCli(process.argv.slice(2));
}
