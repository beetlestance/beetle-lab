import { historyMatches, mergeHistory } from './backfill.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LiveMetricHistory, Run } from '@beetle/contracts/api';
import { phaseOf } from './copy.js';
import type { Phase } from './copy.js';
import type { FeedState } from './Feed.js';
import { appendFrame, emptyHistory } from './history.js';
import type { LiveHistory } from './history.js';
import { liveFigures, readRule } from './model.js';
import type { LiveFigures, RuleReading } from './model.js';
import { loadEndMs, type RunPlan } from './plan.js';

export type { Latest } from './current.js';
import { currentFrame, rememberTarget, type Latest } from './current.js';

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export interface LiveStream {
  readonly historyEnabled: boolean;
  readonly historyTrigger: object | null;
  readonly acceptHistory: (value: LiveMetricHistory) => void;
  readonly phase: Phase;
  /** True while the run executes and no cancel is under way: the feed may read. */
  readonly streaming: boolean;
  /** Streaming, not paused, and the revision read has settled (so figures name endpoints). */
  readonly feedEnabled: boolean;
  readonly paused: boolean;
  readonly togglePause: () => void;
  /** Remount key for the feed; bumping it is "Retry now". */
  readonly feedKey: number;
  readonly retry: () => void;
  readonly onState: (state: FeedState) => void;
  readonly latest: Latest | null;
  readonly history: LiveHistory;
  /** Figures from the latest frame, recomputed so a plan that loads later still names endpoints. */
  readonly figures: LiveFigures | null;
  readonly readings: RuleReading[];
  /** Streaming, not paused, a frame shown, and the feed is unavailable or stale before the plan's end. */
  readonly stalled: boolean;
  /**
   * The same quiet feed once the plan's load has elapsed: k6 has stopped
   * publishing and the agent is collecting (and sampling any target cooldown). Expected, not lost.
   */
  readonly collecting: boolean;
  /**
   * The agent sent the engine's final frame (decision 048): k6 has exited and the run is
   * collecting its output. Implies `collecting`; the figures are the last live window.
   */
  readonly finished: boolean;
  /**
   * The agent says k6 sends no more load and is wrapping up, such as sampling a target cooldown.
   * Implies `collecting`, also after the feed goes quiet; the figures are the last live window.
   */
  readonly cooling: boolean;
  readonly now: number;
}

/** The feed has gone quiet: no current frame (unavailable) or the last one expired (stale). */
const quiet = (feed: FeedState['status']) => feed === 'unavailable' || feed === 'stale';

const canStream = (run: Run, cancelAccepted: boolean) =>
  run.state === 'active' && !run.cancellationRequested && !cancelAccepted;

