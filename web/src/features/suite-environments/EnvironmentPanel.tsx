import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Environment, WorkspaceEnvironment, WorkspaceScope } from '@beetle/contracts/api';
import { routes } from '../../app/routes.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Checkbox } from '../../components/Fields.js';
import { LocalValuesDialog } from '../environments/LocalValuesDialog.js';
import { isProtected, typeText } from '../environments/useEnvironments.js';
import { ValuesField } from '../environments/ValuesField.js';
import type { Config } from '../suites/draft.js';
import { OnlyTicks } from './OnlyTicks.js';
import { entryOf, gaps, replaceEntry } from './part.js';
import type { PartDraft } from './part.js';
import type { Stored } from './useStoredSecrets.js';
import { SavedCheck } from './SavedCheck.js';

function limitText({ maxRequestsPerSecond, maxDurationMs }: Environment['limits']) {
  const limits = [
    maxRequestsPerSecond === null ? '' : `${maxRequestsPerSecond} requests a second`,
    maxDurationMs === null ? '' : `${maxDurationMs / 1000} s a run`,
  ].filter(Boolean);
  return limits.join(', ') || 'None';
}
function Facts({ item }: { item: WorkspaceEnvironment }) {
  const { environment } = item;
  const secrets = [...new Set([...environment.secrets, ...item.secrets].map((secret) => secret.name))];
  return (
    <dl className="suite-environment-facts">
      <dt>Type</dt>
      <dd>
        {typeText[environment.type]}
        {isProtected(environment) && ', run by a signed-in person or an allowed service account'}
      </dd>
      <dt>Secret references</dt>
      <dd>{secrets.join(', ') || 'None'}</dd>
      <dt>Limits</dt>
      <dd>{limitText(environment.limits)}</dd>
    </dl>
  );
}
function MyValues({ scope, environment }: { scope: WorkspaceScope; environment: Environment }) {
  const [open, setOpen] = useState(false);
  return (
    <p className="editor-note">
      Each person’s own values replace these on their runs.{' '}
      <Button variant="text" size="sm" onClick={() => setOpen(true)}>
        My local values
      </Button>
      {open && <LocalValuesDialog environment={environment} workspace={scope} close={() => setOpen(false)} />}
    </p>
  );
}
type PanelProps = {
  scope: WorkspaceScope;
  item: WorkspaceEnvironment;
  stored: Stored;
  environments: readonly Environment[];
  config: Config;
  draft: PartDraft;
  change: (next: PartDraft) => void;
  /** The saved revision the draft equals, when nothing is unsaved. */
  savedRevision: string | null;
};
function Supported({ scope, item, stored, environments, config, draft, change, savedRevision }: PanelProps) {
  const { environment } = item;
  const entry = entryOf(draft, environment.id)!;
  const { missing, unknown } = gaps(config, draft, item, stored.items);
  return (
    <>
      {missing.length > 0 && (
        <Banner tone="warning" title="Not ready" live={false}>
          <ul className="suite-environment-gaps">
            {missing.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Banner>
      )}
      {unknown.length > 0 && (
        <p className="editor-note" role="status">
          {stored.failed ? 'Cannot tell' : 'Checking'} whether {unknown.length === 1 ? 'secret' : 'secrets'}{' '}
          {unknown.join(', ')} {unknown.length === 1 ? 'is' : 'are'} set
          {stored.failed ? ': the stored secrets could not be read.' : '…'}
        </p>
      )}
      {savedRevision && <SavedCheck scope={scope} revisionId={savedRevision} environmentId={environment.id} />}
      <ValuesField
        label={`This suite’s values in ${environment.name}`}
        value={entry.values}
        change={(values) => change(replaceEntry(draft, environment.id, { ...entry, values }))}
        inherited={[
          { from: 'organisation', values: environment.values },
          { from: 'workspace', values: item.values },
        ]}
      />
      {environment.type === 'local' && <MyValues scope={scope} environment={environment} />}
      <OnlyTicks environment={environment} environments={environments} config={config} draft={draft} change={change} />
      <Facts item={item} />
    </>
  );
}
/** One environment's tab: whether the suite runs there, its values and what runs. */
export function EnvironmentPanel(props: PanelProps) {
  const { scope, item, draft, change } = props;
  const { environment } = item;
  const entry = entryOf(draft, environment.id);
  return (
    <div className="suite-environment">
      <Checkbox
        label={`Run this suite in ${environment.name}`}
        checked={!!entry}
        onChange={(event) =>
          change(
            replaceEntry(
              draft,
              environment.id,
              event.target.checked ? { environmentId: environment.id, values: '' } : null,
            ),
          )
        }
      />
      {entry ? <Supported {...props} /> : <p className="editor-note">This suite does not run in {environment.name}.</p>}
      <p className="editor-note">
        <Link to={routes.environments(scope.organizationId, scope.workspaceId)}>
          Change what {environment.name} sets in Environments
        </Link>
        . Load, pass rules and requests are shared; edit them on Shared.
      </p>
    </div>
  );
}
