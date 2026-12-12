import { useState } from 'react';

/** The board's file row: monospace name on the left, facts on the right in the stage's tone. */
export function FileRow({
  name,
  facts,
  tone,
}: {
  name: string;
  facts: string;
  tone?: 'progress' | 'success' | 'error';
}) {
  return (
    <div className="upload-file">
      <span className="upload-file-name">{name}</span>
      <span className={tone ? `upload-file-facts upload-tone-${tone}` : 'upload-file-facts'}>{facts}</span>
    </div>
  );
}

/** A step Beetle is working on; the spinner is decoration, the words carry the meaning. */
export function Working({ children }: { children: string }) {
  return (
    <p className="upload-working" role="status">
      <span className="spinner upload-spinner" aria-hidden="true">
        ◌
      </span>
      {children}
    </p>
  );
}

export function Bar({ value, max }: { value: number; max: number }) {
  return <progress className="upload-bar" aria-label="Confirmed upload bytes" value={value} max={max || 1} />;
}

/**
 * Drop zone. It is also a button, so the picker opens from the keyboard; dropped files take the same
 * path as chosen ones, and only the first file is used.
 */
export function DropZone({ open, pick }: { open: () => void; pick: (file: File) => void }) {
  const [over, setOver] = useState(false);
  return (
    <button
      type="button"
      className={over ? 'upload-drop upload-drop-over' : 'upload-drop'}
      onClick={open}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const file = event.dataTransfer.files[0];
        if (file) pick(file);
      }}
    >
      <span className="upload-drop-title">Drop a file here</span>
      <span className="upload-drop-hint">or choose one from your computer</span>
    </button>
  );
}
