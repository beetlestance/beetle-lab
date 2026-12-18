/**
 * The log half of the SDK side (decision 054). It reads the structured product lines the service
 * already writes to stderr, maps each through `productLogRecord`, and sends them through one bounded
 * batch on a private logger provider. Standard output, which carries the local startup token, is
 * never read. Loaded only when log export is selected.
 */
import { ExportResultCode } from '@opentelemetry/core';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { LoggerProvider } from '@opentelemetry/sdk-logs';
import type { LogRecordProcessor, ReadableLogRecord, ReadWriteLogRecord } from '@opentelemetry/sdk-logs';
import { BoundedBatch } from './bounded-batch.js';
import type { BatchCounts, BatchReport } from './bounded-batch.js';
import { MAX_LOG_ATTRIBUTES, productLogRecord, teeProductLogs } from './log-records.js';
import { exporterAgentOptions } from './collector-lookup.js';
import { boundedWait } from './reporting.js';
import { telemetryResource } from './resource.js';
import type { TelemetryComponent } from './resource.js';
import type { LogExportConfig } from './signals.js';

export interface LogExport {
  flush(): Promise<void>;
  close(): Promise<void>;
  status(): BatchCounts;
}
export interface LogExportOptions {
  readonly component: TelemetryComponent;
  readonly version: string | undefined;
  readonly report: BatchReport;
  /** The stream whose structured lines are exported; the service's stderr by default. */
  readonly stream?: Pick<NodeJS.WriteStream, 'write'>;
}

class BatchedLogs implements LogRecordProcessor {
  constructor(private readonly batch: BoundedBatch<ReadableLogRecord>) {}
  onEmit(record: ReadWriteLogRecord): void {
    this.batch.push(record);
  }
  forceFlush(): Promise<void> {
    return this.batch.flush();
  }
  shutdown(): Promise<void> {
    return this.batch.close();
  }
}

export function startLogExport(config: LogExportConfig, options: LogExportOptions): LogExport {
  const exporter = new OTLPLogExporter({
    url: config.endpoint,
    headers: { ...config.headers },
    timeoutMillis: config.timeoutMs,
    compression: config.compression,
    concurrencyLimit: 1,
    // One shared, failure-holding name lookup: an absent collector never fills the thread pool.
    httpAgentOptions: exporterAgentOptions(),
  } as ConstructorParameters<typeof OTLPLogExporter>[0]);
  const batch = new BoundedBatch<ReadableLogRecord>(
    config.batch,
    (items) =>
      new Promise((resolve) => {
        exporter.export([...items], (result) => resolve(result.code === ExportResultCode.SUCCESS));
      }),
    options.report,
  );
  const provider = new LoggerProvider({
    resource: telemetryResource(config, options.component, options.version),
    logRecordLimits: { attributeCountLimit: MAX_LOG_ATTRIBUTES, attributeValueLengthLimit: 128 },
    processors: [new BatchedLogs(batch)],
  });
  const logger = provider.getLogger('beetle-lab', options.version);
  const untee = teeProductLogs(options.stream ?? process.stderr, (chunk) => {
    const record = productLogRecord(chunk);
    if (!record) return;
    logger.emit({
      eventName: record.event,
      severityNumber: record.severity,
      severityText: record.severityText,
      body: record.event,
      attributes: record.attributes,
    });
  });
  let closing: Promise<void> | undefined;
  const failed = () => options.report.failed();
  return {
    flush: () => boundedWait(provider.forceFlush(), failed),
    close: () => {
      untee();
      return (closing ??= boundedWait(provider.shutdown(), failed));
    },
    status: () => batch.status(),
  };
}
