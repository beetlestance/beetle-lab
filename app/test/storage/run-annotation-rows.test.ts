import { expect, it } from 'vitest';
import { prepareRunNoteCommand } from '../../src/application/runs/index.js';
import { history } from '../retention/selection-fixture.js';
import { corruptRow } from './corrupt-row-fixture.js';
import { digest, scope, uuid } from './fixture.js';
import { pin, runIds } from './run-pin-fixtures.js';

const unavailable = expect.objectContaining({ code: 'unavailable' });

it.each([
  ['an unwritten version', 'UPDATE run_notes SET version=0'],
  ['a fractional version', 'UPDATE run_notes SET version=1.5'],
  ['an invalid update time', "UPDATE run_notes SET updated_at='yesterday'"],
  ['a control character', "UPDATE run_notes SET note='private'||char(0)"],
])('refuses a stored run note with %s on read', (_name, sql) => {
  const f = history(1);
  try {
    const [id] = runIds(f.db);
    const request = { scope, requestId: uuid(7200), expectedNoteVersion: 0, note: 'Synthetic note' };
    f.store.execute({
      kind: 'runNote',
      command: prepareRunNoteCommand(
        { kind: 'setRunNote', updatedAt: '2026-11-14T12:00:00.000Z', id: id!, request },
        digest,
      ),
    });
    corruptRow(f.db, 'run_notes', sql);
    expect(() => f.reads.get({ scope, id: id! })).toThrow(unavailable);
  } finally {
    f.db.close();
  }
});

it.each([
  ['a non-timestamp of the right length', "UPDATE run_pins SET pinned_at='XXXX-XX-XXTXX:XX:XX.XXXZ'"],
  ['an offset timestamp', "UPDATE run_pins SET pinned_at='2026-11-14T12:00:30.000+00:00'"],
  ['a number', 'UPDATE run_pins SET pinned_at=20261114'],
])('refuses a stored run pin with %s on read', (_name, sql) => {
  const f = history(1);
  try {
    const [id] = runIds(f.db);
    pin(f, 'pinRun', id!, uuid(7300));
    corruptRow(f.db, 'run_pins', sql);
    expect(() => f.reads.get({ scope, id: id! })).toThrow(unavailable);
  } finally {
    f.db.close();
  }
});
