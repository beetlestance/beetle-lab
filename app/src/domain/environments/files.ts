import { problem } from './types.js';
import type { FileChoice, Pin, RunProblem, SuiteEnvironment } from './types.js';

type Dataset = { id: string; kind: string; input?: Pin };
type Request = { id: string; body?: { kind: string; input?: Pin; format?: string } };

export interface ChosenFile {
  readonly kind: 'dataset' | 'body';
  readonly id: string;
  readonly from: 'environment' | 'shared';
  readonly bytes: number;
}
const FILE_DATASETS: readonly string[] = ['json', 'csv'];

/** The environment's file, or the shared one only where the environment says so. */
function choose(
  kind: ChosenFile['kind'],
  id: string,
  shared: Pin,
  choices: readonly FileChoice[] | undefined,
  out: { chosen: ChosenFile[]; problems: RunProblem[] },
): Pin {
  const choice = choices?.find((item) => item.id === id);
  if (!choice) {
    const what = kind === 'dataset' ? `dataset ${id}` : `the body of request ${id}`;
    const message = `No file chosen for ${what}: give this environment its own, or choose the shared file`;
    out.problems.push(problem('file_missing', `/${kind === 'dataset' ? 'datasets' : 'bodies'}/${id}`, message));
    return shared;
  }
  const pin = choice.use === 'own' ? choice.input : shared;
  out.chosen.push({ kind, id, from: choice.use === 'own' ? 'environment' : 'shared', bytes: pin.bytes });
  return pin;
}
export function chooseFiles<R extends Request>(
  entry: SuiteEnvironment | undefined,
  datasets: readonly { id: string }[],
  requests: readonly R[],
): { datasets: Dataset[]; requests: R[]; chosen: ChosenFile[]; problems: RunProblem[] } {
  const out = { chosen: [] as ChosenFile[], problems: [] as RunProblem[] };
  return {
    datasets: (datasets as Dataset[]).map((dataset) =>
      FILE_DATASETS.includes(dataset.kind)
        ? { ...dataset, input: choose('dataset', dataset.id, dataset.input!, entry?.datasets, out) }
        : dataset,
    ),
    requests: requests.map((request) =>
      request.body?.kind === 'input'
        ? {
            ...request,
            body: { ...request.body, input: choose('body', request.id, request.body.input!, entry?.bodies, out) },
          }
        : request,
    ),
    ...out,
  };
}
