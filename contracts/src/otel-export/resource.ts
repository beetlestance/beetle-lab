import { resourceFromAttributes } from '@opentelemetry/resources';
import type { Resource } from '@opentelemetry/resources';
import type { OtlpTarget } from './config.js';

export type TelemetryComponent = 'backend' | 'agent';

/** The same resource on every signal of one service (decisions 045 and 054). */
export function telemetryResource(
  config: Pick<OtlpTarget, 'serviceName' | 'resourceAttributes'>,
  component: TelemetryComponent,
  version: string | undefined,
): Resource {
  return resourceFromAttributes({
    'service.namespace': 'beetle-lab',
    ...config.resourceAttributes,
    'service.name': config.serviceName ?? config.resourceAttributes['service.name'] ?? `beetle-lab-${component}`,
    ...(version ? { 'service.version': version } : {}),
    'beetle.component': component,
  });
}
