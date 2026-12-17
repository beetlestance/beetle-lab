import { candidateRoles, revisionIdentity } from '../identity.js';
import type { Architecture, CandidateRole } from '../identity.js';
import { captureBundle } from '../bundle.js';
import type { DeliveryBundle } from '../bundle.js';
import { object } from './descriptors.js';
import type { RegistryPlan } from './value.js';

export const provenancePredicateType = 'https://slsa.dev/provenance/v1';
export const sbomPredicateType = 'https://cyclonedx.org/bom';
/** The reusable workflow that signs: its path is the Sigstore certificate's subject. */
export const signerWorkflow = 'beetlestance/beetle-lab/.github/workflows/delivery.yml';
const origin = 'https://github.com/beetlestance/beetle-lab';
const repository = 'beetlestance/beetle-lab';
const branch = 'refs/heads/main';
const releaseWorkflowRef = `${repository}/.github/workflows/release.yml@${branch}`;
const architectures = ['amd64', 'arm64'] as const;
function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw Error('Attestation integer');
  return value;
}
function decimal(value: string | undefined): number {
  if (!value || !/^[1-9]\d{0,15}$/.test(value)) throw Error('Attestation run identity');
  return positive(Number(value));
}

/** The Release run that assembled the role indexes, pushed them and signs. */
export interface PublicationRun {
  readonly runId: number;
  readonly attempt: number;
  readonly sha: string;
  readonly repositoryId: number;
  readonly ownerId: number;
}
export function publicationRun(env: NodeJS.ProcessEnv): PublicationRun {
  if (
    env.GITHUB_ACTIONS !== 'true' ||
    env.GITHUB_REPOSITORY !== repository ||
    env.GITHUB_REF !== branch ||
    env.GITHUB_EVENT_NAME !== 'workflow_run' ||
    env.GITHUB_WORKFLOW_REF !== releaseWorkflowRef ||
    env.RUNNER_ENVIRONMENT !== 'github-hosted'
  )
    throw Error('Release workflow on main required for attestations');
  return {
    runId: decimal(env.GITHUB_RUN_ID),
    attempt: decimal(env.GITHUB_RUN_ATTEMPT),
    sha: revisionIdentity(env.GITHUB_SHA ?? ''),
    repositoryId: decimal(env.GITHUB_REPOSITORY_ID),
    ownerId: decimal(env.GITHUB_REPOSITORY_OWNER_ID),
  };
}

/** The CI run that built the images, from the staged trust proof, bound to the published plan. */
export interface SourceBuild {
  readonly runId: number;
  readonly revision: string;
  readonly repositoryId: number;
  readonly workflowId: number;
  readonly bundles: Readonly<Record<Architecture, DeliveryBundle>>;
}
function stagedBundles(candidates: unknown[], plan: RegistryPlan): Record<Architecture, DeliveryBundle> {
  const bundles = Object.fromEntries(candidates.map(captureBundle).map((row) => [row.architecture, row]));
  for (const architecture of architectures) {
    const bundle = bundles[architecture];
    if (!bundle || bundle.revision !== plan.revision) throw Error('Staged candidate platform missing');
    for (const image of plan.images) {
      const platform = image.platforms.find((row) => row.architecture === architecture)!;
      if (bundle.configs[image.role] !== platform.config) throw Error('Staged config differs from published image');
    }
  }
  return bundles as Record<Architecture, DeliveryBundle>;
}
export function sourceBuild(staged: unknown, plan: RegistryPlan): SourceBuild {
  const record = object(staged);
  const source = object(record.source);
  if (
    record.format !== 'beetle-staged-delivery' ||
    record.version !== 1 ||
    !Array.isArray(record.candidates) ||
    record.candidates.length !== 2 ||
    source.runId !== plan.sourceRunId ||
    source.revision !== plan.revision
  )
    throw Error('Staged source build does not match the publication');
  return {
    runId: plan.sourceRunId,
    revision: plan.revision,
    repositoryId: positive(source.repositoryId),
    workflowId: positive(source.workflowId),
    bundles: stagedBundles(record.candidates as unknown[], plan),
  };
}

