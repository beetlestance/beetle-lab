import { useMemo } from 'react';
import type { PointerEvent } from 'react';
import { clock } from '../live/format.js';
import { lineStyle, lineValues, TIP_ROWS } from './model.js';
import type { EndpointWindow, Measure } from './model.js';

const WIDTH = 600;
const HEIGHT = 260;

export interface Hover {
  readonly index: number | null;
  readonly at: number | null;
}
interface Line {
  readonly index: number;
  readonly values: readonly (number | null)[];
}

function ceiling(value: number, measure: Measure): number {
  if (value <= 0) return measure === 'failed' ? 0.01 : 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((item) => item * power >= value) ?? 10;
  return step * power;
}

/** A point with no neighbour is drawn as a dot: a zero-length stroke with a round cap. */
function path(
  windows: readonly EndpointWindow[],
  values: Line['values'],
  x: (t: number) => number,
  y: (value: number) => number,
): string {
  let drawing = '';
  let open = false;
  values.forEach((value, at) => {
    if (value === null) {
      open = false;
      return;
    }
    const window = windows[at]!;
    const joined = open && !window.gapBefore;
    const next = values[at + 1] ?? null;
    const alone = !joined && (next === null || windows[at + 1]?.gapBefore);
    drawing += `${joined ? 'L' : 'M'}${x(window.t).toFixed(1)},${y(value).toFixed(1)}${alone ? 'h0' : ''}`;
    open = true;
  });
  return drawing;
}

function nearestWindow(windows: readonly EndpointWindow[], t: number): number {
  let low = 0;
  let high = windows.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (windows[middle]!.t < t) low = middle + 1;
    else high = middle;
  }
  return low > 0 && t - windows[low - 1]!.t < windows[low]!.t - t ? low - 1 : low;
}

interface Props {
  readonly windows: readonly EndpointWindow[];
  readonly drawn: readonly number[];
  readonly measure: Measure;
  readonly domain: readonly [number, number];
  readonly names: ReadonlyMap<number, string>;
  readonly format: (value: number) => string;
  /** Where the recorded history ends, when it ends before the run does. */
  readonly endsAt?: number | undefined;
  readonly hover: Hover;
  readonly onHover: (hover: Hover) => void;
}

/** The pointer's window, and the drawn line closest to it. */
function pointed(event: PointerEvent<SVGSVGElement>, props: Props, lines: readonly Line[], top: number): Hover {
  const box = event.currentTarget.getBoundingClientRect();
  if (!box.width || !props.windows.length) return { index: null, at: null };
  const [from, to] = props.domain;
  const t = from + ((event.clientX - box.left) / box.width) * (to - from);
  // Nothing was recorded there: no window's values may stand in for it.
  if (props.endsAt !== undefined && t > props.endsAt) return { index: null, at: null };
  const at = nearestWindow(props.windows, t);
  const pointer = (1 - (event.clientY - box.top) / box.height) * top;
  let index: number | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    const value = line.values[at] ?? null;
    if (value === null || Math.abs(value - pointer) >= distance) continue;
    distance = Math.abs(value - pointer);
    index = line.index;
  }
  return { index, at };
}

function tipRows<T extends { index: number }>(all: readonly T[], pointed: number | null): readonly T[] {
  const top = all.slice(0, TIP_ROWS);
  const own = all.find((row) => row.index === pointed);
  return !own || top.includes(own) ? top : [...top.slice(0, -1), own];
}

/** The highlighted line's name, at the height of its latest value. */
function LineLabel({ line, name, top }: { line: Line | undefined; name: string; top: number }) {
  const last = line?.values.findLast((value) => value !== null);
  if (!line || last === undefined || last === null) return null;
  const height = ((HEIGHT - (last / top) * (HEIGHT - 6)) / HEIGHT) * 100;
  return (
    <span className="endpoint-label" style={{ top: `${height}%` }}>
      <LineKey index={line.index} />
      {name}
    </span>
  );
}

