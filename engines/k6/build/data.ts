import { chmod, open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { CompiledSuite, DataFiles, DeepReadonly } from '../plan/index.js';
import { planBytesWithin } from './serialize.js';

/** Input data up to this much in all stays in the script; k6 would otherwise hold one copy of it per virtual user. */
const inlineBytes = 262_144;
/** Rows repeat their column names and text may need escapes, so the files can exceed the 32 MiB of inputs. */
const maximumDataBytes = 128 * 1_048_576;
const flushChars = 262_144;

type Suite = DeepReadonly<CompiledSuite>;
interface Part {
  readonly kind: 'datasets' | 'bodies';
  readonly index: number;
  /** As it stands in the plan. */
  readonly inline: unknown;
  readonly items: readonly unknown[];
}
function bodyContent(body: Suite['requests'][number]['body']): readonly unknown[] | undefined {
  if (body?.kind !== 'input') return undefined;
  // A text body with placeholders is a template of at most 4096 characters.
  if (body.format === 'text') return 'literal' in body ? [body.literal] : undefined;
  return [body.value];
}
function parts(suite: Suite): Part[] {
  const found: Part[] = suite.datasets.map((dataset, index) => ({
    kind: 'datasets',
    index,
    inline: dataset.rows,
    items: dataset.rows,
  }));
  for (const [index, request] of suite.requests.entries()) {
    const items = bodyContent(request.body);
    if (items) found.push({ kind: 'bodies', index, inline: request.body, items });
  }
  return found;
}
/** Counts every file of one build together. */
class DataWriter {
  private bytes = 0;
  async write(path: string, items: readonly unknown[]): Promise<void> {
    const file = await open(path, 'wx', 0o400);
    try {
      let pending = '[';
      for (const [index, item] of items.entries()) {
        pending += (index ? ',' : '') + JSON.stringify(item);
        if (pending.length < flushChars) continue;
        await this.flush(file, pending);
        pending = '';
      }
      await this.flush(file, pending + ']');
    } finally {
      await file.close();
    }
  }
  private async flush(file: FileHandle, text: string): Promise<void> {
    this.bytes += Buffer.byteLength(text);
    if (this.bytes > maximumDataBytes) throw new Error('script_limit');
    await file.writeFile(text);
  }
}
function withoutData(suite: Suite, files: DataFiles): Suite {
  return {
    ...suite,
    datasets: suite.datasets.map((dataset, index) =>
      files.datasets[index] === undefined ? dataset : { ...dataset, rows: [] },
    ),
    requests: suite.requests.map((request, index): Suite['requests'][number] => {
      if (files.bodies[index] === undefined || request.body?.kind !== 'input') return request;
      const { kind, format, input } = request.body;
      return { ...request, body: { kind, format, input } as NonNullable<typeof request.body> };
    }),
  };
}
/**
 * Moves large datasets and request bodies out of the plan into files that all virtual users share. The directory is the
 * engine's own input folder: it is not an output, so the data costs the run no output budget and is never collected.
 */
export async function separateData(suite: Suite, directory: string): Promise<{ suite: Suite; files?: DataFiles }> {
  let room = inlineBytes;
  const large = parts(suite).filter((part) => {
    const bytes = planBytesWithin(part.inline, room);
    room -= bytes ?? 0;
    return bytes === undefined;
  });
  if (!large.length) return { suite };
  const files = { datasets: {} as Record<string, string>, bodies: {} as Record<string, string> };
  const writer = new DataWriter();
  // Inputs are sealed read-only once they are checked; this is the same owner.
  await chmod(directory, 0o700);
  try {
    for (const { kind, index, items } of large) {
      const path = join(directory, `data-${kind}-${index}.json`);
      await writer.write(path, items);
      files[kind][index] = path;
    }
  } finally {
    await chmod(directory, 0o500);
  }
  return { suite: withoutData(suite, files), files };
}
