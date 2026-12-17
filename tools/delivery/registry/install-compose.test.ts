import {readFileSync} from 'node:fs';
import {expect, it} from 'vitest';
import {installCompose, localImages, releaseCompose, releaseComposeFiles} from './install-compose.js';
import {composeEnvironment} from './value.js';
import type {RegistryPlan} from './value.js';
const roles = ['frontend', 'backend', 'agent', 'installer', 'engine', 'export'] as const;
const plan = {repository: 'ghcr.io/beetlestance/beetle-lab', images: roles.map((role, i) => ({role, index: {digest: `sha256:${'abcdef'[i]!.repeat(64)}`}}))} as unknown as RegistryPlan;
const source = readFileSync('docker-compose.yml', 'utf8');
it('drops source builds and pins every image the source file builds', () => {
  const text = installCompose(source, plan);
  expect(text.slice(text.indexOf('\nname:'))).not.toMatch(/build|beetle-lab-[a-z0-9-]+:|checkout/);
  expect(text.startsWith('# Beetle Lab installation.')).toBe(true);
  for (const line of composeEnvironment(plan).trim().split('\n')) {
    const [variable, image] = line.split('=');
    expect(text).toContain(`image: \${${variable}:-${image}}`);
  }
  // Everything apart from the header, builds and image defaults is the source file unchanged.
  const services = (value: string) => value.slice(value.indexOf('\nservices:'));
  const normalised = services(source).split('\n').filter((line) => !/^ {4}build: /.test(line)).join('\n').replace(/beetle-lab(-k6)?(-[a-z]+)*:\d+\.\d+\.\d+[0-9A-Za-z.-]*/g, 'IMAGE').replace('the checkout', 'the installation directory');
  expect(services(text).replace(/ghcr\.io\/beetlestance\/beetle-lab@sha256:[a-f]{64}/g, 'IMAGE')).toBe(normalised);
});
it('refuses a source file whose shape it does not recognise', () => {
  expect(() => installCompose(source.replace('x-build: &build', 'x-make: &build'), plan)).toThrow();
  expect(() => installCompose(source.replace(localImages.agent, 'agent:dev'), plan)).toThrow();
});
it('pins the recovery and history files without builds', () => {
  for (const name of ['compose.recovery.yml', 'compose.history.yml'] as const) {
    const text = releaseCompose(name, readFileSync(name, 'utf8'), plan);
    expect(text.startsWith('# Beetle Lab maintenance file for this release.')).toBe(true);
    expect(text.slice(text.search(/^[^#]/m))).not.toMatch(/build|beetle-lab-[a-z0-9-]+:/);
    expect(text).toMatch(/\$\{BEETLE_INSTALLER_IMAGE:-ghcr\.io\/beetlestance\/beetle-lab@sha256:d{64}\}/);
  }
  expect(releaseCompose('compose.history.yml', readFileSync('compose.history.yml', 'utf8'), plan)).toContain('BEETLE_FRONTEND_IMAGE:-ghcr.io/beetlestance/beetle-lab@sha256:' + 'a'.repeat(64));
  expect(releaseComposeFiles).toEqual(['docker-compose.yml', 'compose.recovery.yml', 'compose.history.yml', 'compose.stores.yml', 'compose.oidc.yml']);
});
it('ships the stores overlay unchanged below its own header (decision 044)', () => {
  const overlay = readFileSync('compose.stores.yml', 'utf8');
  const text = releaseCompose('compose.stores.yml', overlay, plan);
  expect(text.startsWith('# Beetle Lab overlay for this release')).toBe(true);
  expect(text).toContain('-f docker-compose.yml -f compose.stores.yml');
  expect(text.endsWith(overlay)).toBe(true);
  expect(() => releaseCompose('compose.stores.yml', overlay + '  extra:\n    build: {context: .}\n', plan)).toThrow();
  expect(() => releaseCompose('compose.stores.yml', overlay.replace('services:\n', 'services:\n  other:\n    image: busybox\n'), plan)).toThrow();
});
it('ships the OIDC overlay unchanged below its own header (decision 058)', () => {
  const overlay = readFileSync('compose.oidc.yml', 'utf8');
  const text = releaseCompose('compose.oidc.yml', overlay, plan);
  expect(text.startsWith('# Beetle Lab overlay for this release, for network access')).toBe(true);
  expect(text).toContain('-f docker-compose.yml -f compose.oidc.yml');
  expect(text.endsWith(overlay)).toBe(true);
  expect(() => releaseCompose('compose.oidc.yml', overlay.replace('services:\n', 'services:\n  other:\n    image: busybox\n'), plan)).toThrow();
});