function sourceRunUrl(runId: number): string {
  return `${origin}/actions/runs/${runId}/attempts/1`;
}
function releaseRunUrl(release: PublicationRun): string {
  return `${origin}/actions/runs/${release.runId}/attempts/${release.attempt}`;
}
/** The fields GitHub checks against the signing job's OIDC claims: the Release run on main,
 * calling the delivery workflow. GitHub refuses to store a predicate that names another run. */
function signingRun(release: PublicationRun) {
  return {
    externalParameters: { workflow: { ref: branch, repository: origin, path: '.github/workflows/release.yml' } },
    resolvedDependencies: [{ uri: `git+${origin}@${branch}`, digest: { gitCommit: release.sha } }],
    runDetails: {
      builder: { id: `https://github.com/${signerWorkflow}@${branch}` },
      metadata: { invocationId: releaseRunUrl(release) },
    },
  };
}
/** The CI run that built every layer, config and platform manifest at the exact revision. */
function sourceRecord(plan: RegistryPlan) {
  return {
    workflow: '.github/workflows/ci.yml',
    invocationId: sourceRunUrl(plan.sourceRunId),
    revision: plan.revision,
    plan: `qualified-publication-plan-${plan.revision}-${plan.sourceRunId}`,
  };
}
/** SLSA v1 in the shape of GitHub's own workflow provenance. GitHub's fields name the Release run
 * that assembled, pushed and signed the indexes; the CI build it published is recorded beside them. */
export function provenancePredicate(plan: RegistryPlan, source: SourceBuild, release: PublicationRun) {
  const signer = signingRun(release);
  return {
    buildDefinition: {
      buildType: 'https://actions.github.io/buildtypes/workflow/v1',
      externalParameters: signer.externalParameters,
      internalParameters: {
        github: {
          event_name: 'workflow_run',
          repository_id: String(release.repositoryId),
          repository_owner_id: String(release.ownerId),
          runner_environment: 'github-hosted',
        },
        beetlestance: { source: { ...sourceRecord(plan), workflow_id: source.workflowId } },
      },
      resolvedDependencies: signer.resolvedDependencies,
    },
    runDetails: signer.runDetails,
  };
}

function hex(digest: string): string {
  return digest.slice('sha256:'.length);
}
/** Every published digest: six role indexes and their twelve platform manifests. */
export function publishedDigests(plan: RegistryPlan): string[] {
  return plan.images.flatMap((image) => [image.index.digest, ...image.platforms.map((row) => row.digest)]);
}
/** `shasum` format accepted by the attest actions' `subject-checksums`. */
export function subjectChecksums(plan: RegistryPlan): string {
  return publishedDigests(plan)
    .map((digest) => `${hex(digest)}  ${plan.repository}\n`)
    .join('');
}
/** Step outputs: `ROLE-index` and `ROLE-ARCH` digests for the single-subject attest steps. */
export function attestationOutputs(plan: RegistryPlan): string {
  return plan.images
    .flatMap((image) => [
      `${image.role}-index=${image.index.digest}`,
      ...image.platforms.map((row) => `${image.role}-${row.architecture}=${row.digest}`),
    ])
    .map((line) => line + '\n')
    .join('');
}

function property(component: Record<string, unknown>, name: string): unknown[] {
  const properties = component.properties;
  if (!Array.isArray(properties)) return [];
  return properties.filter((row) => object(row).name === name).map((row) => object(row).value);
}
/** A Trivy CycloneDX image SBOM from the CI scan of exactly this role's qualified image. */
export function verifySbom(input: unknown, bundle: DeliveryBundle, role: CandidateRole): void {
  const sbom = object(input);
  const component = object(object(sbom.metadata).component);
  const imageId = bundle.images[role];
  const ids = property(component, 'aquasecurity:trivy:ImageID');
  const revisions = property(component, 'aquasecurity:trivy:Labels:org.opencontainers.image.revision');
  if (
    sbom.bomFormat !== 'CycloneDX' ||
    typeof sbom.specVersion !== 'string' ||
    typeof sbom.serialNumber !== 'string' ||
    component.type !== 'container' ||
    component.name !== imageId ||
    ids.length !== 1 ||
    ids[0] !== imageId ||
    revisions.length !== 1 ||
    revisions[0] !== bundle.revision
  )
    throw Error('SBOM does not describe the qualified image');
}
export function sbomTargets(source: SourceBuild) {
  return architectures.flatMap((architecture) =>
    candidateRoles.map((role) => ({ role, architecture, bundle: source.bundles[architecture] })),
  );
}

