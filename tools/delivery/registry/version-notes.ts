import { object } from './descriptors.js';
import type { GithubApi } from './github-api.js';
import { GithubDeliveryError } from './github-api.js';
const repo = 'repos/beetlestance/beetle-lab';
const maximumGenerated = 60000;

/**
 * Release body for `vX.Y.Z`: the hand-written CHANGELOG section, then GitHub's generated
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
  return generated ? `${changelog}\n\n${generated}\n` : `${changelog}\n`;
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
