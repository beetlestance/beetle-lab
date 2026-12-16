/**
 * The OpenTelemetry SDK side (decisions 045 and 054). Only a service's own export module imports
 * this, and that module is loaded only when `startOtelExport` selects a signal.
 */
export { startMetricsExport } from './metrics.js';
export type { GaugeDescriptor, GaugeReading, MetricsExport, MetricsSource } from './metrics.js';
export { startTraceExport, traceSink } from './traces.js';
export type { TraceExport, TraceExportOptions } from './traces.js';
export { startLogExport } from './logs.js';
export type { LogExport, LogExportOptions } from './logs.js';
export { startTelemetry } from './telemetry.js';
export type { TelemetryExport, TelemetryOptions } from './telemetry.js';
export { BoundedBatch } from './bounded-batch.js';
export type { BatchCounts, BatchReport } from './bounded-batch.js';
export { boundedDropLog, boundedFailureLog, boundedReport } from './reporting.js';
