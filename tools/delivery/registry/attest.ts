import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { appendFile, mkdir, open, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { readDeliveryJson } from '../files.js';
import { capturePublishedPlan } from './value.js';
import type { RegistryPlan } from './value.js';
import {
  attestationOutputs,
  provenancePredicate,
  publicationRun,
  sbomTargets,
  sourceBuild,
  subjectChecksums,
  verificationTargets,
  verifyArguments,
  verifyAttestationResults,
  verifySbom,
} from './attestation.js';
const execute = promisify(execFile);
const maximumSbomBytes = 16 * 1024 ** 2;
/** Bounded regular leaf (the attest action's own SBOM limit); no symlinks or hard links. */
async function readSbom(path: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > maximumSbomBytes)
      throw Error('SBOM size bound');
    const buffer = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(buffer, 0, info.size, 0);
    if (bytesRead !== info.size) throw Error('SBOM changed while reading');
    return buffer;
  } finally {
    await file.close();
  }
}
/** Writes the predicate, subject list and SBOMs the attest steps sign, from the closed
 * `publication.json` (written only after full registry readback) and the staged CI proof. */
async function prepare(staging: string, published: string, output: string): Promise<void> {
  const plan = capturePublishedPlan(await readDeliveryJson(join(published, 'publication.json')));
  const release = publicationRun(process.env);
  const source = sourceBuild(await readDeliveryJson(join(staging, 'staged.json')), plan);
  const outputs = process.env.GITHUB_OUTPUT;
  if (!outputs || !isAbsolute(outputs)) throw Error('Step output file required');
  await mkdir(output, { mode: 0o700 });
  await mkdir(join(output, 'sbom'), { mode: 0o700 });
  for (const { role, architecture, bundle } of sbomTargets(source)) {
    const bytes = await readSbom(join(staging, architecture, 'supply-chain', `${role}.cdx.json`));
    verifySbom(JSON.parse(bytes.toString('utf8')), bundle, role);
    await writeFile(join(output, 'sbom', `${role}-${architecture}.cdx.json`), bytes, { flag: 'wx', mode: 0o600 });
  }
  const predicate = provenancePredicate(plan, source, release);
  await writeFile(join(output, 'provenance.json'), JSON.stringify(predicate, null, 2), { flag: 'wx', mode: 0o600 });
  await writeFile(join(output, 'subjects.txt'), subjectChecksums(plan), { flag: 'wx', mode: 0o600 });
  await appendFile(outputs, attestationOutputs(plan));
  console.log(JSON.stringify({ revision: plan.revision, sourceRunId: plan.sourceRunId, subjects: 18, sboms: 12 }));
}
async function verify(publication: string): Promise<void> {
  const plan: RegistryPlan = capturePublishedPlan(await readDeliveryJson(publication));
  const release = publicationRun(process.env);
  let verified = 0;
  for (const target of verificationTargets(plan)) {
    let stdout: string;
    try {
      ({ stdout } = await execute('gh', verifyArguments(plan, target), {
        timeout: 120000,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024 ** 2,
        encoding: 'utf8',
        windowsHide: true,
      }));
    } catch {
      throw Error(`No verified ${target.predicateType} attestation for ${target.digest}`);
    }
    verified += verifyAttestationResults(JSON.parse(stdout) as unknown, plan, target, release);
  }
  console.log(JSON.stringify({ revision: plan.revision, digests: 18, checks: 36, attestations: verified }));
}
async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!rest.every((path) => isAbsolute(path) && path.length <= 4096)) throw Error('Absolute paths required');
  if (command === 'prepare' && rest.length === 3) return prepare(rest[0]!, rest[1]!, rest[2]!);
  if (command === 'verify' && rest.length === 1) return verify(rest[0]!);
  throw Error('Expected: prepare STAGED PUBLISHED NEW_OUTPUT | verify PUBLICATION');
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Image attestation failed');
  process.exitCode = 1;
});
