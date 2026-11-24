// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RETRY_SECONDS, RetryCountdown } from './Retry.js';
import { SessionScreen, sessionAddress } from './SessionScreen.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('session address', () => {
  it('names loopback hosts as the local install and anything else as remote', () => {
    expect(sessionAddress('http://127.0.0.1:8080', true)).toEqual({ host: '127.0.0.1:8080', loopback: true, automatic: true });
    expect(sessionAddress('http://localhost:4780', false).loopback).toBe(true);
    expect(sessionAddress('http://[::1]:8080', true).loopback).toBe(true);
    expect(sessionAddress('http://beetle.local:8080', true).loopback).toBe(false);
  });
  it('shows the footer and the same-machine intro only when the automatic exchange will run', () => {
    const local = sessionAddress('http://127.0.0.1:8080', true);
    const { rerender } = render(<SessionScreen state={{ kind: 'checking', message: 'Checking your session' }} address={local} check={() => {}} />);
    expect(screen.getByText('Local install · 127.0.0.1:8080')).toBeVisible();
    expect(screen.getByText(/same machine as Beetle, so it signs in by itself/)).toBeVisible();
    rerender(<SessionScreen state={{ kind: 'checking', message: 'Checking your session' }} address={sessionAddress('http://beetle.local:8080', true)} check={() => {}} />);
    expect(screen.getByText('Remote install · beetle.local:8080')).toBeVisible();
    expect(screen.queryByText(/same machine as Beetle/)).not.toBeInTheDocument();
  });
  it('names the address the page was opened at when it is refused', () => {
    render(<SessionScreen state={{ kind: 'unavailable', screen: 'address-denied', message: 'Beetle only signs in a browser that opens it at the address it was started on.' }} address={sessionAddress('http://beetle.local:8080', true)} check={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('This page was opened at beetle.local:8080.');
    expect(screen.getByText(/forward the port over SSH/)).toBeVisible();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Expected address')).not.toBeInTheDocument();
  });
  it('shows the expected address and an Open link when the service named it', () => {
    render(<SessionScreen state={{ kind: 'unavailable', screen: 'address-denied', allowedOrigin: 'http://[::1]:8080', message: 'Refused.' }} address={sessionAddress('http://localhost:8080', true)} check={() => {}} />);
    expect(screen.getByLabelText('Expected address')).toHaveTextContent('http://[::1]:8080');
    expect(screen.getByRole('link', { name: 'Open [::1]:8080' })).toHaveAttribute('href', 'http://[::1]:8080');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('retry countdown', () => {
  it('counts down from the retry interval and checks once when it reaches zero', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 7, 21, 44, 3));
    const retry = vi.fn();
    render(<RetryCountdown retry={retry} />);
    expect(screen.getByText(`Checking again in ${RETRY_SECONDS} s · last tried 21:44:03`)).toBeVisible();
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText(`Checking again in ${RETRY_SECONDS - 3} s · last tried 21:44:03`)).toBeVisible();
    expect(retry).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime((RETRY_SECONDS - 3) * 1000));
    expect(retry).toHaveBeenCalledTimes(1);
  });
  it('stops its timers when the screen changes', () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const { unmount } = render(<RetryCountdown retry={retry} />);
    unmount();
    act(() => vi.advanceTimersByTime(RETRY_SECONDS * 2000));
    expect(retry).not.toHaveBeenCalled();
  });
  it('runs only on the unreachable screen, with Try now as the primary action', () => {
    const address = sessionAddress('http://127.0.0.1:8080', true);
    const { rerender } = render(<SessionScreen state={{ kind: 'unavailable', screen: 'unreachable', message: 'x' }} address={address} check={() => {}} />);
    expect(screen.getByText(/Checking again in/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try now' })).toBeVisible();
    rerender(<SessionScreen state={{ kind: 'unavailable', screen: 'address-denied', message: 'x' }} address={address} check={() => {}} />);
    expect(screen.queryByText(/Checking again in/)).not.toBeInTheDocument();
  });
});
