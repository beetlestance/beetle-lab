import { describe, expect, it } from 'vitest';
import { ready, scope } from '../output-deletion/fixture.js';
import { settingsFixture } from '../storage/fixture.js';
import { DIALECTS, dialectFixture, requirePostgresInCi } from './dialects.js';

// Regression guard (3.0.0 qualification run 50115989847): retainedEvents wrote
// `JOIN (SELECT ? AS final_agent_seq) h WHERE …`. SQLite accepts a JOIN without ON; Postgres refused
// it with SQLSTATE 42601, mapped to `unavailable`, so every finalised attempt fail-stopped the backend.
requirePostgresInCi();
describe.each(DIALECTS)('copy release request on %s', (dialect) => {
  const storage = dialectFixture(dialect);
  it('returns the release request for a finalised source original', async () => {
    const f = ready(1);
    const path = storage.path();
    f.db.prepare('VACUUM INTO ?').run(path);
    await storage.adopt(path, settingsFixture().chain.installation.id);
    const metadata = await storage.open(path, { runs: f.config });
    try {
      const page = await metadata.outputDeletions.scanCopyReleases({ limit: 32 });
      const key = { scope, runId: f.key.runId, attemptId: f.key.attempt.attemptId };
      expect(page.items).toEqual([key]);
      const request = await metadata.outputDeletions.copyReleaseRequest(key);
      expect(request).toMatchObject({ runId: key.runId, closure: { kind: 'source', finalAgentSeq: 2 } });
    } finally {
      await storage.close(metadata);
    }
  }, 60000);
});
