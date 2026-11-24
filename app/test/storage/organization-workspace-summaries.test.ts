import {initialize} from '../../src/adapters/outbound/sqlite/schema.js';
import {workspaceSummariesSql} from '../../src/adapters/outbound/sqlite/workspace-summaries.js';
import {expect,it} from 'vitest';
import {storageFixture,seed,scope,uuid,command,digest,requestId} from './fixture.js';
import {append,createSuite,request as revisionRequest,suiteCommand} from './suites-fixture.js';
import {runOptions,runRequest} from './runs-fixture.js';
import {prepareRunCommand} from '../../src/application/runs/index.js';
const fixture=storageFixture();const now='2026-11-14T12:00:00.000Z';
it('summarises each workspace of the first list page in one indexed read with the running suite name',async()=>{
 const path=fixture.path();let metadata=await fixture.open(path,runOptions());await seed(metadata);
 await metadata.namespaces.execute(command({kind:'createWorkspace',id:uuid(21),rootFolderId:uuid(22),request:{scope:{kind:'organization',organizationId:uuid(1)},requestId:requestId(),name:'Second'}}));
 await metadata.namespaces.execute(command({kind:'createWorkspace',id:uuid(31),rootFolderId:uuid(32),request:{scope:{kind:'organization',organizationId:uuid(1)},requestId:requestId(),name:'Third'}}));
 const first=await append(metadata,await createSuite(metadata,50,scope,'steady-1.2k'));await createSuite(metadata,52);
 const secondScope={...scope,workspaceId:uuid(21)};
 await metadata.suites.execute(suiteCommand({kind:'createSuite',id:uuid(51),request:{scope:secondScope,requestId:requestId(),name:'Second suite'}}));
 await metadata.suites.execute(suiteCommand({kind:'createSuiteRevision',savedAt:'2026-11-10T00:00:00.000Z',id:uuid(61),suiteId:uuid(51),request:{...revisionRequest(),scope:secondScope}}));
 const times=['2026-11-13T11:00:00.000Z','2026-11-14T10:00:00.000Z','2026-11-14T11:00:00.000Z','2026-11-14T11:30:00.000Z'];
 for(let n=0;n<4;n++)await metadata.runs.execute(prepareRunCommand({kind:'createRun',id:uuid(500+n),attemptId:uuid(1500+n),requestedAt:times[n]!,request:{...runRequest(first.id),scope}},digest));
 await metadata.runs.execute(prepareRunCommand({kind:'createRun',id:uuid(510),attemptId:uuid(1510),requestedAt:times[1]!,request:{...runRequest(uuid(61)),scope:secondScope}},digest));
 await fixture.close(metadata);const db=initialize(path);
 db.prepare("UPDATE runs SET state='finished',outcome='failed',validation_status='passed',reason=NULL WHERE id=?").run(uuid(501));
 db.prepare("UPDATE runs SET state='active' WHERE id IN (?,?)").run(uuid(502),uuid(503));db.close();
 metadata=await fixture.open(path,runOptions());
 const snapshot=await metadata.organizationOverview.read({scope:{kind:'organization',organizationId:uuid(1)},now});
 expect(snapshot.workspaceSummaries).toEqual([
  {workspaceId:uuid(2),suites:2,submitted24h:3,failed24h:1,active:2,running:{runId:uuid(503),suiteId:uuid(50),suiteName:'steady-1.2k'}},
  {workspaceId:uuid(21),suites:1,submitted24h:1,failed24h:0,active:0,running:null},
  {workspaceId:uuid(31),suites:0,submitted24h:0,failed24h:0,active:0,running:null},
 ]);
 await fixture.close(metadata);
 const plans=initialize(path);
 for(const historical of [false,true]){
  const plan=plans.prepare('EXPLAIN QUERY PLAN '+workspaceSummariesSql(historical)).all(uuid(1),'2026-11-13T12:00:00.000Z',now).map(row=>String(row.detail)).join('\n');
  expect(plan).not.toMatch(/SCAN (runs|suites|workspaces)\b(?! USING)/);expect(plan).not.toMatch(/USE TEMP B-TREE/);
  for(const index of ['suites_page','runs_overview_recent','runs_history_outcome','runs_overview_active'])expect(plan).toContain(index);
 }
 plans.close();
});
