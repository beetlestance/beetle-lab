/**
 * Decision 053: free space kept for metadata, collection and settlement of admitted work. Its own
 * module so the export bundle (`otel-export.ts`) reads the constant without the disk monitor.
 */
export const METADATA_FLOOR_BYTES = 256 * 1024 * 1024;