function Tooltip({ props, lines }: { props: Props; lines: readonly Line[] }) {
  const at = props.hover.at;
  const window = at === null ? undefined : props.windows[at];
  if (at === null || !window) return null;
  const [from, to] = props.domain;
  const left = ((window.t - from) / Math.max(1, to - from)) * 100;
  const all = lines
    .map((line) => ({ index: line.index, value: line.values[at] ?? null }))
    .sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
  const rows = tipRows(all, props.hover.index);
  return (
    <div className="endpoint-tip" data-side={left > 55 ? 'left' : 'right'} style={{ left: `${left}%` }}>
      <strong>{clock(window.t)}</strong>
      <ul>
        {rows.map((row) => (
          <li key={row.index} data-active={row.index === props.hover.index || undefined}>
            <LineKey index={row.index} />
            <span className="endpoint-tip-name">{props.names.get(row.index) ?? `r${row.index}`}</span>
            <span className="number">{row.value === null ? 'no requests' : props.format(row.value)}</span>
          </li>
        ))}
      </ul>
      {all.length > rows.length && <span className="endpoint-tip-more">and {all.length - rows.length} more</span>}
    </div>
  );
}

/** A short stroke in the line's colour and dash. */
export function LineKey({ index }: { index: number }) {
  return (
    <svg className="endpoint-key" viewBox="0 0 18 4" aria-hidden="true">
      <line x1={0} x2={18} y1={2} y2={2} {...lineStyle(index)} />
    </svg>
  );
}

/** The part of the run past the end of a cut history. */
function Unrecorded({ from }: { from: number | null }) {
  if (from === null) return null;
  return (
    <>
      <rect className="endpoint-unrecorded" x={from} y={0} width={Math.max(0, WIDTH - from)} height={HEIGHT} />
      <line className="endpoint-end" x1={from} x2={from} y1={0} y2={HEIGHT} />
    </>
  );
}

/** Words for the shaded part, when it is wide enough to hold them. */
function UnrecordedLabel({ from }: { from: number | null }) {
  if (from === null || from >= WIDTH * 0.85) return null;
  return (
    <span className="endpoint-unrecorded-label" style={{ left: `${(from / WIDTH) * 100}%` }}>
      Not recorded
    </span>
  );
}

export function EndpointLines(props: Props) {
  const { windows, drawn, measure, domain } = props;
  const lines = useMemo(
    () => drawn.map((index) => ({ index, values: lineValues(windows, index, measure) })),
    [windows, drawn, measure],
  );
  const top = ceiling(
    lines.reduce((most, line) => line.values.reduce<number>((max, value) => Math.max(max, value ?? 0), most), 0),
    measure,
  );
  const [from, to] = domain;
  const x = (t: number) => ((t - from) / Math.max(1, to - from)) * WIDTH;
  const y = (value: number) => HEIGHT - (value / top) * (HEIGHT - 6);
  const cutX = props.endsAt === undefined ? null : x(props.endsAt);
  const paths = useMemo(
    () => lines.map((line) => ({ index: line.index, d: path(windows, line.values, x, y) })),
    [lines, windows, from, to, top],
  );
  const active = props.hover.index !== null && drawn.includes(props.hover.index) ? props.hover.index : null;
  const window = props.hover.at === null ? undefined : windows[props.hover.at];
  return (
    <figure className="endpoint-chart">
      <span className="endpoint-scale">{props.format(top)}</span>
      <div className="endpoint-plot">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`One line for each of ${drawn.length} endpoints over time. The table lists the figures.`}
          onPointerMove={(event) => props.onHover(pointed(event, props, lines, (top * HEIGHT) / (HEIGHT - 6)))}
          onPointerLeave={() => props.onHover({ index: null, at: null })}
        >
          <line className="endpoint-grid" x1={0} x2={WIDTH} y1={y(top / 2)} y2={y(top / 2)} />
          <line className="endpoint-grid" x1={0} x2={WIDTH} y1={HEIGHT} y2={HEIGHT} />
          <Unrecorded from={cutX} />
          {paths.map((line) => (
            <path
              key={line.index}
              className="endpoint-line"
              data-active={line.index === active || undefined}
              data-faded={(active !== null && line.index !== active) || undefined}
              d={line.d}
              {...lineStyle(line.index)}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {window && <line className="endpoint-cursor" x1={x(window.t)} x2={x(window.t)} y1={0} y2={HEIGHT} />}
        </svg>
        <LineLabel
          line={lines.find((line) => line.index === (active ?? (drawn.length === 1 ? drawn[0] : undefined)))}
          name={props.names.get(active ?? drawn[0] ?? -1) ?? ''}
          top={top}
        />
        <UnrecordedLabel from={cutX} />
        <Tooltip props={props} lines={lines} />
      </div>
      <span className="endpoint-ticks" aria-hidden="true">
        <span>{clock(from)}</span>
        <span>{clock((from + to) / 2)}</span>
        <span>{clock(to)}</span>
      </span>
    </figure>
  );
}
