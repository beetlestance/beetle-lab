import { expect, it, vi } from 'vitest';
import { requireInventory } from '../../src/task-inventory/checks.js';

it('names the refusing inventory check with a fixed site word and refuses custody', () => {
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  expect(() => requireInventory(false, 'tree:3')).toThrow(expect.objectContaining({ reason: 'custody' }));
  expect(write.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
    { component: 'agent', event: 'inventory_refused', site: 'tree:3' },
  ]);
  write.mockClear();
  requireInventory(true, 'tree:3');
  expect(write).not.toHaveBeenCalled();
  write.mockRestore();
});
