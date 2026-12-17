import {expect, it} from 'vitest';
import {candidateRoles} from '../identity.js';
import {publicationFixture} from './fixture.js';
import {attestationOutputs, provenancePredicate, provenancePredicateType, publicationRun, publishedDigests, sbomPredicateType, sourceBuild,
  subjectChecksums, verificationTargets, verifyArguments, verifyAttestationResults, verifySbom} from './attestation.js';
const releaseSha = 'e'.repeat(40);
const env = {GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'beetlestance/beetle-lab', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_run',
  GITHUB_WORKFLOW_REF: 'beetlestance/beetle-lab/.github/workflows/release.yml@refs/heads/main', GITHUB_RUN_ID: '901', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: releaseSha,
  GITHUB_REPOSITORY_ID: '42', GITHUB_REPOSITORY_OWNER_ID: '7', RUNNER_ENVIRONMENT: 'github-hosted'};
function staged() {
  const {plan} = publicationFixture();
  const namespace = 'beetle-qualified-0123abcd-0123-4567-89ab-0123456789ab';
  const candidates = (['amd64', 'arm64'] as const).map((architecture, offset) => ({
    format: 'beetle-qualified-images', version: 2, revision: plan.revision, architecture,
    images: Object.fromEntries(candidateRoles.map((role, index) => [role, 'sha256:' + String(100 + offset * 10 + index).padStart(64, '0')])),
    configs: Object.fromEntries(plan.images.map(image => [image.role, image.platforms.find(row => row.architecture === architecture)!.config])),
    references: Object.fromEntries(candidateRoles.map(role => [role, `${namespace}/${role}:transport`])),
    archive: {name: 'images.tar.gz', bytes: 10, sha256: 'f'.repeat(64), uncompressedBytes: 20}}));
  const record = {format: 'beetle-staged-delivery', version: 1, candidates,
    source: {runId: plan.sourceRunId, repositoryId: 42, workflowId: 23, revision: plan.revision, artifacts: []}};
  return {plan, record};
}
function sbom(imageId: string, revision: string) {
  return {bomFormat: 'CycloneDX', specVersion: '1.7', serialNumber: 'urn:uuid:1', metadata: {component: {type: 'container', name: imageId, properties: [
    {name: 'aquasecurity:trivy:DiffID', value: 'sha256:' + '1'.repeat(64)}, {name: 'aquasecurity:trivy:ImageID', value: imageId},
    {name: 'aquasecurity:trivy:Labels:org.opencontainers.image.revision', value: revision}]}}};
}
function verified(predicateType: string, digest: string, predicate: unknown) {
  return [{attestation: {}, verificationResult: {statement: {_type: 'https://in-toto.io/Statement/v1', predicateType, predicate,
    subject: [{name: 'ghcr.io/beetlestance/beetle-lab', digest: {sha256: digest.slice(7)}}]}}}];
}
it('accepts only the Release workflow run on main as the publisher', () => {
  expect(publicationRun(env)).toEqual({runId: 901, attempt: 2, sha: releaseSha, repositoryId: 42, ownerId: 7});
  for (const [key, value] of <[string, string][]>[['GITHUB_EVENT_NAME', 'push'], ['GITHUB_REF', 'refs/heads/other'], ['GITHUB_REPOSITORY', 'fork/beetle-lab'],
    ['GITHUB_WORKFLOW_REF', 'beetlestance/beetle-lab/.github/workflows/ci.yml@refs/heads/main'], ['GITHUB_RUN_ID', '0'], ['GITHUB_SHA', 'abc'],
    ['RUNNER_ENVIRONMENT', 'self-hosted'], ['GITHUB_REPOSITORY_ID', ''], ['GITHUB_REPOSITORY_OWNER_ID', 'x']])
    expect(() => publicationRun({...env, [key]: value})).toThrow();
});
it('names the signing Release run in the fields GitHub checks, and the CI build beside them', () => {
  const {plan, record} = staged(); const source = sourceBuild(record, plan);
  const predicate = provenancePredicate(plan, source, publicationRun(env));
  expect(predicate.runDetails).toEqual({builder: {id: 'https://github.com/beetlestance/beetle-lab/.github/workflows/delivery.yml@refs/heads/main'},
    metadata: {invocationId: 'https://github.com/beetlestance/beetle-lab/actions/runs/901/attempts/2'}});
  expect(predicate.buildDefinition.resolvedDependencies).toEqual([{uri: 'git+https://github.com/beetlestance/beetle-lab@refs/heads/main', digest: {gitCommit: releaseSha}}]);
  expect(predicate.buildDefinition.externalParameters.workflow).toEqual({ref: 'refs/heads/main',
    repository: 'https://github.com/beetlestance/beetle-lab', path: '.github/workflows/release.yml'});
  expect(predicate.buildDefinition.internalParameters.github).toEqual({event_name: 'workflow_run', repository_id: '42',
    repository_owner_id: '7', runner_environment: 'github-hosted'});
  expect(predicate.buildDefinition.internalParameters.beetlestance.source).toEqual({workflow: '.github/workflows/ci.yml',
    invocationId: 'https://github.com/beetlestance/beetle-lab/actions/runs/17/attempts/1', revision: plan.revision,
    plan: `qualified-publication-plan-${plan.revision}-17`, workflow_id: 23});
});
it('refuses a staged proof from another run, revision or set of configs', () => {
  for (const change of ['run', 'revision', 'config', 'platform']) {
    const {plan, record} = staged();
    if (change === 'run') record.source.runId = 18;
    if (change === 'revision') record.source.revision = 'b'.repeat(40);
    if (change === 'config') record.candidates[1]!.configs.engine = 'sha256:' + '9'.repeat(64);
    if (change === 'platform') record.candidates.pop();
    expect(() => sourceBuild(record, plan)).toThrow();
  }
});
it('covers all eighteen published digests and exposes each one to its attest step', () => {
  const {plan} = publicationFixture(); const digests = publishedDigests(plan);
  expect(new Set(digests).size).toBe(18);
  const lines = subjectChecksums(plan).trimEnd().split('\n');
  expect(lines).toHaveLength(18);
  expect(lines[0]).toBe(`${plan.images[0]!.index.digest.slice(7)}  ghcr.io/beetlestance/beetle-lab`);
  const outputs = attestationOutputs(plan);
  expect(outputs).toContain(`frontend-index=${plan.images[0]!.index.digest}\n`);
  expect(outputs).toContain(`export-arm64=${plan.images[5]!.platforms[1]!.digest}\n`);
  expect(outputs.trimEnd().split('\n')).toHaveLength(18);
});
it('binds each SBOM to its qualified image ID and revision', () => {
  const {plan, record} = staged(); const source = sourceBuild(record, plan); const bundle = source.bundles.arm64;
  expect(() => verifySbom(sbom(bundle.images.agent, plan.revision), bundle, 'agent')).not.toThrow();
  expect(() => verifySbom(sbom(bundle.images.backend, plan.revision), bundle, 'agent')).toThrow();
  expect(() => verifySbom(sbom(bundle.images.agent, 'b'.repeat(40)), bundle, 'agent')).toThrow();
  expect(() => verifySbom({...sbom(bundle.images.agent, plan.revision), bomFormat: 'SPDX'}, bundle, 'agent')).toThrow();
});
it('verifies provenance from the API and the registry and an SBOM per platform with the signer pinned', () => {
  const {plan} = publicationFixture(); const targets = verificationTargets(plan);
  expect(targets).toHaveLength(36);
  expect(targets.filter(target => target.fromRegistry).map(target => target.digest)).toEqual(plan.images.map(image => image.index.digest));
  expect(targets.filter(target => target.predicateType === sbomPredicateType)).toHaveLength(12);
  const args = verifyArguments(plan, targets.find(target => target.fromRegistry)!);
  expect(args.slice(0, 3)).toEqual(['attestation', 'verify', `oci://ghcr.io/beetlestance/beetle-lab@${plan.images[0]!.index.digest}`]);
  for (const flag of [['--repo', 'beetlestance/beetle-lab'], ['--signer-workflow', 'beetlestance/beetle-lab/.github/workflows/delivery.yml'],
    ['--source-ref', 'refs/heads/main'], ['--predicate-type', provenancePredicateType]]) expect(args.join(' ')).toContain(flag.join(' '));
  expect(args).toContain('--bundle-from-oci'); expect(args).toContain('--deny-self-hosted-runners');
});
it('refuses verified attestations that name another build, digest or predicate', () => {
  const {plan, record} = staged(); const release = publicationRun(env);
  const predicate = provenancePredicate(plan, sourceBuild(record, plan), release);
  const target = verificationTargets(plan)[0]!; const digest = target.digest;
  expect(verifyAttestationResults(verified(provenancePredicateType, digest, predicate), plan, target, release)).toBe(1);
  // GitHub returns stored predicates with sorted keys (2.3.0's did); order must not matter.
  const sorted = JSON.parse(JSON.stringify(predicate, (_key, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)) as unknown;
  expect(JSON.stringify(sorted)).not.toBe(JSON.stringify(predicate));
  expect(verifyAttestationResults(verified(provenancePredicateType, digest, sorted), plan, target, release)).toBe(1);
  const rerun = {...release, attempt: 3};
  expect(verifyAttestationResults(verified(provenancePredicateType, digest, predicate), plan, target, rerun)).toBe(1);
  const other = structuredClone(predicate); other.buildDefinition.resolvedDependencies[0]!.digest.gitCommit = 'b'.repeat(40);
  const otherRun = structuredClone(predicate); otherRun.buildDefinition.internalParameters.beetlestance.source.invocationId =
    otherRun.buildDefinition.internalParameters.beetlestance.source.invocationId.replace('/17/', '/18/');
  const otherSigner = structuredClone(predicate); otherSigner.runDetails.metadata.invocationId = otherSigner.runDetails.metadata.invocationId.replace('/901/', '/903/');
  const otherSource = structuredClone(predicate); otherSource.buildDefinition.internalParameters.beetlestance.source.revision = 'b'.repeat(40);
  const otherWorkflow = structuredClone(predicate); otherWorkflow.runDetails.builder.id = 'https://github.com/beetlestance/beetle-lab/.github/workflows/ci.yml@refs/heads/main';
  for (const output of [[], 'nope', verified(provenancePredicateType, digest, other), verified(provenancePredicateType, digest, otherRun),
    verified(provenancePredicateType, digest, otherWorkflow), verified(provenancePredicateType, digest, otherSigner),
    verified(provenancePredicateType, digest, otherSource), verified(provenancePredicateType, plan.images[1]!.index.digest, predicate),
    verified(sbomPredicateType, digest, predicate), [...verified(provenancePredicateType, digest, predicate), ...verified(provenancePredicateType, digest, other)]])
    expect(() => verifyAttestationResults(output, plan, target, release)).toThrow();
  expect(() => verifyAttestationResults(verified(provenancePredicateType, digest, predicate), plan, target, {...release, runId: 902})).toThrow();
  const sbomTarget = verificationTargets(plan).find(row => row.predicateType === sbomPredicateType)!;
  const document = sbom('sha256:' + '7'.repeat(64), plan.revision);
  expect(verifyAttestationResults(verified(sbomPredicateType, sbomTarget.digest, document), plan, sbomTarget, release)).toBe(1);
  expect(() => verifyAttestationResults(verified(sbomPredicateType, sbomTarget.digest, sbom('sha256:' + '7'.repeat(64), 'b'.repeat(40))), plan, sbomTarget, release)).toThrow();
});
