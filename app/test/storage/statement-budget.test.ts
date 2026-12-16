import { describe, expect, it } from 'vitest';
import { countStatements } from '../../../tools/fixtures/statement-counter.js';
import { history, command as previewCommand } from '../retention/selection-fixture.js';
import { parentCommand } from '../retention/parent-fixture.js';
import { ready } from '../output-deletion/fixture.js';
import { absenceFixture } from '../output-absence/fixture.js';
import { directFactReads, inspectRetentionFact } from '../../src/adapters/outbound/sqlite/retention-selection/facts.js';
import type { Header } from '../../src/adapters/outbound/sqlite/retention-selection/facts.js';
import { windowFactReads } from '../../src/adapters/outbound/sqlite/retention-selection/window-reads.js';
import { mixedApply } from '../retention/apply-mixed-fixture.js';
import { claimsFixture } from './dispatch-claim-fixtures.js';
import { command, requestId, scope, uuid } from './fixture.js';
import { folderTree, searchHistory } from './statement-budget-fixture.js';

/**
 * P1 condition 1 of the Postgres track (decision 044 amendment): no metadata worker
 * operation issues more than 300 SQL statements. Each Store.execute call below is one
 * worker operation, counted in process (tools/fixtures/statement-counter.ts) against a
 * synthetic worst-case shape: the 10,000-folder subtree limit, a name search whose folder
 * expansion fills its 256 budget, 100-Run retention windows, and a 100-candidate apply.
 */
const BUDGET = 300;
function expectWithinBudget(label: string, work: () => unknown): number {
  const { count } = countStatements(work);
  expect(count.statements, `${label}: ${JSON.stringify(count.top)}`).toBeLessThanOrEqual(BUDGET);
  return count.statements;
}

describe('metadata worker statement budget', () => {
  it('renames a folder whose subtree is at the 10,000-folder limit', () => {
    const f = claimsFixture();
    try {
      f.store.execute({
        kind: 'namespace',
        command: command({
          kind: 'createFolder',
          id: uuid(10),
          request: { requestId: requestId(), scope, name: 'Top', parentFolderId: uuid(3) },
        }),
      });
      folderTree(f.db, 10, 10_000);
      expectWithinBudget('patchFolder', () =>
        f.store.execute({
          kind: 'namespace',
          command: command({
            kind: 'patchFolder',
            id: uuid(10),
            request: { requestId: requestId(), scope, expectedVersion: 1, name: 'Top renamed' },
          }),
        }),
      );
    } finally {
      f.db.close();
    }
  });

  it('searches history and lists namespace pages at their page limits', () => {
    const f = searchHistory();
    try {
      // The search index builds in bounded steps; drive it to completion before measuring.
      for (let step = 0; ; step++) {
        try {
          f.store.execute({ kind: 'listRuns', query: { scope, limit: 1, name: 'needle' } });
          break;
        } catch (error) {
          if ((error as { code?: string }).code !== 'search_indexing' || step > 200) throw error;
        }
      }
      const name = { scope, limit: 100, name: 'needle' };
      expectWithinBudget('listRuns search+counts', () =>
        f.store.execute({ kind: 'listRuns', query: { ...name, includeCounts: true } }),
      );
      expectWithinBudget('listRuns search', () => f.store.execute({ kind: 'listRuns', query: name }));
      expectWithinBudget('listRuns', () => f.store.execute({ kind: 'listRuns', query: { scope, limit: 100 } }));
      expectWithinBudget('listRuns counts', () =>
        f.store.execute({ kind: 'listRuns', query: { scope, limit: 100, includeCounts: true } }),
      );
      expectWithinBudget('list folders in a folder', () =>
        f.store.execute({ kind: 'list', query: { kind: 'folder', scope, limit: 100, parentFolderId: uuid(10) } }),
      );
      expectWithinBudget('list folders', () =>
        f.store.execute({ kind: 'list', query: { kind: 'folder', scope, limit: 100 } }),
      );
      expectWithinBudget('listSuites', () =>
        f.store.execute({ kind: 'listSuites', query: { scope, limit: 100 } } as never),
      );
    } finally {
      f.db.close();
    }
  });

  it('previews workspace and parent retention over a 100-Run window', () => {
    const f = history(101);
    try {
      expectWithinBudget('previewWorkspaceRetention', () =>
        f.store.execute({ kind: 'previewWorkspaceRetention', command: previewCommand(f, 0, 100) } as never),
      );
      const base = parentCommand(f, 7);
      const request = { ...base.request, page: { limit: 100 } };
      expectWithinBudget('previewParentRetention', () =>
        f.store.execute({ kind: 'previewParentRetention', command: { ...base, request } } as never),
      );
    } finally {
      f.db.close();
    }
  });

  /**
   * Apply admits a 100-candidate page in one transaction. Only the published-file insert grows
   * with the page, one statement per 2,000 rows: 100 source Runs of 128 files (12,800 rows) were
   * measured at 67 statements. This page mixes every kind, with 6,400 files; the shared store
   * is closed by its fixtures.
   */
  it('applies a 100-candidate page of unsent, source and absence Runs', { timeout: 60_000 }, () => {
    const f = mixedApply({ unsent: 40, source: 50, absence: 10, files: 128 });
    expect(f.page.candidates).toHaveLength(100);
    expectWithinBudget('applyWorkspaceRetention', () =>
      f.store.execute({ kind: 'applyWorkspaceRetention', command: f.input } as never),
    );
    expect(f.db.prepare('SELECT count(*) n FROM output_deletion_files').get()?.n).toBe(6400);
  });

  /**
   * A finished Run's fact reads custody, proof and charge rows. A window of 100 copies of
   * one source or absence Run costs what a window of one does: nothing is read per Run.
   * (These fixtures close their own databases.)
   */
  it('reads a window of finished source and absence Runs in a fixed statement count', () => {
    const absent = absenceFixture();
    absent.ready();
    absent.finalize();
    for (const f of [ready(3), absent]) {
      const run = f.reads.get({ scope, id: f.key.runId });
      const header: Header = {
        id: run.id,
        requested_at: run.requestedAt,
        version: run.version,
        state: run.state,
        outcome: run.outcome,
      };
      const window = (size: number) => () => {
        const headers = Array.from({ length: size }, () => header);
        const reads = windowFactReads(f.db, f.reads, scope, headers);
        return headers.map((each) => inspectRetentionFact(f.db, scope, each, uuid(777), reads));
      };
      const direct = inspectRetentionFact(f.db, scope, header, uuid(777), directFactReads(f.db, f.reads, scope));
      expect(direct.protection).toBe('none');
      expect(window(100)()).toEqual(Array.from({ length: 100 }, () => direct));
      expect(expectWithinBudget('finished window of 100', window(100))).toBe(
        expectWithinBudget('finished window of 1', window(1)),
      );
    }
  });
});
