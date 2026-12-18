// Renders a release's Compose files from the source files, every image pinned by digest.
//
//   node --import tsx tools/release/compose.ts DIGESTS_JSON OUTPUT_DIR
//
// DIGESTS_JSON maps each role to its multi-architecture index digest (sha256:...). OUTPUT_DIR
// receives docker-compose.yml, the maintenance and overlay files, and beetle-lab.env.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { version } from '../../package.json';

export const candidateRoles = ['frontend', 'backend', 'agent', 'installer', 'engine', 'export'] as const;
export type CandidateRole = (typeof candidateRoles)[number];
const repository = 'ghcr.io/beetlestance/beetle-lab';
type Digests = Readonly<Record<CandidateRole, string>>;
const imageVariables: Readonly<Record<CandidateRole, string>> = {
  frontend: 'BEETLE_FRONTEND_IMAGE',
  backend: 'BEETLE_BACKEND_IMAGE',
  agent: 'BEETLE_AGENT_IMAGE',
  installer: 'BEETLE_INSTALLER_IMAGE',
  engine: 'BEETLE_ENGINE_IMAGE',
  export: 'BEETLE_EXPORT_IMAGE',
};
const pinnedImage = (digests: Digests, role: CandidateRole) => `${repository}@${digests[role]}`;

// Image names the source Compose files build locally, tagged with the root package version;
// the release files pull instead.
export const localImages: Readonly<Record<CandidateRole, string>> = {
  frontend: `beetle-lab-frontend:${version}`,
  backend: `beetle-lab-backend:${version}`,
  agent: `beetle-lab-agent:${version}`,
  installer: `beetle-lab-installer:${version}`,
  engine: `beetle-lab-k6:${version}`,
  export: `beetle-lab-k6-export:${version}`,
};
const installHeader = `# Beetle Lab installation. Every image is pinned to this release by digest and is
# pulled from ghcr.io; no source checkout or build is needed. From this directory run:
#
#   docker compose up -d
#
# then open http://127.0.0.1:4567. beetle-lab.env repeats the same image pins and is
# optional: docker compose --env-file beetle-lab.env up -d
#
# Adjust this file as you need (CPU and memory limits, port, bind address), or use your
# own Compose file. Published images are ghcr.io/beetlestance/beetle-lab:<version>-<role>,
# where <role> is frontend, backend, agent, installer, engine or export (for example
# 2.0.2-backend). Set BEETLE_<ROLE>_IMAGE, for example BEETLE_BACKEND_IMAGE, to choose an
# image without editing the file.
`;
const maintenanceHeader = `# Beetle Lab maintenance file for this release. Images are pinned by digest and pulled
# from ghcr.io; no source checkout or build is needed. Keep it next to the installation's
# docker-compose.yml from the same release.
`;
const overlayPurpose = {
  'compose.stores.yml': 'for a store you run yourself (decision 044)',
  'compose.oidc.yml': 'for network access with OpenID Connect sign-in (decision 058)',
} as const;
type Overlay = keyof typeof overlayPurpose;
const isOverlay = (name: string): name is Overlay => Object.hasOwn(overlayPurpose, name);
const overlayHeader = (name: Overlay) => `# Beetle Lab overlay for this release, ${overlayPurpose[name]}. It
# names no image. Keep it next to the installation's docker-compose.yml from the same release
# and pass both files to every command: docker compose -f docker-compose.yml -f ${name}
`;

/** Compose files a release ships, each generated from the source file of the same name. */
export const releaseComposeFiles = [
  'docker-compose.yml',
  'compose.recovery.yml',
  'compose.history.yml',
  'compose.stores.yml',
  'compose.oidc.yml',
] as const;
export type ReleaseComposeFile = (typeof releaseComposeFiles)[number];
const builds: Readonly<Record<ReleaseComposeFile, number>> = {
  'docker-compose.yml': candidateRoles.length,
  'compose.recovery.yml': 1,
  'compose.history.yml': 2,
  'compose.stores.yml': 0,
  'compose.oidc.yml': 0,
};

