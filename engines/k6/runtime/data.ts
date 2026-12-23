import { SharedArray } from 'k6/data';
import type { BodyPlan, CompiledSuite, DataFiles, DeepReadonly, RequestPlan, Row } from '../plan/index.js';

/** One copy for all virtual users: k6 keeps each element as text and hands out a parsed copy per read. */
function shared<T>(path: string): SharedArray<T> {
  return new SharedArray<T>(path, () => JSON.parse(open(path)) as T[]);
}
function lazyBody(body: DeepReadonly<BodyPlan>, path: string): DeepReadonly<BodyPlan> {
  const content = shared<unknown>(path);
  const key = body.kind === 'input' && body.format === 'text' ? 'literal' : 'value';
  return Object.defineProperty({ ...body }, key, { enumerable: true, get: () => content[0] });
}
/** Init context only. Puts back the rows and bodies the builder left out of the script. */
export function attachData(suite: DeepReadonly<CompiledSuite>, files: DataFiles): DeepReadonly<CompiledSuite> {
  return {
    ...suite,
    datasets: suite.datasets.map((dataset, index) => {
      const path = files.datasets[index];
      return path === undefined ? dataset : { ...dataset, rows: shared<Row>(path) };
    }),
    requests: suite.requests.map((request, index): DeepReadonly<RequestPlan> => {
      const path = files.bodies[index];
      return path === undefined || !request.body ? request : { ...request, body: lazyBody(request.body, path) };
    }),
  };
}
