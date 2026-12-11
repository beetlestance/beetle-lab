// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ComparisonHeadline, p95Change } from './Headline.js';
import { snapshot } from './fixtures.js';
import type { RunMetricOverview } from '@beetle/contracts/api';
import overview from '../../../../../contracts/fixtures/api/valid/run-metric-overview.json' with {type:'json'};
afterEach(cleanup);
it('describes direction, equality and small changes without rounding them to equality',()=>{
 expect(p95Change(188,197)).toContain('5% slower');
 expect(p95Change(197,188)).toContain('5% faster');
 expect(p95Change(1000,1001)).toContain('less than 1% slower');
 expect(p95Change(1001,1000)).toContain('less than 1% faster');
 expect(p95Change(0,0)).toContain('unchanged');
});
it('reserves an exact 100% change for a measured zero or exact doubling', () => {
  expect(p95Change(91, 0.2)).toContain('less than 100% faster');
  expect(p95Change(91, Number.MIN_VALUE)).toContain('less than 100% faster');
  expect(p95Change(91, 0)).toContain('100% faster');
  expect(p95Change(100, 199.8)).toContain('less than 100% slower');
  expect(p95Change(100, 200.2)).toContain('more than 100% slower');
  expect(p95Change(100, 200)).toContain('100% slower');
});

it('keeps absent, zero-baseline and overflowing percentages unavailable',()=>{
 expect(p95Change(null,197)).toContain('unavailable');
 expect(p95Change(0,197)).toContain('baseline is zero');
 expect(p95Change(Number.MIN_VALUE,Number.MAX_VALUE)).toContain('unavailable');
});
it('uses ready overview nulls rather than substituting native threshold readings',()=>{
 const items=snapshot().items;
 items[1]!.result!.firstFailedSlo={id:'native-tail',reading:{source:'native-summary',metric:'http_req_duration',stat:'p95',value:197},limit:{metric:'http_req_duration',stat:'p95',operator:'<',value:250}};
 const overviews=new Map(items.map(item=>[item.run.id.toLowerCase(),{status:'loaded' as const,value:{...overview,id:item.run.id,scope:item.run.scope,attemptId:item.run.activeAttemptId,latency:null} as RunMetricOverview}]));
 render(<ComparisonHeadline items={items} summaries={undefined} overviews={overviews}/>);
 expect(screen.getByText(/Recorded p95 comparison unavailable/)).toBeInTheDocument();
 expect(screen.queryByText(/197/)).not.toBeInTheDocument();
});

it('includes a complete peer threshold failure alongside the p95 comparison', () => {
  const items = snapshot().items;
  items[1]!.result = { ...items[1]!.result!, completeness: 'complete', failedSloCount: 1,
    firstFailedSlo: { id: 'tail', reading: { source: 'native-summary', metric: 'http_req_duration', stat: 'p99', value: 327 },
      limit: { metric: 'http_req_duration', stat: 'p99', operator: '<', value: 300 } } };
  render(<ComparisonHeadline items={items} summaries={undefined} overviews={undefined} />);
  expect(screen.getByText(/Recorded p95 comparison unavailable/)).toHaveTextContent('Recorded p95 comparison unavailable, and it failed the p99 limit.');
});
