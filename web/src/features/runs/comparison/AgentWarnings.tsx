import type { RunComparisonItem } from '@beetle/contracts/api';
import { Banner } from '../../../components/Banner.js';
import { agentName } from './agent-text.js';
import { comparisonRunLabels } from './run-labels.js';

type Warning = RunComparisonItem['warnings'][number];
/** The warnings about how and where the runs ran, the most consequential first. `than` names what they differ from. */
const messages = (than: string): readonly [Warning, string][] => [
  ['different_environment', 'Ran in a different environment than the baseline'],
  [
    'machine_local_target',
    'The target address points at whichever machine runs the test, so these agents probably tested different services',
  ],
  [
    'private_network_target',
    'The target address is private, so it may be a different service unless both agents share that network',
  ],
  ['different_agent', `Ran on a different agent than ${than}`],
  ['agent_host_changed', `Same agent as ${than}, but its host facts changed`],
  ['different_run_size', 'Reserved CPU or memory differs from the baseline'],
  ['different_recordings', 'Recorded different profiles than the baseline, and recording adds load to the service'],
  ['agent_not_recorded', 'The agent was not recorded, so where it ran cannot be compared'],
];

/** Says near the top what differs about how and where the runs ran; it never blocks or judges the comparison. */
export function ComparisonAgentWarnings({ items }: { items: readonly RunComparisonItem[] }) {
  const labels = comparisonRunLabels(items.map((item) => item.run.id));
  // An unrecorded baseline cannot be compared, so the others are read against the first recorded run.
  const than = items[0]?.agent ? 'the baseline' : 'the first run with a recorded agent';
  const found = messages(than).flatMap(([warning, text]) => {
    const runs = items
      .filter((item) => item.warnings.includes(warning))
      .map((item) => {
        const label = labels.get(item.run.id.toLowerCase());
        return item.agent ? `${label} (${agentName(item)})` : label;
      });
    return runs.length > 0 ? [{ warning, text, runs: runs.join(', ') }] : [];
  });
  if (found.length === 0) return null;
  return (
    <Banner tone="warning">
      <ul className="compare-agent-warnings" aria-label="How the runs differ">
        {found.map((item) => (
          <li key={item.warning}>
            {item.text}: <span className="number">{item.runs}</span>.
          </li>
        ))}
      </ul>
    </Banner>
  );
}
