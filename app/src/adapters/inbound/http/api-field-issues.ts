/** Each field issue names one field and the only top-level code it may refine. */
export const fieldIssues = {
  suite_name_conflict: { code: 'conflict', field: { path: '/metadata/name', code: 'conflict' } },
  suite_not_empty: { code: 'conflict', message: 'The suite still has runs or script exports, so it cannot be deleted' },
  folder_name_conflict: { code: 'conflict', field: { path: '/name', code: 'conflict' } },
  organization_slug_conflict: { code: 'conflict', field: { path: '/slug', code: 'conflict' } },
  workspace_name_conflict: { code: 'conflict', field: { path: '/name', code: 'conflict' } },
  folder_depth: { code: 'invalid_value', field: { path: '/parentFolderId', code: 'range' } },
  suite_too_large: {
    code: 'invalid_value',
    field: { path: '/config', code: 'range' },
    message:
      'The suite is too large: at most 64,000 JSON values and 1 MiB of configuration (2 MiB with its environments), 4,096 items in a list and 64 levels',
  },
  export_files_too_large: {
    code: 'invalid_value',
    message:
      'The attached files are too large for one script: they must be at most 24 MiB and half the script size limit',
  },
  suite_input_total: {
    code: 'invalid_value',
    field: { path: '/config/datasets', code: 'range' },
    message: 'Input files of one run may add up to 32 MiB at most',
  },
  suite_input_rows: {
    code: 'invalid_value',
    field: { path: '/config/datasets', code: 'range' },
    message: 'A dataset may have up to 10,000 rows and 64 columns, and all datasets of one suite 250,000 cells',
  },
  agent_not_allowed: {
    code: 'invalid_value',
    field: { path: '/runOn', code: 'conflict' },
    message: 'This agent belongs to someone else or no longer exists',
  },
  agent_label_required: {
    code: 'invalid_value',
    field: { path: '/runOn', code: 'conflict' },
    message: 'This workspace requires an agent label that the chosen agent does not have',
  },
  snapshot_target: {
    code: 'invalid_value',
    field: { path: '/recordings/heapSnapshot', code: 'range' },
    message:
      "A suite without environments gives a heap snapshot only from a target on the agent's own machine; add a local or stage environment for any other",
  },
  snapshot_prod: {
    code: 'invalid_value',
    field: { path: '/recordings/heapSnapshot', code: 'range' },
    message: 'A prod environment, and a host that one names, never gives a heap snapshot',
  },
  personal_agents_off: {
    code: 'invalid_value',
    field: { path: '/runOn', code: 'conflict' },
    message: 'This workspace does not allow personal agents',
  },
  environment_changed: {
    code: 'conflict',
    message: 'The environment or suite changed since the preview; preview it again',
  },
  environment_name_conflict: { code: 'conflict', field: { path: '/name', code: 'conflict' } },
  environment_limit: {
    code: 'capacity_unavailable',
    message: 'The limit of 16 environments in an organisation is reached',
  },
  environment_person_only: {
    code: 'forbidden',
    message: 'Only a signed-in person can change a protected environment or its values',
  },
  environment_run_person_only: {
    code: 'forbidden',
    message:
      'A protected environment is run by a signed-in person, or by a service account an owner or admin allowed for it',
  },
  environment_admins_only: { code: 'forbidden', message: 'Only an admin of the organisation may run this environment' },
  environment_account_run_active: {
    code: 'conflict',
    message: 'A run started by a service account is still unfinished in this environment; wait for it or cancel it',
  },
  environment_personal_agent: {
    code: 'invalid_value',
    field: { path: '/runOn', code: 'conflict' },
    message: 'This environment cannot run on a personal agent',
  },
  environment_local_person: { code: 'forbidden', message: 'Only a signed-in person has local values' },
  answer_too_large: {
    code: 'invalid_value',
    message: 'This is too large for Beetle Lab to handle; make the suite smaller',
  },
  retention_previews_full: {
    code: 'capacity_unavailable',
    message:
      'Too many cleanup batches are kept right now, by this organisation or in all. Discard a preview or a completed batch, or try again in 15 minutes',
  },
  agent_limit: { code: 'capacity_unavailable', message: 'The limit of 64 shared agents is reached' },
  personal_agent_limit: {
    code: 'capacity_unavailable',
    message: 'The limit of 3 personal agents for one person is reached',
  },
  personal_agent_total: {
    code: 'capacity_unavailable',
    message: 'The limit of 32 personal agents on this installation is reached',
  },
} as const;
export type FieldIssue = keyof typeof fieldIssues;
