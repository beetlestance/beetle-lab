import { errorMessage, unknownOutcome } from '../../app/api.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import type { ConflictLine } from './conflict.js';
import type { SavePhase } from './useSave.js';

const changes = (count: number) => (count === 1 ? '1 unsaved change' : `${count} unsaved changes`);

/**
 * A refused save that Beetle answered (not unknown, not a conflict), as one line for the bar
 * (Settings / Field states). `summary` names the rows the refusal was placed on.
 */
export function refusedText(state: SavePhase, summary: string | undefined): string | undefined {
  if (state.phase !== 'failed' || unknownOutcome(state.failure)) return undefined;
  if (state.failure.protocol?.code === 'conflict') return undefined;
  if (summary) return summary;
  if (state.failure.protocol?.code === 'invalid_value')
    return 'Couldn’t save: Beetle refused one of the values. Nothing was changed.';
  const reason = errorMessage(state.failure);
  if (/nothing was changed/i.test(reason)) return `Couldn’t save: ${reason}`;
  return `Couldn’t save: ${reason}${/[.!?]$/.test(reason) ? '' : '.'} Nothing was changed.`;
}

function barMessage(name: string, count: number, invalid: number, state: SavePhase): string {
  if (count === 0)
    return state.phase === 'saved'
      ? `Saved. New runs in ${name} use these values; runs already started keep theirs.`
      : 'No unsaved changes.';
  if (invalid > 0)
    return `${changes(count)} in ${name}. Fix ${invalid === 1 ? 'the marked value' : 'the marked values'} to save.`;
  return `${changes(count)} in ${name}.`;
}

function barTone(count: number, state: SavePhase, refused: string | undefined): string {
  if (refused) return 'settings-savebar settings-savebar-refused';
  if (count > 0) return 'settings-savebar settings-savebar-dirty';
  return state.phase === 'saved' ? 'settings-savebar settings-savebar-saved' : 'settings-savebar';
}

/** The sticky save bar: count of unsaved changes for this level or why the save was refused, Discard, Save. */
export function SaveBar({
  name,
  count,
  invalid,
  state,
  refused,
  notice,
  waitForEdit,
  onSave,
  onDiscard,
}: {
  name: string;
  count: number;
  invalid: number;
  state: SavePhase;
  /** From refusedText. */
  refused?: string | undefined;
  /** What saving will do, when that is more than changing values. */
  notice?: string | undefined;
  /** A refusal placed on rows: Save waits for an edit. */
  waitForEdit?: boolean | undefined;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const pending = state.phase === 'pending';
  const blocked = state.phase === 'failed' && unknownOutcome(state.failure);
  return (
    <div className={barTone(count, state, refused)}>
      <p role={refused ? 'alert' : 'status'}>
        {refused ?? barMessage(name, count, invalid, state)}
        {!refused && notice && <strong className="settings-savebar-notice">{notice}</strong>}
      </p>
      <div className="settings-savebar-actions">
        <Button variant="text" size="sm" disabled={count === 0 || pending} onClick={onDiscard}>
          Discard
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={count === 0 || invalid > 0 || blocked || !!waitForEdit}
          loading={pending}
          loadingLabel="Saving…"
          onClick={onSave}
        >
          Save {name}
        </Button>
      </div>
    </div>
  );
}

/** An unknown save outcome offers only the identical replay; refusals are in the bar, a conflict opens the overlay. */
export function SaveFailure({ state, onReplay }: { state: SavePhase; onReplay: () => void }) {
  if (state.phase !== 'failed' || !unknownOutcome(state.failure)) return null;
  return (
    <Banner
      tone="danger"
      title="Beetle did not confirm the save."
      actions={
        <Button size="sm" onClick={onReplay}>
          Retry identical request
        </Button>
      }
    >
      <p>{errorMessage(state.failure)}</p>
      <p>It may have been saved. Retry sends the identical request; editing a value starts a new save.</p>
    </Banner>
  );
}

/** Settings / Changed elsewhere: someone saved this level after it was read. The draft is kept. */
export function ChangedElsewhere({
  name,
  count,
  lines,
  onReload,
  onClose,
}: {
  name: string;
  count: number;
  /** Each drafted value next to the value saved now, once the level has been read again. */
  lines?: readonly ConflictLine[] | undefined;
  onReload: () => void;
  onClose: () => void;
}) {
  const summary = `Someone saved ${name} settings after this page read them. Your ${changes(count)} ${count === 1 ? 'was' : 'were'} kept here; reload to see theirs, then apply yours again.`;
  return (
    <Dialog
      title="Settings changed since you opened them"
      role="alertdialog"
      onClose={onClose}
      description={
        <>
          <p>{summary}</p>
          {lines && lines.length > 0 && (
            <ul className="settings-conflict-lines" aria-label="Your changes and the saved values">
              {lines.map((line) => (
                <li key={line.id}>
                  <strong>{line.label}</strong>: yours {line.yours}, now {line.now}
                </li>
              ))}
            </ul>
          )}
        </>
      }
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Keep editing
          </Button>
          <Button variant="primary" onClick={onReload}>
            Reload settings
          </Button>
        </>
      }
    />
  );
}
