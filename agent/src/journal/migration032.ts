import { projection030 } from './migration030.js';

const earlier = `'unsupported_capability','budget_unavailable')\n          THEN`;
const projection = projection030.replace(
  earlier,
  `'unsupported_capability','budget_unavailable','runtime_lost')\n          THEN`,
);
if (projection === projection030) throw new Error('Unexpected predecessor absence projection');

/** A reporting engine that vanished without a sealed result closes as runtime_lost (decision 075). */
export const migration032 = `
DROP VIEW output_absence_facts;
${projection}
PRAGMA user_version=32;
`;
