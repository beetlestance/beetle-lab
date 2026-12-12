// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { readAnnouncement, storeAnnouncement } from '../upgrade/announced.js';
import { browser } from './test-fixtures.js';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const operationId = '00000000-0000-4000-8000-0000000000d1';
const stopped = () => Promise.reject(new TypeError('connection refused'));

it('says Beetle is not answering after a reload when no upgrade was announced', async () => {
  browser(stopped);
  expect(await screen.findByRole('heading', { name: 'Beetle is not answering' })).toBeVisible();
  expect(readAnnouncement()).toBeNull();
});

it('after a reload during an announced upgrade, says offline for the upgrade and keeps when it started', async () => {
  storeAnnouncement({ operationId, phase: 'fenced', offlineSince: null });
  browser(stopped);
  expect(await screen.findByRole('heading', { name: 'Beetle is offline for the upgrade' })).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('nothing here can say whether the upgrade worked');
  expect(screen.getByRole('button', { name: 'Try now' })).toBeVisible();
  await waitFor(() => expect(readAnnouncement()?.offlineSince).toEqual(expect.any(Number)));
  expect(readAnnouncement()).toMatchObject({ operationId, phase: 'fenced' });
});

it('says still offline when the stored spell began over ten minutes ago, naming the host status command', async () => {
  storeAnnouncement({ operationId, phase: 'draining', offlineSince: Date.now() - 11 * 60_000 });
  browser(stopped);
  expect(await screen.findByRole('heading', { name: 'Still offline' })).toBeVisible();
  expect(screen.getByText('docker compose run --rm setup upgrade status')).toBeVisible();
  expect(screen.queryByText(/activated|succeeded|complete/i)).not.toBeInTheDocument();
});
