import { buttonClass } from '../../components/Button.js';

/** Why a sign-in did not finish (decision 058); the service puts only this code in the address. */
export type SignInReason =
  'busy' | 'unavailable' | 'expired' | 'failed' | 'email_unverified' | 'not_owner' | 'disabled';
const reasons: Readonly<Record<SignInReason, { title: string; text: string }>> = {
  email_unverified: {
    title: 'Your email is not verified',
    text: 'Your identity provider has not verified the email address of this account. Verify it with the provider, then sign in again.',
  },
  disabled: { title: 'Your account is disabled', text: 'Ask an Owner or Admin of this installation to enable it.' },
  not_owner: {
    title: 'This account cannot open Beetle Lab',
    text: 'Only the owner’s account can sign in to this installation. Use another account, or ask the operator which account owns it.',
  },
  expired: { title: 'The sign-in expired', text: 'It took longer than 5 minutes, or was already used. Start again.' },
  failed: {
    title: 'The sign-in could not be verified',
    text: 'Beetle Lab could not verify the provider’s answer. Try again; if it keeps failing, the operator should check the server clock and the OIDC settings.',
  },
  unavailable: {
    title: 'The identity provider is not answering',
    text: 'Beetle Lab could not reach the sign-in provider or store the sign-in. Try again in a moment.',
  },
  busy: { title: 'Too many sign-ins at once', text: 'Wait a minute, then sign in again.' },
};

/** The reason and return path a failed sign-in put in this page's address, if they are well formed. */
export function signInRedirect(search: string, path = '/'): { reason?: SignInReason; returnTo: string } {
  const query = new URLSearchParams(search);
  const code = query.get('sign_in');
  // A browser sign-in for MCP (decision 082) arrives signed out: it has to come back to its own request.
  const back = query.get('return_to') ?? (path === '/connect' ? `${path}${search}` : null);
  const returnTo = back && back.startsWith('/') && !back.startsWith('//') && !back.startsWith('/api/') ? back : '/';
  return code && Object.hasOwn(reasons, code) ? { reason: code as SignInReason, returnTo } : { returnTo };
}

function startUrl(returnTo: string, again: boolean): string {
  const query = new URLSearchParams({ return_to: returnTo });
  if (again) query.set('prompt', 'login');
  return `/api/v2/auth/oidc/start?${query.toString()}`;
}

/** Sign-in links (plain navigation: the provider's page is a full redirect, never a fetch). */
export function SignIn({
  provider,
  reason,
  returnTo,
}: {
  provider: string | null;
  reason?: SignInReason | undefined;
  returnTo: string;
}) {
  const card = reason ? reasons[reason] : undefined;
  return (
    <div className="session-sign-in">
      {card && (
        <div className="session-reason" role="alert">
          <strong>{card.title}</strong>
          <p>{card.text}</p>
        </div>
      )}
      <a className={buttonClass('primary', 'md', 'session-open')} href={startUrl(returnTo, false)}>
        {provider ? `Sign in with ${provider}` : 'Sign in'}
      </a>
      <a className={buttonClass('text', 'md')} href={startUrl(returnTo, true)}>
        Use another account
      </a>
      <small className="session-hint">Sessions last 8 hours. Signing out ends only Beetle Lab’s session.</small>
    </div>
  );
}
