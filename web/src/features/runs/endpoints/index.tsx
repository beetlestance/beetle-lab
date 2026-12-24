import { useMemo, useState } from 'react';
import { SegmentedFilter } from '../../../components/SegmentedFilter.js';
import { formatLatency, formatPercent } from '../../run-results/format.js';
import type { PlanRequest } from '../live/plan.js';
import { EndpointLines } from './Chart.js';
import type { Hover } from './Chart.js';
import { drawnEndpoints, endpointNames, endpointRows, MEASURES, SLOWEST_FIRST, sortRows } from './model.js';
import type { EndpointData, Measure } from './model.js';
import { EndpointList } from './Table.js';
import './endpoints.css';

export type { EndpointData, EndpointWindow } from './model.js';
export { endpointDomain, historyEndpoints, recordedEndpoints } from './data.js';

const format: Record<Measure, (value: number) => string> = {
  p50: (value) => formatLatency(value) ?? '–',
  p95: (value) => formatLatency(value) ?? '–',
  p99: (value) => formatLatency(value) ?? '–',
  rps: (value) => value.toLocaleString('en-US', { maximumFractionDigits: 1 }),
  failed: (value) => formatPercent(value) ?? '–',
};
const NO_HOVER: Hover = { index: null, at: null };

interface Props {
  readonly data: EndpointData;
  readonly requests: readonly PlanRequest[];
  readonly domain: readonly [number, number];
  readonly phone?: boolean;
  /** What the lines cover, or why a figure is missing. */
  readonly note?: string | undefined;
}

/** One line for each endpoint and a sortable table of the same endpoints, for a live or a recorded run. */
export function EndpointPanel({ data, requests, domain, phone = false, note }: Props) {
  const [measure, setMeasure] = useState<Measure>('p95');
  const [sort, setSort] = useState(SLOWEST_FIRST);
  const [chosen, setChosen] = useState<number | null>(null);
  const [hover, setHover] = useState<Hover>(NO_HOVER);
  const names = useMemo(() => endpointNames(requests), [requests]);
  const rows = useMemo(() => endpointRows(data, names), [data, names]);
  const sorted = useMemo(() => sortRows(rows, sort), [rows, sort]);
  const slowest = drawnEndpoints(rows, chosen).join(',');
  // The same array while the same lines are drawn, so their paths are not rebuilt on every hover.
  const drawn = useMemo(() => (slowest ? slowest.split(',').map(Number) : []), [slowest]);
  const hidden = rows.length - drawn.length;
  return (
    <section className="endpoint-panel" aria-labelledby="endpoint-panel-title">
      <header className="endpoint-head">
        <h2 id="endpoint-panel-title">
          Endpoints <span className="endpoint-count">{rows.length}</span>
        </h2>
        <SegmentedFilter label="Endpoint chart measure" options={MEASURES} value={measure} onChange={setMeasure} />
      </header>
      {data.notice && <p className="endpoint-notice">{data.notice}</p>}
      <div className="endpoint-body">
        <div>
          <EndpointLines
            windows={data.windows}
            drawn={drawn}
            measure={measure}
            domain={domain}
            names={names}
            format={format[measure]}
            endsAt={data.cut?.at}
            hover={hover}
            onHover={setHover}
          />
          <p className="endpoint-note">
            <DrawnNote chosen={chosen === null ? null : (names.get(chosen) ?? `r${chosen}`)} hidden={hidden} />
          </p>
        </div>
        <EndpointList
          rows={sorted}
          drawn={drawn}
          chosen={chosen}
          hovered={hover.index}
          sort={sort}
          phone={phone}
          onSort={setSort}
          onChoose={(index) => setChosen(chosen === index ? null : index)}
          onHover={(index) => setHover({ index, at: null })}
        />
      </div>
      <p className="endpoint-note">
        Percentiles are histogram estimates, over all requests counted. A gap means no requests, or seconds that were
        not received.
        {note ? ` ${note}` : ''}
      </p>
    </section>
  );
}

function DrawnNote({ chosen, hidden }: { chosen: string | null; hidden: number }) {
  if (chosen !== null) return <>Showing {chosen} only. Choose it again to bring the others back.</>;
  if (!hidden) return <>Choose a name to show only its line.</>;
  return (
    <>
      {hidden} {hidden === 1 ? 'endpoint has' : 'endpoints have'} no requests yet and no line. Choose a name to show
      only its line.
    </>
  );
}
