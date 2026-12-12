import { expect, it } from 'vitest';
import { automaticSession, publicRoute, recentExchanges } from './public.js';
import { nativeFailure } from './failure.js';

const origin = 'http://127.0.0.1:9';
it('records each public exchange with its closed refusal code and never a header, token or body', async () => {
  const transport: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        code: 'conflict',
        message: 'Version or intent conflict',
        retryable: false,
        requestId: '00000000-0000-4000-8000-000000000010',
        fields: [],
      }),
      { status: 409, headers: { 'content-type': 'application/json', 'set-cookie': 'beetle=SYNTHETIC_COOKIE_CANARY' } },
    );
  await expect(automaticSession(origin, transport)).rejects.toThrow();
  const refused = recentExchanges().at(-1);
  expect(refused).toMatchObject({ method: 'GET', status: 409, code: 'conflict', error: null });
  expect(refused?.route.startsWith('/api/v2/')).toBe(true);
  expect(JSON.stringify(recentExchanges())).not.toContain('SYNTHETIC_COOKIE_CANARY');
});
it('replaces identifiers and unexpected characters in a recorded route', () => {
  expect(publicRoute('/api/v2/organizations/0F2A9A3E-1111-4222-8333-444455556666/runs/a b')).toBe(
    '/api/v2/organizations/:id/runs/a?b',
  );
});
it('names the script step that failed rather than the shared value() helper', () => {
  const error = new Error('Public API failure: protocol/503/storage_unavailable');
  error.stack =
    'Error\n at value (/w/tools/qualification/native-application/public-api.ts:14:11)\n at main (/w/tools/qualification/native-application/compose/upgrade.ts:87:3)';
  expect(nativeFailure(error)).toEqual({
    code: 'public_api',
    site: { file: 'upgrade', line: 87, column: 3 },
    publicStatus: 503,
  });
});
