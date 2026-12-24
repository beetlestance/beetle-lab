import type { Run } from '@beetle/contracts/api';
import { Banner } from '../../../components/Banner.js';
import { formatBytes } from '../../run-results/format.js';
import { duration } from '../live/format.js';
import { useTimeline } from '../timeline/useTimeline.js';
import { cores, runnerPressure, type RunnerPressure } from './runner-pressure.js';
import { CauseFacts } from './RunCause.js';

const percent = (share: number) => `${Math.round(share * 100)}%`;

function usePressure(run: Run): RunnerPressure | null {
  const timeline = useTimeline(run, true);
  const data = timeline.data;
  return data ? runnerPressure(run, data.cpu, data.memory?.peakBytes ?? null) : null;
}

function memoryLine(p: RunnerPressure): string {
  return `${formatBytes(p.peakMemoryBytes, p.memoryBudgetBytes)} of its ${formatBytes(p.memoryBudgetBytes)} memory budget`;
}

/**
 * Leads the result when the load generator, not the target, limited the run, because
 * every latency figure below it is then overstated. Shares the timeline's event query.
 */
export function RunnerPressureBanner({ run }: { run: Run }) {
  const p = usePressure(run);
  if (!p || (!p.cpuStarved && !p.memoryTight)) return null;
  if (!p.cpuStarved)
    return (
      <Banner tone="warning" live={false} title="k6 came close to its memory limit">
        k6 peaked at {memoryLine(p)}. A busier run could stop at the limit. Lower <code>maxVUs</code> or raise the
        run&apos;s memory budget.
      </Banner>
    );
  return (
    <Banner tone="warning" live={false} title="k6 ran short of CPU, so latency here is overstated">
      <p>
        k6 used its whole CPU budget ({cores(p.cpuBudgetMillis)}) for {percent(p.atLimitShare!)} of the time it was
        sending load. Requests waited inside k6 for CPU, so the latency figures include k6&apos;s own delay, and k6 may
        have dropped iterations. Run again with a larger CPU budget or a lower rate before judging the service.
      </p>
      {p.memoryTight && <p>It also reached {memoryLine(p)}.</p>}
    </Banner>
  );
}

/** The load generator's own resource use, in Diagnostics, whether or not it was a problem. */
export function RunnerLoadFacts({ run }: { run: Run }) {
  const p = usePressure(run);
  if (!p) return null;
  const lead =
    p.atLimitShare === null
      ? 'Too few resource samples to judge whether k6 had enough CPU.'
      : p.cpuStarved
        ? 'k6 was short of CPU for most of the run; its latency figures are overstated.'
        : 'k6 had CPU to spare for most of the run.';
  return (
    <section aria-labelledby="runner-load-title" className="runner-load">
      <h3 id="runner-load-title">Load generator</h3>
      <RunnerFacts lead={lead} p={p} />
    </section>
  );
}

function RunnerFacts({ lead, p }: { lead: string; p: RunnerPressure }) {
  return (
    <CauseFacts
      label="Load generator facts"
      cause={{
        lead,
        rows: [
          { label: 'CPU budget', value: cores(p.cpuBudgetMillis) },
          ...(p.atLimitShare === null ? [] : [{ label: 'Time at the CPU limit', value: percent(p.atLimitShare) }]),
          ...(p.peakMillicores === null ? [] : [{ label: 'Highest CPU use', value: cores(p.peakMillicores) }]),
          { label: 'Time sending load', value: duration(p.activeMs) },
          { label: 'Peak memory', value: p.peakMemoryBytes === null ? 'not reported' : memoryLine(p) },
        ],
      }}
    />
  );
}
