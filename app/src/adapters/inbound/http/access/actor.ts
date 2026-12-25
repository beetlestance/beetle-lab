import type { Principal } from '../../../../domain/access/index.js';
import type { Actor } from '../../../../ports/access.js';

/** The caller as an audit row names it, with the token that acted when there was one. */
export const callerActor = (principal: Principal): Actor => ({
  kind: principal.kind,
  id: principal.id,
  name: principal.name ?? principal.email,
  via: principal.via,
  ...(principal.tokenId === undefined ? {} : { tokenId: principal.tokenId }),
});
