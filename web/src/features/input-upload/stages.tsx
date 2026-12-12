import { Button } from '../../components/Button.js';
import { formatBytes } from '../inputs/format.js';
import { Bar, DropZone, FileRow, Working } from './parts.js';
import { settledViews } from './settled.js';
import { CloseButton, DiscardButton, Message, Recovery, retainedNote } from './stage-kit.js';
import type { StageContext, StageView } from './stage-kit.js';
import { fileFacts, partOf } from './view.js';
import type { UploadStage } from './view.js';

function choose(context: StageContext): StageView {
  return {
    title: `Add an input to ${context.workspace.name}`,
    description: 'Files a suite reads while it runs: datasets (CSV or JSON) and request bodies. Up to 8 MiB each.',
    body: (
      <>
        <Message state={context.state} />
        <DropZone open={context.open} pick={context.pick} />
      </>
    ),
    actions: (
      <>
        <CloseButton context={context} label="Cancel" />
        <Button variant="primary" onClick={context.open}>
          Choose file
        </Button>
      </>
    ),
  };
}

function tooLarge(context: StageContext): StageView {
  const file = context.file!;
  return {
    title: `${file.name} is too large`,
    description: (
      <p role="alert">It is {formatBytes(file.size)}. Choose a file no larger than 8 MiB. Nothing was uploaded.</p>
    ),
    actions: (
      <Button variant="primary" onClick={context.open}>
        Choose another file
      </Button>
    ),
  };
}

function ready(context: StageContext): StageView {
  const file = context.file!;
  return {
    title: `Upload ${file.name}`,
    description: 'Name it and choose its folder. Beetle fingerprints the file before sending it.',
    body: (
      <>
        <FileRow name={file.name} facts={fileFacts(file.name, file.size)} />
        {context.form}
      </>
    ),
    actions: (
      <>
        <Button variant="text" onClick={context.open}>
          Choose another file
        </Button>
        <Button variant="primary" type="submit" form={context.formId} disabled={!context.canSubmit}>
          Upload input
        </Button>
      </>
    ),
  };
}

function checking(context: StageContext): StageView {
  const file = context.file;
  return {
    title: `Checking ${context.label}`,
    description: 'Beetle fingerprints the file before sending it, so it can confirm every byte arrived.',
    body: (
      <>
        {file && <FileRow name={context.label} facts={fileFacts(file.name, file.size)} />}
        <Working>{context.state.message || 'Working out the SHA-256'}</Working>
      </>
    ),
    actions: (
      <Button variant="text" onClick={() => context.workflow?.cancel()}>
        Cancel upload
      </Button>
    ),
  };
}

function uploading(context: StageContext): StageView {
  const record = context.state.record!;
  return {
    title: `Uploading ${context.label}`,
    body: (
      <>
        <FileRow name={context.label} facts={fileFacts(record.name, record.bytes)} />
        <div className="upload-meter">
          <Bar value={record.offset} max={record.bytes} />
          <p className="upload-meter-text">{partOf(record.offset, record.bytes)} sent · confirmed by Beetle</p>
        </div>
        <p className="upload-note">
          Keep this tab open. Closing it stops sending; Beetle keeps what it confirmed and nothing is retried for you.
        </p>
      </>
    ),
    actions: <Button onClick={() => context.workflow?.cancel()}>Stop upload</Button>,
  };
}

function stopped(context: StageContext): StageView {
  const record = context.state.record!;
  const hint =
    context.state.phase === 'refresh'
      ? 'Refresh to confirm how many bytes Beetle kept, then resume with the file already checked.'
      : 'Resume sends only the remaining bytes of the file already checked.';
  return {
    title: `Upload stopped at ${formatBytes(record.offset)}`,
    description: `Beetle confirmed the first ${formatBytes(record.offset)}. Nothing is retried for you.`,
    body: (
      <>
        <FileRow name={context.label} facts={`${partOf(record.offset, record.bytes)} confirmed`} tone="progress" />
        <div className="upload-meter">
          <Bar value={record.offset} max={record.bytes} />
          <p className="upload-meter-text">{hint}</p>
        </div>
        <Message state={context.state} />
        <p className="upload-note">{retainedNote}</p>
      </>
    ),
    actions: (
      <>
        <DiscardButton context={context} />
        <Recovery context={context} primary />
      </>
    ),
  };
}

/** Every stage's board; publishing onwards lives in `settled.tsx`. */
export const stageViews: Record<UploadStage, (context: StageContext) => StageView> = {
  choose,
  'too-large': tooLarge,
  ready,
  checking,
  uploading,
  stopped,
  ...settledViews,
};
