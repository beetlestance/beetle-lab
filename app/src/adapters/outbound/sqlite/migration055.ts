import { headerWithWait } from './migration045.js';

const before = "'disk_unavailable','host_busy')";
if (headerWithWait.split(before).length !== 2) throw new Error('migration 055 expects one advisory wait list');

/** The header trigger as migration 055 made it; migration 064 adds one more wait. */
export const headerWithCpuWait = headerWithWait.replace(before, "'disk_unavailable','host_busy','cpu_unavailable')");

/**
 * Decision 066: the advisory agent wait may also be `cpu_unavailable`, a run waiting for CPU,
 * named apart from `budget_unavailable` (memory or PIDs). Frozen copy of the migration 045 header
 * trigger with that one value added; it grants and charges nothing. Metadata migration 055.
 */
export const migration055 = `
DROP TRIGGER output_header_update;
${headerWithCpuWait}
PRAGMA user_version=55;
`;
