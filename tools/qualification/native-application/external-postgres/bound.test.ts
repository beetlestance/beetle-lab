import { expect, it } from 'vitest';
import { upgradeSchema } from './bound.js';

it('names the upgrade copy as the backend binds it: beetle_ and the operation in 32 hex digits', () => {
  const schema = upgradeSchema('0f8e2a4c-1b3d-4e5f-8a9b-0c1d2e3f4a5b');
  expect(schema).toBe('beetle_0f8e2a4c1b3d4e5f8a9b0c1d2e3f4a5b');
  expect(schema).toMatch(/^beetle_[0-9a-f]{32}$/u);
  // Interpolated into the profile's read-only SQL: anything but a lower-case UUID is refused.
  expect(() => upgradeSchema('0F8E2A4C-1B3D-4E5F-8A9B-0C1D2E3F4A5B')).toThrow();
  expect(() => upgradeSchema('x; DROP SCHEMA public')).toThrow();
});
