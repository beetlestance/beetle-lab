import {expect, it} from 'vitest';
import {changelogSection, promotionVersion} from './release-notes.js';

const changelog = [
  '# Changelog', '', 'Intro text.', '',
  '## 2.1.0 — 2027-02-01', '', '- Later work.', '',
  '## 2.0.0 — 2026-12-11', '', '### Added', '', '- Normal versioned releases.', '',
  '## 2.0.0-rc.1', '', '- Release candidate.', '',
  '## 1.9.0', '', '- Final section.', '',
].join('\n');

it('extracts a dated section up to the next level-two heading, keeping subheadings', () => {
  expect(changelogSection(changelog, '2.0.0')).toBe('### Added\n\n- Normal versioned releases.\n');
  expect(changelogSection(changelog, '2.1.0')).toBe('- Later work.\n');
});
it('extracts the last section in the file', () => {
  expect(changelogSection(changelog, '1.9.0')).toBe('- Final section.\n');
  expect(changelogSection('## 3.0.0\r\nWindows line endings', '3.0.0')).toBe('Windows line endings\n');
});
it('refuses a missing section without matching prefixes or prerelease headings', () => {
  expect(() => changelogSection(changelog, '2.2.0')).toThrow('missing');
  expect(() => changelogSection('## 2.0.01\n- wrong\n## 2.0.0-dev\n- wrong', '2.0.0')).toThrow('missing');
  expect(() => changelogSection('### 2.0.0\n- too deep', '2.0.0')).toThrow('missing');
  expect(() => changelogSection('## 2x0x0\n- regex', '2.0.0')).toThrow('missing');
});
it('refuses an empty, whitespace-only or duplicated section', () => {
  expect(() => changelogSection('## 2.0.0 — 2026-12-11\n\n   \n## 1.0.0\n- old', '2.0.0')).toThrow('empty');
  expect(() => changelogSection('## 2.0.0', '2.0.0')).toThrow('empty');
  expect(() => changelogSection('## 2.0.0\n- a\n## 2.0.0\n- b', '2.0.0')).toThrow('duplicated');
  expect(() => changelogSection(`## 2.0.0\n${'x'.repeat(60001)}`, '2.0.0')).toThrow('too large');
});
it('promotes only plain semver and skips prerelease versions', () => {
  expect(promotionVersion('2.0.0')).toEqual({version: '2.0.0', line: '2.0', tag: 'v2.0.0'});
  expect(promotionVersion('10.12.3')).toEqual({version: '10.12.3', line: '10.12', tag: 'v10.12.3'});
  expect(promotionVersion('2.1.0-dev')).toBeNull();
  expect(promotionVersion('2.0.0-rc.1')).toBeNull();
  for (const invalid of ['2.0', 'v2.0.0', '02.0.0', '2.0.0+build', '2.0.0-', ' 2.0.0', 2, undefined])
    expect(() => promotionVersion(invalid)).toThrow();
  expect(() => changelogSection('## 2.1.0-dev\n- x', '2.1.0-dev')).toThrow('Plain release version');
});
