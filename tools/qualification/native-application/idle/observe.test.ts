import {expect, it} from 'vitest';
import {busyState, healthIdle, quietState, type BusySample} from './observe.js';
const held: BusySample = {state: 'dispatching', waiting: 'agent_admission', reason: 'host_busy', idle: false, engine: false, work: 0, burnerRunning: true};
it('holds only the full busy wait: with the agent, host_busy and the sensor reading busy', () => {
 expect(busyState(held)).toBe('held');
 for (const patch of [{state: 'queued', waiting: 'backend_queue', reason: null}, {reason: null}, {reason: 'budget_unavailable'}, {idle: null}])
  expect(busyState({...held, ...patch})).toBe('pending');
});
it('fails, never retries, a start, engine, target request or idle reading while the burner runs', () => {
 for (const patch of [{state: 'active'}, {state: 'finished'}, {state: 'cancelled'}, {engine: true}, {work: 1}, {idle: true}, {burnerRunning: false}])
  expect(() => busyState({...held, ...patch})).toThrow();
});
it('admits once the run starts after the quiet host and fails a run that settled without starting', () => {
 expect(quietState('dispatching')).toBe('waiting'); expect(quietState('queued')).toBe('waiting');
 for (const state of ['active', 'finalizing', 'finished']) expect(quietState(state)).toBe('admitted');
 for (const state of ['cancelled', 'errored']) expect(() => quietState(state)).toThrow();
});
it('reads the idle sensor from agent health and treats anything else as unmeasured', () => {
 expect(healthIdle(JSON.stringify({status: 'ok', sensors: {idle: false, thermalCelsius: null}}))).toBe(false);
 expect(healthIdle(JSON.stringify({sensors: {idle: true, thermalCelsius: 40}}))).toBe(true);
 for (const body of [{status: 'ok'}, {sensors: {idle: null}}, {sensors: {idle: 'false'}}]) expect(healthIdle(JSON.stringify(body))).toBeNull();
 expect(() => healthIdle('x'.repeat(5000))).toThrow();
});
