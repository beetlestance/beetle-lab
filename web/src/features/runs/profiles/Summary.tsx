import { useState } from 'react';
import type { RunRecording } from '@beetle/contracts/api';
import { SegmentedFilter } from '../../../components/SegmentedFilter.js';
import { Table, Td } from '../../../components/Table.js';
import { amount, share } from './words.js';
import { FlameGraph } from './FlameGraph.js';

type Summary = NonNullable<RunRecording['summary']>;
type Order = 'self' | 'total';
const SHOWN = 25;

/** Names and locations are the target's own text, shown as text only. */
export function ProfileTable({ title, summary }: { title: string; summary: Summary }) {
  const [order, setOrder] = useState<Order>('self');
  const cpu = summary.unit === 'microseconds';
  const whole = cpu ? summary.total - summary.idle : summary.total;
  if (!cpu && summary.total === 0)
    return (
      <p className="result-muted">
        Nothing was sampled: what the run allocated and still held was smaller than the sampling interval.
      </p>
    );
  const rows = [...summary.functions].sort((a, b) => b[order] - a[order]).slice(0, SHOWN);
  return (
    <>
      {summary.flame ? (
        <FlameGraph flame={summary.flame} unit={summary.unit} title={title} />
      ) : (
        <p className="result-muted">The flame graph is too large to show here. The downloaded file has all of it.</p>
      )}
      <p className="result-muted">
        {cpu
          ? `${amount(whole, summary.unit)} spent running code, ${amount(summary.idle, summary.unit)} idle.`
          : `${amount(summary.total, summary.unit)} allocated during the run and still held when it ended.`}
      </p>
      <SegmentedFilter
        label={`${title}: order functions by`}
        value={order}
        onChange={setOrder}
        options={[
          { value: 'self', label: cpu ? 'Own time' : 'Own memory' },
          { value: 'total', label: cpu ? 'With calls' : 'With callees' },
        ]}
      />
      <Table
        caption={title}
        className="profile-table"
        scrollLabel={`${title} table`}
        columns={[
          { key: 'name', label: 'Function' },
          { key: 'self', label: cpu ? 'Own time' : 'Own memory', numeric: true },
          { key: 'total', label: cpu ? 'With calls' : 'With callees', numeric: true },
        ]}
      >
        {rows.map((row) => (
          <tr key={`${row.name}\n${row.url}\n${row.line}`}>
            <Td>
              <span className="number profile-name">{row.name || '(anonymous)'}</span>
              {row.url && <span className="profile-where">{`${row.url}:${row.line}`}</span>}
            </Td>
            <Td numeric>{`${amount(row.self, summary.unit)} (${share(row.self, whole)})`}</Td>
            <Td numeric>{`${amount(row.total, summary.unit)} (${share(row.total, whole)})`}</Td>
          </tr>
        ))}
      </Table>
    </>
  );
}
