import { expect, it } from 'vitest';
import { suiteListFixture } from './suite-list-fixture.js';
import { corruptRow } from './corrupt-row-fixture.js';
import { uuid } from './fixture.js';

it.each([
  // An unknown group is never selected: the listing reads each stored group through its own index.
  [
    'a run id that is not a UUID',
    "UPDATE suites SET latest_run_id='run',latest_group='passed',latest_requested_at='2026-11-09T00:01:00.000Z' WHERE id=?",
  ],
  ['a run group without its run', "UPDATE suites SET latest_group='passed' WHERE id=?"],
  [
    'a run without its time',
    "UPDATE suites SET latest_run_id=?1,latest_group='passed',latest_requested_at='' WHERE id=?1",
  ],
  ['a folder that is not a UUID', "UPDATE suites SET folder_id='root' WHERE id=?"],
  ['a folded name blob', "UPDATE suites SET folded_name=X'00' WHERE id=?"],
])('refuses a stored suite-list key with %s on the listing read', (_name, sql) => {
  const f = suiteListFixture();
  try {
    f.suite(51, 'Corrupt key');
    corruptRow(f.db, 'suites', sql, uuid(51));
    expect(() => f.list({ order: 'name' })).toThrow(expect.objectContaining({ code: 'unavailable' }));
  } finally {
    f.db.close();
  }
});
