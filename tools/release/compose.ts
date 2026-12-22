// Renders a release's Compose files from the source files, every image pinned by digest.
//
//   node --import tsx tools/release/compose.ts DIGESTS_JSON OUTPUT_DIR
//
// DIGESTS_JSON maps each role to its multi-architecture index digest (sha256:...). OUTPUT_DIR
// receives docker-compose.yml, env.example (the sample settings) and, for remote agents (decision
// 078), compose.agent.yml for an agent host and compose.agents.yml, the backend's override.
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
const installHeader = `# Beetle Lab installation. Every image is pinned to this release by digest and pulled from
# ghcr.io; no source checkout or build is needed. From this directory run:
#
#   docker compose up -d
#
# then open http://127.0.0.1:4567. Settings come from .env next to this file (copy env.example
# to .env); every one has a default. Maintenance services start only when named:
#   docker compose run --rm recovery ...   (backup check, restore, verify)
#   docker compose run --rm backup ...     (cold physical backup; needs the Docker socket)
#   docker compose up -d history           (read-only viewer of a restored backup)
#
# Published images are ghcr.io/beetlestance/beetle-lab:<version>-<role>, where <role> is
# frontend, backend, agent, installer, engine or export. Set BEETLE_<ROLE>_IMAGE, for example
# BEETLE_BACKEND_IMAGE, to choose another image without editing this file.
`;

const agentHeader = `# A Beetle Lab remote agent: another host that runs load engines for one backend of this release.
# The join dialog (Settings, Agents) gives the lines for .env next to this file; add the backend's
# BEETLE_S3_* store settings, then run: docker compose -f compose.agent.yml up -d
`;

function withoutBuildAnchor(lines: string[]): string[] {
  const start = lines.indexOf('x-build: &build');
  if (start < 0) return lines;
  let end = start + 1;
  while (end < lines.length && lines[end]!.startsWith('  ')) end += 1;
  if (lines[end] === '') end += 1;
  return [...lines.slice(0, start), ...lines.slice(end)];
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

/** The release Compose file: the source file without builds, with every image pinned by digest. */
export function releaseCompose(source: string, digests: Digests, header: string = installHeader): string {
  const lines = withoutBuildAnchor(source.split('\n'));
  if (lines.some((line) => /^ +build:/.test(line) && !/^ +build: \{.*\}$/.test(line)))
    throw Error('Installation Compose source shape changed');
  const body = pinImages(lines.filter((line) => !/^ +build: \{.*\}$/.test(line)).join('\n'), digests)
    .replace('Run Compose from the checkout', 'Run Compose from the installation directory')
    .replace(/^(#[^\n]*\n)+/, '');
  verifyRelease(body);
  return header + body;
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
  await writeFile(
    join(output, 'docker-compose.yml'),
    releaseCompose(await readFile('docker-compose.yml', 'utf8'), digests),
  );
  // GitHub renames release assets that start with a dot, so the sample ships as env.example.
  await writeFile(join(output, 'env.example'), await readFile('.env.example', 'utf8'));
  await writeFile(
    join(output, 'compose.agent.yml'),
    releaseCompose(await readFile('compose.agent.yml', 'utf8'), digests, agentHeader),
  );
  await writeFile(join(output, 'compose.agents.yml'), await readFile('compose.agents.yml', 'utf8'));
  console.log(`Rendered the Compose files and env.example for ${version}.`);
}
