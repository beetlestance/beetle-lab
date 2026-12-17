// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { apiError, browser, calls, json, namespace, session } from './test-fixtures.js';
import { signInRedirect } from './SignIn.js';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});
const signInRequired = () => json({ ...apiError('unpaired'), code: 'sign_in_required', message: 'Sign-in required' }, 401);
const facts = () => json({ provider: 'identity.example.test', sessionHours: 8, owned: true });
const oidc = { ...session, accessMode: 'oidc' as const, account: { name: 'Synthetic Owner', email: 'owner@example.test' } };

it('shows the sign-in board for an OIDC installation, with no local exchange, pairing or resource reads', async () => {
  const api = browser((record) => {
    if (record.path.endsWith('/auth/session')) return signInRequired();
    if (record.path.endsWith('/auth/oidc')) return facts();
    throw new Error(`unexpected ${record.path}`);
  }, '/', true);
  const link = await screen.findByRole('link', { name: 'Sign in with identity.example.test' });
  expect(link).toHaveAttribute('href', '/api/v2/auth/oidc/start?return_to=%2F');
  expect(screen.getByRole('link', { name: 'Use another account' })).toHaveAttribute(
    'href',
    '/api/v2/auth/oidc/start?return_to=%2F&prompt=login',
  );
  expect(screen.getByRole('heading', { name: 'Sign in to Beetle Lab' })).toBeVisible();
  expect(calls(api.records, '/auth/local')).toHaveLength(0);
  expect(screen.queryByLabelText('Pairing token')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('explains the reason a sign-in failed, keeps where to return, and clears both from the address', async () => {
  window.history.replaceState(null, '', '/?sign_in=not_owner&return_to=%2Fruns');
  browser((record) => (record.path.endsWith('/auth/session') ? signInRequired() : facts()), '/', true);
  expect(await screen.findByRole('alert')).toHaveTextContent('This account cannot open Beetle Lab');
  expect(screen.getByRole('link', { name: /^Sign in with/ })).toHaveAttribute(
    'href',
    '/api/v2/auth/oidc/start?return_to=%2Fruns',
  );
  expect(window.location.search).toBe('');
});

it.each([
  ['?sign_in=email_unverified', 'email_unverified', '/'],
  ['?sign_in=unknown&return_to=%2Fruns', undefined, '/runs'],
  ['?sign_in=busy&return_to=%2F%2Fevil.example.test', 'busy', '/'],
  ['?sign_in=expired&return_to=%2Fapi%2Fv2%2Forganizations', 'expired', '/'],
])('reads %s as reason %s returning to %s', (search, reason, returnTo) => {
  expect(signInRedirect(search)).toEqual(reason ? { reason, returnTo } : { returnTo });
});

it('names the signed-in owner and returns to the sign-in board after signing out', async () => {
  let signedOut = false;
  browser((record) => {
    if (record.path.endsWith('/auth/session')) return signedOut ? signInRequired() : json(oidc);
    if (record.path.endsWith('/auth/logout')) {
      signedOut = true;
      return json({ loggedOut: true });
    }
    if (record.path.endsWith('/auth/oidc')) return facts();
    return namespace(record);
  }, '/', true);
  await screen.findByRole('table', { name: 'Workspaces' });
  expect(screen.getByText('Synthetic Owner')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(await screen.findByRole('heading', { name: 'You are signed out' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Use another account' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
});
