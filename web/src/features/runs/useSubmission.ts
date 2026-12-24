import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { ApiClientFailure, CreateRunRequest } from '@beetle/contracts/api';
import { useApi, unknownOutcome } from '../../app/api.js';
import { errorMessage } from '../../app/errors.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';

const refused: Readonly<Record<number, string>> = {
  401: 'Your session is no longer paired. Pair the browser again.',
  404: 'The workspace or saved revision is unavailable.',
  409: 'The request conflicts with an existing intent. Check run history.',
};
/** A refusal that says what to change: the plan, the size asked for, the recordings or the agent chosen. */
const explained = (failure: ApiClientFailure) =>
  Boolean(failure.protocol?.problems?.length) ||
  Boolean(failure.protocol?.largestRun) ||
  Boolean(failure.protocol?.outputRoom) ||
  failure.protocol?.fields.some((field) => ['/runOn', '/recordings/heapSnapshot'].includes(field.path)) === true;
/** In an environment every refusal names what stops the run, so it is shown as the server says it. */
const saysWhy = (failure: ApiClientFailure, inEnvironment: boolean) =>
  inEnvironment && failure.protocol !== undefined && !unknownOutcome(failure);
function failureText(failure: ApiClientFailure, inEnvironment: boolean) {
  const named = failure.protocol?.code === 'upgrade_pending' || failure.protocol?.code === 'storage_stalled';
  if (named || explained(failure) || saysWhy(failure, inEnvironment)) return errorMessage(failure);
  if (unknownOutcome(failure))
    return 'The submission outcome is unknown. A run may have been queued. Check history or replay the original request.';
  return (
    refused[failure.status ?? 0] ?? 'The run could not be submitted. Check the saved revision and allowed settings.'
  );
}
/** Owns one captured intent until a known reply; retirement aborts transport, not commit. */
export function useSubmission() {
  const api = useApi();
  const client = useQueryClient();
  const navigate = useNavigate();
  const owner = useRef({ active: true, busy: false, controller: new AbortController() });
  const original = useRef<CreateRunRequest | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ApiClientFailure | null>(null);
  useEffect(() => {
    const current = { active: true, busy: false, controller: new AbortController() };
    owner.current = current;
    return () => {
      current.active = false;
      current.controller.abort();
    };
  }, [api]);
  async function send(body?: CreateRunRequest) {
    const current = owner.current;
    if (!current.active || current.busy) return;
    const captured = body ?? original.current;
    if (!captured) return;
    // No foreign await before capture and synchronous issuance guard.
    original.current = captured;
    current.busy = true;
    current.controller = new AbortController();
    setPending(true);
    setFailure(null);
    let reply;
    try {
      reply = await api.createRun({
        params: { organizationId: captured.scope.organizationId, workspaceId: captured.scope.workspaceId },
        body: captured,
        signal: current.controller.signal,
      });
    } catch {
      reply = { ok: false as const, error: { kind: 'transport' as const } };
    }
    if (!current.active) return;
    current.busy = false;
    setPending(false);
    if (!reply.ok) {
      setFailure(reply.error);
      return;
    }
    const { organizationId, workspaceId } = captured.scope;
    // A replay receipt is the original version 1 snapshot, never the current detail.
    void client.invalidateQueries({ queryKey: queryKeys.runs(organizationId, workspaceId) });
    void client.invalidateQueries({ queryKey: queryKeys.run(organizationId, workspaceId, reply.value.id) });
    void navigate(routes.run(organizationId, workspaceId, reply.value.id));
  }
  return {
    pending,
    unknown: failure !== null && unknownOutcome(failure),
    message: failure ? failureText(failure, original.current?.environmentId !== undefined) : null,
    send,
    cancel: () => owner.current.controller.abort(),
  };
}
