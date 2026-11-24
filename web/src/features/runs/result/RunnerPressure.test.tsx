// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Run } from '@beetle/contracts/api';
import { RunnerLoadFacts, RunnerPressureBanner } from './RunnerPressure.js';

const { timeline } = vi.hoisted(() => ({ timeline: vi.fn() }));
vi.mock('../timeline/useTimeline.js', () => ({ useTimeline: timeline }));
afterEach(cleanup);

const MiB = 2 ** 20;
const run = { budget: { cpuMillis: 1000, memoryBytes: 512 * MiB }, reason: null } as unknown as Run;
const evidence = (byRate: Record<string, number>, peakBytes: number) => ({
  data: { cpu: { last: null, measuredMs: 0, byRate }, memory: { peakBytes, at: '2026-01-01T00:00:00Z' } },
});

it('leads with a CPU warning when k6 ran at its budget for most of the load', () => {
  timeline.mockReturnValue(evidence({ '1000': 30_000, '700': 5_000 }, 510 * MiB));
  render(<RunnerPressureBanner run={run} />);
  expect(screen.getByText('k6 ran short of CPU, so latency here is overstated')).toBeVisible();
  expect(screen.getByText(/whole CPU budget \(1 CPU\) for 86% of the time/)).toBeVisible();
  expect(document.body).toHaveTextContent(/It also reached 510 \w+ of its 512 \w+ memory budget\./);
  expect(timeline).toHaveBeenCalledWith(run, true);
});

it('warns about memory alone when CPU had room', () => {
  timeline.mockReturnValue(evidence({ '300': 60_000 }, 490 * MiB));
  render(<RunnerPressureBanner run={run} />);
  expect(screen.getByText('k6 came close to its memory limit')).toBeVisible();
  expect(screen.queryByText(/short of CPU/)).toBeNull();
});

it('shows nothing above the result for a healthy k6, but still lists the facts', () => {
  timeline.mockReturnValue(evidence({ '200': 60_000 }, 120 * MiB));
  const { container } = render(<RunnerPressureBanner run={run} />);
  expect(container).toBeEmptyDOMElement();
  render(<RunnerLoadFacts run={run} />);
  expect(screen.getByRole('heading', { name: 'Load generator' })).toBeVisible();
  expect(screen.getByText('k6 had CPU to spare for most of the run.')).toBeVisible();
  expect(screen.getByText('0%')).toBeVisible();
});

it('says when there were too few samples to judge', () => {
  timeline.mockReturnValue(evidence({}, 120 * MiB));
  render(<RunnerLoadFacts run={run} />);
  expect(screen.getByText('Too few resource samples to judge whether k6 had enough CPU.')).toBeVisible();
  expect(screen.queryByText('Time at the CPU limit')).toBeNull();
});
