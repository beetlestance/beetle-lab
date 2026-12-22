import { useLocation } from 'react-router-dom';
import type { InputParams, InputRecord } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { useWriteLocked } from '../../app/access.js';
import { Button } from '../../components/Button.js';
import { useOptionalEditor } from '../../components/Editor.js';

type Editor = NonNullable<ReturnType<typeof useOptionalEditor>>;

interface Props {
  params: InputParams;
  input: InputRecord | undefined;
  disabled: boolean;
  refresh: () => Promise<unknown>;
}

/**
 * Rename on Inputs / Detail: published inputs only, through the shared editor. The name is
 * a label; bytes, fingerprint and the revisions that pin the input do not change, and
 * names need not be unique, so the only refusal is a stale version.
 */
export function RenameInputAction({ input, ...props }: Props) {
  const editor = useOptionalEditor();
  if (!editor || input?.state !== 'published') return null;
  return <RenameButton editor={editor} input={input} {...props} />;
}

function RenameButton({
  editor,
  params,
  input,
  disabled,
  refresh,
}: Omit<Props, 'input'> & { editor: Editor; input: InputRecord }) {
  const api = useApi();
  const { pathname } = useLocation();
  const locked = useWriteLocked();
  const open = () =>
    editor.open({
      path: pathname,
      title: 'Rename input',
      description: 'The new name shows in lists and pickers. Saved suite revisions keep reading the same file.',
      fields: [{ name: 'name', label: 'Name', value: input.name, counter: true }],
      submit: (values, requestId) =>
        api.patchInput({
          params,
          body: { scope: input.scope, requestId, expectedVersion: input.version, name: values.name! },
        }),
      refresh,
    });
  return (
    <Button size="sm" variant="text" disabled={disabled || locked || editor.busy} onClick={open}>
      Rename input
    </Button>
  );
}
