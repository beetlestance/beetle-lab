// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { CreateExportRequest, ExportJob, Suite, SuiteRevision } from '@beetle/contracts/api';
import { exportContentPath } from '@beetle/contracts/api';
import { environment, exportJob, exportSettings, json, revision, testClient } from '../exports/fixtures.js';
import type { RequestRecord } from '../../app/test-fixtures.js';
import { apiError, org, workspace } from '../../app/test-fixtures.js';
import { queryKeys } from '../../app/queries.js';
import { SessionContext } from '../../app/session.js';
import { SuiteScript } from './index.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const current = revision();
const { organizationId, workspaceId } = current.scope;
const earlierId = '44444444-4444-4444-8444-444444444444';
const script =
  "import http from 'k6/http';\nexport default function () {\n  http.get('http://synthetic.invalid');\n}\n";
const bytes = new TextEncoder().encode(script);

/** A body whose chunk is this realm's Uint8Array, as a browser stream yields. */
function scriptResponse() {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}
async function sha256(value: Uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
function suite(): Suite {
  return {
    id: current.suiteId,
    scope: current.scope,
    name: 'Checkout',
    version: 1,
    folderId: current.id,
    currentRevisionId: current.id,
  };
}
function revisions(): { second: SuiteRevision; first: SuiteRevision } {
  const second = {
    ...current,
    message: 'Lower the rate',
    savedBy: 'Meera',
    runCount: 2,
    config: { target: 'http://synthetic.invalid', requests: [{ id: 'home' }, { id: 'search' }] },
  };
  const first = {
    ...current,
    id: earlierId,
    ordinal: 1,
    config: { target: 'http://synthetic.invalid', requests: [{ id: 'home' }] },
  };
  return { second, first };
}
function summary(value: SuiteRevision) {
  const { id, scope, suiteId, ordinal, engineId, configVersion, digest, preflightStatus } = value;
  return {
    id,
    scope,
    suiteId,
    ordinal,
    engineId,
    configVersion,
    digest,
    preflightStatus,
    previousRevisionId: ordinal === 1 ? null : earlierId,
  };
}
function routes(
  job: ExportJob | null,
  overrides: { revision?: SuiteRevision; comparedJob?: ExportJob; script?: unknown } = {},
) {
  const { second, first } = revisions();
  const page = {
    scope: current.scope,
    suiteId: current.suiteId,
    items: [summary(second), summary(first)],
    nextCursor: null,
  };
  const table: [(path: string) => boolean, unknown][] = [
    [(path) => path.endsWith(`/organizations/${organizationId}`), org(organizationId)],
    [(path) => path.endsWith(`/suites/${current.suiteId}`), suite()],
    [(path) => path.includes(`/suites/${current.suiteId}/revisions?`), page],
    [(path) => path.endsWith(`/revisions/${current.id}`), overrides.revision ?? second],
    [(path) => path.endsWith(`/revisions/${earlierId}`), first],
    [
      (path) => path.endsWith(`/revisions/${current.id}/exports/latest`),
      { scope: current.scope, revisionId: current.id, job },
    ],
    [
      (path) => path.endsWith(`/revisions/${earlierId}/exports/latest`),
      { scope: current.scope, revisionId: earlierId, job: overrides.comparedJob ?? null },
    ],
    [
      (path) => path.endsWith(`/revisions/${current.id}/script`),
      overrides.script ?? { scope: current.scope, revisionId: current.id, source: null },
    ],
    [(path) => !!job && path.endsWith(`/exports/${job.id}`), job],
    [(path) => path.endsWith(`/workspaces/${workspaceId}`), workspace(organizationId)],
  ];
  return (request: RequestRecord) => {
    const match = table.find(([test]) => test(request.path));
    if (!match) throw new Error(`Unexpected synthetic route ${request.path}`);
    return json(match[1]);
  };
}
function mount(handler: (request: RequestRecord) => Response, path = '/') {
  const api = testClient(handler);
  environment(api.client).mount(
    <MemoryRouter initialEntries={[path]}>
      <SuiteScript
        organizationId={organizationId}
        workspaceId={workspaceId}
        suiteId={current.suiteId}
        revisionId={current.id}
      />
    </MemoryRouter>,
  );
  return api;
}
async function readyJob(owner = current, source = script): Promise<ExportJob> {
  const artifact = {
    artifactId: owner.id,
    bytes: new TextEncoder().encode(source).byteLength,
    sha256: await sha256(new TextEncoder().encode(source)),
    name: 'suite.js',
    mediaType: 'text/javascript',
  };
  return {
    ...exportJob(),
    id: owner.id === current.id ? exportJob().id : '55555555-5555-4555-8555-555555555555',
    revisionId: owner.id,
    revisionDigest: owner.digest,
    state: 'ready',
    artifact,
  } as ExportJob;
}

it('shows not found when the revision belongs to another suite', async () => {
  mount(routes(null, { revision: { ...current, suiteId: earlierId } }));
  expect(await screen.findByText("That script isn't here")).toBeInTheDocument();
});

it('renders the header and offers to prepare a script when none exists', async () => {
  mount(routes(null));
  expect(await screen.findByRole('heading', { name: 'Script for revision 2' })).toBeInTheDocument();
  expect(screen.getByText('Lower the rate')).toBeInTheDocument();
  expect(screen.getByText('Saved by Meera; 2 runs used it.')).toBeInTheDocument();
  expect(await screen.findByText('No standalone k6 script yet')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Copy script' })).toBeDisabled();
  expect(await screen.findAllByRole('button', { name: 'Run this revision' })).toHaveLength(1);
});

it('shows the saved definition read-only while no standalone script exists', async () => {
  mount(routes(null));
  const definition = await screen.findByRole('region', { name: 'Saved definition' });
  expect(within(definition).getByText(/What every run of this revision executes/)).toBeInTheDocument();
  expect(within(definition).getByText(/synthetic\.invalid/)).toBeInTheDocument();
  expect(within(definition).queryByRole('textbox')).not.toBeInTheDocument();
});

it('opens the saved revision export from its URL without preparing a job', async () => {
  const api = mount(routes(null), '/?export=script');
  const dialog = await screen.findByRole('dialog', { name: 'Export revision 2 as a k6 script' });
  expect(within(dialog).getByRole('button', { name: 'Prepare script' })).toBeVisible();
  expect(api.records.every((record) => record.method === 'GET')).toBe(true);
  fireEvent.click(within(dialog).getByRole('button', { name: /^Close$/ }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('runs this revision through the suite Start run dialog without sending anything until confirmed', async () => {
  const api = mount(routes(null));
  fireEvent.click(await screen.findByRole('button', { name: 'Run this revision' }));
  expect(await screen.findByRole('dialog', { name: 'Start Checkout' })).toBeInTheDocument();
  expect(api.records.every((record) => record.method === 'GET')).toBe(true);
});

it('reads the ready script once through the content route and checks its SHA-256', async () => {
  const job = await readyJob();
  const fetcher = vi.fn(async () => scriptResponse());
  vi.stubGlobal('fetch', fetcher);
  mount(routes(job));
  const source = await screen.findByRole('region', { name: 'Script source' });
  expect(within(source).getByText("import http from 'k6/http';")).toBeInTheDocument();
  expect(screen.getByText(/k6 run suite.js/)).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]).toEqual([
    exportContentPath({ organizationId, workspaceId, exportId: job.id }),
    expect.objectContaining({ method: 'GET' }),
  ]);
  expect(screen.getByRole('button', { name: 'Copy script' })).toBeEnabled();
});

it('shows the last ready script read-only when the newest export failed, keeping Prepare script', async () => {
  const ready = await readyJob();
  const failed = {
    ...exportJob(),
    id: '66666666-6666-4666-8666-666666666666',
    state: 'failed',
    reason: 'build_failed',
  };
  const source = { exportId: ready.id, revisionDigest: current.digest, madeAt: null, artifact: ready.artifact, script };
  const api = mount(routes(failed as ExportJob, { script: { scope: current.scope, revisionId: current.id, source } }));
  const region = await screen.findByRole('region', { name: 'Last ready script source' });
  expect(within(region).getByText("import http from 'k6/http';")).toBeInTheDocument();
  expect(screen.getByText('The newest script attempt did not finish')).toBeInTheDocument();
  expect(screen.getByText(/The newest attempt failed/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Prepare script' })).toBeEnabled();
  expect(screen.queryByRole('region', { name: 'Saved definition' })).toBeNull();
  expect(api.records.every((record) => record.method === 'GET')).toBe(true);
});

it('refuses a script whose bytes do not match the published SHA-256', async () => {
  const job = {
    ...(await readyJob()),
    artifact: { ...(await readyJob()).artifact!, sha256: 'f'.repeat(64) },
  } as ExportJob;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => scriptResponse()),
  );
  mount(routes(job));
  expect(await screen.findByText('The script did not match its SHA-256.')).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Script source' })).toBeNull();
});

it('compares verified generated JavaScript in both layouts and keeps configuration summaries separate', async () => {
  const { first } = revisions();
  const before = script.replace('http://synthetic.invalid', 'http://synthetic.invalid/before');
  const currentJob = await readyJob();
  const otherJob = await readyJob(first, before);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) => {
      const source = String(input).includes(otherJob.id) ? before : script;
      const payload = new TextEncoder().encode(source);
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(payload));
            controller.close();
          },
        }),
      );
    }),
  );
  const api = mount(routes(currentJob, { comparedJob: otherJob }));
  fireEvent.click(await screen.findByRole('tab', { name: /Changes/ }));
  expect(await screen.findByText('Revision 1 → revision 2 · 1 line added, 1 removed')).toBeInTheDocument();
  expect(screen.getByText('1 request added')).toBeInTheDocument();
  expect(screen.getByText("http.get('http://synthetic.invalid/before');")).toBeInTheDocument();
  expect(screen.queryByText('Lines are from the saved configuration JSON, not the generated script.')).toBeNull();
  expect(screen.getByRole('radio', { name: 'Side by side' })).toBeChecked();
  fireEvent.click(screen.getByRole('radio', { name: 'One column' }));
  await waitFor(() => expect(screen.getByRole('radio', { name: 'One column' })).toBeChecked());
  expect(screen.getAllByLabelText('added').length).toBeGreaterThan(0);
  expect(api.records.every((record) => record.method === 'GET')).toBe(true);
});

