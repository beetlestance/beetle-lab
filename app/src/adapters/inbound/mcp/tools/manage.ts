import { uploadInput, value } from '@beetle/contracts/api/caller';
import { setCapacity } from './capacity.js';
import type { LabClient } from '@beetle/contracts/api/caller';
import { ORGANIZATION, REQUEST_ID, WORKSPACE, WORKSPACE_IDS, adds, alters, given, input, object } from './tool.js';
import { scopeOf, str, text, uuid, whole, workspaceParams } from './tool.js';
import type { Args, Tool } from './tool.js';

const EXAMPLE =
  '{"version":1,"target":"https://shop.example.test","datasets":[],"secrets":[],"requests":[{"id":"home","name":"Home","method":"GET","path":"/","query":{},"headers":{},"assertions":[{"id":"ok","required":true,"kind":"statusEq","value":200}]}],"loadPlan":{"version":1,"scenarios":[{"id":"steady","name":"steady","executor":"constant-vus","vus":1,"duration":"30s","startTime":"0s","gracefulStop":"5s"}],"slos":[]},"selections":[{"scenarioId":"steady","entries":[{"requestId":"home","weight":1,"wait":{"durationMs":500,"jitterMs":0}}]}]}';
type Fields = Pick<Tool, 'name' | 'title' | 'description' | 'annotations' | 'run' | 'needs'>;
const manage = (fields: Fields, properties: Tool['inputSchema']['properties'], required: readonly string[]): Tool => ({
  needs: 'edit',
  ...fields,
  inputSchema: input({ ...properties, ...REQUEST_ID }, [...required, 'requestId']),
  replay: true,
});
const version = { expectedVersion: whole('Version you read before this change') };

function updateSettings(lab: LabClient, args: Args): Promise<unknown> {
  const body = {
    requestId: str(args, 'requestId'),
    expectedVersion: args.expectedVersion as number,
    schemaVersion: 2 as const,
    patch: args.patch as never,
  };
  if (args.workspaceId !== undefined)
    return value(
      lab.api.patchWorkspaceSettings({ params: workspaceParams(args), body: { ...body, scope: scopeOf(args) } }),
    );
  if (args.organizationId === undefined)
    return value(lab.api.patchInstallationSettings({ body: { ...body, scope: { kind: 'installation' } } }));
  const params = { organizationId: str(args, 'organizationId') };
  const scope = { kind: 'organization' as const, ...params };
  return value(lab.api.patchOrganizationSettings({ params, body: { ...body, scope } }));
}

const content: Tool[] = [
  manage(
    {
      name: 'create_workspace',
      title: 'Create a workspace',
      description: 'Creates a workspace. Needs the Edit suites permission and the Admin role of the organisation.',
      annotations: adds,
      run: (lab, args) => {
        const params = { organizationId: str(args, 'organizationId') };
        const scope = { kind: 'organization' as const, ...params };
        const body = { scope, requestId: str(args, 'requestId'), name: str(args, 'name') };
        return value(lab.api.createWorkspace({ params, body }));
      },
    },
    { ...ORGANIZATION, name: text('Workspace name') },
    ['organizationId', 'name'],
  ),
  manage(
    {
      name: 'create_suite',
      title: 'Create a suite',
      description: 'Creates an empty suite. Save its test with create_revision.',
      annotations: adds,
      run: (lab, args) =>
        value(
          lab.api.createSuite({
            params: workspaceParams(args),
            body: {
              scope: scopeOf(args),
              requestId: str(args, 'requestId'),
              name: str(args, 'name'),
              ...given(args, 'description', 'folderId'),
            },
          }),
        ),
    },
    { ...WORKSPACE, name: text('Suite name'), description: text('Optional'), folderId: uuid('Optional folder') },
    [...WORKSPACE_IDS, 'name'],
  ),
  manage(
    {
      name: 'create_revision',
      title: 'Save a suite revision',
      description: `Saves a k6 test configuration as a new revision. A refused config names its fields. For environments, write \${NAME} anywhere a value is expected, numbers included ($$\${ is a literal), and list the supported environments in environments with the suite's values; the reply's warnings say what would refuse a run. The schema is /reference/k6-config.json on this installation. A minimal config: ${EXAMPLE}`,
      annotations: adds,
      // The caller has the configuration it just sent; a large one would be cut.
      run: async (lab, args) => ({
        ...(await value(
          lab.api.createSuiteRevision({
            params: { ...workspaceParams(args), suiteId: str(args, 'suiteId') },
            body: {
              scope: scopeOf(args),
              requestId: str(args, 'requestId'),
              expectedVersion: args.expectedVersion as number,
              engineId: 'k6',
              configVersion: 1,
              config: args.config as Record<string, unknown>,
              ...given(args, 'message', 'environments'),
              ...(args.removeEnvironments ? { environments: null } : {}),
            },
          }),
        )),
        config: undefined,
      }),
    },
    {
      ...WORKSPACE,
      ...version,
      suiteId: uuid('Suite ID'),
      config: object('k6 suite configuration'),
      message: text('Optional revision message'),
      environments: object(
        '{"environments": [{"environmentId": "...", "values": "RPS=5"}], "only": {"requests": [{"id": "create", "environments": ["..."]}]}}. "only" (also scenarios, targetSampling, recordings) limits where something runs; in a suite supporting prod every request that is not GET needs it. Omitted keeps the current revision\'s',
      ),
      removeEnvironments: { type: 'boolean', description: 'true removes all environments from the suite' },
    },
    [...WORKSPACE_IDS, 'suiteId', 'expectedVersion', 'config'],
  ),
  manage(
    {
      name: 'upload_input',
      title: 'Upload a data file',
      description: 'Uploads a CSV or JSON text file for datasets and request bodies, and seals it.',
      annotations: adds,
      run: (lab, args) =>
        uploadInput(lab.api, lab.transfer, {
          scope: scopeOf(args),
          requestId: str(args, 'requestId'),
          name: str(args, 'name'),
          content: new TextEncoder().encode(str(args, 'content')),
        }),
    },
    { ...WORKSPACE, name: text('File name, for example users.csv'), content: text('The file, at most about 1 MiB') },
    [...WORKSPACE_IDS, 'name', 'content'],
  ),
];
const configuration: Tool[] = [
  manage(
    {
      name: 'update_settings',
      needs: 'settings',
      title: 'Change settings',
      description:
        'Changes installation, organisation (organizationId) or workspace (both IDs) settings; the audit log records old and new values. To change the installation CPU or memory use set_capacity. Lowering an installation per-run ceiling or an organisation capacity cancels queued runs created with more. A retention policy can later delete results. auditRetentionDays is changed in the browser only. Confirm either with the user first.',
      annotations: alters,
      run: updateSettings,
    },
    { ...WORKSPACE, ...version, patch: object('Only the settings to change, as in the public API reference') },
    ['expectedVersion', 'patch'],
  ),
  manage(
    {
      name: 'set_capacity',
      needs: 'settings',
      title: 'Change CPU and memory for runs',
      description:
        'Lowers or raises the CPU and memory all runs may use together, as the Settings page does, applied at once. expectedVersion is version from get_settings (installation). Running runs finish. Lowering cancels queued runs and exports created with more (pool.queuedReservations in get_installation_status groups them by size): confirm with the user first. The installation pool does not limit the total of remote agents.',
      annotations: alters,
      run: setCapacity,
    },
    { ...version, cpuMillis: whole('CPU in millicores'), memoryBytes: whole('Memory in bytes') },
    ['expectedVersion', 'cpuMillis', 'memoryBytes'],
  ),
];
export const manageTools: readonly Tool[] = [...content, ...configuration];
