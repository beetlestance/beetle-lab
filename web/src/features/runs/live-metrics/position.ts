import { LiveMetricStale } from './read.js';
import type { LiveFrame } from './read.js';
interface Position {
  epoch: string;
  subset: string;
  revision: number;
  source: number;
  end: number;
  captured: number;
  published: number;
  coalesced: number;
  fingerprint: string;
  final: boolean;
  expires: number;
  wall: number;
  mono: number;
}
/** Display continuity only. Trusted producer approval is enforced by the agent. */
export class LivePosition {
  private previous: Position | undefined;
  accept(value: LiveFrame, now: number): LiveFrame {
    const f = value.frame;
    const old = this.previous;
    let expires = value.expiresAtMono;
    if (old) {
      if (discontinuous(value, old)) throw new Error('Live metric continuity changed');
      expires = this.sequence(value, old);
    }
    // A final frame (decision 048) is the engine's last window, not a current reading: it does
    // not expire while the run collects its output, and no newer frame can follow it.
    if (f.final) expires = Infinity;
    if (!Number.isFinite(now) || now < value.receivedMono) throw new Error('Live metric clock invalid');
    if (now >= expires) throw new LiveMetricStale();
    this.previous = {
      epoch: f.producerEpoch,
      subset: f.subsetDigest,
      revision: f.publishedSequence,
      source: f.sourceSequence,
      end: f.endTimeMs,
      captured: f.capturedAtMs,
      published: f.publishedAtMs,
      coalesced: f.coalescedWindows,
      fingerprint: value.fingerprint,
      final: f.final === true,
      expires,
      wall: value.receivedWall,
      mono: value.receivedMono,
    };
    return { ...value, expiresAtMono: expires };
  }
  private sequence(value: LiveFrame, old: Position): number {
    const f = value.frame;
    if (f.publishedSequence === old.revision) {
      if (value.fingerprint !== old.fingerprint) throw new Error('Repeated live frame changed');
      // After the load ends the agent repeats its last frame, each answer with a new budget.
      return f.loadEnded ? value.expiresAtMono : Math.min(old.expires, value.expiresAtMono);
    }
    if (
      f.sourceSequence <= old.source ||
      f.startTimeMs < old.end ||
      f.capturedAtMs < old.captured ||
      f.publishedAtMs < old.published ||
      f.coalescedWindows < old.coalesced
    )
      throw new Error('Live metrics regressed');
    return value.expiresAtMono;
  }
}

/** Another producer or subset, a clock regression, an older revision, or anything after a final frame. */
function discontinuous(value: LiveFrame, old: Position): boolean {
  const f = value.frame;
  return (
    old.epoch !== f.producerEpoch ||
    old.subset !== f.subsetDigest ||
    value.receivedWall < old.wall ||
    value.receivedMono < old.mono ||
    f.publishedSequence < old.revision ||
    old.final
  );
}
