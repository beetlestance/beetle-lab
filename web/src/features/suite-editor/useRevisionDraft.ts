import { normalizedMetadata, useMetadataDraft } from './metadata.js';
import { draftOf, requestIds } from '../suite-environments/part.js';
import { useEnvironmentDraft } from '../suite-environments/useEnvironmentDraft.js';
import type { EnvironmentDraft } from '../suite-environments/useEnvironmentDraft.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { AcknowledgedRevision } from './useRevisionSave.js';
import type { ApiClientFailure, Suite, SuiteRevision } from '@beetle/contracts/api';
import { formatDraft, parseDraft, starter } from '../suites/draft.js';
import type { Config } from '../suites/draft.js';
import { useRawDrafts } from './raw-drafts.js';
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
) {
  const local = config && (attempted || missing.length > 0) ? validate(config) : [];
  return {
    problems: [...local, ...missing, ...(config ? serverProblems(failure, config) : [])],
    blocked: local.length > 0 || missing.length > 0,
  };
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
  const environments = useEnvironmentDraft(initial?.environments);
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
  const catalog = useInputCatalog(suite.scope, config ? inputReferences(config) : []);
  const messageError = messageProblem(message);
  const checked = collectProblems(config, attempted, catalog.problems, write.failure);
  const problems = [...raw.problems, ...metadata.problems, ...checked.problems];
  const validity = useCallback((bad: boolean) => setInvalid(bad), []);

  function submit(version?: number) {
    setAttempted(true);
    const unfinished = [raw.dirty, !!messageError, catalog.problems.length > 0, !!environments.problem];
    if (!config || !sendable(config, metadata.problems, unfinished)) return;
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
    dirty: changedDraft(initial === undefined, text !== baseline, message, [metadata, raw, environments]),
    blocked: [invalid, messageError, metadata.problems.length, raw.dirty, checked.blocked, environments.problem].some(
      Boolean,
    ),
    environments: environmentEditing(
      environments,
      baseline,
      text,
      saved.acknowledged?.revisionId ?? initial?.id ?? null,
    ),
    raw,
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
      setResetVersion((version) => version + 1);
      setMessage('');
      setAttempted(false);
      write.newIntent();
    },
  };
}

const sendable = (config: Config, metadata: readonly Problem[], unfinished: readonly boolean[]) =>
  !unfinished.includes(true) && !metadata.length && !validate(config).length;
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

/** What the environment tabs edit and check. */
function environmentEditing(environments: EnvironmentDraft, baseline: string, text: string, revisionId: string | null) {
  return {
    draft: environments.value,
    change: environments.change,
    before: requestIdsOf(baseline),
    // Only an unchanged draft is what the saved revision holds.
    savedRevision: text === baseline && !environments.dirty ? revisionId : null,
  };
}
function requestIdsOf(draftText: string): ReadonlySet<string> {
  const config = tryParse(draftText);
  return new Set(config ? requestIds(config) : []);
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
