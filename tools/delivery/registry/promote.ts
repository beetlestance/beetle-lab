import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { archiveProducer } from '../producer.js';
import { deliveryDigest, readDeliveryBytes, readDeliveryJson } from '../files.js';
import { readQualifiedRun } from '../github.js';
import { changelogSection, promotionVersion } from '../release-notes.js';
import { versionReleaseBody } from './version-notes.js';
import type { PromotionVersion } from '../release-notes.js';
import { capturePublishedPlan, composeEnvironment, releaseTag } from './value.js';
import { releaseCompose, releaseComposeFiles } from './install-compose.js';
import type { RegistryPlan } from './value.js';
import { object } from './descriptors.js';
import { verifyQualification } from './native-value.js';
import { publicationCredentials } from './context.js';
import { RegistryTool } from './tool.js';
import { preflightPromotion, promoteRegistry, promotionTags, verifyPublishedRegistry } from './remote.js';
import { GithubDelivery, GithubDeliveryError } from './github-api.js';
import type { GithubApi } from './github-api.js';
import { ensureAsset, ensureRelease, publishRelease, readPublishedCandidate, verifyLatestRelease } from './releases.js';
/** The installation assets of the `qualified-SHA-RUN` release (`rewrite-SHA-RUN` before 2.1.0), copied byte for byte. */
const installationAssets = [
  'beetle-lab.env',
  ...releaseComposeFiles,
  'publication.json',
  'anonymous-qualification.json',
];
type Digest = Awaited<ReturnType<typeof deliveryDigest>>;
let phase = 'input';
function argumentsFor(argv: string[]) {
  const [publication, output, executable, extra] = argv;
  if (!publication || !output || !executable || extra || ![publication, output, executable].every(isAbsolute))
    throw Error('Expected published candidate record, new output and pinned registry tool absolute paths');
  return { publication, output, executable };
}
function sourceFile(revision: string, path: string): Buffer {
  try {
    return execFileSync('git', ['show', `${revision}:${path}`], {
      timeout: 15000,
      killSignal: 'SIGKILL',
      maxBuffer: 262144,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    throw Error(`${path} unavailable at the qualified revision`);
  }
}
/** Version and notes come from the exact qualified revision, never from the dispatching checkout. */
export function promotionInput(revision: string): { version: PromotionVersion; notes: string } | null {
  phase = 'version';
  const manifest = object(JSON.parse(sourceFile(revision, 'package.json').toString('utf8')));
  const version = promotionVersion(manifest.version);
  if (!version) return null;
  phase = 'changelog';
  return { version, notes: changelogSection(sourceFile(revision, 'CHANGELOG.md').toString('utf8'), version.version) };
}
/** Anonymous public readback of one candidate asset, bound to GitHub's recorded size and digest. */
async function downloadAsset(tag: string, row: Record<string, unknown>, path: string): Promise<Digest> {
  const size = row.size;
  if (row.state !== 'uploaded' || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > 262144)
    throw Error('Candidate asset bound');
  await archiveProducer({
    executable: 'curl',
    args: [
      '--disable',
      '--silent',
      '--show-error',
      '--fail',
      '--location',
      '--proto',
      '=https',
      '--proto-redir',
      '=https',
      '--max-time',
      '115',
      `https://github.com/beetlestance/beetle-lab/releases/download/${tag}/${String(row.name)}`,
    ],
    destination: path,
    maximumBytes: size,
  });
  const digest = await deliveryDigest(path, size);
  if (digest.bytes !== size || row.digest !== `sha256:${digest.sha256}`) throw Error('Candidate asset changed');
  return digest;
}
/** Copies the finalized candidate's installation assets and rebinds each to the qualified plan. */
async function candidateAssets(api: GithubApi, plan: RegistryPlan, directory: string) {
  const tag = releaseTag(plan);
  const rows = await readPublishedCandidate(api, tag, plan.revision);
  await mkdir(directory, { mode: 0o700 });
  const files: { path: string; digest: Digest }[] = [];
  for (const name of installationAssets) {
    const matches = rows.filter((row) => row.name === name);
    if (matches.length !== 1) throw Error('Candidate installation asset missing or duplicated');
    const path = join(directory, name);
    files.push({ path, digest: await downloadAsset(tag, matches[0]!, path) });
  }
  const bytes = async (name: string) => readDeliveryBytes(join(directory, name));
  if ((await bytes('beetle-lab.env')).toString('utf8') !== composeEnvironment(plan))
    throw Error('Candidate installer environment mismatch');
  for (const name of releaseComposeFiles) {
    const compose = releaseCompose(name, sourceFile(plan.revision, name).toString('utf8'), plan);
    if ((await bytes(name)).toString('utf8') !== compose) throw Error('Candidate Compose file mismatch');
  }
  const record = object(await readDeliveryJson(join(directory, 'publication.json')));
  if (
    record.anonymousQualification !== 'passed' ||
    JSON.stringify(capturePublishedPlan(record)) !== JSON.stringify(plan)
  )
    throw Error('Candidate publication record mismatch');
  const native = object(await readDeliveryJson(join(directory, 'anonymous-qualification.json')));
  verifyQualification(native.amd64, plan, 'amd64');
  verifyQualification(native.arm64, plan, 'arm64');
  return files;
}
async function record(output: string, value: Record<string, unknown>): Promise<void> {
  const body = { format: 'beetle-version-promotion', version: 1, ...value };
  await writeFile(join(output, 'promotion.json'), JSON.stringify(body, null, 2), { flag: 'wx', mode: 0o600 });
}
export async function promoteDelivery(args: ReturnType<typeof argumentsFor>): Promise<void> {
  const credentials = publicationCredentials();
  const plan = capturePublishedPlan(await readDeliveryJson(args.publication));
  phase = 'qualified-source';
  await readQualifiedRun(plan.sourceRunId, plan.revision);
  const input = promotionInput(plan.revision);
  await mkdir(args.output, { mode: 0o700 });
  const identity = { revision: plan.revision, sourceRunId: plan.sourceRunId };
  if (!input) {
    const version = String(object(JSON.parse(sourceFile(plan.revision, 'package.json').toString('utf8'))).version);
    console.log(`Promotion skipped: package version ${version} has a prerelease suffix; only X.Y.Z is promoted.`);
    await record(args.output, {
      status: 'skipped',
      reason: 'prerelease-version',
      packageVersion: version,
      ...identity,
    });
    return;
  }
  const { version, notes } = input;
  const api = new GithubDelivery(args.output);
  phase = 'candidate-release';
  const files = await candidateAssets(api, plan, join(args.output, 'candidate'));
  phase = 'registry-preflight';
  const tool = await RegistryTool.open(args.executable, join(args.output, 'private-tool'), credentials);
  await verifyPublishedRegistry(tool, plan);
  await preflightPromotion(tool, plan, version);
  phase = 'version-release';
  const body = await versionReleaseBody(api, version.tag, plan.revision, notes);
  const release = await ensureRelease(api, version.tag, plan.revision, body, true);
  for (const file of files) await ensureAsset(api, release, file.path, file.digest);
  phase = 'registry-tags';
  // Tags precede publication, so a published release means its floating tags were already set.
  const first = release.draft;
  await promoteRegistry(tool, plan, version, first);
  phase = 'publish-release';
  await publishRelease(api, release);
  if (first) await verifyLatestRelease(api, version.tag);
  const imageTags = plan.images.flatMap((image) => {
    const tags = promotionTags(image, version);
    return (first ? [tags.fixed, ...tags.floating] : [tags.fixed]).map((tag) => ({ tag, digest: image.index.digest }));
  });
  const url = `https://github.com/beetlestance/beetle-lab/releases/tag/${version.tag}`;
  await record(args.output, {
    status: 'promoted',
    tag: version.tag,
    firstPublication: first,
    ...identity,
    url,
    imageTags,
  });
  console.log(JSON.stringify({ status: 'promoted', tag: version.tag, imageTags: imageTags.length }));
}
async function main(): Promise<void> {
  await promoteDelivery(argumentsFor(process.argv.slice(2)));
}
if (process.argv[1]?.endsWith('/promote.ts'))
  main().catch((error: unknown) => {
    // Version and CHANGELOG refusals are fixed local messages; API/tool text stays private.
    const message = (phase === 'version' || phase === 'changelog') && error instanceof Error ? error.message : null;
    const github = error instanceof GithubDeliveryError;
    console.error(
      JSON.stringify({
        status: 'failed',
        phase,
        message,
        code: github ? 'github' : 'operation',
        httpStatus: github ? error.status : null,
      }),
    );
    process.exitCode = 1;
  });
