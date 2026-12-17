/**
 * The one PostgreSQL server the external-postgres profile qualifies against: the image
 * `ci.yml` pins for the metadata conformance and baseline jobs, run as a task-owned container
 * published on every interface of a free port, so setup and the backend reach it through
 * `host-gateway` and the profile can kill it (`docker kill`) and start it again over its data.
 * Its superuser password is random per profile and appears only in the URL the profile passes
 * to Compose; `Docker.run` never prints its arguments.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Docker } from '../../docker.js';
import { ownedOrigin } from '../public-api.js';
import { delay } from '../external-stores/server.js';

export const POSTGRES_IMAGE = 'postgres@sha256:ffa9a6909478743bc0d0ad74a0540bba05b2986730665aa4ad8b092ec0422553';
/** The name setup and the backend resolve to the Docker host (`extra_hosts: host-gateway`). */
export const DATABASE_HOST = 'postgres.qualification';
const DATABASE_NAME = /^[a-z][a-z_]{0,30}$/u;
const TABLE_NAME = /^[a-z][a-z_]{0,62}$/u;

export class PostgresServer {
  readonly name = `beetle-qual-pg-${randomUUID().slice(0, 8)}`;
  private readonly password = randomBytes(18).toString('hex');
  private created = false;
  private constructor(
    private readonly docker: Docker,
    readonly port: number,
  ) {}

  static async create(docker: Docker): Promise<PostgresServer> {
    return new PostgresServer(docker, Number(new URL(await ownedOrigin()).port));
  }
  /** The `BEETLE_DATABASE_URL` for one database: the password in the URL, TLS off on the host bridge. */
  url(database: string): string {
    assert.match(database, DATABASE_NAME);
    return `postgres://postgres:${this.password}@${DATABASE_HOST}:${this.port}/${database}?sslmode=disable`;
  }
  /** Creates the container on first start, starts the stopped one after; waits until it accepts TCP. */
  async start(): Promise<void> {
    if (this.created) this.docker.run(['start', this.name]);
    else {
      this.created = true;
      this.docker.run([
        ...['run', '-d', '--name', this.name, '--label', 'dev.beetle.qualification=external-postgres'],
        ...['-e', `POSTGRES_PASSWORD=${this.password}`, '-p', `0.0.0.0:${this.port}:5432`, POSTGRES_IMAGE],
      ]);
    }
    await this.ready(90_000);
  }
  /** SIGKILL, as a database that disappears without warning. */
  kill(): void {
    this.docker.run(['kill', this.name]);
    assert.equal(this.docker.run(['inspect', '--format', '{{.State.Running}}', this.name]), 'false');
  }
  createDatabase(database: string): void {
    assert.match(database, DATABASE_NAME);
    this.sql('postgres', `CREATE DATABASE ${database}`);
  }
  /** Rows in one table of the role's default schema. */
  count(database: string, table: string): number {
    assert.match(table, TABLE_NAME);
    const rows = Number(this.sql(database, `SELECT count(*) FROM ${table}`));
    assert(Number.isSafeInteger(rows), 'row count');
    return rows;
  }
  /** A bounded read-only query's rows as JSON, for the offline custody checks. */
  rows(database: string, select: string, maximumBytes = 65_536): unknown[] {
    assert(/^SELECT /u.test(select) && !select.includes(';'), 'one SELECT');
    const text = this.sql(database, `SELECT coalesce(json_agg(r), '[]'::json) FROM (${select}) r`);
    assert(Buffer.byteLength(text) <= maximumBytes, 'query result bound');
    const rows = JSON.parse(text) as unknown;
    assert(Array.isArray(rows));
    return rows;
  }
  /** Removes the container and its anonymous data volume. */
  remove(): void {
    if (this.created) this.docker.run(['rm', '--force', '--volumes', this.name]);
  }
  private sql(database: string, text: string): string {
    assert.match(database, DATABASE_NAME);
    return this.docker.run([
      ...['exec', this.name, 'psql', '--username', 'postgres', '--dbname', database],
      ...['--set', 'ON_ERROR_STOP=1', '--tuples-only', '--no-align', '--command', text],
    ]);
  }
  /** TCP on 127.0.0.1 inside the container: the image's init server listens on its socket only. */
  private async ready(withinMs: number): Promise<void> {
    const deadline = performance.now() + withinMs;
    while (performance.now() < deadline) {
      try {
        this.docker.run(['exec', this.name, 'pg_isready', '--host', '127.0.0.1', '--username', 'postgres']);
        return;
      } catch {
        await delay(500);
      }
    }
    throw Error('PostgreSQL did not accept connections within its startup bound');
  }
}
