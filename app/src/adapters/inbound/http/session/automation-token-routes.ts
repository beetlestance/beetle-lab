import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { ApiFault } from '../api-errors.js';
import { registerApiOperation } from '../api-route.js';
import type { AutomationTokens } from './automation-token.js';

/**
 * Decision 059: the owner manages the automation token from a browser session only. The guard
 * refuses a token on these routes (they are outside its allow-list); writes need the CSRF token.
 * Without a token store (a history viewer) nothing is configured and nothing can be.
 */
export function registerAutomationTokenRoutes(
  server: FastifyInstance,
  authorize: onRequestAsyncHookHandler,
  tokens: AutomationTokens | undefined,
): void {
  server.register(async (scoped) => {
    scoped.addHook('onRequest', authorize);
    registerApiOperation(scoped, 'getAutomationToken', async () =>
      tokens ? tokens.status() : { configured: false, createdAt: null },
    );
    registerApiOperation(scoped, 'createAutomationToken', async () => owned(tokens).create());
    registerApiOperation(scoped, 'deleteAutomationToken', async () => owned(tokens).remove());
  });
}
function owned(tokens: AutomationTokens | undefined): AutomationTokens {
  if (!tokens) throw new ApiFault('forbidden');
  return tokens;
}
