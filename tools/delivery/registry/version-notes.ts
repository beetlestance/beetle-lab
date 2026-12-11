import { object } from './descriptors.js';
import type { GithubApi } from './github-api.js';
import { GithubDeliveryError } from './github-api.js';
const repo = 'repos/beetlestance/beetle-lab';
const maximumGenerated = 60000;
function installSection(tag: string): string {
  const version = tag.replace(/^v/, '');
  return (
    '### Install\n\n' +
    'Download `docker-compose.yml` from the assets below into an empty directory, run ' +
    '`docker compose up -d` and open http://127.0.0.1:4567. No source checkout is needed.\n\n' +
    'To use your own Compose file (for example with more CPU or memory), point it at ' +
    `\`ghcr.io/beetlestance/beetle-lab:${version}-<role>\`, where \`<role>\` is frontend, backend, ` +
    'agent, installer, engine or export.'
  );
}

/**
 * Release body for `vX.Y.Z`: the hand-written CHANGELOG section, install steps, then GitHub's generated
 * "What's Changed" notes (merged pull requests, new contributors, full-changelog link)
 * since the previous release. A release that already exists keeps its stored body, which
 * must still begin with the CHANGELOG section; generated text is never regenerated.
 */
export async function versionReleaseBody(api: GithubApi, tag: string, revision: string, notes: string) {
  const changelog = notes.trim();
  const current = await api.request('GET', `${repo}/releases/tags/${tag}`);
  if (current.status === 200 && !current.nextPage) return storedBody(current.value, changelog);
  if (current.status !== 404) throw new GithubDeliveryError(current.status);
  const generated = await generatedNotes(api, tag, revision);
  const body = `${changelog}\n\n${installSection(tag)}`;
  return generated ? `${body}\n\n${generated}\n` : `${body}\n`;
}
function storedBody(value: unknown, changelog: string): string {
  const stored = object(value).body;
  const body = typeof stored === 'string' ? stored.replaceAll('\r\n', '\n') : '';
  if (!body.trim().startsWith(changelog)) throw Error('Versioned release conflict');
  return body;
}
async function generatedNotes(api: GithubApi, tag: string, revision: string): Promise<string> {
  const reply = await api.request('POST', `${repo}/releases/generate-notes`, {
    tag_name: tag,
    target_commitish: revision,
  });
  if (reply.status !== 200 || reply.nextPage) throw new GithubDeliveryError(reply.status);
  const generated = object(reply.value).body;
  if (typeof generated !== 'string' || generated.length > maximumGenerated)
    throw Error('Generated release notes invalid');
  return generated.trim();
}
