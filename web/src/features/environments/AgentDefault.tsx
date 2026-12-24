import type { Environment } from '@beetle/contracts/api';
import { Select, TextInput } from '../../components/Fields.js';

export type AgentChoice = Environment['agent'];
export type AgentOption = { id: string; name: string };

const valueOf = (choice: AgentChoice) => {
  if (!choice) return '';
  if (choice.kind === 'agent') return `agent:${choice.agentId}`;
  return choice.kind;
};
function choiceOf(value: string, label: string): AgentChoice {
  if (value === 'any') return { kind: 'any' };
  if (value === 'label') return { kind: 'label', label };
  return value.startsWith('agent:') ? { kind: 'agent', agentId: value.slice(6) } : null;
}
export const agentProblem = (choice: AgentChoice): string[] =>
  choice?.kind === 'label' && !/^[a-z0-9][a-z0-9._-]{0,39}$/.test(choice.label)
    ? ['The agent label may use lower-case letters, digits, ., _ and -.']
    : [];
/** The agent a start begins with; it can still be changed for one run. */
export function AgentDefault({
  label,
  none,
  value,
  change,
  agents = [],
  named = false,
}: {
  label: string;
  /** What choosing nothing means here. */
  none: string;
  value: AgentChoice;
  change: (value: AgentChoice) => void;
  agents?: readonly AgentOption[];
  /** A local run has to name an agent or a label, so "any" is not offered. */
  named?: boolean;
}) {
  const selected = valueOf(value);
  const known = !selected.startsWith('agent:') || agents.some((agent) => `agent:${agent.id}` === selected);
  return (
    <>
      <Select label={label} value={selected} onChange={(event) => change(choiceOf(event.target.value, ''))}>
        <option value="">{none}</option>
        {(!named || selected === 'any') && <option value="any">Any shared agent</option>}
        <option value="label">Agents with a label</option>
        {agents.map((agent) => (
          <option key={agent.id} value={`agent:${agent.id}`}>
            {agent.name}
          </option>
        ))}
        {!known && <option value={selected}>One chosen agent</option>}
      </Select>
      {value?.kind === 'label' && (
        <TextInput
          label="Agent label"
          value={value.label}
          maxLength={40}
          autoComplete="off"
          onChange={(event) => change({ kind: 'label', label: event.target.value.trim() })}
        />
      )}
    </>
  );
}
