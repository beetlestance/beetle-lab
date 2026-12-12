import { useId } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../../components/Button.js';
import type { RowLimit } from './limits.js';
import { settingAnchor } from './limits.js';
import type { DraftValue, RowFacts } from './model.js';

/**
 * One setting (Penpot "Settings" rows and "Field states"): label, help, where the value
 * comes from, the field, and Inherit instead / Turn off / Undo. Unsaved rows are marked
 * amber; a value that cannot be saved shows its error in place of the origin line.
 */
export function SettingRow({
  row,
  value,
  error,
  raise,
  disabled,
  onChange,
  extra,
  aside,
}: {
  row: RowFacts;
  value: DraftValue | undefined;
  error: string | undefined;
  /** A value over a limit set elsewhere links to that limit. */
  raise?: RowLimit['raise'] | undefined;
  disabled: boolean;
  onChange: (value: DraftValue | undefined) => void;
  extra?: ReactNode;
  /** Information under the help text, e.g. what the machine could give. */
  aside?: ReactNode;
}) {
  const id = useId();
  const state = rowState(row, value, error);
  const hint = inheritedHint(row, value, error);
  return (
    <li className={`setting-row setting-row-${state.tone}`} id={settingAnchor(row.id)}>
      <div className="setting-copy">
        <h3>{row.label}</h3>
        <p>{row.help}</p>
        {row.note && <p>{row.note}</p>}
        {aside}
        {state.origin && (
          <p className="setting-origin" id={`${id}-origin`}>
            {state.origin}
            {error && raise && (
              <>
                {' '}
                <Link to={raise.href}>{raise.label}</Link>
              </>
            )}
          </p>
        )}
        {hint && <p className="setting-inherited">{hint}</p>}
      </div>
      <div className="setting-control">
        <Field id={id} row={row} value={value} invalid={!!error} disabled={disabled} onChange={onChange} />
        {row.unit && <span className="setting-unit">{row.unit.label}</span>}
        <RowActions row={row} value={value} disabled={disabled} onChange={onChange} />
        {extra}
      </div>
    </li>
  );
}

function RowActions({
  row,
  value,
  disabled,
  onChange,
}: {
  row: RowFacts;
  value: DraftValue | undefined;
  disabled: boolean;
  onChange: (value: DraftValue | undefined) => void;
}) {
  if (value)
    return (
      <Button variant="text" size="sm" disabled={disabled} onClick={() => onChange(undefined)}>
        Undo
      </Button>
    );
  return (
    <>
      {row.canTurnOff && (
        <Button variant="text" size="sm" disabled={disabled} onClick={() => onChange({ kind: 'set', text: 'Off' })}>
          Turn off
        </Button>
      )}
      {row.canInherit && (
        <Button variant="text" size="sm" disabled={disabled} onClick={() => onChange({ kind: 'inherit' })}>
          Inherit instead
        </Button>
      )}
    </>
  );
}

function rowState(row: RowFacts, value: DraftValue | undefined, error: string | undefined) {
  if (error) return { tone: 'error', origin: error };
  // A value set at this level needs no label; only an inherited one names its source.
  if (!value) return row.setHere ? { tone: 'here', origin: '' } : { tone: 'inherited', origin: row.origin };
  if (value.kind === 'inherit') return { tone: 'changed', origin: inheritText(row) };
  return { tone: 'changed', origin: 'Changed here, not saved yet' };
}

/** "Will inherit 0.5 GB from installation, not saved yet", as far as the reply says. */
function inheritText(row: RowFacts): string {
  if (!row.inheritsFrom) return 'Will inherit, not saved yet';
  const value = row.inheritedValue ? `${row.inheritedValue} ` : '';
  return `Will inherit ${value}from ${row.inheritsFrom}, not saved yet`;
}

/** On a value set at this level: what Inherit instead would give, "If inherited: 0.5 GB from installation". */
function inheritedHint(row: RowFacts, value: DraftValue | undefined, error: string | undefined): string | undefined {
  if (value || error || !row.canInherit || !row.inheritedValue || !row.inheritsFrom) return undefined;
  return `If inherited: ${row.inheritedValue} from ${row.inheritsFrom}`;
}

interface FieldProps {
  id: string;
  row: RowFacts;
  value: DraftValue | undefined;
  invalid: boolean;
  disabled: boolean;
  onChange: (value: DraftValue | undefined) => void;
}

/** The label stays the accessible name; the origin or error line describes the field. */
function Field({ id, row, value, invalid, disabled, onChange }: FieldProps) {
  const inherit = value?.kind === 'inherit';
  const text = value?.kind === 'set' ? value.text : inherit ? '' : row.text;
  // Typing a set-here value back to what is saved is no change; on an inherited row it is an override.
  const set = (next: string) => onChange(row.setHere && next === row.text ? undefined : { kind: 'set', text: next });
  const common = {
    id,
    value: text,
    disabled: disabled || inherit,
    'aria-invalid': invalid || undefined,
    'aria-describedby': `${id}-origin`,
  };
  return (
    <div className="field">
      <label className="sr-only" htmlFor={id}>
        {row.label}
      </label>
      {row.options ? (
        <select {...common} className="select" onChange={(event) => set(event.target.value)}>
          {inherit && <option value="">Inherited after saving</option>}
          {row.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...common}
          {...textAttributes(row, inherit)}
          type="text"
          className="input"
          onChange={(event) => set(event.target.value)}
        />
      )}
    </div>
  );
}

function textAttributes(row: RowFacts, inherit: boolean) {
  return {
    placeholder: inherit ? 'Inherited after saving' : undefined,
    inputMode: row.unit ? ('decimal' as const) : undefined,
    maxLength: row.unit ? 24 : 128,
  };
}
