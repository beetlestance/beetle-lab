import type { DockerReply, DockerRequest, DockerTransport } from './types.js';

const DIGEST = /^sha256:[a-f0-9]{64}$/u;
const IMAGE = /^\/v1\.47\/images\/(sha256:[a-f0-9]{64})\/json$/u;
const CONTAINER = /^\/v1\.47\/containers\/[^/?]+\/json$/u;
const CREATE = /^\/v1\.47\/containers\/create\?/u;
const LIMIT = 16;
type Body = Record<string, unknown>;
const isBody = (value: unknown): value is Body => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * The digests that name an inspected image's content: its ID, and the registry digests Docker checked when it
 * pulled or pushed it. The ID alone depends on the host: the platform's configuration with the classic image
 * store, the multi-architecture index with the containerd one. A digest that two hosts share names one release.
 */
export function contentDigests(image: { readonly Id?: unknown; readonly RepoDigests?: unknown }): readonly string[] {
  const names = Array.isArray(image.RepoDigests) ? (image.RepoDigests as unknown[]) : [];
  const digests = names.map((name) => (typeof name === 'string' ? name.slice(name.lastIndexOf('@') + 1) : ''));
  return [...new Set([String(image.Id), ...digests])].filter((digest) => DIGEST.test(digest)).slice(0, LIMIT);
}

/**
 * An installation names its engine images by the IDs on the backend's host (the pins). A remote agent's Docker may
 * hold the same release under another ID; setup matched them and `local` maps each pin to it. Only this boundary
 * knows the local ID: offers, plans, containers found again after a restart and results all carry the pin.
 */
export class PinnedImages implements DockerTransport {
  private readonly pins: ReadonlyMap<string, string>;
  private readonly digests = new Map<string, readonly string[]>();
  constructor(
    private readonly docker: DockerTransport,
    private readonly local: Readonly<Record<string, string>> = {},
  ) {
    this.pins = new Map(Object.entries(local).map(([pin, id]) => [id, pin]));
  }
  /** What an installed image was last seen to contain; undefined until Docker has shown it. */
  readonly releaseDigests = (pin: string): readonly string[] | undefined => this.digests.get(pin);
  async request(input: DockerRequest): Promise<DockerReply> {
    const image = input.method === 'GET' ? IMAGE.exec(input.path)?.[1] : undefined;
    if (image) return this.image(input, image);
    if (input.method === 'POST' && CREATE.test(input.path)) return this.docker.request(this.create(input));
    const reply = await this.docker.request(input);
    return input.method === 'GET' && CONTAINER.test(input.path) ? this.container(reply) : reply;
  }
  private async image(input: DockerRequest, pin: string): Promise<DockerReply> {
    const id = this.local[pin] ?? pin;
    const reply = await this.docker.request({ ...input, path: `/v1.47/images/${id}/json` });
    if (!reply.ok || reply.status !== 200 || !isBody(reply.body) || reply.body.Id !== id) return reply;
    this.digests.set(pin, contentDigests(reply.body));
    return { ...reply, body: { ...reply.body, Id: pin } };
  }
  private create(input: DockerRequest): DockerRequest {
    const id = isBody(input.body) ? this.local[String(input.body.Image)] : undefined;
    return id ? { ...input, body: { ...(input.body as Body), Image: id } } : input;
  }
  private container(reply: DockerReply): DockerReply {
    if (!reply.ok || !isBody(reply.body)) return reply;
    const { Image: image, Config: config } = reply.body;
    const pinned = (id: unknown) => this.pins.get(String(id)) ?? id;
    return {
      ...reply,
      body: {
        ...reply.body,
        ...(image === undefined ? {} : { Image: pinned(image) }),
        ...(isBody(config) ? { Config: { ...config, Image: pinned(config.Image) } } : {}),
      },
    };
  }
}