it('offers explicit preparation and recheck when scripts are missing, without creating jobs or fake counts', async () => {
  const api = mount(routes(null));
  fireEvent.click(await screen.findByRole('tab', { name: /Changes/ }));
  expect(
    await screen.findByText('Both revisions need a verified exported script before their JavaScript can be compared.'),
  ).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open revision 1 to prepare its script' })).toHaveAttribute(
    'href',
    `/organizations/${organizationId}/workspaces/${workspaceId}/suites/${current.suiteId}/revisions/${earlierId}/script`,
  );
  expect(screen.getByRole('button', { name: 'Check again' })).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'Changes' })).not.toHaveTextContent('+0');
  expect(api.records.every((record) => record.method === 'GET')).toBe(true);
});

it('shows a retryable export read failure rather than claiming the revision has no script', async () => {
  let unavailable = true;
  const normal = routes(null);
  mount((request) =>
    unavailable && request.path.endsWith('/exports/latest')
      ? json(apiError('storage_unavailable'), 503)
      : normal(request),
  );
  expect(await screen.findByText('Could not read this revision’s exports.')).toBeInTheDocument();
  expect(screen.queryByText('No standalone k6 script yet')).not.toBeInTheDocument();
  unavailable = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry exports' }));
  expect(await screen.findByText('No standalone k6 script yet')).toBeInTheDocument();
});

