import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { baselineSql } from '../../../src/adapters/outbound/postgres/baseline/index.js';

/**
 * Drives a throwaway PostgreSQL container through `docker exec … psql`, so the generator scripts
 * need no driver. Synthetic data only; the container is the caller's own (see CONTEXT.md).
 */
export interface PsqlResult { stdout: string; stderr: string }

export function psql(container: string, database: string, sql: string, options: { stopOnError?: boolean } = {}): PsqlResult {
  const args = ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', database, '-X', '-q', '-At'];
  if (options.stopOnError !== false) args.push('-v', 'ON_ERROR_STOP=1');
  const run = spawnSync('docker', args, { input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (run.error) throw run.error;
  if (run.status !== 0) {
    const errors = run.stderr.split('\n').filter((line) => !line.startsWith('NOTICE:'));
    throw new Error(`psql exited ${run.status}: ${errors.join('\n').slice(0, 2000)}`);
  }
  return { stdout: run.stdout, stderr: run.stderr };
}

/** Drops and recreates `database`, then applies the baseline in one transaction. */
export function freshBaseline(container: string, database: string): void {
  if (!/^[a-z_][a-z0-9_]*$/.test(database)) throw new Error('Invalid database name');
  psql(container, 'postgres', `DROP DATABASE IF EXISTS ${database};\nCREATE DATABASE ${database};\n`);
  psql(container, database, `BEGIN;\n${baselineSql()}\nCOMMIT;\n`);
}

/** The digest the committed snapshots record, so a changed baseline fails until they are regenerated. */
export function baselineDigest(): string {
  return createHash('sha256').update(baselineSql()).digest('hex');
}

export function serverVersion(container: string, database: string): string {
  return psql(container, database, 'SHOW server_version;').stdout.trim();
}

/** `<script> <container>`: the one argument every generator takes. */
export function containerArgument(): string {
  const container = process.argv[2];
  if (!container || !/^[\w.-]+$/.test(container)) throw new Error('Usage: <script> <postgres-container-name>');
  return container;
}
