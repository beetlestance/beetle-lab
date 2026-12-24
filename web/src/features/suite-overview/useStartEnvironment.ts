import { useEffect, useState } from 'react';
import type { CreateRunRequest, RunPreview, Suite, SuiteRevision } from '@beetle/contracts/api';
import { environmentsOf, useWorkspaceEnvironments } from '../environments/useEnvironments.js';
import { useRunPreview } from '../suite-environments/useRunPreview.js';

/** The environments the revision lists, the one picked and the name typed for a protected one. */
function useChoice(suite: Suite, revision: SuiteRevision | undefined) {
  const environments = environmentsOf(useWorkspaceEnvironments(suite.scope).data?.items);
  const listed = new Set(revision?.environments?.environments.map((entry) => entry.environmentId.toLowerCase()));
  const choices = environments.filter((item) => listed.has(item.id.toLowerCase()));
  const [picked, setPicked] = useState('');
  const [typed, setTyped] = useState('');
  // Nothing is preselected among several.
  const only = choices.length === 1 ? choices[0]!.id : '';
  const id = choices.some((item) => item.id === picked) ? picked : only;
  const environment = choices.find((item) => item.id === id);
  return {
    choices,
    id,
    environment,
    typed,
    setTyped,
    confirmed: !environment?.confirm || typed.trim() === environment.name,
    choose: (next: string) => {
      setPicked(next);
      setTyped('');
    },
  };
}
const startable = (preview: RunPreview | undefined) => !!preview?.digest && !preview.refusal;
/**
 * The environment of a run being started. A revision without environments needs none; otherwise the person picks one,
 * sees the server's preview, and for a protected one types its name.
 */
export function useStartEnvironment(
  suite: Suite,
  revision: SuiteRevision | undefined,
  runOn: CreateRunRequest['runOn'],
  refused: string | null,
) {
  const choice = useChoice(suite, revision);
  const needed = !!revision?.environments;
  const asked = needed && choice.id ? choice.id : null;
  const preview = useRunPreview(suite.scope, asked ? revision!.id : null, asked, runOn);
  const data = preview.data;
  // A refused start is often a preview gone stale: read it again so the dialog shows what is true now.
  useEffect(() => {
    if (refused && asked) void preview.refetch();
  }, [refused]);
  return {
    ...choice,
    needed,
    preview,
    /** The address requests go to, once previewed. */
    address: data?.address ?? null,
    ready: !needed || [startable(data), choice.confirmed, !preview.isFetching].every(Boolean),
    attach(body: CreateRunRequest) {
      if (!needed || !data?.digest) return;
      body.environmentId = data.environment.id;
      body.expectedDigest = data.digest;
    },
  };
}
export type StartEnvironment = ReturnType<typeof useStartEnvironment>;
