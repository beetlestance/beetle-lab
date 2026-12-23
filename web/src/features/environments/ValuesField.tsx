import './environments.css';
import { useId } from 'react';
import { parseEnv } from './envText.js';

export type Inherited = { from: string; values: string };

/** Which inherited values apply, and which the text being edited replaces. */
function InheritedValues({ inherited, own }: { inherited: readonly Inherited[]; own: Map<string, string> }) {
  const merged = new Map<string, { value: string; from: string }>();
  for (const level of inherited)
    for (const [name, value] of parseEnv(level.values)) merged.set(name, { value, from: level.from });
  if (!merged.size) return <p className="environment-note">Nothing is inherited.</p>;
  return (
    <ul className="environment-inherited">
      {[...merged].map(([name, item]) => (
        <li key={name} data-overridden={own.has(name) || undefined}>
          <code>
            {name}={item.value}
          </code>
          <small>
            {own.has(name) ? 'overridden here' : 'inherited'} · {item.from}
          </small>
        </li>
      ))}
    </ul>
  );
}
/** NAME=value lines, with what the wider levels set beside them. */
export function ValuesField({
  label,
  value,
  change,
  inherited,
  readOnly,
}: {
  label: string;
  value: string;
  change: (value: string) => void;
  inherited?: readonly Inherited[];
  readOnly?: boolean;
}) {
  const id = useId();
  return (
    <div className="environment-values">
      <div className="field">
        <label className="field-label" htmlFor={id}>
          {label}
        </label>
        <textarea
          id={id}
          className="input environment-text"
          value={value}
          rows={6}
          readOnly={readOnly}
          spellCheck={false}
          placeholder={'NAME=value\n# a comment'}
          onChange={(event) => change(event.target.value)}
        />
        <small className="field-hint">
          Values are not secret: anyone who can read the workspace can see them. Put secrets in secret references.
        </small>
      </div>
      {inherited && <InheritedValues inherited={inherited} own={parseEnv(value)} />}
    </div>
  );
}
