import type { AccessView } from '../settings/presentation.js';
import { Agents } from '../agents/index.js';
import { Audit } from './Audit.js';
import { ServiceAccounts } from './ServiceAccounts.js';
import { Users } from './Users.js';
import './access.css';

export { WorkspaceAccess } from './WorkspaceAccess.js';

/** The installation Settings views that manage agents and access (Owners and Admins only; the caller gates them). */
export function AccessViews({ view }: { view: AccessView }) {
  if (view === 'agents') return <Agents />;
  if (view === 'users') return <Users />;
  if (view === 'service-accounts') return <ServiceAccounts />;
  return <Audit />;
}
