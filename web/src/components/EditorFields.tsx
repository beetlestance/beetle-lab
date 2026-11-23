import './editor.css';

export interface EditorField {
  name: string;
  label: string;
  value: string;
  pattern?: string;
  maxLength?: number;
  help?: string;
  required?: boolean;
  options?: readonly string[];
  /** Inline message when the server refuses this field as already used (a `conflict` field issue). */
  conflict?: (value: string) => string;
  /** Shows "n / max" inside the field, as the Penpot create dialogs do. */
  counter?: boolean;
  /** Monospaced value (addresses). */
  mono?: boolean;
  /** Follows another field until the person edits this one (an address made from the name). */
  derive?: { from: string; transform: (value: string) => string };
}

/** Lower-case letters, digits and single hyphens, as an organization address requires. */
export function addressFrom(name: string, max = 128): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

/**
 * Applies one edit. A field with `derive` follows its source field until the person
 * edits it directly; `edited` records which derived fields they took over.
 */
export function applyEdit(
  fields: readonly EditorField[],
  values: Readonly<Record<string, string>>,
  edited: ReadonlySet<string>,
  name: string,
  value: string,
): { values: Record<string, string>; edited: Set<string> } {
  const next: Record<string, string> = { ...values, [name]: value };
  const taken = new Set(edited);
  for (const field of fields) {
    if (field.name === name && field.derive) taken.add(name);
    else if (field.derive?.from === name && !taken.has(field.name)) next[field.name] = field.derive.transform(value);
  }
  return { values: next, edited: taken };
}

export function EditorFields({
  fields,
  id,
  values,
  errors,
  change,
}: {
  fields: readonly EditorField[];
  id: string;
  values: Readonly<Record<string, string>>;
  errors: Readonly<Record<string, string>>;
  change(name: string, value: string): void;
}) {
  return (
    <>
      {fields.map((field, index) => (
        <div className="field" key={field.name}>
          <label htmlFor={`${id}-${field.name}`}>{field.label}</label>
          {field.options ? (
            <select
              id={`${id}-${field.name}`}
              name={field.name}
              value={values[field.name] ?? ''}
              autoFocus={index === 0}
              required={field.required ?? true}
              onChange={(event) => change(field.name, event.target.value)}
            >
              {field.options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : (
            <TextField
              field={field}
              id={id}
              value={values[field.name] ?? ''}
              error={errors[field.name]}
              change={change}
            />
          )}
          {errors[field.name] && (
            <p role="alert" id={`${id}-${field.name}-error`} className="field-error">
              {errors[field.name]}
            </p>
          )}
          {field.help && !errors[field.name] && <small id={`${id}-${field.name}-help`}>{field.help}</small>}
        </div>
      ))}
    </>
  );
}

function TextField({
  field,
  id,
  value,
  error,
  change,
}: {
  field: EditorField;
  id: string;
  value: string;
  error: string | undefined;
  change(name: string, value: string): void;
}) {
  const max = field.maxLength ?? 128;
  const input = (
    <input
      id={`${id}-${field.name}`}
      name={field.name}
      className={field.mono ? 'editor-mono' : undefined}
      value={value}
      autoComplete="off"
      spellCheck={field.mono ? false : undefined}
      required={field.required ?? true}
      maxLength={max}
      pattern={field.pattern}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy(id, field, !!error)}
      onChange={(event) => change(field.name, event.target.value)}
    />
  );
  if (!field.counter) return input;
  return (
    <div className="editor-counted">
      {input}
      <span className="editor-count" aria-hidden="true">
        {Array.from(value).length} / {max}
      </span>
    </div>
  );
}

function describedBy(id: string, field: EditorField, invalid: boolean): string | undefined {
  const ids = [invalid ? `${id}-${field.name}-error` : '', field.help && !invalid ? `${id}-${field.name}-help` : ''];
  const present = ids.filter(Boolean);
  return present.length ? present.join(' ') : undefined;
}
