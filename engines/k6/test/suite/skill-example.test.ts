import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { apiOperations } from '@beetle/contracts/api';
import { validateAndCompileSuite } from '../../compiler/suite/validation.js';
import { dependencies } from './fixtures.js';

// The agent skill's worked example must stay a config the shipped compiler accepts.
const skill = readFileSync(new URL('../../../../web/integrations/beetle-lab/SKILL.md', import.meta.url), 'utf8');

it('compiles the skill worked example with the shipped k6 compiler', () => {
  const block = /## Worked example[\s\S]*?```json\n([\s\S]*?)\n```/.exec(skill);
  expect(block).not.toBeNull();
  const result = validateAndCompileSuite(JSON.parse(block![1]!), dependencies());
  expect(result.ok ? [] : result.issues).toEqual([]);
});

it('names only implemented public operations', () => {
  const implemented = new Set<string>(apiOperations.filter((row) => row.implementation === 'implemented').map((row) => row.name));
  const cited = new Set([...skill.matchAll(/`((?:list|get|create|open|seal|compare|cancel|patch|delete)[A-Z]\w+)`/g)].map((m) => m[1]!));
  expect(cited.size).toBeGreaterThan(10);
  expect([...cited].filter((name) => !implemented.has(name))).toEqual([]);
});
