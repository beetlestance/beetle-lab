import { candidateRoles } from '../identity.js';
import type { CandidateRole } from '../identity.js';
import { imageVariables, pinnedImage } from './value.js';
import type { RegistryPlan } from './value.js';

// Image names the source Compose file builds locally; the release file pulls instead.
const localImages: Readonly<Record<CandidateRole, string>> = {
  frontend: 'beetle-lab-frontend:rewrite',
  backend: 'beetle-lab-backend:rewrite',
  agent: 'beetle-lab-agent:rewrite',
  installer: 'beetle-lab-installer:rewrite',
  engine: 'beetle-lab-k6:rewrite',
  export: 'beetle-lab-k6-export:rewrite',
};
const header = `# Beetle Lab installation. Every image is pinned to this release by digest and is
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

function replaceAll(text: string, from: string, to: string, minimum = 1): string {
  const parts = text.split(from);
  if (parts.length - 1 < minimum) throw Error('Installation Compose source shape changed');
  return parts.join(to);
}
function withoutBuildAnchor(lines: string[]): string[] {
  const start = lines.indexOf('x-build: &build');
  if (start < 0) throw Error('Installation Compose source shape changed');
  let end = start + 1;
  while (end < lines.length && lines[end]!.startsWith('  ')) end += 1;
  if (lines[end] === '') end += 1;
  return [...lines.slice(0, start), ...lines.slice(end)];
}
function withoutSourceHeader(lines: string[]): string[] {
  const first = lines.findIndex((line) => !line.startsWith('#'));
  if (first < 1 || !lines[0]!.includes('source installation')) throw Error('Installation Compose source shape changed');
  return lines.slice(first);
}

/** The release's Compose file: the source file without builds, with images pinned to the plan. */
export function installCompose(source: string, plan: RegistryPlan): string {
  let lines = withoutSourceHeader(source.split('\n'));
  lines = withoutBuildAnchor(lines);
  const builds = lines.filter((line) => /^ {4}build: \{<<: \*build, .*\}$/.test(line)).length;
  if (builds !== candidateRoles.length) throw Error('Installation Compose source shape changed');
  let text = lines.filter((line) => !/^ {4}build: /.test(line)).join('\n');
  for (const role of candidateRoles) {
    const variable = imageVariables[role];
    text = replaceAll(text, `\${${variable}:-${localImages[role]}}`, `\${${variable}:-${pinnedImage(plan, role)}}`);
  }
  text = replaceAll(text, 'Run Compose from the checkout', 'Run Compose from the installation directory');
  if (/build|:rewrite\b|checkout/.test(text)) throw Error('Installation Compose still refers to source builds');
  if (/\$\{BEETLE_[A-Z]+_IMAGE:-(?!ghcr\.io\/beetlestance\/beetle-lab@sha256:[a-f0-9]{64}\})/.test(text))
    throw Error('Installation Compose has an unpinned image');
  return header + text;
}
