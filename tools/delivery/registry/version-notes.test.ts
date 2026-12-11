import {expect, it} from 'vitest';
import {versionReleaseBody} from './version-notes.js';
import type {GithubApi, GithubReply} from './github-api.js';
const revision = 'a'.repeat(40);
const reply = (status: number, value: unknown): GithubReply => ({status, value, nextPage: false});
function api(existing: string | null, generated = "## What's Changed\n* Fix by @someone in #12") {
  const calls: string[] = [];
  const value: GithubApi = {
    request: async (method, path, body) => {
      calls.push(`${method} ${path}`);
      if (method === 'POST') {expect(body).toEqual({tag_name: 'v2.0.1', target_commitish: revision}); return reply(200, {name: 'v2.0.1', body: generated});}
      return existing === null ? reply(404, {}) : reply(200, {body: existing});
    },
    upload: async () => undefined,
  };
  return {value, calls};
}
it('appends GitHub generated notes below the CHANGELOG section for a new release', async () => {
  const f = api(null);
  const body = await versionReleaseBody(f.value, 'v2.0.1', revision, 'Highlights\n');
  expect(body.startsWith('Highlights\n\n### Install\n')).toBe(true);
  expect(body).toContain('`docker compose up -d`');
  expect(body).toContain('ghcr.io/beetlestance/beetle-lab:2.0.1-<role>');
  expect(body.endsWith("\n\n## What's Changed\n* Fix by @someone in #12\n")).toBe(true);
  expect(f.calls).toEqual(['GET repos/beetlestance/beetle-lab/releases/tags/v2.0.1', 'POST repos/beetlestance/beetle-lab/releases/generate-notes']);
});
it('keeps an existing body that starts with the section and refuses one that does not', async () => {
  const kept = api('Highlights\r\n\r\nGenerated earlier');
  expect(await versionReleaseBody(kept.value, 'v2.0.1', revision, 'Highlights\n')).toBe('Highlights\n\nGenerated earlier');
  expect(kept.calls).toHaveLength(1);
  await expect(versionReleaseBody(api('Other notes').value, 'v2.0.1', revision, 'Highlights\n')).rejects.toThrow('conflict');
});
