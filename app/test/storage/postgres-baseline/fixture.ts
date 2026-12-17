/**
 * Synthetic rows for the domain (a) trigger parity cases, written as SQL that both SQLite and
 * Postgres accept unchanged. The base rows commit once; each case runs in its own rolled-back
 * transaction on top of them.
 */
export const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

export const ids = {
  installationSettings: id(1),
  org: id(0x10), orgSettings: id(0x11), ws: id(0x12), wsSettings: id(0x13), root: id(0x14), f1: id(0x15), f2: id(0x16),
  ws2: id(0x17), ws2Settings: id(0x18), root2: id(0x19),
  org2: id(0x20), org2Settings: id(0x21),
  org3: id(0x30), org3Settings: id(0x31), ws3: id(0x32), ws3Settings: id(0x33), root3: id(0x34),
  org4: id(0x40),
  suite: id(0x50), revision: id(0x51), suite2: id(0x52), revision2: id(0x53), suite3: id(0x54),
  input1: id(0x60), input2: id(0x61), input3: id(0x62),
  request1: id(0x70), request2: id(0x71), request3: id(0x72),
  fresh: id(0x80), fresh2: id(0x81),
};
export const SHA = 'a'.repeat(64);
export const CREATED = '2026-12-17T00:00:00.000Z';
const POOL = '{"pool":{"storageBytes":1000000000,"freeSpaceReserveBytes":0}}';

export function organization(org: string, settings: string, slug: string): string[] {
  return [
    `INSERT INTO organizations(id,version,name,slug) VALUES('${org}',1,'Org','${slug}')`,
    `INSERT INTO settings(scope_key,id,kind,organization_id,workspace_id,version,value_json) VALUES('organization:${org}','${settings}','organization','${org}',NULL,1,'{}')`,
  ];
}

export function workspace(org: string, ws: string, root: string, settings: string, folded: string): string[] {
  return [
    `INSERT INTO workspaces(id,organization_id,version,name,folded_name,root_folder_id) VALUES('${ws}','${org}',1,'W','${folded}','${root}')`,
    folder(root, org, ws, null, 'root'),
    `INSERT INTO settings(scope_key,id,kind,organization_id,workspace_id,version,value_json) VALUES('workspace:${org}:${ws}','${settings}','workspace','${org}','${ws}',1,'{}')`,
  ];
}

export function folder(folderId: string, org: string, ws: string, parent: string | null, folded: string): string {
  const parentSql = parent === null ? 'NULL' : `'${parent}'`;
  return `INSERT INTO folders(id,organization_id,workspace_id,parent_id,version,name,folded_name) VALUES('${folderId}','${org}','${ws}',${parentSql},1,'F','${folded}')`;
}

export function suite(suiteId: string, ws: string, folderId: string, folded: string): string {
  return `INSERT INTO suites(id,organization_id,workspace_id,folder_id,name,folded_name,version) VALUES('${suiteId}','${ids.org}','${ws}','${folderId}','S','${folded}',1)`;
}

export function revision(revisionId: string, suiteId: string, ws: string, ordinal: number): string {
  return `INSERT INTO suite_revisions(id,suite_id,organization_id,workspace_id,ordinal,digest,config_json,input_manifest_json) VALUES('${revisionId}','${suiteId}','${ids.org}','${ws}',${ordinal},'digest','{}','[]')`;
}

export function stagedInput(inputId: string, ws: string, request: string): string {
  return `INSERT INTO input_blobs(id,organization_id,workspace_id,folder_id,name,sha256,bytes,"offset",version,state,create_request_id,created_at) VALUES('${inputId}','${ids.org}','${ws}','${ids.root}','in.json','${SHA}',12,0,1,'staging','${request}','${CREATED}')`;
}

export function marker(kind: string, markerId: string, scope: string, root: string | null, settings: string | null): string {
  const q = (v: string | null) => (v === null ? 'NULL' : `'${v}'`);
  return `INSERT INTO namespace_deletions(id,kind,scope_key,version,root_id,settings_id,charged_bytes) VALUES('${markerId}','${kind}','${scope}',2,${q(root)},${q(settings)},2048)`;
}

export const retireWs2 = marker('workspace', ids.ws2, `organization:${ids.org}`, ids.root2, ids.ws2Settings);
export const deleteF2 = marker('folder', ids.f2, `workspace:${ids.org}:${ids.ws}`, null, null);
export const retireOrg3 = [
  marker('workspace', ids.ws3, `organization:${ids.org3}`, ids.root3, ids.ws3Settings),
  marker('organization', ids.org3, 'installation', null, ids.org3Settings),
];

/** The committed base: two organizations with workspaces, folders, suites, inputs and pins. */
export const baseRows: readonly string[] = [
  `INSERT INTO settings(scope_key,id,kind,organization_id,workspace_id,version,value_json) VALUES('installation','${ids.installationSettings}','installation',NULL,NULL,1,'${POOL}')`,
  ...organization(ids.org, ids.orgSettings, 'org'),
  ...workspace(ids.org, ids.ws, ids.root, ids.wsSettings, 'w'),
  folder(ids.f1, ids.org, ids.ws, ids.root, 'f1'),
  folder(ids.f2, ids.org, ids.ws, ids.root, 'f2'),
  ...workspace(ids.org, ids.ws2, ids.root2, ids.ws2Settings, 'w2'),
  ...organization(ids.org2, ids.org2Settings, 'org2'),
  ...organization(ids.org3, ids.org3Settings, 'org3'),
  ...workspace(ids.org3, ids.ws3, ids.root3, ids.ws3Settings, 'w3'),
  suite(ids.suite, ids.ws, ids.f1, 's'),
  revision(ids.revision, ids.suite, ids.ws, 1),
  `UPDATE suites SET current_revision_id='${ids.revision}',version=2 WHERE id='${ids.suite}'`,
  suite(ids.suite2, ids.ws, ids.root, 's2'),
  suite(ids.suite3, ids.ws2, ids.root2, 's3'),
  stagedInput(ids.input1, ids.ws, ids.request1),
  `UPDATE input_blobs SET "offset"=12,version=2 WHERE id='${ids.input1}'`,
  `UPDATE input_blobs SET state='publishing',seal_request_id='${ids.request2}',version=3 WHERE id='${ids.input1}'`,
  `UPDATE input_blobs SET state='published',version=4,published_at='2026-12-17T00:00:01.000Z' WHERE id='${ids.input1}'`,
  stagedInput(ids.input2, ids.ws, ids.request3),
  `INSERT INTO revision_input_pins(revision_id,organization_id,workspace_id,input_id,sha256,bytes) VALUES('${ids.revision}','${ids.org}','${ids.ws}','${ids.input1}','${SHA}',12)`,
  `INSERT INTO input_shapes(organization_id,workspace_id,input_id,sha256,bytes,row_count,column_count) VALUES('${ids.org}','${ids.ws}','${ids.input1}','${SHA}',12,3,NULL)`,
  'INSERT INTO local_browser_session(id,version,session_json) VALUES(1,1,NULL)',
  `INSERT INTO receipts(scope_key,request_id,digest,result_json) VALUES('installation','${ids.request1}','digest','{}')`,
];
