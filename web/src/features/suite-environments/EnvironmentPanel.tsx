import { Link } from 'react-router-dom';
import type { Environment } from '@beetle/contracts/api';
import { routes } from '../../app/routes.js';
import { Banner } from '../../components/Banner.js';
import { Checkbox } from '../../components/Fields.js';
import { isProtected, machineAddress } from '../environments/useEnvironments.js';
import type { InputCatalog } from '../suite-editor/fields.js';
import { objects, text } from '../suite-editor/model.js';
import type { Config } from '../suites/draft.js';
import { FileRows } from './FileRows.js';
import { IncludedRequests } from './IncludedRequests.js';
import { entryOf, gaps, newEntry, replaceEntry } from './part.js';
import type { Entry, PartDraft } from './part.js';
import { SavedCheck } from './SavedCheck.js';

function AddressFact({ environment, service }: { environment: Environment; service: string }) {
  const address = environment.services.find((item) => item.service === service)?.address;
  if (!address) return <>None for service {service || '(not chosen)'}</>;
  return (
    <>
      <span className="number">{address}</span>
      {machineAddress(address) && !environment.agentLabel && (
        <small>This address only works on one machine; give the environment an agent label.</small>
      )}
    </>
  );
}
function limitText({ maxRequestsPerSecond, maxDurationMs }: Environment['limits']) {
  const limits = [
    maxRequestsPerSecond === null ? '' : `${maxRequestsPerSecond} requests a second`,
    maxDurationMs === null ? '' : `${maxDurationMs / 1000} s a run`,
  ].filter(Boolean);
  return limits.join(', ') || 'None';
}
function secretText(environment: Environment, config: Config) {
  return objects(config.secrets)
    .map((secret) => {
      const found = environment.secrets.find((item) => item.name === text(secret.name));
      return `${text(secret.name)}: ${found ? `${found.provider} ${found.locator}` : 'no reference'}`;
    })
    .join('; ');
}
function Facts({ environment, service, config }: { environment: Environment; service: string; config: Config }) {
  const secrets = secretText(environment, config);
  return (
    <dl className="suite-environment-facts">
      <dt>Address</dt>
      <dd>
        <AddressFact environment={environment} service={service} />
      </dd>
      {secrets && (
        <>
          <dt>Secrets</dt>
          <dd>{secrets}</dd>
        </>
      )}
      <dt>Limits</dt>
      <dd>{limitText(environment.limits)}</dd>
      <dt>Agent label</dt>
      <dd>{environment.agentLabel ?? 'Any agent'}</dd>
      {isProtected(environment) && (
        <>
          <dt>Protection</dt>
          <dd>Only a signed-in person can run it.</dd>
        </>
      )}
    </dl>
  );
}
type PanelProps = {
  environment: Environment;
  config: Config;
  draft: PartDraft;
  change: (next: PartDraft) => void;
  inputs: InputCatalog;
  /** The saved revision the draft equals, when nothing is unsaved. */
  savedRevision: string | null;
};
function Included({ environment, config, draft, change, inputs, entry }: PanelProps & { entry: Entry }) {
  const set = (next: Entry) => change(replaceEntry(draft, environment.id, next));
  return (
    <>
      <IncludedRequests config={config} entry={entry} change={set} />
      <FileRows config={config} entry={entry} change={set} inputs={inputs} />
    </>
  );
}
/** One environment's tab: whether the suite runs there, and what differs from the shared setup. */
export function EnvironmentPanel(props: PanelProps) {
  const { environment, config, draft, change, savedRevision } = props;
  const entry = entryOf(draft, environment.id);
  const missing = entry ? gaps(config, draft.service, environment, entry) : [];
  return (
    <div className="suite-environment">
      <Checkbox
        label={`Run this suite in ${environment.name}`}
        checked={!!entry}
        onChange={(event) =>
          change(replaceEntry(draft, environment.id, event.target.checked ? newEntry(config, environment.id) : null))
        }
      />
      {!entry ? (
        <p className="editor-note">This suite does not run in {environment.name}.</p>
      ) : (
        <>
          {missing.length > 0 && (
            <Banner tone="warning" title="Not ready" live={false}>
              <ul className="suite-environment-gaps">
                {missing.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </Banner>
          )}
          {savedRevision && missing.length === 0 && (
            <SavedCheck scope={environment.scope} revisionId={savedRevision} environmentId={environment.id} />
          )}
          <Facts environment={environment} service={draft.service} config={config} />
          <p className="editor-note">
            <Link to={routes.environments(environment.scope.organizationId, environment.scope.workspaceId)}>
              Change addresses, variables and limits in Environments
            </Link>
            . Load, pass rules and request fields are the same everywhere; edit them on Shared.
          </p>
          <Included {...props} entry={entry} />
        </>
      )}
    </div>
  );
}
