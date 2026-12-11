import { createContext, useContext, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { ApiClientFailure, ApiClientResult } from '@beetle/contracts/api';
import { errorMessage, unknownOutcome } from '../app/api.js';
import { Dialog } from './Dialog.js';
import { applyEdit, EditorFields } from './EditorFields.js';
import type { EditorField } from './EditorFields.js';

export type { EditorField } from './EditorFields.js';
export interface EditorIntent {
  title: string;
  path: string;
  fields: EditorField[];
  /** Lead paragraph under the title; hidden while a field shows a refusal. */
  description?: string;
  /** Submit button label; defaults to Save. */
  submitLabel?: string;
  /** Close button label; defaults to Discard draft. */
  cancelLabel?: string;
  /**
   * The field a bare `conflict` refers to when the server names none. Only for creates:
   * they carry no version, and every new draft gets a new request ID.
   */
  conflictField?: string;
  submit: (values: Readonly<Record<string, string>>, requestId: string) => Promise<ApiClientResult<unknown>>;
  refresh: () => Promise<unknown>;
}
interface EditorContextValue {
  open: (intent: EditorIntent) => void;
  busy: boolean;
}
const EditorContext = createContext<EditorContextValue | null>(null);
export function useEditor() {
  const editor = useContext(EditorContext);
  if (!editor) throw new Error('Editor provider required');
  return editor;
}
/** For panels also rendered outside the app shell (tests, embeds): null there, so edit actions stay hidden. */
export function useOptionalEditor(): EditorContextValue | null {
  return useContext(EditorContext);
}
export function EditorProvider({ children }: { children: ReactNode }) {
  const [intent, setIntent] = useState<EditorIntent | null>(null);
  return (
    <EditorContext.Provider value={{ open: setIntent, busy: !!intent }}>
      {children}
      {intent && <Editor key={intent.title + intent.path} intent={intent} close={() => setIntent(null)} />}
    </EditorContext.Provider>
  );
}
interface Attempt {
  requestId: string;
  values: Readonly<Record<string, string>>;
}
function initialValues(fields: EditorField[]) {
  return Object.fromEntries(fields.map((field) => [field.name, field.value]));
}
/** Field-level conflicts the form can explain next to the field; anything else stays a form-level failure. */
function fieldErrors(intent: EditorIntent, failure: ApiClientFailure | null, values: Readonly<Record<string, string>>) {
  const { fields, conflictField } = intent;
  const protocol = failure?.protocol;
  const paths = new Set((protocol?.fields ?? []).filter((f) => f.code === 'conflict').map((f) => f.path));
  if (conflictField && protocol?.code === 'conflict' && !protocol.reason && protocol.fields.length === 0)
    paths.add(`/${conflictField}`);
  return Object.fromEntries(
    fields.flatMap((field) =>
      field.conflict && paths.has(`/${field.name}`) ? [[field.name, field.conflict(values[field.name] ?? '')]] : [],
    ),
  ) as Readonly<Record<string, string>>;
}
/** Draft values, one frozen attempt per intent, and the server's reply. */
function useEditorState(intent: EditorIntent) {
  const [values, setValues] = useState(() => initialValues(intent.fields));
  const [edited, setEdited] = useState<ReadonlySet<string>>(() => new Set());
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [failure, setFailure] = useState<ApiClientFailure | null>(null);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const errors = fieldErrors(intent, failure, attempt?.values ?? values);
  async function send(replay: boolean) {
    const next = replay && attempt ? attempt : { requestId: crypto.randomUUID(), values: { ...values } };
    setAttempt(next);
    setPending(true);
    setFailure(null);
    let reply: ApiClientResult<unknown>;
    try {
      reply = await intent.submit(next.values, next.requestId);
    } catch {
      reply = { ok: false, error: { kind: 'transport' } };
    }
    setPending(false);
    if (!reply.ok) {
      setFailure(reply.error);
      return;
    }
    setSaved(true);
    await intent.refresh();
  }
  function change(name: string, value: string) {
    const next = applyEdit(intent.fields, values, edited, name, value);
    setValues(next.values);
    setEdited(next.edited);
    setFailure(null);
    setAttempt(null);
  }
  const unknown = !!failure && unknownOutcome(failure);
  return { values, change, failure, pending, saved, send, errors, unknown, refused: Object.keys(errors).length > 0 };
}
function Editor({ intent, close }: { intent: EditorIntent; close: () => void }) {
  const location = useLocation();
  const id = useId();
  const { values, change, failure, pending, saved, send, errors, unknown, refused } = useEditorState(intent);
  if (saved) return <SavedDialog title={intent.title} close={close} />;
  if (location.pathname !== intent.path)
    return (
      <aside className="draft-banner" role="status">
        Your {intent.title.toLowerCase()} draft is preserved. <Link to={intent.path}>Return to draft</Link>
      </aside>
    );
  return (
    <Dialog
      title={intent.title}
      {...(intent.description && !refused ? { description: intent.description } : {})}
      onClose={close}
      dismissible={!pending}
    >
      <form
        className="editor"
        aria-label={intent.title}
        onSubmit={(event) => {
          event.preventDefault();
          void send(false);
        }}
      >
        <fieldset disabled={pending}>
          <legend className="sr-only">{intent.title}</legend>
          <EditorFields fields={intent.fields} id={id} values={values} errors={errors} change={change} />
          <EditorActions intent={intent} close={close} pending={pending} blocked={unknown || refused} />
        </fieldset>
      </form>
      {pending && <p role="status">Sending changes…</p>}
      {failure && !refused && (
        <EditorFailure failure={failure} unknown={unknown} retry={() => void send(true)} refresh={intent.refresh} />
      )}
    </Dialog>
  );
}
function SavedDialog({ title, close }: { title: string; close: () => void }) {
  return (
    <Dialog
      title={title}
      onClose={close}
      actions={
        <button type="button" className="primary" onClick={close}>
          Close editor
        </button>
      }
    >
      <p role="status">Changes saved.</p>
    </Dialog>
  );
}
function EditorActions({
  intent,
  close,
  pending,
  blocked,
}: {
  intent: EditorIntent;
  close: () => void;
  pending: boolean;
  blocked: boolean;
}) {
  return (
    <div className="dialog-actions">
      <button type="button" onClick={close}>
        {intent.cancelLabel ?? 'Discard draft'}
      </button>
      <button className="primary" type="submit" disabled={blocked}>
        {pending ? 'Saving…' : (intent.submitLabel ?? 'Save')}
      </button>
    </div>
  );
}
function EditorFailure({
  failure,
  unknown,
  retry,
  refresh,
}: {
  failure: ApiClientFailure;
  unknown: boolean;
  retry: () => void;
  refresh: () => Promise<unknown>;
}) {
  return (
    <div role="alert" className="notice error">
      <p>{errorMessage(failure)}</p>
      {unknown && (
        <>
          <p>The outcome is unknown. Retry sends the identical request. Editing a field starts a new intent.</p>
          <button onClick={retry}>Retry identical request</button>
        </>
      )}
      {failure.protocol?.code === 'conflict' && (
        <>
          <p>Refresh to see the latest version. Your draft is preserved; discard and reopen it to use that version.</p>
          <button onClick={() => void refresh()}>Refresh latest version</button>
        </>
      )}
    </div>
  );
}
