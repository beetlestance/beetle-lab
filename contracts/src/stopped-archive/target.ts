import { liveMetricScopeMatches, validateApi } from '../api/index.js';
import type { LiveTargetHistorySample } from '../api/index.js';
import { ArchiveScanError } from './types.js';
import type { ArchiveHost, ArchiveScanOptions } from './types.js';
import { PrefixLines } from './lines.js';
import { fields, required } from './records.js';

/** Complete captured target prefix; no thinning, interpolation or missing-value coercion. */
export async function targetSamples(
  host: ArchiveHost,
  options: ArchiveScanOptions,
): Promise<LiveTargetHistorySample[]> {
  const target = options.prefix.target;
  if (!target) throw new ArchiveScanError('invalid_options');
  const lines = new PrefixLines(host.source, host.hasher, 'target', target.data);
  targetHeader((await required(lines, 1024)).value, options);
  const result: LiveTargetHistorySample[] = [];
  for (let sequence = 1; sequence <= target.samples; sequence++) {
    host.check();
    const record = fields((await required(lines, 16384)).value, ['kind', 'sequence', 'sample']);
    const checked = validateApi('LiveTargetHistorySample', record.sample);
    if (record.kind !== 'sample' || record.sequence !== sequence || !checked.ok)
      throw new ArchiveScanError('integrity');
    result.push(checked.value);
  }
  if (await lines.next(16384)) throw new ArchiveScanError('integrity');
  lines.verify();
  host.check();
  return result;
}

function targetHeader(input: unknown, options: ArchiveScanOptions): void {
  const target = options.prefix.target!;
  const header = fields(input, ['format', 'version', 'scope', 'artifactId', 'intervalMs']);
  const scope = validateApi('LiveMetricScope', header.scope);
  if (
    header.format !== 'beetle-target-samples' ||
    header.version !== 1 ||
    !scope.ok ||
    !liveMetricScopeMatches(scope.value, options.scope) ||
    header.intervalMs !== target.intervalMs ||
    typeof header.artifactId !== 'string' ||
    header.artifactId.toLowerCase() !== target.data.artifactId.toLowerCase()
  )
    throw new ArchiveScanError('integrity');
}
