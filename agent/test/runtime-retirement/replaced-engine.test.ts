import { afterEach, expect, it, vi } from 'vitest';
import { runtimeAbsentFacts } from '../../src/runtime-retirement/index.js';
import { CatalogError } from '../../src/catalog/index.js';
import * as recovery from '../../src/installation/recovery.js';
import { operation } from '../staging/fixtures.js';
import { fixture } from './fixtures.js';
const f = fixture();
afterEach(() => vi.restoreAllMocks());
/** An upgrade re-pinned the engine: the installed catalog no longer resolves the stored offer. */
function replaceEngine() {
  return vi.spyOn(recovery, 'recover').mockImplementation(() => {
    throw new CatalogError('identity');
  });
}
it('retires a runtime from Journal facts when its engine is no longer in the catalog (decision 039)', async () => {
  const e = await f.ready();
  const resolve = replaceEngine();
  const token = await e.runtime.retire(e.producer, operation());
  expect(runtimeAbsentFacts(token, e.owner.retirements).runtime).toEqual({
    kind: 'absent',
    runtimeId: 'b'.repeat(64),
    specDigest: e.plan.specDigest,
  });
  expect(e.docker.mutations().map((value) => value.path)).toEqual([
    `/v1.47/containers/${'b'.repeat(64)}?force=false&v=false`,
  ]);
  expect(resolve).toHaveBeenCalled();
});
it('refuses a running original from Journal facts and deletes nothing', async () => {
  const e = await f.ready();
  replaceEngine();
  const state = e.docker.state as { State: Record<string, unknown> };
  state.State = { ...state.State, Status: 'running', Running: true };
  await expect(e.runtime.retire(e.producer, operation())).rejects.toMatchObject({ reason: 'unresolved' });
  expect(e.docker.mutations()).toHaveLength(0);
});
