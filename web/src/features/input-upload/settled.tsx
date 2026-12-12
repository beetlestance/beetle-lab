import { Button } from '../../components/Button.js';
import { formatBytes } from '../inputs/format.js';
import { FileRow, Working } from './parts.js';
import { CloseButton, DiscardButton, Message, Recovery, retainedNote } from './stage-kit.js';
import type { StageContext, StageView } from './stage-kit.js';
import { fileFacts } from './view.js';

function OpenInput({ context, primary }: { context: StageContext; primary: boolean }) {
  const record = context.state.record;
  if (!record || !context.openInput) return null;
  const open = context.openInput;
  return (
    <Button variant={primary ? 'primary' : 'text'} onClick={() => open(record.id)}>
      Open input
    </Button>
  );
}

function publishing(context: StageContext): StageView {
  const record = context.state.record!;
  const { busy } = context.state;
  return {
    title: `Publishing ${context.label}`,
    description: `All ${formatBytes(record.bytes)} arrived. Beetle is checking the fingerprint and making the file available to suites.`,
    body: (
      <>
        <FileRow name={context.label} facts={fileFacts(record.name, record.bytes)} />
        {busy ? <Working>Verifying SHA-256 and publishing</Working> : <Message state={context.state} />}
      </>
    ),
    actions: busy ? null : (
      <>
        <Recovery context={context} />
        <CloseButton context={context} />
      </>
    ),
  };
}

function published(context: StageContext): StageView {
  const record = context.state.record!;
  return {
    title: `${context.label} is ready`,
    description: `Suites in ${context.workspace.name} can now read it. It never changes; upload a new file to replace it.`,
    body: (
      <>
        <FileRow name={context.label} facts={fileFacts(record.name, record.bytes, record)} tone="success" />
        <p className="sr-only" role="status">
          {context.state.message}
        </p>
      </>
    ),
    actions: (
      <>
        <OpenInput context={context} primary={false} />
        {context.close ? (
          <Button variant="primary" onClick={context.close}>
            Done
          </Button>
        ) : (
          <DiscardButton context={context} />
        )}
      </>
    ),
  };
}

function failed(context: StageContext): StageView {
  return {
    title: `Beetle couldn’t publish ${context.label}`,
    description:
      'Beetle could not confirm the file was stored intact, so it was not made available. It stays in the inventory until you delete it.',
    body: (
      <>
        <FileRow name={context.label} facts="failed" tone="error" />
        <Message state={context.state} />
      </>
    ),
    actions: (
      <>
        {context.close ? <CloseButton context={context} /> : <DiscardButton context={context} />}
        <OpenInput context={context} primary />
      </>
    ),
  };
}

/** Every other outcome needs an explicit, named recovery: replay, refresh, retry or discard. */
function attention(context: StageContext): StageView {
  const record = context.state.record;
  const file = context.file;
  const facts = record ? fileFacts(record.name, record.bytes) : file ? fileFacts(file.name, file.size) : undefined;
  return {
    title: `Upload ${context.label}`,
    body: (
      <>
        {facts && <FileRow name={context.label} facts={facts} />}
        <Message state={context.state} />
        <p className="upload-note">{retainedNote}</p>
      </>
    ),
    actions: (
      <>
        <CloseButton context={context} />
        <DiscardButton context={context} />
        <Recovery context={context} primary />
      </>
    ),
  };
}

export const settledViews = { publishing, published, failed, attention } as const;