it.each([
  ['organization', 'storage_unavailable'],
  ['suite', 'storage_unavailable'],
  ['revision', 'storage_unavailable'],
  ['suite', 'not_found'],
] as const)('keeps unknown export replay when %s refresh returns %s', async (owner, failureCode) => {
  const refresh =
    owner === 'organization'
      ? { path: `/organizations/${organizationId}`, key: queryKeys.organization(organizationId) }
      : owner === 'suite'
        ? { path: `/suites/${current.suiteId}`, key: queryKeys.suite(organizationId, workspaceId, current.suiteId) }
        : { path: `/revisions/${current.id}`, key: queryKeys.suiteRevision(organizationId, workspaceId, current.id) };
  let unavailable = false;
  let accepted: ExportJob | null = null;
  let posts = 0;
  const normal = routes(null);
  const failureStatus = failureCode === 'not_found' ? 404 : 503;
  const api = testClient((request) => {
    if (request.method === 'POST') {
      if (++posts === 1) throw new Error('Synthetic lost acceptance');
      accepted = exportJob(request.body as unknown as CreateExportRequest);
      return json(accepted, 202);
    }
    if (unavailable && request.path.endsWith(refresh.path)) return json(apiError(failureCode), failureStatus);
    if (request.path.endsWith('/exports/profiles')) return json({ scope: current.scope, profiles: ['k6'] });
    if (request.path.includes('/settings')) return json(exportSettings());
    if (request.path.endsWith('/exports/latest'))
      return json({ scope: current.scope, revisionId: current.id, job: accepted });
    if (accepted && request.path.endsWith(`/exports/${accepted.id}`)) return json(accepted);
    return normal(request);
  });
  const e = environment(api.client);
  e.mount(
    <MemoryRouter>
      <SuiteScript
        organizationId={organizationId}
        workspaceId={workspaceId}
        suiteId={current.suiteId}
        revisionId={current.id}
      />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Export script' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Prepare script' }));
  await screen.findByText('The outcome is unknown. Replay sends the identical request.');
  const retainedDialog = screen.getByRole('dialog');
  unavailable = true;
  await act(async () => {
    await e.client.refetchQueries({ queryKey: refresh.key, exact: true });
  });
  expect(await screen.findByText(/Your script and export controls are kept/)).toBeInTheDocument();
  expect(screen.getByRole('dialog')).toBe(retainedDialog);
  expect(screen.getByText('The outcome is unknown. Replay sends the identical request.')).toBeInTheDocument();
  unavailable = false;
  fireEvent.click(screen.getByRole('button', { name: 'Replay export request' }));
  await waitFor(() => expect(api.records.filter((r) => r.method === 'POST')).toHaveLength(2));
  const writes = api.records.filter((r) => r.method === 'POST');
  expect(writes[1]?.body).toEqual(writes[0]?.body);
});

it('keeps Run this revision visible and disabled in restored history', async () => {
  const api = testClient(routes(null));
  environment(api.client).mount(
    <SessionContext.Provider value={{ readOnly: true, restoredBackup: null }}>
      <MemoryRouter>
        <SuiteScript
          organizationId={organizationId}
          workspaceId={workspaceId}
          suiteId={current.suiteId}
          revisionId={current.id}
        />
      </MemoryRouter>
    </SessionContext.Provider>,
  );
  const run = await screen.findByRole('button', { name: 'Run this revision' });
  expect(run).toBeDisabled();
  fireEvent.click(run);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(api.records.every((r) => r.method === 'GET')).toBe(true);
});
