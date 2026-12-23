import type { ReactNode } from 'react';
import { Button } from '../../components/Button.js';
import { Select, TextInput } from '../../components/Fields.js';
export type Row = Record<string, string>;

export type Column = {
  key: string;
  label: string;
  maxLength: number;
  placeholder?: string;
  /** Offered values; anything may still be typed. */
  suggestions?: readonly string[];
  options?: readonly { value: string; label: string }[];
};

type CellProps = { column: Column; name: string; value: string; change: (value: string) => void };

function Cell({ column, name, value, change }: CellProps) {
  if (column.options)
    return (
      <Select label={name} value={value} onChange={(event) => change(event.target.value)}>
        {column.options.every((option) => option.value !== value) && <option value={value}>{value}</option>}
        {column.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    );
  const listId = column.suggestions?.length ? `environment-${column.key}-names` : undefined;
  return (
    <>
      <TextInput
        label={name}
        value={value}
        list={listId}
        maxLength={column.maxLength}
        placeholder={column.placeholder}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => change(event.target.value)}
      />
      {listId && (
        <datalist id={listId}>
          {column.suggestions!.map((item) => (
            <option key={item} value={item} />
          ))}
        </datalist>
      )}
    </>
  );
}

/** A repeated set of fields: one line per row, with Add and Remove. */
export function RowList({
  title,
  note,
  what,
  columns,
  rows,
  blank,
  change,
  below,
}: {
  title: string;
  note: ReactNode;
  /** The singular noun used in labels: "address", "variable". */
  what: string;
  columns: readonly Column[];
  rows: readonly Row[];
  blank: Row;
  change: (rows: Row[]) => void;
  below?: (row: Row) => ReactNode;
}) {
  return (
    <fieldset className="environment-rows">
      <legend>{title}</legend>
      <p className="environment-note">{note}</p>
      {rows.map((row, index) => (
        <div key={index} className="environment-row">
          <div className="environment-cells">
            {columns.map((column) => (
              <Cell
                key={column.key}
                column={column}
                name={`${column.label} ${index + 1}`}
                value={row[column.key] ?? ''}
                change={(value) =>
                  change(rows.map((item, at) => (at === index ? { ...item, [column.key]: value } : item)))
                }
              />
            ))}
            <Button
              variant="text"
              size="sm"
              aria-label={`Remove ${what} ${index + 1}`}
              onClick={() => change(rows.filter((_, at) => at !== index))}
            >
              Remove
            </Button>
          </div>
          {below?.(row)}
        </div>
      ))}
      <Button variant="secondary" size="sm" onClick={() => change([...rows, { ...blank }])}>
        Add {what}
      </Button>
    </fieldset>
  );
}
