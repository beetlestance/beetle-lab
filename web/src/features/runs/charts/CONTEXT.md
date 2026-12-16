# Shared metric chart grid

MetricWindows renders four metric-window charts for live and recorded result views.
MetricChartPoint owns only actual chart values/time/gap state; publisher identity
belongs to live history, and sealed source identity belongs to the result read.
The finite, gap-aware LiveChart primitive and existing tokens/styles remain shared.
Hover and explicit ticks come from the caller. A p95 boundary is optional and
never changes a verdict. No reads, interpolation, timers or accumulation here.
series.ts lists the series a point set already carries (run totals; optional failed
share; live-only checks and up to eight followed endpoints' p95/rps/failed share).
A selection keeps one unit, at most four series, and falls back to p95. SeriesPicker
is a closed-by-default disclosure (Escape/outside close) used by the live WholeRun
and recorded RecordedWhole; selection is component state only. Checks: series.test.ts, picker.test.tsx.