/** Live view state: feed status, latest frame, bounded history, pause and retry. */
export function useLiveStream(run: Run, cancelAccepted: boolean, plan: RunPlan, planReady: boolean): LiveStream {
  const planRef = useRef(plan);
  const runRef = useRef(run);
  runRef.current = run;
  const latestRef = useRef<Latest | null>(null);
  const previousFeed = useRef<{ status: FeedState['status']; owner: object } | null>(null);
  const [historyTrigger, setHistoryTrigger] = useState<object | null>(null);
  planRef.current = plan;
  const [paused, setPaused] = useState(false);
  const [feedKey, setFeedKey] = useState(0);
  const [feed, setFeed] = useState<FeedState['status']>('loading');
  const [final, setFinal] = useState(false);
  const [latest, setLatest] = useState<Latest | null>(null);
  const [history, setHistory] = useState<LiveHistory>(() => emptyHistory(run.startedAt));
  const phase = phaseOf(run, cancelAccepted, latest !== null);
  const streaming = canStream(run, cancelAccepted);
  const now = useNow(phase !== 'ended' && phase !== 'finalizing');

  const onState = useCallback((state: FeedState) => {
    const previous = previousFeed.current;
    previousFeed.current = { status: state.status, owner: state.owner };
    setFeed(state.status);
    setFinal(state.status === 'ready' && state.value.frame.final === true);
    if (state.status !== 'ready') return;
    const { frame, receivedWall } = state.value;
    const prior = latestRef.current;
    const { changed, latest: next } = currentFrame(frame, receivedWall, prior);
    latestRef.current = next;
    setLatest(next);
    if (changed || previous?.status !== 'ready' || previous.owner !== state.owner) setHistoryTrigger({});
    setHistory((old) =>
      appendFrame(changed ? emptyHistory(runRef.current.startedAt) : old, frame, liveFigures(frame, planRef.current)),
    );
  }, []);
  const acceptHistory = useCallback((value: LiveMetricHistory) => {
    const current = latestRef.current;
    if (!current || !historyMatches(value, current.frame, current.targetPrefix))
      throw Error('Recorded history unavailable');
    latestRef.current = rememberTarget(current, value.prefix.target);
    setHistory((old) =>
      latestRef.current && historyMatches(value, latestRef.current.frame, latestRef.current.targetPrefix)
        ? mergeHistory(old, value, planRef.current, runRef.current.startedAt)
        : old,
    );
  }, []);
  const togglePause = useCallback(() => setPaused((p) => !p), []);
  const retry = useCallback(() => setFeedKey((k) => k + 1), []);

  const figures = useMemo(() => (latest ? liveFigures(latest.frame, plan) : null), [latest, plan]);
  const readings = figures ? plan.rules.map((rule) => readRule(rule, figures)) : [];
  const flags = feedFlags({ streaming, paused, latest, feed, final }, run, plan, now);
  const feedEnabled = streaming && !paused && planReady;
  return {
    historyEnabled: feedEnabled && feed !== 'paused',
    historyTrigger,
    acceptHistory,
    phase,
    streaming,
    feedEnabled,
    paused,
    togglePause,
    feedKey,
    retry,
    onState,
    latest,
    history,
    figures,
    readings,
    ...flags,
    now,
  };
}

/** The latest frame is kept when the feed goes quiet, so what it said still holds. */
const loadHasEnded = (latest: Latest | null) => latest?.frame.loadEnded === true;

/** Quiet-feed flags, plus `cooling` and `finished` once the agent has said the load or the engine ended. */
function feedFlags(
  input: { streaming: boolean; paused: boolean; latest: Latest | null; feed: FeedState['status']; final: boolean },
  run: Run,
  plan: RunPlan,
  now: number,
) {
  const finished = input.streaming && input.final;
  const cooling = !finished && input.streaming && loadHasEnded(input.latest);
  const { stalled, collecting } = silence(
    input.streaming && !input.paused && input.latest !== null && !cooling && quiet(input.feed),
    run,
    plan,
    now,
  );
  return { stalled, collecting: collecting || cooling || finished, finished, cooling };
}

/** A quiet feed is collecting once the wall clock since the start passes the plan's load, else stalled. */
function silence(silent: boolean, run: Run, plan: RunPlan, now: number) {
  const start = run.startedAt ? Date.parse(run.startedAt) : Number.NaN;
  const end = loadEndMs(plan);
  const collecting = silent && end !== null && Number.isFinite(start) && now - start >= end;
  return { stalled: silent && !collecting, collecting };
}

/** Clock positions the view reads: elapsed since start, last received window, and where it stopped. */
export function positions(run: Run, stream: Pick<LiveStream, 'history' | 'now'>) {
  const { history, now } = stream;
  const start = run.startedAt ? Date.parse(run.startedAt) : Number.NaN;
  const elapsed = now - start;
  const elapsedMs = Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null;
  const lastT = history.points.at(-1)?.t ?? null;
  return {
    elapsedMs,
    lastT,
    stoppedAtMs: lastT !== null && history.fromStart ? lastT : null,
    origin: Number.isFinite(history.originMs) ? history.originMs : null,
  };
}
