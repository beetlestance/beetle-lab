import type { RunComparisonItem } from '@beetle/contracts/api';
import { Table, Td, Th } from '../../../components/Table.js';
import { comparisonRunLabels } from './run-labels.js';

const kinds = { value: 'Value', secret: 'Secret', request: 'Request', load: 'Load', rule: 'Rule' } as const;
const columns = [
  { key: 'what', label: 'What differs' },
  { key: 'baseline', label: 'Baseline' },
  { key: 'run', label: 'This run' },
];

/** For each run made in another environment than the baseline, what each of the two stored. */
export function EnvironmentDifferences({ items }: { items: readonly RunComparisonItem[] }) {
  const labels = comparisonRunLabels(items.map((item) => item.run.id));
  return items.map((item) => {
    const differences = item.environmentDifferences;
    if (!differences) return null;
    const label = labels.get(item.run.id.toLowerCase());
    const name = item.run.environment?.name ?? 'no environment';
    return (
      <section key={item.run.id} className="compare-environment">
        {differences.items.length > 0 && (
          <Table
            caption={`Run ${label} ran in ${name}: differences from the baseline`}
            columns={columns}
            scrollLabel={`Environment differences of run ${label}`}
          >
            {differences.items.map((entry) => (
              <tr key={`${entry.kind} ${entry.name}`}>
                <Th scope="row">
                  {kinds[entry.kind]} {entry.name}
                </Th>
                <Td>{entry.baseline ?? 'Not there'}</Td>
                <Td>{entry.run ?? 'Not there'}</Td>
              </tr>
            ))}
          </Table>
        )}
        {differences.limited && (
          <p className="compare-muted" role="status">
            Run {label}, in {name}: not every difference is shown.
          </p>
        )}
        {!differences.limited && differences.items.length === 0 && (
          <p className="compare-muted">
            Run {label} ran in {name} with the same values, requests, load and rules as the baseline.
          </p>
        )}
      </section>
    );
  });
}
