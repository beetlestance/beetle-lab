import dns from 'node:dns';
import type { LookupOptions } from 'node:dns';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FAILURE_HOLD_MS, sharedLookup } from '../../src/otel-export/collector-lookup.js';
import type { LookupCallback } from '../../src/otel-export/collector-lookup.js';
import { selectOtelSignals } from '../../src/otel-export/index.js';
import { startTelemetry } from '../../src/otel-export/sdk.js';

const options: LookupOptions = { all: true, hints: 1024 };
const eaiAgain = () => Object.assign(new Error('getaddrinfo EAI_AGAIN otel-collector'), { code: 'EAI_AGAIN' });
/** A resolver whose answers the test releases, as a 5 s musl timeout would. */
function heldResolver() {
  const calls: { hostname: string; callback: LookupCallback }[] = [];
  const resolve = vi.fn((hostname: string, _options: LookupOptions, callback: LookupCallback) => {
    calls.push({ hostname, callback });
  });
  return { calls, resolve };
}
function collect() {
  const results: { code: string | undefined; address: unknown }[] = [];
  const callback: LookupCallback = (error, address) => results.push({ code: error?.code, address });
  return { results, callback };
}
const tick = () => new Promise((resolve) => process.nextTick(resolve));
afterEach(() => vi.restoreAllMocks());

describe('the exporters share one name lookup', () => {
  it('runs one lookup per name while it is pending and answers every caller', () => {
    const { calls, resolve } = heldResolver();
    const lookup = sharedLookup(resolve);
    const { results, callback } = collect();
    for (let index = 0; index < 3; index++) lookup('otel-collector', options, callback);
    expect(resolve).toHaveBeenCalledTimes(1);
    calls[0]!.callback(null, [{ address: '10.0.0.2', family: 4 }]);
    expect(results).toEqual(Array(3).fill({ code: undefined, address: [{ address: '10.0.0.2', family: 4 }] }));
  });

  it('answers a failed name from memory for the hold, then asks again', async () => {
    const { calls, resolve } = heldResolver();
    let now = 0;
    const lookup = sharedLookup(resolve, FAILURE_HOLD_MS, () => now);
    const { results, callback } = collect();
    lookup('otel-collector', options, callback);
    calls[0]!.callback(eaiAgain());
    now = FAILURE_HOLD_MS - 1;
    lookup('otel-collector', options, callback);
    await tick();
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(results.map((row) => row.code)).toEqual(['EAI_AGAIN', 'EAI_AGAIN']);
    now = FAILURE_HOLD_MS;
    lookup('otel-collector', options, callback);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('never caches a success and keeps names and options apart', () => {
    const { calls, resolve } = heldResolver();
    const lookup = sharedLookup(resolve);
    const { callback } = collect();
    lookup('otel-collector', options, callback);
    calls[0]!.callback(null, '10.0.0.2', 4);
    lookup('otel-collector', options, callback);
    lookup('otel-collector', { family: 4 }, callback);
    lookup('other-collector', options, callback);
    expect(calls.map((call) => call.hostname)).toEqual([
      'otel-collector',
      'otel-collector',
      'otel-collector',
      'other-collector',
    ]);
  });

  it('lets metrics, traces and logs at an absent collector hold one lookup at a time', async () => {
    // 3.0.0: each signal ran its own 5 s getaddrinfo, filling three of libuv's four threads.
    const hostname = 'absent-collector.test';
    let inFlight = 0;
    let most = 0;
    let asked = 0;
    const real = dns.lookup;
    vi.spyOn(dns, 'lookup').mockImplementation(((
      name: string,
      lookupOptions: LookupOptions,
      callback: LookupCallback,
    ) => {
      if (name !== hostname) return real(name, lookupOptions, callback as never);
      asked += 1;
      inFlight += 1;
      most = Math.max(most, inFlight);
      setTimeout(() => {
        inFlight -= 1;
        callback(eaiAgain());
      }, 100);
    }) as unknown as typeof dns.lookup);
    const signals = selectOtelSignals(
      { OTEL_EXPORTER_OTLP_ENDPOINT: `http://${hostname}:4318`, OTEL_EXPORTER_OTLP_TIMEOUT: '1000' },
      () => undefined,
    );
    const write = vi.fn();
    const stream = { write: vi.fn<(chunk: unknown) => boolean>(() => true) };
    const telemetry = startTelemetry(signals, {
      component: 'backend',
      version: undefined,
      metrics: { gauges: [{ name: 'beetle.test', description: 'test', unit: '1' }], read: () => [] },
      write,
      logStream: stream,
    });
    telemetry.traces!.start({ kind: 'client', name: 'agent GET /runner/v1/capabilities', attributes: {} }).end({});
    stream.write('{"component":"backend","event":"live_read_failed","code":"busy"}\n');
    await telemetry.flush();
    await telemetry.flush();
    await telemetry.close();
    expect(telemetry.tracing!.status().failed).toBeGreaterThan(0);
    expect(telemetry.logs!.status().failed).toBeGreaterThan(0);
    expect(most).toBe(1);
    expect(asked).toBe(1);
  });
});
