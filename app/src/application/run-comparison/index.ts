import { createK6ConfigSchema } from '@beetle/contracts/engine-config/k6';
import { comparisonFields, comparisonWarnings, runComparisonSnapshotMatches, validateApi } from '@beetle/contracts/api';
import type { RunComparisonRequest, RunComparisonItem, RunComparisonSnapshot } from '@beetle/contracts/api';
import type { RunComparisonOptions, RunComparisonService } from '../../ports/run-comparison.js';
import { ComparisonError } from '../../ports/run-comparison.js';
import type { MetricReadContext } from '../../ports/run-metrics.js';
import { MetricReadOperation } from '../metric-read-lifetime/index.js';
import { captureRequest } from './capture.js';
import { loadSources, reconcile } from './source.js';
import type { Source } from './source.js';
import { environment, summary } from './environment.js';
import { revisionDifferences } from './diff.js';
import { environmentDifferences } from './environment-differences.js';
import { baselineBinding, peerKey } from './logical.js';
import { scenarioIntents } from './scenario-intent.js';
import { encodeComparison } from './serialize.js';
import { emptyMetric, readMetric } from './metrics.js';
/** One read-only admitted comparison; its promise retains actual originals through cleanup. */
export function createRunComparisonService(input: RunComparisonOptions): RunComparisonService {
  const options: RunComparisonOptions = {
    runs: { getRun: input.runs.getRun.bind(input.runs), getRunConfig: input.runs.getRunConfig.bind(input.runs) },
    results: { getRunResult: input.results.getRunResult.bind(input.results) },
    suites: { getRevision: input.suites.getRevision.bind(input.suites) },
    metrics: { lookupRunMetricSeries: input.metrics.lookupRunMetricSeries.bind(input.metrics) },
    agents: { runHost: input.agents.runHost.bind(input.agents) },
    digest: input.digest,
  };
  const schema = createK6ConfigSchema(options.digest);
  let active: { owner: MetricReadOperation; original: Promise<RunComparisonSnapshot> } | undefined;
  let closed = false;
  let closing: Promise<void> | undefined;
  return Object.freeze({
    compare(input: RunComparisonRequest, context: MetricReadContext) {
      if (closed || active) return Promise.reject(new ComparisonError(closed ? 'closed' : 'busy'));
      let request: RunComparisonRequest;
      let owner: MetricReadOperation;
      try {
        request = captureRequest(input);
        owner = new MetricReadOperation(context);
      } catch (error) {
        return Promise.reject(error);
      }
      const original = Promise.resolve()
        .then(() => executeComparison(request, owner, options, schema))
        .finally(() => {
          owner.dispose();
          active = undefined;
        });
      active = { owner, original };
      return original;
    },
    close() {
      closed = true;
      active?.owner.controller.abort();
      closing ??= Promise.allSettled([active?.original]).then(() => undefined);
      return closing;
    },
  });
}

/** What a later run has that the baseline does not. */
function addDifferences(item: RunComparisonItem, first: RunComparisonItem, baseline: Source, source: Source): void {
  item.differences = {
    ...revisionDifferences(baseline.resolved, source.resolved),
    fields: comparisonFields(first, item),
  };
  const elsewhere = environmentDifferences(baseline, source);
  if (elsewhere) item.environmentDifferences = elsewhere;
}

async function executeComparison(
  request: RunComparisonRequest,
  owner: MetricReadOperation,
  options: RunComparisonOptions,
  schema: ReturnType<typeof createK6ConfigSchema>,
): Promise<RunComparisonSnapshot> {
  const sources = await loadSources(request, options, schema, owner);
  owner.check();
  const baseline = sources[0]!;
  const binding = request.metric ? baselineBinding(baseline.config, request.metric) : null;
  const items: RunComparisonItem[] = [];
  for (const source of sources) {
    owner.check();
    const item: RunComparisonItem = {
      run: source.run,
      agent: source.agent,
      scenarioIntents: scenarioIntents(source.config.loadPlan.scenarios),
      result: summary(source),
      environment: environment(source, options.digest),
      differences: { fields: [], configChanges: [], limited: false },
      warnings: [],
      metric: emptyMetric('not_requested'),
    };
    if (items.length > 0) addDifferences(item, items[0]!, baseline, source);
    if (request.metric && binding) {
      const key = source.result === null ? request.metric : peerKey(source.config, request.metric, binding);
      item.metric = await readMetric(source, key, options.metrics, owner);
    }
    item.warnings = comparisonWarnings(item, items[0] ?? item, items);
    items.push(item);
  }
  await reconcile(sources, options, owner);
  owner.check();
  const value = JSON.parse(
    encodeComparison({
      scope: request.scope,
      baselineRunId: request.runIds[0]!,
      metric: request.metric,
      metricBinding: binding,
      items,
    }),
  ) as unknown;
  const checked = validateApi('RunComparisonSnapshot', value);
  if (!checked.ok || !runComparisonSnapshotMatches(checked.value, request)) throw new ComparisonError('unavailable');
  owner.check();
  return checked.value;
}
