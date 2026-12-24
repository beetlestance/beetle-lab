import { clip } from '../types.js';
import type { CombineProblem, CombineSource, Difference, NeededFile } from './types.js';

const PROBLEMS = 32;
const DIFFERENCES = 128;
const FILES = 64;
const VALUE_SHOWN = 256;

/** Everything a combination has to say, held to the sizes the reply carries. */
export class Report {
  readonly problems: CombineProblem[] = [];
  readonly differences: Difference[] = [];
  readonly files: NeededFile[] = [];
  total = 0;
  constructor(readonly sources: readonly CombineSource[]) {}

  problem(code: string, path: string, message: string): void {
    const found = { code, path: clip(path, 256), message: clip(message, 300) };
    const repeated = this.problems.some((item) => item.message === found.message && item.path === found.path);
    if (!repeated && this.problems.length < PROBLEMS) this.problems.push(found);
  }
  difference(found: Difference): void {
    this.total++;
    if (this.differences.length >= DIFFERENCES) return;
    const values = found.values?.map((item) => ({ ...item, value: clip(item.value, VALUE_SHOWN) }));
    this.differences.push({ ...found, field: clip(found.field, 256), ...(values ? { values } : {}) });
  }
  file(found: NeededFile): void {
    const same = (item: NeededFile) => item.environmentId === found.environmentId && item.sha256 === found.sha256;
    if (this.files.length < FILES && !this.files.some(same)) this.files.push(found);
  }
  environmentIds(sources: readonly number[]): string[] {
    return sources.map((index) => this.sources[index]!.environment.id);
  }
  names(sources: readonly number[]): string {
    return sources.map((index) => this.sources[index]!.environment.name).join(', ');
  }
}
