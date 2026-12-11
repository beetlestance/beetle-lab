import { expect, it } from 'vitest';
import { fixture } from './fixture.js';
import { corruptRow } from '../storage/corrupt-row-fixture.js';

const unavailable = expect.objectContaining({ code: 'unavailable' });

it.each([
  ['a negative charge', 'UPDATE retention_storage SET charged_bytes=-1'],
  ['a fractional epoch count', 'UPDATE retention_storage SET epoch_count=1.5'],
  ['a text snapshot count', "UPDATE retention_storage SET snapshot_count='one'"],
  ['a charge that disagrees with its counts', 'UPDATE retention_storage SET charged_bytes=charged_bytes+1'],
])('refuses retention storage holding %s before the next reservation', (_name, sql) => {
  const f = fixture();
  try {
    f.reserve();
    corruptRow(f.db, 'retention_storage', sql);
    expect(() => f.reserve(f.proposal(1))).toThrow(unavailable);
  } finally {
    f.db.close();
  }
});

it.each([
  ['unparseable', '{"version":'],
  ['not a snapshot', '{"version":1}'],
  ['an array', '[]'],
])('refuses a stored retention snapshot body that is %s on replay', (_name, body) => {
  const f = fixture();
  try {
    const input = f.proposal();
    f.reserve(input);
    corruptRow(f.db, 'retention_snapshots', 'UPDATE retention_snapshots SET body_json=?', body);
    expect(() => f.reserve(input)).toThrow(unavailable);
  } finally {
    f.db.close();
  }
});

it.each([
  ['an unparseable value', "UPDATE settings SET value_json='{' WHERE scope_key='installation'"],
  ['a pin id that is not a UUID', "UPDATE settings SET id='installation' WHERE scope_key='installation'"],
  ['a fractional pin version', "UPDATE settings SET version=1.5 WHERE scope_key='installation'"],
])('refuses a retention settings basis with %s', (_name, sql) => {
  const f = fixture();
  try {
    const input = f.proposal();
    corruptRow(f.db, 'settings', sql);
    expect(() => f.reserve(input)).toThrow(unavailable);
  } finally {
    f.db.close();
  }
});
