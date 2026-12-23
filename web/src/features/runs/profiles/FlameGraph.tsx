import { useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { RunRecording } from '@beetle/contracts/api';
import { Button } from '../../../components/Button.js';
import { layout, neighbour, origin, view } from './layout.js';
import type { Box, Flame } from './layout.js';
import { amount, location, share } from './words.js';

type Unit = NonNullable<RunRecording['summary']>['unit'];
type Format = RunRecording['format'];
const ROW = 22;

function described(box: Box, unit: Unit, whole: number): string {
  const where = box.fn.url ? `, ${location(box.fn.url, box.fn.line)}` : '';
  const own = `${amount(box.self, unit)} of its own`;
  return `${box.fn.name}${where}: ${amount(box.total, unit)} (${share(box.total, whole)}), ${own}`;
}

/** One frame is in the tab order; the arrow keys move from it. */
function useFrames(boxes: readonly Box[]) {
  const [focus, setFocus] = useState(0);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => view(boxes, focus), [boxes, focus]);
  const current = shown.some((item) => item.box.index === active) ? active : focus;
  const zoom = (index: number) => {
    setFocus(index);
    setActive(index);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const next = neighbour(shown, current, event.key);
    if (next === null) return;
    event.preventDefault();
    setActive(next);
    root.current?.querySelector<HTMLElement>(`[data-frame="${next}"]`)?.focus();
  };
  return { focus, shown, current, root, zoom, setActive, onKeyDown };
}

function Frames({ boxes, unit, title }: { boxes: readonly Box[]; unit: Unit; title: string }) {
  const { focus, shown, current, root, zoom, setActive, onKeyDown } = useFrames(boxes);
  const whole = boxes[0]!.total;
  const deepest = shown.reduce((depth, item) => Math.max(depth, item.box.depth), 0);
  const detail = boxes[current]!;
  return (
    <div className="flame">
      <div
        ref={root}
        className="flame-frames"
        style={{ height: (deepest + 1) * ROW }}
        role="group"
        aria-label={`${title} flame graph`}
      >
        {shown.map(({ box, left, width }) => (
          <button
            key={box.index}
            type="button"
            data-frame={box.index}
            className={`bare flame-frame flame-${origin(box.fn.url)}`}
            style={{ left: `${left * 100}%`, width: `${width * 100}%`, top: box.depth * ROW }}
            tabIndex={box.index === current ? 0 : -1}
            aria-label={described(box, unit, whole)}
            title={described(box, unit, whole)}
            onClick={() => zoom(box.index)}
            onKeyDown={onKeyDown}
            onFocus={() => setActive(box.index)}
            onPointerEnter={() => setActive(box.index)}
          >
            {box.fn.name}
          </button>
        ))}
      </div>
      <p className="flame-detail number">{described(detail, unit, whole)}</p>
      {focus !== 0 && (
        <Button size="sm" onClick={() => zoom(0)}>
          Show the whole graph
        </Button>
      )}
    </div>
  );
}

function width(unit: Unit, format: Format): string {
  if (unit === 'bytes') return 'Width is memory still held.';
  return format === 'pprof' ? 'Width is CPU time.' : 'Width is CPU time, idle left out.';
}

/**
 * Callers above, what they call below, each as wide as its share. Selecting a frame widens it.
 * Names are the target's own text.
 */
interface Props {
  flame: Flame;
  unit: Unit;
  format: Format;
  title: string;
}
export function FlameGraph({ flame, unit, format, title }: Props) {
  const boxes = useMemo(() => layout(flame), [flame]);
  if (boxes.length === 0) return null;
  return (
    <>
      <p className="result-muted">
        {width(unit, format)} Callers are above what they call. Select a frame to widen it. Frames under 0.2% of the
        whole are left out.
      </p>
      <p className="flame-legend">
        <span className="flame-key flame-service" /> The service’s code
        <span className="flame-key flame-dependency" /> Dependencies
        <span className="flame-key flame-runtime" />{' '}
        {format === 'pprof' ? 'The Go runtime and standard library' : 'Node.js and the runtime'}
      </p>
      <Frames boxes={boxes} unit={unit} title={title} />
    </>
  );
}
