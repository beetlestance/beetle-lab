# Target observation chart

Public entry: `TargetObservationChart({samples, metric})` renders one selected target-reported metric from already validated samples. It reads no API or lifecycle state.

The SVG plots only ready non-null readings against `observedAt`. Null or unavailable readings create gaps; paths also split when phase changes or timestamps stop increasing. A measured zero is a point. Empty/all-null input has an explicit no-readings status.

The plot is a fixed 200px band stretched to the card width (non-scaling strokes; round-capped zero-length lines as point markers), with min/max scale labels and start/middle/end local times. Labels use the declared unit (binary bytes, 3-significant-digit durations) or, undeclared, grouped/abbreviated raw values with the exact value in a title.

Metric names and values remain source-reported; tooltips name the timestamp, phase, metric and exact value. No unit conversion or absent-value inference occurs. Input is bounded to 256 samples by the report contract.

Focused test: `chart.test.tsx` in this directory.
