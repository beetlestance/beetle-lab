import {expect, it} from 'vitest';
import {publicationFixture} from './fixture.js';
import {captureRegistryPlan, planPrefix, recordPrefix, releaseTag} from './value.js';
it('writes qualified records and binds every tag and the sources URL to one prefix', () => {
  const {plan} = publicationFixture(); expect(recordPrefix).toBe('qualified');
  expect(captureRegistryPlan(plan)).toEqual(plan); expect(planPrefix(plan)).toBe('qualified');
  expect(releaseTag(plan)).toBe(`qualified-${plan.revision}-17`);
  expect(releaseTag(plan, true)).toBe(`qualified-sources-${plan.revision}-17`);
});
it('still reads plans published under the pre-2.1.0 rewrite prefix', () => {
  const {plan} = publicationFixture('rewrite'); const captured = captureRegistryPlan(plan);
  expect(captured).toEqual(plan); expect(planPrefix(captured)).toBe('rewrite');
  expect(releaseTag(captured)).toBe(`rewrite-${plan.revision}-17`);
  expect(releaseTag(captured, true)).toBe(`rewrite-sources-${plan.revision}-17`);
  expect(plan.sources.url).toContain(`/download/${releaseTag(captured, true)}/`);
});
it('refuses plans that mix record prefixes or use an unknown one', () => {
  const current = publicationFixture().plan; const legacy = publicationFixture('rewrite').plan;
  const mixedTags = {...current, images: current.images.map((image, index) => index === 0 ? legacy.images[0]! : image)};
  const mixedSources = {...current, sources: legacy.sources};
  const unknown = {...current, images: current.images.map(image => ({...image, tag: image.tag.replace('qualified-', 'other-')}))};
  for (const plan of [mixedTags, mixedSources, unknown]) expect(() => captureRegistryPlan(plan)).toThrow();
  expect(() => planPrefix(mixedTags)).toThrow();
});
