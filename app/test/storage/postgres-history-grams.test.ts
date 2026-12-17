import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { historyGramTerms, nameGramRows, noteGramRows } from '../../src/adapters/outbound/postgres/history-grams.js';
import { initialize } from '../../src/adapters/outbound/sqlite/schema.js';
import { baseRows, id, ids } from './postgres-baseline/fixture.js';

/**
 * postgres/history-grams.ts against the SQLite fold triggers it replaces: each synthetic name or
 * note is written through SQLite and the postings it leaves are compared with the helper's rows.
 */
const NAMES: readonly string[] = [
  'ab',
  'abc',
  'Checkout API',
  '  padded name  ',
  'aaaaaa',
  'ＡＢＣ wide',
  'ﬁle ligature',
  'Straße',
  'İstanbul',
  'café ☕ 東京',
  '😀😀😀😀',
  'nul\u0000here',
  'x'.repeat(4096),
];
const NOTES: readonly (string | null)[] = [null, 'a', 'release candidate', 'Ünïcödé note ½', 'tab\there', 'nul\u0000note'];

let directory: string;
let db: DatabaseSync;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'beetle-grams-'));
  db = initialize(join(directory, 'metadata.sqlite'));
  db.exec(`BEGIN; ${baseRows.join(';\n')}; COMMIT;`);
});
afterAll(() => {
  db?.close();
  rmSync(directory, { recursive: true, force: true });
});

const sorted = (rows: readonly (readonly string[])[]) => rows.map((row) => row.join('|')).sort();

describe('history grams match the SQLite fold triggers', () => {
  it.each(NAMES.map((name, i) => [i, name] as const))('folder and Suite name %i', (i, name) => {
    const folder = id(0x1000 + i);
    db.prepare('INSERT INTO folders(id,organization_id,workspace_id,parent_id,version,name,folded_name) VALUES(?,?,?,?,1,?,?)').run(
      folder, ids.org, ids.ws, ids.root, 'F', name,
    );
    const suite = id(0x2000 + i);
    db.prepare('INSERT INTO suites(id,organization_id,workspace_id,folder_id,name,folded_name,version) VALUES(?,?,?,?,?,?,1)').run(
      suite, ids.org, ids.ws, ids.root, 'S', name,
    );
    const stored = (kind: string, entity: string) =>
      db.prepare('SELECT organization_id,workspace_id,kind,entity_id,term FROM history_name_grams WHERE kind=? AND entity_id=?')
        .all(kind, entity)
        .map((row) => Object.values(row) as string[]);
    const owner = { organizationId: ids.org, workspaceId: ids.ws };
    expect(sorted(nameGramRows({ ...owner, kind: 'folder', entityId: folder }, name))).toEqual(sorted(stored('folder', folder)));
    expect(sorted(nameGramRows({ ...owner, kind: 'suite', entityId: suite }, name))).toEqual(sorted(stored('suite', suite)));
  });

  it('a rename leaves the new name\'s grams only', () => {
    const folder = id(0x3000);
    db.prepare("INSERT INTO folders(id,organization_id,workspace_id,parent_id,version,name,folded_name) VALUES(?,?,?,?,1,'F','first name')").run(
      folder, ids.org, ids.ws, ids.root,
    );
    db.prepare("UPDATE folders SET folded_name='second',version=2 WHERE id=?").run(folder);
    const terms = db.prepare("SELECT term FROM history_name_grams WHERE kind='folder' AND entity_id=?").all(folder).map((r) => String(r.term));
    expect(terms.sort()).toEqual(historyGramTerms('second').sort());
  });

  it.each(NOTES.map((note, i) => [i, note] as const))('Run note %i', (i, note) => {
    const run = id(0x4000 + i);
    // run_notes' parent runs belong to domain (b); the note's fold is what is compared here.
    db.exec('PRAGMA foreign_keys=OFF');
    try {
      db.prepare('INSERT INTO run_notes(run_id,organization_id,workspace_id,version,note) VALUES(?,?,?,1,?)').run(run, ids.org, ids.ws, note);
    } finally {
      db.exec('PRAGMA foreign_keys=ON');
    }
    const stored = db.prepare('SELECT organization_id,workspace_id,run_id,term FROM history_note_grams WHERE run_id=?').all(run);
    const rows = stored.map((row) => Object.values(row) as string[]);
    expect(sorted(noteGramRows({ organizationId: ids.org, workspaceId: ids.ws, runId: run }, note))).toEqual(sorted(rows));
  });

  it('refuses an over-long name as the SQLite callback does', () => {
    const name = 'y'.repeat(4097);
    expect(() => historyGramTerms(name)).toThrow('Search index name limit');
    const insert = () =>
      db.prepare("INSERT INTO folders(id,organization_id,workspace_id,parent_id,version,name,folded_name) VALUES(?,?,?,?,1,'F',?)").run(
        id(0x5000), ids.org, ids.ws, ids.root, name,
      );
    expect(insert).toThrow('Search index name limit');
  });

  it('drops terms holding a NUL, which the length(term)=3 CHECK ignores', () => {
    expect(historyGramTerms('ab\u0000cd')).toEqual([]);
    expect(historyGramTerms('abcd\u0000')).toEqual(['abc', 'bcd']);
  });
});
