/** Where `ecs` runs engines: one cluster, one operator-registered task definition family (decision 061). */
export interface EcsSettings {
  readonly region: string;
  readonly cluster: string;
  /** The task definition family; RunTask uses its latest active revision. */
  readonly family: string;
  /** The container in that family the overrides apply to. */
  readonly container: string;
  readonly subnets: readonly string[];
  readonly securityGroups: readonly string[];
  /** Fargate by default; `ec2` needs a capacity provider the operator created. */
  readonly capacity: 'fargate' | 'fargate-spot' | 'ec2';
  readonly capacityProvider?: string;
  /** Tasks get a public address only when set; the callback is private by default (decision 074). */
  readonly assignPublicIp: boolean;
}
const keys = [
  'region',
  'cluster',
  'family',
  'container',
  'subnets',
  'securityGroups',
  'capacity',
  'capacityProvider',
  'assignPublicIp',
] as const;
const name = /^[A-Za-z0-9_-]{1,255}$/u;
const cluster = /^(?:[A-Za-z0-9_-]{1,255}|arn:aws[a-z-]*:ecs:[a-z0-9-]+:[0-9]{12}:cluster\/[A-Za-z0-9_-]{1,255})$/u;
const region = /^[a-z]{2}(?:-[a-z]+)+-[0-9]$/u;
const subnet = /^subnet-[0-9a-f]{8,17}$/u;
const group = /^sg-[0-9a-f]{8,17}$/u;

function list(value: unknown, pattern: RegExp, most: number): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > most) return undefined;
  const items = value as unknown[];
  return items.every((item) => typeof item === 'string' && pattern.test(item)) && new Set(items).size === items.length
    ? (items as string[])
    : undefined;
}
function text(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === 'string' && pattern.test(value) ? value : undefined;
}
function capacity(input: Record<string, unknown>): Pick<EcsSettings, 'capacity' | 'capacityProvider'> | undefined {
  const kind = input.capacity ?? 'fargate';
  if (kind !== 'fargate' && kind !== 'fargate-spot' && kind !== 'ec2') return undefined;
  if (kind !== 'ec2') return input.capacityProvider === undefined ? { capacity: kind } : undefined;
  const provider = text(input.capacityProvider, name);
  return provider ? { capacity: kind, capacityProvider: provider } : undefined;
}
function known(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return Object.keys(raw).every((key) => (keys as readonly string[]).includes(key))
    ? (raw as Record<string, unknown>)
    : undefined;
}
function names(input: Record<string, unknown>) {
  const values = {
    region: text(input.region, region),
    cluster: text(input.cluster, cluster),
    family: text(input.family, name),
    container: text(input.container ?? 'engine', name),
  };
  return values.region && values.cluster && values.family && values.container
    ? (values as { region: string; cluster: string; family: string; container: string })
    : undefined;
}
/** Strict parse of `engineProvider.ecs`; undefined means it is invalid. */
export function parseEcsSettings(raw: unknown): EcsSettings | undefined {
  const input = known(raw);
  if (!input) return undefined;
  const subnets = list(input.subnets, subnet, 16);
  const securityGroups = list(input.securityGroups, group, 5);
  const picked = capacity(input);
  const named = names(input);
  const assignPublicIp = input.assignPublicIp ?? false;
  if (typeof assignPublicIp !== 'boolean' || !subnets || !securityGroups || !picked || !named) return undefined;
  return { ...named, subnets, securityGroups, assignPublicIp, ...picked };
}
