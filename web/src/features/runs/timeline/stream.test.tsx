// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider, focusManager } from '@tanstack/react-query';
import { captureRunEventCursor, encodeRunEventCursor } from '@beetle/contracts/api';
import { ApiContext } from '../../../app/api.js';
import { createQueryClient } from '../../../app/queries.js';
import { ExecutionActivity } from './index.js';
import { useTimeline } from './useTimeline.js';
import { event, json, mountActivity, page, requested, run, testClient } from './fixtures.js';

class FakeSource {
  static made: FakeSource[] = [];
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  closed = false;
  private readonly listeners = new Map<string, ((event: Event) => void)[]>();
  constructor(readonly url: string) {
    FakeSource.made.push(this);
  }
  addEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  private dispatch(type: string, value: Event) {
    act(() => this.listeners.get(type)?.forEach((listener) => listener(value)));
  }
  open() {
    this.readyState = 1;
    act(() => this.onopen?.(new Event('open')));
  }
  frame(type: string, data: unknown, lastEventId = '') {
    this.dispatch(type, new MessageEvent(type, { data: JSON.stringify(data), lastEventId }));
  }
  runEvent(seq: number) {
    this.frame('run_event', event(seq), cursorAfter(seq));
  }
  drop(closed: boolean) {
    this.readyState = closed ? 2 : 0;
    this.dispatch('error', new Event('error'));
  }
}
function cursorAfter(afterSeq: number) {
  const current = run();
  const { organizationId, workspaceId } = current.scope;
  return encodeRunEventCursor({
    organizationId,
    workspaceId,
    runId: current.id,
    attemptId: current.activeAttemptId,
    generation: 1,
    afterSeq,
  });
}
const latest = () => FakeSource.made.at(-1)!;
const streamed = () => FakeSource.made.length > 0;
beforeEach(() => {
  FakeSource.made = [];
  vi.stubGlobal('EventSource', FakeSource);
});
afterEach(() => {
  cleanup();
  focusManager.setFocused(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function live(through = 1) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const fixture = testClient((request) => json(page({ ...requested(request.path), through })));
  const view = mountActivity(fixture.client);
  await waitFor(() => expect(streamed()).toBe(true));
  latest().open();
  await screen.findByText(/Live: new activity/);
  return { fixture, view };
}

it('opens the stream from the bootstrap cursor, folds frames and stops polling while live', async () => {
  const { fixture } = await live();
  expect(fixture.records).toHaveLength(1);
  const url = new URL(latest().url, 'http://localhost');
  expect(url.pathname).toBe(
    `/api/v2/organizations/${run().scope.organizationId}/workspaces/${run().scope.workspaceId}/runs/${run().id}/events/stream`,
  );
  expect(captureRunEventCursor(url.searchParams.get('cursor')!).afterSeq).toBe(1);
  latest().runEvent(1);
  latest().runEvent(2);
  latest().runEvent(3);
  await waitFor(() => expect(screen.getAllByText('Runtime started')).toHaveLength(3));
  await act(() => vi.advanceTimersByTimeAsync(6000));
  expect(fixture.records).toHaveLength(1);
});

it('shows reconnect after the 5-minute close and live again once reopened', async () => {
  await live();
  latest().drop(false);
  await screen.findByText(/Live activity reconnecting/);
  expect(latest().closed).toBe(false);
  latest().open();
  await screen.findByText(/Live: new activity/);
  expect(FakeSource.made).toHaveLength(1);
});

it('shows a busy error frame until the browser reconnects, and fails over on a final one', async () => {
  const { fixture } = await live();
  latest().frame('error', { code: 'storage_unavailable', retryable: true });
  latest().drop(false);
  await screen.findByText(/paused while storage is busy/);
  latest().open();
  await screen.findByText(/Live: new activity/);
  latest().frame('error', { code: 'not_found', retryable: false });
  await screen.findByText(/stopped on an unreadable update/);
  expect(latest().closed).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(2000));
  await vi.waitFor(() => expect(fixture.records).toHaveLength(2));
});

it('closes on end and reads the event history once', async () => {
  const { fixture } = await live();
  latest().frame('end', { state: 'finished', coverage: 'contiguous', durableThrough: 1, resumeCursor: cursorAfter(1) });
  await screen.findByText(/Live activity ended: the run finished/);
  expect(latest().closed).toBe(true);
  await vi.waitFor(() => expect(fixture.records).toHaveLength(2));
  expect(requested(fixture.records[1]!.path).after).toBe(1);
});

it('falls back to two-second polling when the stream is refused', async () => {
  const { fixture } = await live();
  latest().drop(true);
  await screen.findByText(/unavailable; refreshing every 2 seconds/);
  await act(() => vi.advanceTimersByTimeAsync(2000));
  await vi.waitFor(() => expect(fixture.records).toHaveLength(2));
  expect(FakeSource.made).toHaveLength(1);
});

it('reads a missed event back from the cache cursor and rejects a foreign frame', async () => {
  const { fixture } = await live();
  latest().runEvent(3);
  await vi.waitFor(() => expect(fixture.records).toHaveLength(2));
  expect(requested(fixture.records[1]!.path).after).toBe(1);
  latest().frame('run_event', { ...event(2), attemptId: run().scope.workspaceId }, cursorAfter(2));
  await screen.findByText(/stopped on an unreadable update/);
});

it('closes while the page is unfocused and resumes from the cached cursor', async () => {
  await live();
  latest().runEvent(2);
  act(() => focusManager.setFocused(false));
  expect(latest().closed).toBe(true);
  act(() => focusManager.setFocused(true));
  await waitFor(() => expect(FakeSource.made).toHaveLength(2));
  expect(captureRunEventCursor(new URL(latest().url, 'http://localhost').searchParams.get('cursor')!).afterSeq).toBe(2);
});

it('shares one stream between views of the same attempt and never opens one for a terminal mount', async () => {
  const fixture = testClient((request) => json(page({ ...requested(request.path), through: 1 })));
  const client = createQueryClient();
  function Panel() {
    useTimeline(run(), false);
    return null;
  }
  render(
    <ApiContext.Provider value={fixture.client}>
      <QueryClientProvider client={client}>
        <ExecutionActivity run={run()} terminal={false} />
        <Panel />
      </QueryClientProvider>
    </ApiContext.Provider>,
  );
  await waitFor(() => expect(streamed()).toBe(true));
  expect(FakeSource.made).toHaveLength(1);
  cleanup();
  FakeSource.made = [];
  mountActivity(fixture.client, run(), true);
  await screen.findByText('Runtime started');
  expect(streamed()).toBe(false);
});
