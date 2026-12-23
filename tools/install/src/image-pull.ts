import { request as httpRequest } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { DockerTransport } from '../../../agent/src/backends/docker/index.js';
import { ImagePullError, ProvisionError } from '../types.js';

/** All of a run's missing images together; a run outlives it (30 min). */
export const PULL_TIMEOUT_MS = 15 * 60_000;
const LINE_LIMIT = 1_048_576;
const REASON_LIMIT = 300;

export interface PullInput {
  readonly docker: DockerTransport;
  readonly socketPath: string;
  readonly signal: AbortSignal;
  readonly timeoutMs?: number;
}
/**
 * Downloads each image Docker does not hold. An image that is present, whatever built or loaded it, is
 * never pulled again: its reference is only looked up, and later checks still go by image ID (decision 040).
 */
export async function pullMissingImages(references: readonly string[], input: PullInput): Promise<void> {
  const timeout = AbortSignal.timeout(input.timeoutMs ?? PULL_TIMEOUT_MS);
  // The first failure stops the other downloads; Docker keeps their finished layers.
  const failed = new AbortController();
  const signal = AbortSignal.any([input.signal, timeout, failed.signal]);
  await Promise.all(
    [...new Set(references)].map(async (reference) => {
      if (!(await missing(reference, input))) return;
      process.stderr.write(`Downloading image ${reference}\n`);
      try {
        await pull(reference, input.socketPath, signal);
      } catch (cause) {
        failed.abort();
        if (input.signal.aborted) throw new ProvisionError('cancelled', { cause });
        throw new ImagePullError(reference, timeout.aborted ? 'it took too long' : reasonOf(cause), { cause });
      }
    }),
  );
}
/** Only Docker's own "no such image" counts; any other answer is left for the inspection to refuse. */
async function missing(reference: string, input: PullInput): Promise<boolean> {
  const reply = await input.docker.request({
    method: 'GET',
    path: `/v1.47/images/${encodeURIComponent(reference)}/json`,
    deadline: performance.now() + 30_000,
    signal: input.signal,
  });
  return reply.ok && reply.status === 404;
}
/** The whole reference, so Docker files the image under the name this run uses; a bare name would pull every tag. */
export function pullPath(reference: string): string {
  const bare = !reference.slice(reference.lastIndexOf('/') + 1).includes(':');
  return `/v1.47/images/create?${new URLSearchParams({ fromImage: bare ? `${reference}:latest` : reference })}`;
}
async function pull(reference: string, socketPath: string, signal: AbortSignal): Promise<void> {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    httpRequest({ socketPath, method: 'POST', path: pullPath(reference), signal }, resolve)
      .on('error', reject)
      .end();
  });
  // Docker answers 200 before it downloads: a failure is a line of the progress stream.
  let rest = '';
  response.setEncoding('utf8');
  for await (const chunk of response as AsyncIterable<string>) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    if (rest.length > LINE_LIMIT) throw new Error('Docker sent an unreadable answer');
    lines.forEach(refuseFailure);
  }
  refuseFailure(rest);
  if (response.statusCode !== 200) throw new Error(`Docker answered ${response.statusCode}`);
}
function refuseFailure(line: string): void {
  if (!line.trim()) return;
  const { error, message } = JSON.parse(line) as { error?: unknown; message?: unknown };
  const failure = error ?? message;
  if (typeof failure === 'string') throw new Error(failure);
}
function reasonOf(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : 'unknown';
  return text.replace(/[^\x20-\x7e]+/gu, ' ').slice(0, REASON_LIMIT);
}
