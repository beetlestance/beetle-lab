import { createHash } from 'node:crypto';

/**
 * The runtime id a provider without its own container ids reports: 64 lower-case hex digits derived from the
 * runtime name, the shape the Journal records for a runtime (a Docker container id has the same shape).
 */
export const runtimeIdOf = (name: string): string => createHash('sha256').update(name).digest('hex');
