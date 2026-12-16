import { useEffect, useId, useRef } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { buttonClass } from '../../../components/Button.js';
import { SERIES_LIMIT, UNIT_GROUPS, toggleSeries } from './series.js';
import type { SeriesOption } from './series.js';
import './series.css';

/**
 * Disclosure listing every series the chart's data already carries, grouped by
 * unit. Choosing a series of another unit replaces the selection; the last one
 * stays selected. Escape or a press outside closes it. No reads.
 */
export function SeriesPicker({
  label,
  options,
  selected,
  onChange,
  note,
}: {
  label: string;
  options: readonly SeriesOption[];
  selected: readonly SeriesOption[];
  onChange: (keys: string[]) => void;
  note?: string | undefined;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useCloseOnOutside(ref);
  const keys = new Set(selected.map((option) => option.key));
  const unit = selected[0]?.unit;
  const full = selected.length >= SERIES_LIMIT;
  const names = selected.map((option) => option.label).join(', ');
  const describedBy = useId();
  return (
    <>
      <span id={describedBy} className="sr-only">
        {`${label}: ${names}`}
      </span>
      {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions -- <details> is a native disclosure; Escape closes it like a menu. */}
      <details className="series-picker" ref={ref} onKeyDown={(event) => closeOnEscape(event, ref.current)}>
        <summary role="button" className={buttonClass('secondary', 'sm')} aria-describedby={describedBy}>
          Series
          {selected.length > 1 && (
            <>
              {' '}
              <span className="segment-count">{selected.length}</span>
            </>
          )}
        </summary>
        <div className="series-picker-menu" role="group" aria-label={label}>
          {UNIT_GROUPS.map((group) => {
            const items = options.filter((option) => option.unit === group.unit);
            if (!items.length) return null;
            return (
              <fieldset key={group.unit}>
                <legend>{group.label}</legend>
                {items.map((option) => (
                  <label key={option.key} className="checkbox">
                    <input
                      type="checkbox"
                      checked={keys.has(option.key)}
                      disabled={
                        (keys.has(option.key) && keys.size === 1) ||
                        (!keys.has(option.key) && unit === group.unit && full)
                      }
                      onChange={() => onChange(toggleSeries(selected, option))}
                    />
                    {option.label}
                  </label>
                ))}
              </fieldset>
            );
          })}
          <p className="series-picker-note">
            One unit per chart: another unit replaces the selection. Up to {SERIES_LIMIT} series.
            {note ? ` ${note}` : ''}
          </p>
        </div>
      </details>
    </>
  );
}

function closeOnEscape(event: KeyboardEvent, details: HTMLDetailsElement | null) {
  if (event.key !== 'Escape' || !details?.open) return;
  event.preventDefault();
  event.stopPropagation();
  details.open = false;
  details.querySelector('summary')?.focus();
}

function useCloseOnOutside(ref: RefObject<HTMLDetailsElement | null>) {
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && ref.current && !ref.current.contains(event.target)) ref.current.open = false;
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [ref]);
}
