import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { requestRuntimePool } from '../../../../application/runtime-pool/index.js';
import type { RuntimePoolAgent } from '../../../../ports/runtime-pool.js';
import type { SettingsReader } from '../../../../ports/settings-reader.js';
import { registerApiOperation } from '../api-route.js';
import { getSettings } from '../../../../application/settings/index.js';
import { changedValues } from '../settings/audit-detail.js';

/**
 * Installation-level live pool request behind the composition-owned session/origin/CSRF guard,
 * which runs before body parsing. An upgrade fence refuses it before this route runs.
 */
export function registerRuntimePoolRoutes(
  server: FastifyInstance,
  settings: SettingsReader,
  /** Null when no agent runtime is configured. */
  agent: () => RuntimePoolAgent | null,
  authorize: onRequestAsyncHookHandler,
): void {
  if (typeof authorize !== 'function') throw new Error('Runtime pool authorization guard required');
  server.register(async (scoped) => {
    scoped.addHook('onRequest', authorize);
    registerApiOperation(scoped, 'requestRuntimePool', async ({ body, note }) => {
      const before = await getSettings({ kind: 'installation' }, settings);
      const reply = await requestRuntimePool({ request: body, settings, agent: agent() });
      // The pool changes when the agent has applied it, so the row says what was asked and how it was answered.
      const old = 'values' in before ? before.values.pool : undefined;
      note?.(
        `${changedValues({ pool: old }, { pool: { ...old, ...body.pool } })}; asked, request ${reply.receipt.state}`,
      );
      return reply;
    });
  });
}
