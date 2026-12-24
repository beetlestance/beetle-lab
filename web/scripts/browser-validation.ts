import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { standaloneValidators } from '../../contracts/scripts/standalone.js';
import type { Plugin } from 'vite';
import { createApiRegistry } from '../../contracts/src/api/validator-registry.js';
import { createRunnerRegistry } from '../../contracts/src/validator-registry.js';
import { createK6DraftRegistry } from '../../contracts/src/engine-config/k6-draft-registry.js';

type Lane = 'api' | 'runner' | 'draft';
const prefix = '\0beetle-static-validator:';
const root = fileURLToPath(new URL('../../contracts/', import.meta.url));
const maximumCodeBytes = 8_388_608;

const registries = {
  api: () => createApiRegistry(true),
  runner: () => createRunnerRegistry(true),
  draft: () => createK6DraftRegistry(true),
};

/** Compile only shipped trusted schemas; generated runtime has no schema compiler. */
export function compileBrowserValidators(lane: Lane, format: 'esm' | 'cjs' = 'esm'): string {
  const registry = registries[lane]();
  const source = standaloneValidators(registry.ajv, registry.references);
  if (Buffer.byteLength(source) > maximumCodeBytes) throw new Error('Browser validator source limit');
  const result = buildSync({
    stdin: { contents: source, sourcefile: 'validators.cjs', resolveDir: root },
    bundle: true,
    platform: 'browser',
    target: 'es2023',
    format,
    write: false,
    minify: true,
  });
  const output = result.outputFiles[0]?.text;
  if (!output || Buffer.byteLength(output) > maximumCodeBytes) throw new Error('Browser validator bundle limit');
  return output;
}
function adapter(lane: Lane): string {
  if (lane === 'draft')
    return `import validators from "${prefix}draft-code"; export function createK6DraftRegistry(){return {validators};}`;
  if (lane === 'api')
    return `import validators from "${prefix}api-code"; export function createApiRegistry(){return {validators};}`;
  return `import all from "${prefix}runner-code"; const primitives={uuid:all.primitive_uuid,cursor:all.primitive_cursor,secretReference:all.primitive_secretReference,artifact:all.primitive_artifact}; const validators={...all}; for(const name of Object.keys(primitives)) delete validators['primitive_'+name]; export function createRunnerRegistry(){return {validators,primitives};}`;
}
/** Which module each lane stands in for, and who imports it. */
const replaced = (
  [
    ['api', '../../contracts/src/api/validate.ts', './validator-registry.js'],
    ['runner', '../../contracts/src/validate.ts', './validator-registry.js'],
    ['draft', '../../contracts/src/engine-config/k6-draft.ts', './k6-draft-registry.js'],
  ] as const
).map(([lane, importer, source]) => ({ lane, source, importer: fileURLToPath(new URL(importer, import.meta.url)) }));

export function browserValidation(): Plugin {
  const modules = new Map<string, string>();
  return {
    name: 'beetle-static-validation',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source.startsWith(prefix)) return source;
      const found = replaced.find((item) => item.source === source && item.importer === importer);
      return found ? prefix + found.lane : null;
    },
    load(id) {
      if (!id.startsWith(prefix)) return null;
      const lane = replaced.find((item) => id === prefix + item.lane)?.lane;
      if (lane) return adapter(lane);
      const code = replaced.find((item) => id === `${prefix}${item.lane}-code`)?.lane;
      if (!code) return null;
      if (!modules.has(id)) modules.set(id, compileBrowserValidators(code));
      return modules.get(id)!;
    },
  };
}
