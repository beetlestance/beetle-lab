import { normalizedMetadata, useMetadataDraft } from './metadata.js';
import { draftOf } from '../suite-environments/part.js';
import { useEnvironmentDraft } from '../suite-environments/useEnvironmentDraft.js';
import type { EnvironmentDraft } from '../suite-environments/useEnvironmentDraft.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { AcknowledgedRevision } from './useRevisionSave.js';
import type { ApiClientFailure, Suite, SuiteRevision } from '@beetle/contracts/api';
import { formatDraft, parseDraft, starter } from '../suites/draft.js';
import type { Config } from '../suites/draft.js';
import { useRawDrafts } from './raw-drafts.js';
import { useWorkspaceEnvironments } from '../environments/useEnvironments.js';
import { useYamlBuffer } from '../suite-yaml/useYamlBuffer.js';
import type { Environments } from '../suite-yaml/server-paths.js';
import { useRevisionSave } from './useRevisionSave.js';
import { useInputCatalog } from './inputs.js';
import { inputReferences } from './model.js';
import { serverProblems, validate } from './problems.js';
import type { Problem } from './problems.js';

function tryParse(text: string): Config | null {
  try {
    return parseDraft(text);
  } catch {
    return null;
  }
}
const hasControlCharacter = (value: string) =>
  [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });

const messageProblem = (message: string) =>
  hasControlCharacter(message) ? 'Use a single line without control characters.' : '';

function collectProblems(
  config: Config | null,
  attempted: boolean,
  missing: readonly Problem[],
  failure: ApiClientFailure | null,
  environments: Environments,
) {
  const templated = environments.draft.environments.length > 0;
  const local = config && (attempted || missing.length > 0) ? validate(config, templated) : [];
  return {
    problems: [...local, ...missing, ...(config ? serverProblems(failure, config, environments) : [])],
    blocked: local.length > 0 || missing.length > 0,
  };
}

/** What the editor knows would refuse a save, and what the last save was refused for. */
function useChecks(
  suite: Suite,
  config: Config | null,
  attempted: boolean,
  failure: ApiClientFailure | null,
  draft: Environments['draft'],
) {
  const catalog = useInputCatalog(suite.scope, config ? inputReferences(config) : []);
  // The server names environments; the draft holds their identifiers.
  const names = useWorkspaceEnvironments(suite.scope).data?.items.map((item) => item.environment) ?? [];
  return { catalog, checked: collectProblems(config, attempted, catalog.problems, failure, { draft, names }) };
}

/** Draft text, revision message and the createSuiteRevision write behind "Suite / Edit". */
export function useRevisionDraft(
  suite: Suite,
  initial: SuiteRevision | undefined,
  refresh: () => Promise<unknown>,
  baseVersion = suite.version,
) {
  const metadata = useMetadataDraft(suite);
  const [baseline, setBaseline] = useState(() => (initial ? formatDraft(initial.config) : starter()));
  const [text, setText] = useState(baseline);
  const [message, setMessage] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [resetVersion, setResetVersion] = useState(0);
  const environments = useEnvironmentDraft(initial?.environments, () => tryParse(text));
  const saved = useRevisionSave(suite, initial?.ordinal ?? 0, baseVersion, refresh);
  const write = saved.write;
  useAcknowledgedDraft(saved.acknowledged, metadata, {
    baseline: setBaseline,
    message: setMessage,
    attempted: setAttempted,
    environments,
  });
  const config = useMemo(() => tryParse(text), [text]);
  const raw = useRawDrafts(config);
  const yaml = useYamlBuffer();
  const { catalog, checked } = useChecks(suite, config, attempted, write.failure, environments.value);
  const messageError = messageProblem(message);
  const problems = [...yaml.problems, ...raw.problems, ...metadata.problems, ...checked.problems];
  const validity = useCallback((bad: boolean) => setInvalid(bad), []);
  function submit(version?: number) {
    setAttempted(true);
    const unfinished = [raw.dirty, yaml.invalid, !!messageError, catalog.problems.length > 0, !!environments.problem];
    if (!config || !sendable(config, metadata.problems, unfinished, environments.value.environments.length > 0)) return;
    saved.send(submission(text, config, message, metadata, environments), version);
  }
  return {
    config,
    text,
    setText,
    message,
    setMessage,
    messageError,
    metadata,
    dirty: changedDraft(initial === undefined, text !== baseline, message, [metadata, raw, environments, yaml]),
    blocked: [
      invalid,
      messageError,
      metadata.problems.length,
      raw.dirty,
      yaml.invalid,
      checked.blocked,
      environments.problem,
    ].some(Boolean),
    environments: environmentEditing(environments, text === baseline, saved.acknowledged?.revisionId, initial),
    /** What the server says would refuse a run of the revision just saved. */
    warnings: warningsOf(saved.write.value),
    environmentProblem: environments.problem,
    raw,
    yaml,
    resetVersion,
    validity,
    catalog,
    problems,
    write,
    ...saved.status,
    save: () => submit(),
    saveOver: (version: number) => submit(version),
    discard: () => {
      setText(baseline);
      metadata.discard();
      environments.discard();
      raw.discard();
      yaml.discard();
      setResetVersion((version) => version + 1);
      setMessage('');
      setAttempted(false);
      write.newIntent();
    },
  };
}

const sendable = (
  config: Config,
  metadata: readonly Problem[],
  unfinished: readonly boolean[],
  environments: boolean,
) => !unfinished.includes(true) && !metadata.length && !validate(config, environments).length;
function submission(
  text: string,
  config: Config,
  message: string,
  metadata: ReturnType<typeof useMetadataDraft>,
  environments: EnvironmentDraft,
) {
  const { value, patch } = metadata;
  return { text, config, message, metadata: normalizedMetadata(value), patch, part: environments.body(config) };
}

const warningsOf = (revision: SuiteRevision | null | undefined) => revision?.warnings ?? [];
/** What the environment tabs edit and check. */
function environmentEditing(
  environments: EnvironmentDraft,
  unchanged: boolean,
  acknowledged: string | undefined,
  initial: SuiteRevision | undefined,
) {
  return {
    draft: environments.value,
    change: environments.change,
    // Only an unchanged draft is what the saved revision holds.
    savedRevision: unchanged && !environments.dirty ? (acknowledged ?? initial?.id ?? null) : null,
  };
}
function changedDraft(fresh: boolean, changed: boolean, message: string, parts: readonly { dirty: boolean }[]) {
  return fresh || changed || message !== '' || parts.some((part) => part.dirty);
}

function useAcknowledgedDraft(
  ack: AcknowledgedRevision | null,
  metadata: ReturnType<typeof useMetadataDraft>,
  setters: {
    baseline: (value: string) => void;
    message: Dispatch<SetStateAction<string>>;
    attempted: (value: boolean) => void;
    environments: EnvironmentDraft;
  },
) {
  useEffect(() => {
    if (!ack) return;
    setters.baseline(ack.text);
    setters.environments.acknowledge(draftOf(ack.part.environments ?? undefined));
    metadata.acknowledge(ack.metadata, ack.patch, ack.version);
    setters.message((previous) => (previous === ack.message ? '' : previous));
    setters.attempted(false);
  }, [ack]);
}
