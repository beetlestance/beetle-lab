import { INPUT_CHUNK_BYTES } from '../../../../ports/inputs.js';
import type { InputContentSink } from '../../../../ports/input-bytes.js';
import type { CapturedInput } from './capture.js';
import { requireState } from './capture.js';
import { PhysicalFile, unlinkVerifiedFile } from '../custody/index.js';
import type { Directories, Roots } from '../custody/index.js';
import { fail } from './job.js';

async function stagedFile(tree: Directories, roots: Roots, input: CapturedInput) {
  const location = await tree.location(roots.stage, { components: input.components, name: input.sha256 }, false);
  return { location, file: await PhysicalFile.open(tree, location, false) };
}
/** The fully staged bytes of a `publishing` input, verified whole before the first byte reaches the sink. */
export async function readStaged(
  tree: Directories,
  roots: Roots,
  input: CapturedInput,
  sink: InputContentSink,
): Promise<void> {
  requireState(input, 'publishing');
  if (input.offset !== input.bytes) fail('invalid_input');
  const { file } = await stagedFile(tree, roots, input);
  if (!file) fail('custody_missing');
  file.requireLinks(1n);
  await file.verifyContent(input);
  for (let position = 0; position < input.bytes;) {
    const bytes = await file.read(position, Math.min(INPUT_CHUNK_BYTES, input.bytes - position));
    await sink.write(bytes);
    tree.owner.check();
    position += bytes.byteLength;
  }
  await file.verify();
}
/** Removes the staged name once the bytes are published elsewhere; an absent file is already done. */
export async function unstage(tree: Directories, roots: Roots, input: CapturedInput): Promise<void> {
  requireState(input, 'publishing');
  const { location, file } = await stagedFile(tree, roots, input);
  if (!file) return;
  file.requireLinks(1n);
  await unlinkVerifiedFile(tree, location, file);
  await tree.sync(location.parent);
  if (await PhysicalFile.open(tree, location, false)) fail('integrity');
}
