import { expect, it } from 'vitest';
import { restoredSetup, setupReply } from './restored-setup.js';
import type { ComposeWithin } from './restored-setup.js';

const origin = 'http://127.0.0.1:41234';
const other = 'http://localhost:41234';

/** A synthetic restored setup that records each Compose command and answers by its arguments. */
function fakeSetup(answers: { status?: string; upgrade?: string; origin?: string } = {}) {
  const calls: string[][] = [];
  const within: ComposeWithin = (timeout, ...command) => {
    calls.push(command);
    expect(timeout).toBe(600_000);
    const at = command.indexOf('setup');
    const args = command.slice(at + 1);
    const status =
      args[0] === 'origin'
        ? (answers.origin ?? 'changed')
        : args[1] === 'status'
          ? (answers.status ?? 'none')
          : (answers.upgrade ?? 'unchanged');
    return `pulling\n${JSON.stringify({ status: 'ignored' })}\n${JSON.stringify({ status })}\n`;
  };
  return { calls, within };
}

it('runs the restored status, prepare and an origin round trip with services stopped', () => {
  const { calls, within } = fakeSetup();
  expect(restoredSetup(within, origin)).toEqual({
    upgradeStatus: 'none',
    upgrade: 'unchanged',
    origin: ['changed', 'changed'],
  });
  expect(calls.map((call) => call.slice(0, 3))).toEqual(Array(4).fill(['run', '--rm', '--no-deps']));
  expect(calls[0]!.slice(3)).toEqual(['setup', 'upgrade', 'status']);
  expect(calls[1]!.slice(3)).toEqual(['setup', 'upgrade']);
  const [away, back] = [calls[2]!.slice(3), calls[3]!.slice(3)];
  expect(away.slice(0, 7)).toEqual([
    '-e',
    `BEETLE_COMPOSE_ORIGIN=${other}`,
    'setup',
    'origin',
    '--from',
    origin,
    '--operation-id',
  ]);
  expect(back.slice(0, 7)).toEqual([
    '-e',
    `BEETLE_COMPOSE_ORIGIN=${origin}`,
    'setup',
    'origin',
    '--from',
    other,
    '--operation-id',
  ]);
  expect(away[7]).toMatch(/^[0-9a-f-]{36}$/);
  expect(back[7]).not.toBe(away[7]);
});

it('fails when the restored release still finds an upgrade, or cannot prepare or change origin', () => {
  expect(() => restoredSetup(fakeSetup({ status: 'rolled_back' }).within, origin)).toThrow(
    'the restored release found an upgrade receipt',
  );
  expect(() => restoredSetup(fakeSetup({ upgrade: 'awaiting_activation' }).within, origin)).toThrow();
  expect(() => restoredSetup(fakeSetup({ origin: 'unchanged' }).within, origin)).toThrow();
});

it('stops when setup printed no result line', () => {
  expect(() => setupReply('recovery_required\n')).toThrow('setup printed no result');
});
