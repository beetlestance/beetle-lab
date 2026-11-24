// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import source from '../../../../../contracts/fixtures/valid/k6-warnings.json' with {type: 'json'};
import { captureK6Warnings } from '@beetle/contracts/k6-warnings';
import { WarningSummary } from './index.js';
afterEach(cleanup);
it('shows partial coverage without implying no warnings and explains absent guidance', () => {
  render(<WarningSummary report={captureK6Warnings({...source, native: {...source.native, coverage: 'partial'}})} cleanExit />);
  expect(screen.getByText(/may hide additional warnings/)).toBeInTheDocument();
  expect(screen.queryByText(/k6 exited cleanly/)).not.toBeInTheDocument();
  expect(screen.getByText(/requires one arrival scenario/)).toBeInTheDocument();
});
it('plans from configured peak and complete iteration evidence without changing configuration', () => {
  const report = captureK6Warnings({...source, configuration: {scenarioCount: 1,
    arrival: {executor: 'ramp-until', peakIterationsPerSecond: 20, preAllocatedVUs: 1, maxVUs: 2}},
    iteration: {estimate: 500, lower: 490, upper: 510, count: 4}});
  render(<WarningSummary report={report} />);
  expect(screen.getByText(/Planning estimate: 12 VUs/)).toHaveTextContent('Above configured maximum.');
  expect(screen.getByText(/configured peak rate, not the measured average/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Headroom (%)'), {target: {value: '0'}});
  expect(screen.getByText(/Planning estimate: 10 VUs/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Headroom (%)'), {target: {value: ''}});
  expect(screen.getByText(/Enter valid headroom/)).toBeInTheDocument(); expect(report.configuration.arrival!.maxVUs).toBe(2);
});

it.each([
  { cleanExit: true, insufficientVus: 0, expected: true },
  { cleanExit: false, insufficientVus: 0, expected: false },
  { cleanExit: true, insufficientVus: 1, expected: false },
])('requires both a clean exit and zero warnings (%o)', ({ cleanExit, insufficientVus, expected }) => {
  const report = captureK6Warnings({ ...source, native: { ...source.native, insufficientVus } });
  render(<WarningSummary report={report} cleanExit={cleanExit} />);
  expect(screen.queryByText('No warnings. k6 exited cleanly.') !== null).toBe(expected);
});

it('does not report a clean run when k6 dropped iterations without a warning', () => {
  const report = captureK6Warnings({ ...source, configuration: { scenarioCount: 1,
    arrival: { executor: 'constant-arrival-rate', peakIterationsPerSecond: 30, preAllocatedVUs: 15, maxVUs: 60 } },
    iteration: { estimate: 35, lower: 32, upper: 38, count: 1787 } });
  render(<WarningSummary report={report} cleanExit dropped={3603} />);
  expect(screen.getByText('k6 dropped 3,603 iterations without logging a warning.')).toBeInTheDocument();
  expect(screen.queryByText(/k6 exited cleanly/)).not.toBeInTheDocument();
  expect(screen.getByText(/only once it reaches maxVUs/)).toBeInTheDocument();
  expect(screen.getByText(/Treat the estimate as a lower bound/)).toBeInTheDocument();
});
it('keeps the clean lead when no iterations were dropped', () => {
  render(<WarningSummary report={captureK6Warnings(source)} cleanExit dropped={0} />);
  expect(screen.getByText('No warnings. k6 exited cleanly.')).toBeInTheDocument();
  expect(screen.queryByText(/lower bound/)).not.toBeInTheDocument();
});
