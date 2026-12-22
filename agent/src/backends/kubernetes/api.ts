import { Agent, request } from 'node:https';
import type { Access } from './access.js';

/** The calls the provider is allowed (decision 061): the Role names exactly these verbs on jobs and pods. */
export interface KubeReply {
  readonly status: number;
  readonly body: unknown;
}
export interface KubeApi {
  createJob(namespace: string, job: object, signal: AbortSignal): Promise<KubeReply>;
  getJob(namespace: string, name: string, signal: AbortSignal): Promise<KubeReply>;
  listJobs(namespace: string, selector: string, signal: AbortSignal): Promise<KubeReply>;
  /** Foreground propagation: the pods are removed with the Job, each with its own termination grace. */
  deleteJob(namespace: string, name: string, signal: AbortSignal): Promise<KubeReply>;
  /** Merge-patches `spec.suspend` on, so a Job whose pod is gone can never start a replacement. */
  suspendJob(namespace: string, name: string, signal: AbortSignal): Promise<KubeReply>;
  listPods(namespace: string, selector: string, signal: AbortSignal): Promise<KubeReply>;
  /** `kill`: a pod removed with no grace period, so its engine gets SIGKILL at once. */
  killPod(namespace: string, name: string, signal: AbortSignal): Promise<KubeReply>;
}
const MAXIMUM_REPLY_BYTES = 8 * 1_048_576;
const jobs = (namespace: string) => `/apis/batch/v1/namespaces/${encodeURIComponent(namespace)}/jobs`;
const query = (selector: string) => `?labelSelector=${encodeURIComponent(selector)}`;

function parsed(text: string): unknown {
  try {
    return text ? (JSON.parse(text) as unknown) : {};
  } catch {
    return {};
  }
}
/** One HTTPS call, one attempt, no retries: a transport error or an abort rejects and the provider classifies it. */
interface Call {
  readonly method: string;
  readonly path: string;
  readonly body?: object;
  readonly signal: AbortSignal;
  readonly contentType?: string | undefined;
}
function call(access: Access, agent: Agent, input: Call): Promise<KubeReply> {
  const { method, path, body, signal, contentType = 'application/json' } = input;
  return new Promise((resolveReply, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string | number> = { accept: 'application/json' };
    if (access.token) headers.authorization = `Bearer ${access.token()}`;
    if (payload !== undefined) {
      headers['content-type'] = contentType;
      headers['content-length'] = Buffer.byteLength(payload);
    }
    const outgoing = request(
      {
        host: access.server.hostname.replace(/^\[|\]$/gu, ''),
        port: access.server.port || 443,
        path,
        method,
        headers,
        agent,
        signal,
      },
      (reply) => {
        const chunks: Buffer[] = [];
        let size = 0;
        reply.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAXIMUM_REPLY_BYTES) reply.destroy(new Error('kubernetes_reply_limit'));
          else chunks.push(chunk);
        });
        reply.once('error', reject);
        reply.once('end', () =>
          resolveReply({ status: reply.statusCode ?? 0, body: parsed(Buffer.concat(chunks).toString('utf8')) }),
        );
      },
    );
    outgoing.once('error', reject);
    outgoing.end(payload);
  });
}
/** The Kubernetes REST API over HTTPS: plain `node:https`, certificate-checked against the cluster's CA. */
export function httpsApi(access: Access): KubeApi {
  const agent = new Agent({
    ca: access.ca,
    ...(access.cert && access.key ? { cert: access.cert, key: access.key } : {}),
    keepAlive: false,
    servername: access.server.hostname.replace(/^\[|\]$/gu, ''),
  });
  const send = (method: string, path: string, signal: AbortSignal, body?: object, contentType?: string) =>
    call(access, agent, { method, path, signal, contentType, ...(body ? { body } : {}) });
  return {
    createJob: (namespace, job, signal) => send('POST', jobs(namespace), signal, job),
    getJob: (namespace, name, signal) => send('GET', `${jobs(namespace)}/${encodeURIComponent(name)}`, signal),
    listJobs: (namespace, selector, signal) => send('GET', `${jobs(namespace)}${query(selector)}`, signal),
    deleteJob: (namespace, name, signal) =>
      send('DELETE', `${jobs(namespace)}/${encodeURIComponent(name)}`, signal, {
        apiVersion: 'v1',
        kind: 'DeleteOptions',
        propagationPolicy: 'Foreground',
      }),
    suspendJob: (namespace, name, signal) =>
      send(
        'PATCH',
        `${jobs(namespace)}/${encodeURIComponent(name)}`,
        signal,
        { spec: { suspend: true } },
        'application/merge-patch+json',
      ),
    killPod: (namespace, name, signal) =>
      send('DELETE', `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(name)}`, signal, {
        apiVersion: 'v1',
        kind: 'DeleteOptions',
        gracePeriodSeconds: 0,
      }),
    listPods: (namespace, selector, signal) =>
      send('GET', `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods${query(selector)}`, signal),
  };
}
