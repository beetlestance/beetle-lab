import { parseEngineProviderSettings } from './settings.js';
import type { EngineProviderSettings } from './settings.js';

/** The Compose names that choose the provider at first setup; unset or `docker` leaves `engineProvider` out. */
export const ENGINE_PROVIDER_ENVIRONMENT = [
  'BEETLE_ENGINE_PROVIDER',
  'BEETLE_ENGINE_CALLBACK_HOST',
  'BEETLE_ENGINE_INPUTS',
  'BEETLE_ECS_REGION',
  'BEETLE_ECS_CLUSTER',
  'BEETLE_ECS_FAMILY',
  'BEETLE_ECS_CONTAINER',
  'BEETLE_ECS_SUBNETS',
  'BEETLE_ECS_SECURITY_GROUPS',
  'BEETLE_ECS_CAPACITY',
  'BEETLE_ECS_CAPACITY_PROVIDER',
  'BEETLE_ECS_ASSIGN_PUBLIC_IP',
  'BEETLE_K8S_NAMESPACE',
  'BEETLE_K8S_IMAGE',
  'BEETLE_K8S_CONTAINER',
  'BEETLE_K8S_KUBECONFIG',
  'BEETLE_K8S_IMAGE_PULL_POLICY',
  'BEETLE_K8S_IMAGE_PULL_SECRET',
  'BEETLE_K8S_TTL_SECONDS',
] as const;
type Environment = Readonly<Record<string, string | undefined>>;

const set = (environment: Environment, name: string): string | undefined => environment[name] || undefined;
const split = (value: string | undefined): string[] | undefined =>
  value === undefined ? undefined : value.split(',').map((item) => item.trim());
function flag(value: string | undefined): boolean | string | undefined {
  if (value === undefined) return undefined;
  return value === 'true' ? true : value === 'false' ? false : value;
}
/** A whole number as text becomes a number; anything else stays text for the strict parser to refuse. */
function integer(value: string | undefined): number | string | undefined {
  return value !== undefined && /^[0-9]{1,9}$/u.test(value) ? Number(value) : value;
}
function present<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Partial<T>;
}
/**
 * The `engineProvider` value the environment asks for, or undefined when it asks for none. A value
 * that is set but wrong comes back as a request the strict parser refuses, never as a quiet default.
 */
export function engineProviderFromEnvironment(environment: Environment): EngineProviderSettings | undefined {
  const provider = set(environment, 'BEETLE_ENGINE_PROVIDER');
  if (provider === undefined || provider === 'docker') {
    if (ENGINE_PROVIDER_ENVIRONMENT.some((name) => name !== 'BEETLE_ENGINE_PROVIDER' && set(environment, name)))
      throw new Error('engine_provider_environment');
    return undefined;
  }
  const ecs = present({
    region: set(environment, 'BEETLE_ECS_REGION') ?? set(environment, 'AWS_REGION'),
    cluster: set(environment, 'BEETLE_ECS_CLUSTER'),
    family: set(environment, 'BEETLE_ECS_FAMILY'),
    container: set(environment, 'BEETLE_ECS_CONTAINER'),
    subnets: split(set(environment, 'BEETLE_ECS_SUBNETS')),
    securityGroups: split(set(environment, 'BEETLE_ECS_SECURITY_GROUPS')),
    capacity: set(environment, 'BEETLE_ECS_CAPACITY'),
    capacityProvider: set(environment, 'BEETLE_ECS_CAPACITY_PROVIDER'),
    assignPublicIp: flag(set(environment, 'BEETLE_ECS_ASSIGN_PUBLIC_IP')),
  });
  const kubernetes = present({
    namespace: set(environment, 'BEETLE_K8S_NAMESPACE'),
    image: set(environment, 'BEETLE_K8S_IMAGE'),
    container: set(environment, 'BEETLE_K8S_CONTAINER'),
    kubeconfig: set(environment, 'BEETLE_K8S_KUBECONFIG'),
    imagePullPolicy: set(environment, 'BEETLE_K8S_IMAGE_PULL_POLICY'),
    imagePullSecret: set(environment, 'BEETLE_K8S_IMAGE_PULL_SECRET'),
    ttlSecondsAfterFinished: integer(set(environment, 'BEETLE_K8S_TTL_SECONDS')),
  });
  const parsed = parseEngineProviderSettings(
    present({
      provider,
      callbackHost: set(environment, 'BEETLE_ENGINE_CALLBACK_HOST'),
      inputs: set(environment, 'BEETLE_ENGINE_INPUTS'),
      // Settings of a provider that was not chosen are passed on so the strict parser refuses them.
      ecs: provider === 'ecs' || Object.keys(ecs).some((key) => key !== 'region') ? ecs : undefined,
      kubernetes: provider === 'kubernetes' || Object.keys(kubernetes).length > 0 ? kubernetes : undefined,
    }),
  );
  if (!parsed) throw new Error('engine_provider_environment');
  return parsed;
}
