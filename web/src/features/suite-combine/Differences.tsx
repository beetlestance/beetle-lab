import type { CombineDifference, SuiteCombination } from '@beetle/contracts/api';
import { Table, Td } from '../../components/Table.js';

type Name = (environmentId: string) => string;
const reasons: Record<NonNullable<CombineDifference['reason']>, string> = {
  not_in_every_copy: 'not in every copy',
  differs: 'its form differs between copies',
  may_write: 'may write, so it says where it runs',
};
function handling(item: CombineDifference): string {
  if (item.handled === 'variable') return `Variable ${item.name}`;
  if (item.handled === 'not_combinable') return 'Cannot be combined';
  return `Only in some environments${item.reason ? `: ${reasons[item.reason]}` : ''}`;
}
function Values({ item, name }: { item: CombineDifference; name: Name }) {
  if (!item.values) return <>{(item.environments ?? []).map(name).join(', ')}</>;
  return (
    <ul className="combine-list">
      {item.values.map((entry) => (
        <li key={entry.environmentId}>
          {name(entry.environmentId)}: <span className="number">{entry.value || '(empty)'}</span>
        </li>
      ))}
    </ul>
  );
}
export function Differences({ combination, name }: { combination: SuiteCombination; name: Name }) {
  const { differences, differencesTotal, proposal } = combination;
  if (!differences.length)
    return proposal ? <p>The suites do not differ: each environment runs the same configuration.</p> : null;
  return (
    <>
      <Table
        caption="Differences between the suites"
        className="combine-differences"
        scrollLabel="Differences between the suites"
        columns={[
          { key: 'field', label: 'What differs' },
          { key: 'handled', label: 'How it is handled' },
          { key: 'values', label: 'Environments' },
        ]}
      >
        {differences.map((item, index) => (
          <tr key={index}>
            <Td>{item.field}</Td>
            <Td>{handling(item)}</Td>
            <Td>
              <Values item={item} name={name} />
            </Td>
          </tr>
        ))}
      </Table>
      {differencesTotal > differences.length && (
        <p className="muted">
          Showing {differences.length} of {differencesTotal} differences.
        </p>
      )}
    </>
  );
}
