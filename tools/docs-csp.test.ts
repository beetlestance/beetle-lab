import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The /docs/ CSP header allows inline scripts only by the hashes the docs build generates.
const nginx = readFileSync('web/container/nginx.conf', 'utf8');
const docsLocation = nginx.slice(nginx.indexOf('location ^~ /docs/ {'), nginx.indexOf('location / {'));
const scriptSources = (block: string) =>
  [...block.matchAll(/script-src ([^;"]*)/g)].map(([, sources]) => (sources ?? '').trim().split(/\s+/));

const generate = (script: string) =>
  execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 10000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

describe('docs content security policy', () => {
  it('never allows unsafe-inline scripts in any nginx policy', () => {
    const policies = scriptSources(nginx);
    expect(policies.length).toBeGreaterThanOrEqual(2);
    for (const sources of policies) expect(sources).not.toContain("'unsafe-inline'");
  });

  it('adds the generated hashes to the /docs/ header and ships them in the image', () => {
    expect(docsLocation).toContain('include /etc/nginx/docs-csp.conf;');
    expect(scriptSources(docsLocation)).toEqual([["'self'", "'wasm-unsafe-eval'", '$docs_script_hashes']]);
    expect(readFileSync('web/Dockerfile', 'utf8')).toContain(
      'COPY --from=docs /build/site/nginx/dist/docs-csp.conf /etc/nginx/docs-csp.conf',
    );
  });

  it('generates a sorted, deduplicated nginx variable from the inline script hashes', () => {
    const output = generate(`
      import { inlineHashes, nginxSnippet } from './site/csp-inline-hashes.mjs';
      const html = '<script>b()</script><script src="/x.js"></script><script is:inline>a()</script><script>b()</script>';
      process.stdout.write(nginxSnippet(inlineHashes(html)));
    `);
    const hash = (body: string) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`;
    const expected = [hash('a()'), hash('b()')].sort().join(' ');
    expect(output).toContain(`set $docs_script_hashes "${expected}";`);
  });

  it('refuses a value that is not a sha256 source', () => {
    expect(() =>
      generate(`import { nginxSnippet } from './site/csp-inline-hashes.mjs'; nginxSnippet(["'unsafe-inline'"]);`),
    ).toThrow(/invalid script hash/);
  });
});
