import { Link } from 'react-router-dom';
import type { Organization, Workspace } from '@beetle/contracts/api';
import { routes } from '../../app/routes.js';
import { buttonClass } from '../../components/Button.js';
import readyArt from '../../assets/illustrations/ready.svg';
import { plural } from '../workspace-overview/format.js';
import { settingsNote } from './copy.js';
import '../workspace-overview/states.css';

/**
 * Penpot "Organization / Empty": workspaces exist but no run has been submitted in any
 * of them. One workspace is named and opened directly; several open the directory.
 */
export function OrganizationEmpty({
  organization,
  workspaces,
  more,
}: {
  organization: Organization;
  workspaces: readonly Workspace[];
  more: boolean;
}) {
  const only = workspaces.length === 1 && !more ? workspaces[0] : undefined;
  const ready = only
    ? `${only.name} is ready.`
    : `${more ? `More than ${plural(workspaces.length, 'workspace')}` : plural(workspaces.length, 'workspace')} are ready.`;
  return (
    <section className="overview-empty organization-empty">
      <div className="overview-empty-text">
        <h1>No runs in {organization.name} yet</h1>
        <p className="overview-empty-lede">
          {ready} Runs from every workspace in this organization land here with their result, so you can see which team
          is failing without opening each one.
        </p>
        <div className="overview-empty-actions">
          {only ? (
            <Link className={buttonClass('primary')} to={routes.workspace(organization.id, only.id)}>
              Open {only.name}
            </Link>
          ) : (
            <Link className={buttonClass('primary')} to={routes.organizationWorkspaces(organization.id)}>
              Open Workspaces
            </Link>
          )}
          <Link className={buttonClass('text')} to={routes.organizationSettings(organization.id)}>
            Organization settings
          </Link>
        </div>
        <p className="overview-empty-note">{settingsNote}</p>
      </div>
      <img className="overview-empty-art" src={readyArt} width="560" height="392" alt="" />
    </section>
  );
}