function shapeChanged(): never {
  throw Error('Installation Compose source shape changed');
}
function withoutBuildAnchor(lines: string[]): string[] {
  const start = lines.indexOf('x-build: &build');
  if (start < 0) return lines;
  let end = start + 1;
  while (end < lines.length && lines[end]!.startsWith('  ')) end += 1;
  if (lines[end] === '') end += 1;
  return [...lines.slice(0, start), ...lines.slice(end)];
}
function withHeader(name: ReleaseComposeFile, lines: string[]): string[] {
  if (isOverlay(name)) return [...overlayHeader(name).trimEnd().split('\n'), ...lines];
  if (name !== 'docker-compose.yml') return [...maintenanceHeader.trimEnd().split('\n'), ...lines];
  const first = lines.findIndex((line) => !line.startsWith('#'));
  if (first < 1 || !lines[0]!.includes('source installation')) shapeChanged();
  return [...installHeader.trimEnd().split('\n'), ...lines.slice(first)];
}
function pinImages(text: string, digests: Digests): string {
  let pinned = text;
  for (const role of candidateRoles) {
    const variable = imageVariables[role];
    pinned = pinned
      .split(`\${${variable}:-${localImages[role]}}`)
      .join(`\${${variable}:-${pinnedImage(digests, role)}}`);
  }
  return pinned;
}
function verifyRelease(body: string): void {
  if (/build|beetle-lab-[a-z0-9-]+:|checkout/.test(body))
    throw Error('Installation Compose still refers to source builds');
  if (/\$\{BEETLE_[A-Z]+_IMAGE:-(?!ghcr\.io\/beetlestance\/beetle-lab@sha256:[a-f0-9]{64}\})/.test(body))
    throw Error('Installation Compose has an unpinned image');
}

/** A release Compose file: the source file without builds, with every image pinned to the plan. */
export function releaseCompose(name: ReleaseComposeFile, source: string, digests: Digests): string {
  const lines = withoutBuildAnchor(source.split('\n'));
  const buildLine = /^ +build: \{.*\}$/;
  if (lines.filter((line) => buildLine.test(line)).length !== builds[name]) shapeChanged();
  if (lines.some((line) => /^ +build:/.test(line) && !buildLine.test(line))) shapeChanged();
  let body = pinImages(lines.filter((line) => !buildLine.test(line)).join('\n'), digests);
  // An overlay names no image: anything image-like in it is a shape this code does not know.
  if (isOverlay(name) && /^ +image:/m.test(body)) shapeChanged();
  if (name === 'docker-compose.yml') {
    if (!body.includes('Run Compose from the checkout')) shapeChanged();
    body = body.replace('Run Compose from the checkout', 'Run Compose from the installation directory');
  }
  const text = withHeader(name, body.split('\n')).join('\n');
  verifyRelease(text.slice(text.search(/^[^#]/m)));
  return text;
}

function captureDigests(value: unknown): Digests {
  if (!value || typeof value !== 'object') throw Error('Digest map required');
  const row = value as Record<string, unknown>;
  for (const role of candidateRoles)
    if (typeof row[role] !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(row[role]))
      throw Error(`Digest for ${role} invalid`);
  return row as Digests;
}

if (process.argv[1]?.endsWith('compose.ts')) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) throw Error('Usage: compose.ts DIGESTS_JSON OUTPUT_DIR');
  const digests = captureDigests(JSON.parse(await readFile(input, 'utf8')));
  await mkdir(output, { recursive: true });
  for (const name of releaseComposeFiles)
    await writeFile(join(output, name), releaseCompose(name, await readFile(name, 'utf8'), digests));
  const environment = candidateRoles.map((role) => `${imageVariables[role]}=${pinnedImage(digests, role)}`).join('\n');
  await writeFile(join(output, 'beetle-lab.env'), environment + '\n');
  console.log(`Rendered ${releaseComposeFiles.length} Compose files and beetle-lab.env for ${version}.`);
}
