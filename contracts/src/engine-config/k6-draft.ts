import { encodeJson } from '../json.js';
import { createK6DraftRegistry } from './k6-draft-registry.js';

let validators: ReturnType<typeof createK6DraftRegistry>['validators'] | undefined;
const bundledValidators = () => (validators ??= createK6DraftRegistry().validators);
/** Editor structural checks from the engine's language-neutral schemas. Does not qualify an installed engine or compile a suite. */
export function validateK6DraftPart(part: 'dataset' | 'secret' | 'scalar', value: unknown): boolean {
  try {
    const input: unknown = JSON.parse(encodeJson(value, 1_048_576));
    return bundledValidators()[part](input) === true;
  } catch {
    return false;
  }
}
