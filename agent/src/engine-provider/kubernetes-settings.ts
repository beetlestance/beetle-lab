import { isAbsolute, normalize } from 'node:path';

/** Where `kubernetes` runs engines: one namespace, one image, one cluster login (decision 061). */
export interface KubernetesSettings {
  /** The one namespace the agent creates Jobs in; its RBAC and PodSecurity labels are the operator's. */
  readonly namespace: string;
  /** The engine image as the cluster pulls it (a digest reference is best); the plan's local image id means nothing there. */
  readonly image: string;
  /** The engine container's name in the Job's pod. */
  readonly container: string;
  /** An absolute kubeconfig path in the agent's container; omitted means the pod's own service account. */
  readonly kubeconfig?: string;
  readonly imagePullPolicy: 'Always' | 'IfNotPresent' | 'Never';
  /** The name of an existing image pull Secret in the namespace. */
  readonly imagePullSecret?: string;
  /** Kubernetes removes a finished Job and its pod after this long, as a backstop to `reap`. */
  readonly ttlSecondsAfterFinished: number;
}
const keys = [
  'namespace',
  'image',
  'container',
  'kubeconfig',
  'imagePullPolicy',
  'imagePullSecret',
  'ttlSecondsAfterFinished',
] as const;
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const secretName = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/u;
const containerName = label;
const imageReference = /^[A-Za-z0-9][A-Za-z0-9._\-/:@]{0,299}$/u;
const policies = ['Always', 'IfNotPresent', 'Never'] as const;

function text(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === 'string' && pattern.test(value) ? value : undefined;
}
function known(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return Object.keys(raw).every((key) => (keys as readonly string[]).includes(key))
    ? (raw as Record<string, unknown>)
    : undefined;
}
function path(value: unknown): { kubeconfig?: string } | undefined {
  if (value === undefined) return {};
  const ok =
    typeof value === 'string' &&
    value.length <= 512 &&
    isAbsolute(value) &&
    normalize(value) === value &&
    !Array.from(value).some((character) => character.charCodeAt(0) < 32);
  return ok ? { kubeconfig: value } : undefined;
}
function policy(value: unknown): KubernetesSettings['imagePullPolicy'] | undefined {
  return (policies as readonly unknown[]).includes(value ?? 'IfNotPresent')
    ? ((value ?? 'IfNotPresent') as KubernetesSettings['imagePullPolicy'])
    : undefined;
}
function ttl(value: unknown): number | undefined {
  const seconds = value ?? 3600;
  return typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds >= 60 && seconds <= 604_800
    ? seconds
    : undefined;
}
function pullSecret(value: unknown): { imagePullSecret?: string } | undefined {
  if (value === undefined) return {};
  const name = text(value, secretName);
  return name ? { imagePullSecret: name } : undefined;
}
/** Strict parse of `engineProvider.kubernetes`; undefined means it is invalid. */
export function parseKubernetesSettings(raw: unknown): KubernetesSettings | undefined {
  const input = known(raw);
  if (!input) return undefined;
  const namespace = text(input.namespace, label);
  const image = text(input.image, imageReference);
  const container = text(input.container ?? 'engine', containerName);
  const kubeconfig = path(input.kubeconfig);
  const secret = pullSecret(input.imagePullSecret);
  const imagePullPolicy = policy(input.imagePullPolicy);
  const ttlSecondsAfterFinished = ttl(input.ttlSecondsAfterFinished);
  if (!namespace || !image || !container || !kubeconfig || !secret || !imagePullPolicy || !ttlSecondsAfterFinished)
    return undefined;
  return { namespace, image, container, imagePullPolicy, ttlSecondsAfterFinished, ...kubeconfig, ...secret };
}
