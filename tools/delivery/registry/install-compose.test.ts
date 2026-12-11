import {readFileSync} from 'node:fs';
import {expect, it} from 'vitest';
import {installCompose} from './install-compose.js';
import {composeEnvironment} from './value.js';
import type {RegistryPlan} from './value.js';
const roles = ['frontend', 'backend', 'agent', 'installer', 'engine', 'export'] as const;
const plan = {repository: 'ghcr.io/beetlestance/beetle-lab', images: roles.map((role, i) => ({role, index: {digest: `sha256:${'abcdef'[i]!.repeat(64)}`}}))} as unknown as RegistryPlan;
const source = readFileSync('docker-compose.yml', 'utf8');
it('drops source builds and pins every image the source file builds', () => {
  const text = installCompose(source, plan);
  expect(text.slice(text.indexOf('\nname:'))).not.toMatch(/build|:rewrite\b|checkout/);
  expect(text.startsWith('# Beetle Lab installation.')).toBe(true);
  for (const line of composeEnvironment(plan).trim().split('\n')) {
    const [variable, image] = line.split('=');
    expect(text).toContain(`image: \${${variable}:-${image}}`);
  }
  // Everything apart from the header, builds and image defaults is the source file unchanged.
  const services = (value: string) => value.slice(value.indexOf('\nservices:'));
  const normalised = services(source).split('\n').filter((line) => !/^ {4}build: /.test(line)).join('\n').replace(/beetle-lab(-k6)?(-[a-z]+)*:rewrite/g, 'IMAGE').replace('the checkout', 'the installation directory');
  expect(services(text).replace(/ghcr\.io\/beetlestance\/beetle-lab@sha256:[a-f]{64}/g, 'IMAGE')).toBe(normalised);
});
it('refuses a source file whose shape it does not recognise', () => {
  expect(() => installCompose(source.replace('x-build: &build', 'x-make: &build'), plan)).toThrow('shape');
  expect(() => installCompose(source.replace('beetle-lab-agent:rewrite', 'agent:dev'), plan)).toThrow();
});
