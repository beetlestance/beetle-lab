import { Link } from 'react-router-dom';
import type { Environment, WorkspaceScope } from '@beetle/contracts/api';
import { routes } from '../../app/routes.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Select } from '../../components/Fields.js';
import { serviceNames } from '../environments/useEnvironments.js';
import { objects, text } from '../suite-editor/model.js';
import type { Config } from '../suites/draft.js';
import { requestIds } from './part.js';
import type { PartDraft } from './part.js';

type Props = { draft: PartDraft; change: (next: PartDraft) => void; environments: readonly Environment[] };

/** The one service a suite tests; each environment gives that service its address. */
export function ServiceField({ draft, change, environments, scope }: Props & { scope: WorkspaceScope }) {
  const names = serviceNames(environments);
  const known = draft.service && !names.includes(draft.service) ? [draft.service, ...names] : names;
  return (
    <div className="suite-environment-service">
      <Select
        label="Service this suite tests"
        value={draft.service}
        placeholder="Choose a service"
        error={draft.environments.length && !draft.service ? 'Choose the service' : undefined}
        hint="In an environment, requests go to that environment’s address for this service. The target below is used only by a suite without environments."
        onChange={(event) => change({ ...draft, service: event.target.value })}
      >
        {known.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </Select>
      {!names.length && (
        <p className="editor-note">
          No environment has a service address yet. Add one in{' '}
          <Link to={routes.environments(scope.organizationId, scope.workspaceId)}>Environments</Link>.
        </p>
      )}
    </div>
  );
}
/** A request added in this draft is offered to the environments that do not run it. */
export function NewRequestOffer({
  draft,
  change,
  environments,
  config,
  before,
}: Props & { config: Config; before: ReadonlySet<string> }) {
  const added = requestIds(config).filter((id) => !before.has(id));
  const without = draft.environments.filter((entry) => added.some((id) => !entry.requests.includes(id)));
  if (!without.length) return null;
  const names = without.map(
    (entry) => environments.find((item) => item.id === entry.environmentId)?.name ?? 'a removed environment',
  );
  const labels = objects(config.requests)
    .filter((request) => added.includes(text(request.id)))
    .map((request) => text(request.name));
  const include = () =>
    change({
      ...draft,
      environments: draft.environments.map((entry) => ({
        ...entry,
        requests: requestIds(config).filter((id) => entry.requests.includes(id) || added.includes(id)),
      })),
    });
  return (
    <Banner
      tone="info"
      live={false}
      actions={
        <Button size="sm" onClick={include}>
          Include
        </Button>
      }
    >
      {labels.join(', ')}: not yet included in {names.join(', ')}.
    </Banner>
  );
}
