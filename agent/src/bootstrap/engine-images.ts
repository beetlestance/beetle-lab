import { performance } from 'node:perf_hooks';
import type { DockerReply, DockerTransport, Operation } from '../backends/docker/index.js';
import type { Catalog } from '../catalog/index.js';
import type { EngineProviderSettings } from '../engine-provider/index.js';

/** Waiting runs are driven several times a second; Docker is asked about one image at most this often. */
const RECHECK_MS = 5_000;
/**
 * A rebuild gives a new image ID. A source install must migrate to it, which needs an idle installation; a remote
 * host needs the backend's own image again.
 */
const REPAIR = {
  bundled:
    'docker compose pull; built from source: cancel waiting runs, docker compose down, docker compose up --build -d',
  remote:
    "docker compose -f compose.agent.yml pull; built from source: docker save the image on the backend's host, docker load it here",
};
interface Seen {
  readonly at: number;
  readonly missing: boolean;
  /** Docker's name for the image while it was present; the installation records only the ID. */
  readonly name?: string;
}
export interface EngineImagesOptions {
  readonly catalog: Catalog;
  readonly transport: DockerTransport;
  readonly engineProvider?: EngineProviderSettings;
  /** Set on a remote agent (decision 078). */
  readonly receivedInputRoot?: string;
}
/**
 * Whether Docker still holds an installed engine image, asked before a run is admitted. An image cleanup on the
 * host can remove it, since no container refers to it between runs. The agent never pulls (engines.md), so the run
 * waits, uncharged, as `engine_image_missing` until the image is back; the log names the image and the repair.
 */
export class EngineImages {
  private readonly seen = new Map<string, Seen>();
  private readonly local: ReadonlySet<string>;
  constructor(
    private readonly options: EngineImagesOptions,
    private readonly write: (line: string) => void = (line) => process.stderr.write(line),
  ) {
    const docker = (options.engineProvider?.provider ?? 'docker') === 'docker';
    // Another provider brings in the images of reporting engines itself; Docker runs the rest.
    this.local = new Set(
      options.catalog.engines
        .filter(({ profile }) => docker || !profile.report)
        .map(({ profile }) => profile.imageDigest),
    );
  }
  readonly missing = async (image: string, operation: Operation): Promise<boolean> => {
    if (!this.local.has(image)) return false;
    const last = this.seen.get(image);
    if (last && performance.now() - last.at < RECHECK_MS) return last.missing;
    const path = `/v1.47/images/${image}/json`;
    const reply = await this.options.transport.request({ ...operation, method: 'GET', path });
    const now = seen(reply, last);
    if (now.missing !== (last?.missing ?? false)) this.log(image, now);
    this.seen.set(image, now);
    return now.missing;
  };
  private log(image: string, { name, missing }: Seen): void {
    const event = missing
      ? {
          event: 'engine_image_missing',
          image,
          name,
          repair: REPAIR[this.options.receivedInputRoot === undefined ? 'bundled' : 'remote'],
        }
      : { event: 'engine_image_restored', image, name };
    try {
      this.write(`${JSON.stringify({ component: 'agent', ...event })}\n`);
    } catch {
      /* Diagnostics must never affect admission. */
    }
  }
}

/**
 * Only Docker's own "no such image" starts a wait and only its "here it is" ends one. Any other answer (an error, a
 * timeout, a restarting daemon) keeps what was known, so trouble with an image never seen missing is left to the launch.
 */
function seen(reply: DockerReply, last: Seen | undefined): Seen {
  const at = performance.now();
  if (reply.ok && reply.status === 404) return { ...last, at, missing: true };
  if (!reply.ok || reply.status !== 200) return { missing: false, ...last, at };
  const name = nameOf(reply.body) ?? last?.name;
  return { at, missing: false, ...(name && { name }) };
}
function nameOf(body: unknown): string | undefined {
  const { RepoTags: tags, RepoDigests: digests } = (body ?? {}) as { RepoTags?: unknown; RepoDigests?: unknown };
  for (const names of [tags, digests]) if (Array.isArray(names) && typeof names[0] === 'string') return names[0];
  return undefined;
}
