/** Actual metric-window values shared by live and recorded presentation. */
export interface MetricChartPoint {
  readonly t: number;
  readonly gapBefore: boolean;
  readonly rps: number | null;
  readonly p50: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
  readonly failedPerSecond: number | null;
  readonly vus: number | null;
  readonly vusMax: number | null;
  /** Failed share of HTTP requests in the window; absent when the source does not expose it. */
  readonly failedRatio?: number | null;
  /** Live checks pass ratio; recorded chart history does not carry it. */
  readonly checksRatio?: number | null;
  /** Live per-endpoint values (the live subset follows at most six requests). */
  readonly endpoints?: readonly EndpointValues[];
}

/** One followed endpoint's actual window values; never pooled or interpolated. */
export interface EndpointValues {
  readonly label: string;
  readonly name: string;
  readonly rps: number | null;
  readonly p95: number | null;
  readonly failed: number | null;
}

export interface ChartHover {
  readonly hoverT: number | null;
  readonly onHover: (t: number | null) => void;
}
