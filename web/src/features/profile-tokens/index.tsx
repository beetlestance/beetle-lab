import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { readResult, useApi } from '../../app/api.js';
import { useAccess } from '../../app/access.js';
import { queryKeys } from '../../app/queries.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { CreateToken } from './CreateToken.js';
import { tokenIntro } from './model.js';
import { NewToken } from './NewToken.js';
import { TokenTable } from './TokenTable.js';
import '../access/access.css';
import './profile-tokens.css';

/**
 * Profile / My tokens (decision 077): personal automation tokens. The plaintext token lives only
 * in this component's state: Hide or leaving the screen forgets it; it never reaches storage or the address.
 */
export function MyTokens() {
  const [token, setToken] = useState<string | null>(null);
  const { canManageAccess } = useAccess();
  return (
    <section className="content-section profile-tokens">
      <header className="profile-tokens-head">
        <h1>My tokens</h1>
        <p>{tokenIntro}</p>
      </header>
      <CreateToken onCreated={setToken} />
      {token && <NewToken token={token} onHide={() => setToken(null)} />}
      <Mine />
      {canManageAccess && <Everyone />}
    </section>
  );
}

function Mine() {
  const api = useApi();
  const query = useQuery({
    queryKey: queryKeys.myTokens,
    queryFn: ({ signal }) => readResult(api.listMyTokens({ signal })),
  });
  return (
    <section aria-labelledby="my-tokens-title" className="profile-tokens-list">
      <h2 id="my-tokens-title">Your tokens</h2>
      <QueryState query={query} loading={<LoadingState variant="table" rows={2} label="Loading your tokens…" />}>
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState compact title="You have no tokens">
              Create one above to let a script or agent call Beetle Lab as you.
            </EmptyState>
          ) : (
            <TokenTable caption="Your tokens" tokens={items} owners={false} />
          )
        }
      </QueryState>
    </section>
  );
}

/** Owners and Admins see and may revoke every person’s tokens, the migrated installation token included. */
function Everyone() {
  const api = useApi();
  const query = useQuery({
    queryKey: queryKeys.allTokens,
    queryFn: ({ signal }) => readResult(api.listAllTokens({ signal })),
  });
  return (
    <section aria-labelledby="all-tokens-title" className="profile-tokens-list">
      <h2 id="all-tokens-title">All tokens</h2>
      <p>Every token on this installation. Revoke one that is no longer needed or whose owner has left.</p>
      <QueryState query={query} loading={<LoadingState variant="table" rows={3} label="Loading all tokens…" />}>
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState compact title="No tokens yet">
              Tokens appear here as people create them.
            </EmptyState>
          ) : (
            <TokenTable caption="All tokens" tokens={items} owners />
          )
        }
      </QueryState>
    </section>
  );
}
