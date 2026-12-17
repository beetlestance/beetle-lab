import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AutomationTokenGrant, AutomationTokenStatus } from '@beetle/contracts/api';
import { ApiFailure, readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { LoadingState } from '../../components/States.js';
import { curlExample, headerLine, statusText, tokenIntro } from './model.js';
import './automation-token.css';

type Pending = 'create' | 'delete' | null;

/** Read on each visit; leaving the screen forgets the status and any token still shown. */
function useTokenStatus() {
  const api = useApi();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.automationToken,
    queryFn: ({ signal }) => readResult(api.getAutomationToken({ signal })),
  });
  useEffect(() => () => client.removeQueries({ queryKey: queryKeys.automationToken, exact: true }), [client]);
  return query;
}

/** Settings › Installation › Automation (decision 059): create, replace or delete the one token. */
export function AutomationToken() {
  const query = useTokenStatus();
  return (
    <div className="automation-token">
      <p className="automation-token-intro">{tokenIntro}</p>
      <QueryState
        query={query}
        loading={<LoadingState label="Reading the automation token…" variant="cards" rows={1} />}
      >
        {(status) => <TokenPanel status={status} />}
      </QueryState>
    </div>
  );
}

function useTokenActions() {
  const api = useApi();
  const client = useQueryClient();
  const [pending, setPending] = useState<Pending>(null);
  const [grant, setGrant] = useState<AutomationTokenGrant | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const settle = async (status: AutomationTokenStatus) => {
    client.setQueryData(queryKeys.automationToken, status);
    setPending(null);
  };
  const act = async (kind: 'create' | 'delete') => {
    setFailure(null);
    setGrant(null);
    setPending(kind);
    try {
      if (kind === 'create') {
        const created = await readResult(api.createAutomationToken({ body: {} }));
        setGrant(created);
        await settle({ configured: true, createdAt: created.createdAt });
      } else await settle(await readResult(api.deleteAutomationToken({ body: {} })));
    } catch (error) {
      setPending(null);
      setFailure(error instanceof ApiFailure ? error.message : 'The token was not changed. Try again.');
      await client.invalidateQueries({ queryKey: queryKeys.automationToken, exact: true });
    }
  };
  return { pending, grant, failure, act, hide: () => setGrant(null) };
}

function TokenPanel({ status }: { status: AutomationTokenStatus }) {
  const actions = useTokenActions();
  const [confirm, setConfirm] = useState<'create' | 'delete' | null>(null);
  const run = (kind: 'create' | 'delete') => {
    setConfirm(null);
    void actions.act(kind);
  };
  // Replacing or deleting stops every script that uses the current token: ask once.
  const ask = (kind: 'create' | 'delete') => (status.configured ? setConfirm(kind) : run(kind));
  return (
    <section className="automation-token-panel" aria-label="Automation token">
      <p role="status">{statusText(status)}</p>
      {confirm ? (
        <Banner
          tone="warning"
          title={confirm === 'create' ? 'Replace the token?' : 'Delete the token?'}
          actions={
            <>
              <Button size="sm" onClick={() => setConfirm(null)}>
                Keep it
              </Button>
              <Button size="sm" variant="danger" onClick={() => run(confirm)}>
                {confirm === 'create' ? 'Replace token' : 'Delete token'}
              </Button>
            </>
          }
        >
          Scripts and agents that use the current token stop working at once.
        </Banner>
      ) : (
        <div className="automation-token-actions">
          <Button
            variant="primary"
            loading={actions.pending === 'create'}
            loadingLabel="Creating…"
            onClick={() => ask('create')}
          >
            {status.configured ? 'Replace token' : 'Create token'}
          </Button>
          {status.configured && (
            <Button
              variant="danger"
              loading={actions.pending === 'delete'}
              loadingLabel="Deleting…"
              onClick={() => ask('delete')}
            >
              Delete token
            </Button>
          )}
        </div>
      )}
      {actions.failure && <Banner tone="danger">{actions.failure}</Banner>}
      {actions.grant && <NewToken grant={actions.grant} onHide={actions.hide} />}
    </section>
  );
}

function NewToken({ grant, onHide }: { grant: AutomationTokenGrant; onHide: () => void }) {
  const [copied, setCopied] = useState('');
  const line = headerLine(grant.token);
  const copy = () =>
    navigator.clipboard?.writeText(line).then(
      () => setCopied('Header line copied.'),
      () => setCopied('Copying is not available here. Select the line and copy it.'),
    ) ?? setCopied('Copying is not available here. Select the line and copy it.');
  return (
    <Banner tone="info" title="Copy the token now. It is shown only this once.">
      <p>Save this line in a file only you can read, such as ~/.beetle-lab-token (chmod 600):</p>
      <input
        className="automation-token-value"
        readOnly
        value={line}
        aria-label="Authorization header line"
        onFocus={(event) => event.currentTarget.select()}
      />
      <div className="automation-token-actions">
        <Button size="sm" onClick={copy}>
          Copy header line
        </Button>
        <Button size="sm" variant="text" onClick={onHide}>
          Hide
        </Button>
      </div>
      <p>Then call the API with it:</p>
      <code className="automation-token-example">{curlExample(window.location.origin)}</code>
      {copied && <p role="status">{copied}</p>}
    </Banner>
  );
}
