import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { InstallationStatus } from '@beetle/contracts/api';
import { useAccess } from '../../app/access.js';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Badge, Status } from '../../components/Badge.js';
import { buttonClass } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { EngineFacts, PlannedEngines } from './planned.js';
import { agentUnavailable, unavailableText, useEngineCatalogue, useInstallationStatus } from './status.js';
import { StorageSlowNotice } from './storage-slow.js';
import './engines.css';

/**
 * Engines (Penpot "Engines" and "Engines / Unavailable"). Installed engines are the
 * installation's supported profiles; image facts and agent state come from the
 * installation status read. Planned engines are labelled product copy.
 */
export function Engines() {
  const access = useAccess();
  if (access.seesAny) return <EnginesPage admin={access.isAdmin} ready={access.ready} />;
  return (
    <EmptyState title="No workspaces yet" headingLevel={1}>
      Engines are shown once you can see a workspace. Ask the Owner or an Admin for access.
    </EmptyState>
  );
}

function EnginesPage({ admin, ready }: { admin: boolean; ready: boolean }) {
  const status = useInstallationStatus();
  const catalogue = useEngineCatalogue();
  const planned = catalogue.data?.engines.filter((engine) => engine.availability === 'planned').map((e) => e.id) ?? [];
  return (
    <section className="content-section engines-page">
      <header className="engines-header">
        <h1>Engines</h1>
        <p>
          An engine is what actually runs a suite. k6 is installed today. The others are planned, and they plug into the
          same suites, revisions, runs, comparison, retention and inputs, so a lint check and a load test sit in one
          history.
        </p>
      </header>
      <section aria-labelledby="engines-installed" className="engines-section">
        <h2 id="engines-installed">Installed</h2>
        {!ready && <LoadingState label="Loading engines…" variant="cards" rows={1} />}
        {ready && admin && <ConfiguredEngines status={status} />}
        {ready && !admin && <ReportedEngines status={status} />}
      </section>
      <PlannedEngines ids={planned} />
      {catalogue.isError && <p className="engines-note">Planned engines could not be read.</p>}
    </section>
  );
}

type StatusQuery = ReturnType<typeof useInstallationStatus>;
const loading = <LoadingState label="Loading engines…" variant="cards" rows={1} />;

/** Administrators: the installation's supported profiles, with what the agent reported about each. */
function ConfiguredEngines({ status }: { status: StatusQuery }) {
  const settings = useInstallationSettings();
  return (
    <QueryState query={settings} loading={loading}>
      {(data) => (
        <InstalledEngines
          profiles={data.values.supportedProfiles}
          defaultProfile={data.values.runDefaults.engineProfile}
          status={status.data}
          statusFailed={status.isError}
        />
      )}
    </QueryState>
  );
}

/** Everyone else may not read installation settings: the profiles the agent reported stand for them. */
function ReportedEngines({ status }: { status: StatusQuery }) {
  return (
    <QueryState query={status} loading={loading}>
      {(data) =>
        data.engines.length ? (
          <InstalledEngines profiles={data.engines.map((engine) => engine.profileId)} status={data} />
        ) : (
          <p className="engines-note">The agent has not reported an installed engine yet.</p>
        )
      }
    </QueryState>
  );
}

function useInstallationSettings() {
  const api = useApi();
  const client = useQueryClient();
  const key = queryKeys.installationSettings;
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => readResult(api.getInstallationSettings({ signal })),
  });
  useEffect(
    () => () => {
      void client.cancelQueries({ queryKey: key, exact: true, type: 'inactive' });
    },
    [client, key],
  );
  return query;
}

const k6Facts = {
  runs: 'HTTP traffic against a running service, at the rate the suite plans.',
  passOrFail: 'Latency, failure-rate and check thresholds.',
  resultShows: 'Live metrics, a whole-run chart, endpoints, target samples.',
};

function InstalledEngines({
  profiles,
  defaultProfile,
  status,
  statusFailed = false,
}: {
  profiles: readonly string[];
  defaultProfile?: string | undefined;
  status: InstallationStatus | undefined;
  statusFailed?: boolean;
}) {
  const k6 = profiles.filter((profile) => /^k6([._-]|$)/.test(profile));
  const others = profiles.filter((profile) => !k6.includes(profile));
  const unavailable = status ? agentUnavailable(status.agent.state) : false;
  return (
    <>
      <ul className="engine-cards engine-cards-installed">
        {k6.length > 0 && (
          <EngineCard title="Load test" unavailable={unavailable}>
            <p className="engine-name">
              Engine <strong>k6</strong>
            </p>
            <EngineFacts {...k6Facts} />
            <Profiles profiles={k6} defaultProfile={defaultProfile} status={status} />
          </EngineCard>
        )}
        {others.map((profile) => (
          <EngineCard key={profile} title={profile} unavailable={unavailable}>
            <Profiles profiles={[profile]} defaultProfile={defaultProfile} status={status} />
          </EngineCard>
        ))}
      </ul>
      {status && (unavailable || status.agent.state === 'disabled') && <UnavailableNotice status={status} />}
      <StorageSlowNotice status={status} />
      {statusFailed && <p className="engines-note">Agent and image status could not be read.</p>}
    </>
  );
}

function EngineCard({ title, unavailable, children }: { title: string; unavailable: boolean; children: ReactNode }) {
  return (
    <li className={unavailable ? 'engine-card engine-card-unavailable' : 'engine-card'}>
      <div className="engine-card-head">
        <h3>{title}</h3>
        <Status tone={unavailable ? 'warn' : 'pass'}>{unavailable ? 'Unavailable' : 'Installed'}</Status>
      </div>
      {children}
    </li>
  );
}

/**
 * Image facts the agent reported at start; unreported images stay unlabelled. One profile is the
 * engine itself, so its ID (k6-local) is not shown; several are listed by ID with the default.
 */
function Profiles({
  profiles,
  defaultProfile,
  status,
}: {
  profiles: readonly string[];
  defaultProfile: string | undefined;
  status: InstallationStatus | undefined;
}) {
  const single = profiles.length === 1;
  return (
    <ul className="engine-profiles" aria-label={single ? 'Image' : 'Profiles'}>
      {profiles.map((profile) => {
        const image = status?.engines.find((engine) => engine.profileId === profile);
        if (single && !image) return null;
        return (
          <li key={profile} title={single ? `Profile ${profile}` : undefined}>
            {!single && <span className="mono">{profile}</span>}
            {!single && profile === defaultProfile && <Badge>Default</Badge>}
            {image && <ImageFacts image={image} />}
          </li>
        );
      })}
    </ul>
  );
}

function ImageFacts({ image }: { image: InstallationStatus['engines'][number] }) {
  return (
    <span className="engine-image" title={image.imageDigest}>
      {image.imageDigest.slice(7, 19)} ·{' '}
      {image.image === 'verified_at_agent_start' ? 'image verified when the agent started' : 'image not verified'}
    </span>
  );
}

function UnavailableNotice({ status }: { status: InstallationStatus }) {
  const { isAdmin } = useAccess();
  return (
    <div className="engine-unavailable" role="status">
      <p>{unavailableText(status)}</p>
      {isAdmin && (
        <Link className={buttonClass('secondary', 'sm')} to={routes.settings}>
          Installation status
        </Link>
      )}
    </div>
  );
}
