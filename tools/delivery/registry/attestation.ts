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
}
export function publicationRun(env: NodeJS.ProcessEnv): PublicationRun {
  if (
    env.GITHUB_ACTIONS !== 'true' ||
    env.GITHUB_REPOSITORY !== repository ||
    env.GITHUB_REF !== branch ||
    env.GITHUB_EVENT_NAME !== 'workflow_run' ||
    env.GITHUB_WORKFLOW_REF !== releaseWorkflowRef
  )
    throw Error('Release workflow on main required for attestations');
  return {
    runId: decimal(env.GITHUB_RUN_ID),
    attempt: decimal(env.GITHUB_RUN_ATTEMPT),
    sha: revisionIdentity(env.GITHUB_SHA ?? ''),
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
/** SLSA v1 in the shape of GitHub's own workflow provenance, naming the CI build rather than
 * the Release run: CI built every layer, config and platform manifest at the exact revision.
 * The Release run that assembled and pushed the indexes is recorded beside it. */
export function provenancePredicate(plan: RegistryPlan, source: SourceBuild, release: PublicationRun) {
  return {
    buildDefinition: {
      buildType: 'https://actions.github.io/buildtypes/workflow/v1',
      externalParameters: { workflow: { ref: branch, repository: origin, path: '.github/workflows/ci.yml' } },
      internalParameters: {
        github: { event_name: 'push', repository_id: String(source.repositoryId), workflow_id: source.workflowId },
        beetlestance: {
          publication: {
            workflow: '.github/workflows/release.yml',
            invocationId: `${origin}/actions/runs/${release.runId}/attempts/${release.attempt}`,
            sha: release.sha,
            plan: `qualified-publication-plan-${plan.revision}-${plan.sourceRunId}`,
          },
        },
      },
      resolvedDependencies: [{ uri: `git+${origin}@${branch}`, digest: { gitCommit: plan.revision } }],
    },
    runDetails: {
      builder: { id: `${origin}/.github/workflows/ci.yml@${branch}` },
      metadata: { invocationId: sourceRunUrl(plan.sourceRunId) },
    },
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

function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
function provenanceMatches(predicate: Record<string, unknown>, plan: RegistryPlan, release: PublicationRun): boolean {
  const definition = object(predicate.buildDefinition);
  const details = object(predicate.runDetails);
  const publication = object(object(object(definition.internalParameters).beetlestance).publication);
  return (
    definition.buildType === 'https://actions.github.io/buildtypes/workflow/v1' &&
    equal(definition.externalParameters, {
      workflow: { ref: branch, repository: origin, path: '.github/workflows/ci.yml' },
    }) &&
    equal(definition.resolvedDependencies, [
      { uri: `git+${origin}@${branch}`, digest: { gitCommit: plan.revision } },
    ]) &&
    equal(details.builder, { id: `${origin}/.github/workflows/ci.yml@${branch}` }) &&
    equal(details.metadata, { invocationId: sourceRunUrl(plan.sourceRunId) }) &&
    publication.workflow === '.github/workflows/release.yml' &&
    typeof publication.invocationId === 'string' &&
    publication.invocationId.startsWith(`${origin}/actions/runs/${release.runId}/attempts/`) &&
    publication.sha === release.sha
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
