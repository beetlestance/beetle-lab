import { randomBytes } from 'node:crypto';

/**
 * Decision 082: the mark the MCP server puts on the API requests it makes in process. A connection's access token is
 * issued for `/mcp`, so the API takes it only with this mark. New at every start and never written anywhere.
 */
export const RELAY_HEADER = 'x-beetle-mcp-relay';
export const RELAY_MARK = randomBytes(32).toString('base64url');
