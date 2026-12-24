import { Table, Td, Th } from '../../../components/Table.js';
import type { TableColumn } from '../../../components/Table.js';
import { formatLatency, formatPercent } from '../../run-results/format.js';
import { LineKey } from './Chart.js';
import type { EndpointRow, Sort, SortKey } from './model.js';

const labels: Record<SortKey, string> = {
  name: 'Endpoint',
  requests: 'Requests',
  rps: 'Requests a second',
  p50: 'p50',
  p95: 'p95',
  p99: 'p99',
  worst: 'Worst p95 window',
  failed: 'Failed',
};
const wide: SortKey[] = ['requests', 'rps', 'p50', 'p95', 'p99', 'worst', 'failed'];
/** A phone shows the two figures that say what is wrong before the swipe. */
const narrow: SortKey[] = ['p95', 'failed', 'p50', 'p99', 'worst', 'requests', 'rps'];

const whole = (value: number) => Math.round(value).toLocaleString('en-US');
const rate = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: value < 10 ? 2 : 0 });
const latency = (value: number | null) => (value === null ? null : formatLatency(value));
function cell(row: EndpointRow, key: Exclude<SortKey, 'name'>): string {
  if (key === 'requests') return whole(row.requests);
  if (key === 'rps') return row.rps === null ? '–' : rate(row.rps);
  if (key === 'failed') return (row.failed === null ? null : formatPercent(row.failed)) ?? '–';
  return latency(row[key]) ?? '–';
}

interface Props {
  readonly rows: readonly EndpointRow[];
  readonly drawn: readonly number[];
  readonly chosen: number | null;
  readonly hovered: number | null;
  readonly sort: Sort;
  readonly phone: boolean;
  readonly onSort: (sort: Sort) => void;
  readonly onChoose: (index: number) => void;
  readonly onHover: (index: number | null) => void;
}

function columns({ sort, phone, onSort }: Props, order: readonly SortKey[]): TableColumn[] {
  return (['name', ...order] as const).map((key) => ({
    key,
    numeric: key !== 'name',
    sort: sort.key === key ? (sort.descending ? 'descending' : 'ascending') : undefined,
    label: (
      <button
        type="button"
        className="endpoint-sort"
        // Figures start with the largest, names with A.
        onClick={() => onSort({ key, descending: sort.key === key ? !sort.descending : key !== 'name' })}
      >
        {phone && key === 'worst' ? 'Worst p95' : labels[key]}
      </button>
    ),
  }));
}

export function EndpointList(props: Props) {
  const order = props.phone ? narrow : wide;
  return (
    <Table
      className="endpoint-table"
      caption="Figures for every endpoint over the run so far"
      scrollLabel="Endpoint figures, scroll for more columns"
      columns={columns(props, order)}
    >
      {props.rows.map((row) => (
        <tr
          key={row.index}
          data-active={row.index === props.hovered || undefined}
          onPointerEnter={() => props.onHover(row.index)}
          onPointerLeave={() => props.onHover(null)}
        >
          <Th scope="row">
            <button
              type="button"
              className="endpoint-name"
              aria-pressed={props.chosen === row.index}
              title={row.name}
              onClick={() => props.onChoose(row.index)}
              onFocus={() => props.onHover(row.index)}
              onBlur={() => props.onHover(null)}
            >
              {props.drawn.includes(row.index) ? <LineKey index={row.index} /> : <span className="endpoint-key" />}
              <span>{row.name}</span>
            </button>
          </Th>
          {order.map((key) => (
            <Td key={key} numeric>
              {cell(row, key as Exclude<SortKey, 'name'>)}
            </Td>
          ))}
        </tr>
      ))}
    </Table>
  );
}
