import type { CreateEnvironmentRequest, Environment } from '@beetle/contracts/api';

export type Row = Record<string, string>;
export type EnvironmentForm = {
  name: string;
  services: Row[];
  variables: Row[];
  secrets: Row[];
  agentLabel: string;
  rate: string;
  seconds: string;
  confirm: boolean;
  adminsOnly: boolean;
};
export type Settings = Omit<CreateEnvironmentRequest, 'scope' | 'requestId'>;

export function formOf(environment: Environment | null, services: readonly string[]): EnvironmentForm {
  if (!environment)
    return {
      name: '',
      services: services.length
        ? services.map((service) => ({ service, address: '' }))
        : [{ service: '', address: '' }],
      variables: [],
      secrets: [],
      agentLabel: '',
      rate: '',
      seconds: '',
      confirm: false,
      adminsOnly: false,
    };
  const { maxRequestsPerSecond, maxDurationMs } = environment.limits;
  return {
    name: environment.name,
    services: environment.services.map((entry) => ({ ...entry })),
    variables: environment.variables.map((entry) => ({ ...entry })),
    secrets: environment.secrets.map((entry) => ({ ...entry }) as Row),
    agentLabel: environment.agentLabel ?? '',
    rate: maxRequestsPerSecond === null ? '' : String(maxRequestsPerSecond),
    seconds: maxDurationMs === null ? '' : String(maxDurationMs / 1000),
    confirm: environment.confirm,
    adminsOnly: environment.adminsOnly,
  };
}

const identifier = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const labelPattern = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const count = (value: string, maximum: number) => /^[1-9][0-9]{0,9}$/.test(value) && Number(value) <= maximum;
/** A row nobody typed in is left out rather than refused. */
const filled = (rows: readonly Row[], keys: readonly string[]) => rows.filter((row) => keys.some((key) => row[key]));

function rowErrors(rows: readonly Row[], key: string, what: string): string[] {
  const names = rows.map((row) => row[key] ?? '');
  return names.flatMap((name, index) => {
    if (!identifier.test(name)) return [`${what} ${index + 1} needs a name of letters, digits, _ and -.`];
    return names.indexOf(name) === index ? [] : [`${what} ${name} is listed twice.`];
  });
}
function limitErrors(form: EnvironmentForm): string[] {
  const errors: string[] = [];
  if (form.rate && !count(form.rate, 1_000_000_000)) errors.push('Requests a second must be a whole number.');
  if (form.seconds && !count(form.seconds, 172_800))
    errors.push('Longest run must be a whole number of seconds, up to 172800.');
  return errors;
}
function valueErrors(services: readonly Row[], variables: readonly Row[], secrets: readonly Row[]): string[] {
  return [
    ...services.flatMap((row) =>
      /^https?:\/\/[^\s\\?#@]+$/.test(row.address ?? '')
        ? []
        : [`The address for ${row.service || 'a service'} must be an http or https address without a query.`],
    ),
    ...variables.flatMap((row) =>
      /[{}]/.test(row.value ?? '') ? [`Variable ${row.name} cannot contain braces.`] : [],
    ),
    ...secrets.flatMap((row) => (row.locator ? [] : [`Secret ${row.name} needs a binding reference.`])),
  ];
}
/** The request settings, or what to fix first. */
export function settingsOfForm(form: EnvironmentForm): { settings: Settings } | { errors: string[] } {
  const services = filled(form.services, ['address']);
  const variables = filled(form.variables, ['name', 'value']);
  const secrets = filled(form.secrets, ['name', 'locator']);
  const label = form.agentLabel.trim();
  const errors = [
    ...(form.name.trim() ? [] : ['Enter a name.']),
    ...rowErrors(services, 'service', 'Service'),
    ...rowErrors(variables, 'name', 'Variable'),
    ...rowErrors(secrets, 'name', 'Secret'),
    ...valueErrors(services, variables, secrets),
    ...(label && !labelPattern.test(label) ? ['The agent label may use lower-case letters, digits, ., _ and -.'] : []),
    ...limitErrors(form),
  ];
  if (errors.length) return { errors: errors.slice(0, 8) };
  return {
    settings: {
      name: form.name.trim(),
      services: services as Settings['services'],
      variables: variables.map((row) => ({ name: row.name!, value: row.value ?? '' })),
      secrets: secrets as Settings['secrets'],
      agentLabel: label || null,
      limits: {
        maxRequestsPerSecond: form.rate ? Number(form.rate) : null,
        maxDurationMs: form.seconds ? Number(form.seconds) * 1000 : null,
      },
      confirm: form.confirm,
      adminsOnly: form.adminsOnly,
    },
  };
}
