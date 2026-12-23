import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { TOKEN_PERMISSIONS } from '@beetle/contracts/api';
import type { OAuthRequestView, TokenPermission } from '@beetle/contracts/api';
import { ApiFailure, readResult, useApi } from '../../app/api.js';
import { routes } from '../../app/routes.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { TextInput } from '../../components/Fields.js';
import { QueryState } from '../../components/QueryState.js';
import { LoadingState } from '../../components/States.js';
import { defaultExpiryDays, defaultPermissions, maxExpiryDays, parseDays } from '../profile-tokens/model.js';
import { PermissionFields, useUsablePermissions } from '../profile-tokens/PermissionFields.js';
import '../profile-tokens/profile-tokens.css';

const problems: Readonly<Record<string, string>> = {
  client: 'This installation does not know the program that asked. Remove its saved sign-in and connect again.',
  redirect: 'The program asked to be answered at an address it did not register, so nothing was sent there.',
  busy: 'Too many sign-ins are waiting. Wait a few minutes and start again from your program.',
};

/**
 * Decision 082: the consent page of a browser sign-in. Nothing is approved without a click here, and the name of the
 * program is shown as its own claim.
 */
export function Connect() {
  const [query] = useSearchParams();
  const requestId = query.get('request') ?? '';
  const problem = query.get('problem') ?? '';
  return (
    <section className="content-section profile-tokens">
      <header className="profile-tokens-head">
        <h1>Connect a program</h1>
      </header>
      {Object.hasOwn(problems, problem) ? (
        <Banner tone="danger">{problems[problem]}</Banner>
      ) : (
        <Waiting requestId={requestId} />
      )}
    </section>
  );
}

const gone = 'This sign-in has expired or was already answered. Start again from your program.';

function Waiting({ requestId }: { requestId: string }) {
  const api = useApi();
  const query = useQuery({
    queryKey: ['oauth-request', requestId],
    enabled: requestId !== '',
    retry: false,
    queryFn: ({ signal }) => readResult(api.getOAuthRequest({ params: { requestId }, signal })),
  });
  if (!requestId || query.isError) return <Banner tone="danger">{gone}</Banner>;
  return (
    <QueryState query={query} loading={<LoadingState label="Reading the request…" />}>
      {(request) => <Consent requestId={requestId} request={request} />}
    </QueryState>
  );
}

type Answered = 'approved' | 'refused';

function useDecision(requestId: string) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [answered, setAnswered] = useState<Answered | null>(null);
  const decide = async (body: { approve: boolean; permissions?: TokenPermission[]; expiresInDays?: number }) => {
    setBusy(true);
    setFailure(null);
    try {
      const params = { requestId };
      const { redirectTo } = await readResult(api.decideOAuthRequest({ params, body }));
      setAnswered(body.approve ? 'approved' : 'refused');
      // The service only ever answers with a loopback address; anything else is not followed.
      const target = new URL(redirectTo);
      if (target.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname))
        window.location.assign(target.href);
    } catch (error) {
      setFailure(error instanceof ApiFailure ? error.message : 'The answer was not sent. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, answered, decide };
}

function Consent({ requestId, request }: { requestId: string; request: OAuthRequestView }) {
  const [ticked, setTicked] = useState<TokenPermission[]>([...defaultPermissions]);
  const [days, setDays] = useState(String(defaultExpiryDays));
  const usable = useUsablePermissions();
  const { busy, failure, answered, decide } = useDecision(requestId);
  const expiresInDays = parseDays(days);
  if (answered)
    return (
      <Banner tone="info">
        {answered === 'approved' ? 'Connected. ' : 'Refused. '}Go back to your program; you can close this page.{' '}
        {answered === 'approved' && <Link to={routes.profileTokens}>See your connections</Link>}
      </Banner>
    );
  const permissions = TOKEN_PERMISSIONS.filter(
    (permission) => usable.includes(permission) && (permission === 'read' || ticked.includes(permission)),
  );
  return (
    <div className="profile-token-form connect-form" role="group" aria-label="Answer the request">
      <div className="connect-request">
        <p>
          A program that calls itself <strong>{request.clientName}</strong> asks to use Beetle Lab as you. Beetle Lab
          cannot check that name.
        </p>
        <p>
          The answer goes to <strong>{request.redirectHost}</strong>, a program on the computer this browser runs on.
          Continue only if you have just started this sign-in yourself.
        </p>
      </div>
      <PermissionFields value={ticked} onChange={setTicked} />
      <TextInput
        label="Expires in (days)"
        type="number"
        min={1}
        max={maxExpiryDays}
        inputMode="numeric"
        value={days}
        error={expiresInDays === null ? `Enter a whole number from 1 to ${maxExpiryDays}.` : undefined}
        onChange={(event) => setDays(event.target.value)}
      />
      <div className="profile-token-actions">
        <Button
          variant="primary"
          disabled={expiresInDays === null}
          loading={busy}
          loadingLabel="Sending…"
          onClick={() => void decide({ approve: true, permissions, expiresInDays: expiresInDays! })}
        >
          Connect
        </Button>
        <Button disabled={busy} onClick={() => void decide({ approve: false })}>
          Refuse
        </Button>
      </div>
      {failure && <Banner tone="danger">{failure}</Banner>}
    </div>
  );
}