/** One `gh attestation verify` call: provenance for every digest, read from the GitHub API and, for
 * the role indexes, again from the registry; a CycloneDX SBOM for every platform manifest. */
export interface VerificationTarget {
  readonly digest: string;
  readonly predicateType: string;
  readonly fromRegistry: boolean;
}
export function verificationTargets(plan: RegistryPlan): VerificationTarget[] {
  const indexes = plan.images.map((image) => image.index.digest);
  const platforms = plan.images.flatMap((image) => image.platforms.map((row) => row.digest));
  return [
    ...[...indexes, ...platforms].map((digest) => ({
      digest,
      predicateType: provenancePredicateType,
      fromRegistry: false,
    })),
    ...indexes.map((digest) => ({ digest, predicateType: provenancePredicateType, fromRegistry: true })),
    ...platforms.map((digest) => ({ digest, predicateType: sbomPredicateType, fromRegistry: false })),
  ];
}
export function verifyArguments(plan: RegistryPlan, target: VerificationTarget): string[] {
  return [
    'attestation',
    'verify',
    `oci://${plan.repository}@${target.digest}`,
    '--hostname',
    'github.com',
    '--repo',
    repository,
    '--signer-workflow',
    signerWorkflow,
    '--source-ref',
    branch,
    '--deny-self-hosted-runners',
    '--predicate-type',
    target.predicateType,
    '--format',
    'json',
    ...(target.fromRegistry ? ['--bundle-from-oci'] : []),
  ];
}

/** Key order is not part of a statement: GitHub returns predicates with their keys sorted. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries.map(([key, entry]) => [key, canonical(entry)]));
}
function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}
function provenanceMatches(predicate: Record<string, unknown>, plan: RegistryPlan, release: PublicationRun): boolean {
  const definition = object(predicate.buildDefinition);
  const details = object(predicate.runDetails);
  const source = object(object(object(definition.internalParameters).beetlestance).source);
  const signer = signingRun(release);
  const expected = sourceRecord(plan);
  return (
    definition.buildType === 'https://actions.github.io/buildtypes/workflow/v1' &&
    equal(definition.externalParameters, signer.externalParameters) &&
    equal(definition.resolvedDependencies, signer.resolvedDependencies) &&
    equal(details.builder, signer.runDetails.builder) &&
    typeof object(details.metadata).invocationId === 'string' &&
    String(object(details.metadata).invocationId).startsWith(`${origin}/actions/runs/${release.runId}/attempts/`) &&
    source.workflow === expected.workflow &&
    source.invocationId === expected.invocationId &&
    source.revision === expected.revision &&
    source.plan === expected.plan
  );
}
function sbomMatches(predicate: Record<string, unknown>, plan: RegistryPlan): boolean {
  const component = object(object(predicate.metadata).component);
  const revisions = property(component, 'aquasecurity:trivy:Labels:org.opencontainers.image.revision');
  return (
    predicate.bomFormat === 'CycloneDX' &&
    component.type === 'container' &&
    property(component, 'aquasecurity:trivy:ImageID').length === 1 &&
    revisions.length === 1 &&
    revisions[0] === plan.revision
  );
}
/** `gh` has already checked signature, transparency log, signer workflow, repository and ref.
 * The predicate is signer-supplied, so every verified statement must also name this exact build. */
export function verifyAttestationResults(
  output: unknown,
  plan: RegistryPlan,
  target: VerificationTarget,
  release: PublicationRun,
): number {
  if (!Array.isArray(output) || output.length < 1 || output.length > 30) throw Error('No verified attestation');
  for (const entry of output) {
    const statement = object(object(object(entry).verificationResult).statement);
    const subjects = statement.subject;
    const predicate = object(statement.predicate);
    if (
      statement.predicateType !== target.predicateType ||
      !Array.isArray(subjects) ||
      !subjects.some((row) => object(object(row).digest).sha256 === hex(target.digest)) ||
      !(target.predicateType === provenancePredicateType
        ? provenanceMatches(predicate, plan, release)
        : sbomMatches(predicate, plan))
    )
      throw Error('Attestation does not name the qualified build');
  }
  return output.length;
}
