import { SharedArray } from 'k6/data';
import type { BodyPlan, CompiledSuite, DataFiles, DeepReadonly, RequestPlan, Row } from '../plan/index.js';

/** Rows: one copy for all virtual users. k6 keeps each as text and hands out a parsed copy per read. */
function sharedRows(path: string): SharedArray<Row> {
  return new SharedArray<Row>(path, () => JSON.parse(open(path)) as Row[]);
}
/** Bodies: one copy per virtual user. Shared, the whole body would be parsed again for every request. */
function withContent(body: DeepReadonly<BodyPlan>, path: string): DeepReadonly<BodyPlan> {
  const [content] = JSON.parse(open(path)) as [unknown];
  const key = body.kind === 'input' && body.format === 'text' ? 'literal' : 'value';
  return { ...body, [key]: content } as DeepReadonly<BodyPlan>;
}
/** Init context only. Puts back the rows and bodies the builder left out of the script. */
export function attachData(suite: DeepReadonly<CompiledSuite>, files: DataFiles): DeepReadonly<CompiledSuite> {
  return {
    ...suite,
    datasets: suite.datasets.map((dataset, index) => {
      const path = files.datasets[index];
      return path === undefined ? dataset : { ...dataset, rows: sharedRows(path) };
    }),
    requests: suite.requests.map((request, index): DeepReadonly<RequestPlan> => {
      const path = files.bodies[index];
      return path === undefined || !request.body ? request : { ...request, body: withContent(request.body, path) };
    }),
  };
}
