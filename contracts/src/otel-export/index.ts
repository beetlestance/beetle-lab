import { selectOtelExport } from './config.js';
import type { OtelEnvironment, OtelExportConfig } from './config.js';
export { selectOtelExport, parseKeyValueList } from './config.js';
export type { OtelEnvironment, OtelExportConfig, OtelExportSelection, OtelRefusal, OtlpProtocol } from './config.js';

export interface OtelExportHandle {
  /** Bounded and never rejects; export failures never reach the caller. */
  close(): Promise<void>;
}
type Write = (line: string) => void;
const stderr: Write = (line) => {
  process.stderr.write(line);
};

/**
 * Starts OTLP export only when the environment selects it. With no endpoint set this reads the
 * environment once and returns: `start` is never called, so the caller's SDK module is never loaded.
 * A refused setting or a failed start is logged once with a fixed message and the service carries on.
 */
export async function startOtelExport(
  env: OtelEnvironment,
  start: (config: OtelExportConfig) => Promise<OtelExportHandle>,
  write: Write = stderr,
): Promise<OtelExportHandle | undefined> {
  const selection = selectOtelExport(env);
  if (selection.kind === 'off') return undefined;
  if (selection.kind === 'refused') {
    write(`Beetle Lab OpenTelemetry export is off: ${selection.reason}.\n`);
    return undefined;
  }
  try {
    return await start(selection.config);
  } catch {
    write('Beetle Lab OpenTelemetry export could not start; continuing without it.\n');
    return undefined;
  }
}
