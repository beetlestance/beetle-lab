import { expect, it } from 'vitest';
import { readColdPublishedArtefacts } from '../../src/adapters/outbound/sqlite/cold-inspection/index.js';
import { artifactsFixture } from './output-artifacts-fixtures.js';

// Decision 049: a store move enumerates every published artefact from cold metadata, in pages.
it('lists a published run artefact with the binding and slot the runtime reads it by', () => {
  const f = artifactsFixture(32);
    const record = f.publish(f.begin(f.progress(f.claim(), 32)));
    const page = readColdPublishedArtefacts(f.db, { lane: 'runs', after: null });
    expect(page.records).toEqual([{ binding: f.binding, artifact: record.artifact }]);
    expect(page.next).toEqual({ lane: 'exports', after: null });
    expect(readColdPublishedArtefacts(f.db, { lane: 'exports', after: null })).toEqual({ records: [], next: null });
});
it('refuses a slot that is not published, as quiescence promises none', () => {
  const f = artifactsFixture(32);
    f.progress(f.claim(), 32);
    expect(() => readColdPublishedArtefacts(f.db, { lane: 'runs', after: null })).toThrow(expect.objectContaining({ code: 'unavailable' }));
});
it('leaves out a run whose output deletion is recorded', () => {
  const f = artifactsFixture(32);
    f.publish(f.begin(f.progress(f.claim(), 32)));
    f.db.exec('PRAGMA foreign_keys=OFF; DROP TRIGGER IF EXISTS output_deletion_begin;');
    f.db.prepare(`INSERT INTO output_deletion_intents(id,run_id,attempt_id,organization_id,workspace_id,request_id,run_version,deletion_version,version,kind,requested_at,closure_digest,retained_payload_bytes,metadata_bytes,file_count,pending_files)
      VALUES(?,?,?,?,?,?,1,1,1,'source','2026-12-13T00:00:00.000Z',?,0,0,1,0)`).run('00000000-0000-4000-8000-0000000000d1', f.binding.key.runId, f.binding.key.attempt.attemptId,
      f.binding.key.attempt.organizationId, f.binding.key.attempt.workspaceId, '00000000-0000-4000-8000-0000000000d2', 'c'.repeat(64));
    expect(readColdPublishedArtefacts(f.db, { lane: 'runs', after: null }).records).toEqual([]);
});
