import './yaml-view.css';
import { useEffect, useMemo, useState } from 'react';
import type { WorkspaceScope } from '@beetle/contracts/api';
import { SUITE_MAXIMUM_CONFIG_BYTES } from '@beetle/contracts/api';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { LoadingState } from '../../components/States.js';
import { useWorkspaceEnvironments } from '../environments/useEnvironments.js';
import { JsonDraftInput } from '../suite-editor/JsonDraftInput.js';
import { fieldId } from '../suite-editor/problems.js';
import type { EnvironmentEditing } from '../suite-environments/EnvironmentTabs.js';
import { parseDraft } from '../suites/draft.js';
import type { Config } from '../suites/draft.js';
import { likeBefore } from './layout.js';
import { fromYaml } from './read.js';
import { lineOf, readSource } from './source.js';
import type { YamlBuffer } from './useYamlBuffer.js';
import { toYaml } from './write.js';
import type { Named } from './write.js';

export type YamlViewProps = {
  /** The suite's name, for the file it is downloaded as. */
  name: string;
  text: string;
  change: (config: Config) => boolean;
  environments: EnvironmentEditing;
  buffer: YamlBuffer;
  readOnly: boolean;
};
// Room for the values of every environment beside a configuration at its own limit.
const TEXT_LIMIT = 4 * SUITE_MAXIMUM_CONFIG_BYTES;

/** The text shown, and what typing in it does to the draft. */
function useYamlText({ text, change, environments, buffer }: YamlViewProps, names: readonly Named[]) {
  const [refused, setRefused] = useState('');
  const generated = useMemo(
    () => toYaml(parseDraft(text), environments.draft, names),
    [text, environments.draft, names],
  );
  const typed = buffer.value;
  const shown = typed && (typed.errors.length || typed.canonical === generated) ? typed.text : generated;
  function edit(next: string) {
    if (next.length > TEXT_LIMIT) return setRefused('That text is too large; the previous text is kept.');
    setRefused('');
    const listed = environments.draft.environments.map((entry) => entry.environmentId);
    const read = fromYaml(next, { names, listed });
    const { errors, comments } = read;
    if (!read.value) return buffer.set({ text: next, canonical: generated, errors, comments });
    const config = likeBefore(read.value.config, parseDraft(text)) as Config;
    const canonical = toYaml(config, read.value.part, names);
    if (canonical !== generated) {
      if (!change(config)) return setRefused('That change would push the configuration past its limits.');
      environments.change(read.value.part);
    }
    buffer.set({ text: next, canonical, errors, comments });
  }
  // Comments exist only in the typed text; regenerated text has none.
  const comments = shown === typed?.text && typed.comments;
  return { shown, edit, refused, comments, errors: shown === typed?.text ? typed.errors : [] };
}

function select(line: number) {
  const editor = document.getElementById(fieldId(''));
  if (!(editor instanceof HTMLTextAreaElement)) return;
  const rows = editor.value.split('\n');
  const start = rows.slice(0, line - 1).reduce((sum, row) => sum + row.length + 1, 0);
  editor.focus();
  editor.setSelectionRange(start, start + (rows[line - 1]?.length ?? 0));
  const height = editor.scrollHeight / rows.length;
  editor.scrollTop = Math.max(0, (line - 4) * height);
  editor.scrollLeft = 0;
  editor.scrollIntoView?.({ block: 'nearest' });
}
/** Tells the editor which line a problem is on, and goes to the one it asks for. */
function useLines(shown: string, buffer: YamlBuffer, firstError: number | undefined) {
  useEffect(() => {
    const source = readSource(shown);
    buffer.setLocate((path) => lineOf(source, path));
    return () => buffer.setLocate(null);
  }, [shown]);
  useEffect(() => {
    if (!buffer.target) return;
    const line = buffer.target.path ? lineOf(readSource(shown), buffer.target.path) : firstError;
    select(line ?? 1);
    // Once only, or coming back to this view would take the focus again.
    buffer.reached();
  }, [buffer.target]);
}

function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/yaml' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'suite'}.suite.yaml`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
function Actions({ text, name }: { text: string; name: string }) {
  const [copied, setCopied] = useState('');
  useEffect(() => setCopied(''), [text]);
  const copy = () => {
    const failed = () => setCopied('Copying failed. Select the text and copy it.');
    if (!navigator.clipboard) return failed();
    navigator.clipboard.writeText(text).then(() => setCopied('Copied.'), failed);
  };
  return (
    <div className="yaml-actions">
      <Button size="sm" onClick={copy}>
        Copy YAML
      </Button>
      <Button size="sm" onClick={() => download(text, name)}>
        Download
      </Button>
      <span role="status" className="editor-note">
        {copied}
      </span>
    </div>
  );
}

function Errors({ errors, revert }: { errors: readonly { line: number; message: string }[]; revert: () => void }) {
  if (!errors.length) return null;
  return (
    <div className="save-problems yaml-errors" id="suite-yaml-errors" aria-live="polite">
      <p className="save-problems-title">Not applied to the suite yet. Your text is kept.</p>
      <ul>
        {errors.map((error, index) => (
          <li key={index}>
            <button type="button" className="problem-link" onClick={() => select(error.line)}>
              Line {error.line}: {error.message}
            </button>
          </li>
        ))}
      </ul>
      <Button variant="text" size="sm" onClick={revert}>
        Return to the last valid YAML
      </Button>
    </div>
  );
}

function Editor(props: YamlViewProps & { names: readonly Named[] }) {
  const { buffer, readOnly, name } = props;
  const { shown, edit, refused, comments, errors } = useYamlText(props, props.names);
  useLines(shown, buffer, errors[0]?.line);
  return (
    <div className="field yaml-view">
      <label className="field-label" htmlFor={fieldId('')}>
        Suite YAML
      </label>
      <p className="editor-note" id="suite-yaml-help">
        The whole suite: its configuration and environments, with <code>only</code> beside what it limits. Edit it or
        paste a file over it. Comments are not saved.
      </p>
      <Actions text={shown} name={name} />
      {comments && (
        <Banner tone="warning" title="Your comments will not be saved">
          They stay while this editor is open, and are dropped if you change the suite in the form, reload or leave.
          Copy or download the YAML to keep them.
        </Banner>
      )}
      {refused && (
        <p role="alert" className="field-error">
          {refused}
        </p>
      )}
      <Errors errors={errors} revert={buffer.discard} />
      <JsonDraftInput
        id={fieldId('')}
        className="config-json"
        value={shown}
        readOnly={readOnly}
        accentTemplates
        aria-invalid={errors.length > 0}
        aria-describedby={errors.length ? 'suite-yaml-errors suite-yaml-help' : 'suite-yaml-help'}
        onChange={(event) => edit(event.target.value)}
      />
    </div>
  );
}

/** The suite as one YAML document. Loaded only when this view opens, with the YAML parser. */
export default function YamlView({ scope, ...props }: YamlViewProps & { scope: WorkspaceScope }) {
  const environments = useWorkspaceEnvironments(scope);
  const names = useMemo(
    () => environments.data?.items.map(({ environment }) => ({ id: environment.id, name: environment.name })),
    [environments.data],
  );
  if (names) return <Editor {...props} names={names} />;
  if (!environments.isError) return <LoadingState label="Reading environments…" />;
  return (
    <div role="alert">
      <p className="field-error">Could not read the environments, so the YAML cannot name them.</p>
      <Button size="sm" onClick={() => void environments.refetch()}>
        Retry
      </Button>
    </div>
  );
}
