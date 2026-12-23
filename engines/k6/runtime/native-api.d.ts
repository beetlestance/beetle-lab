declare module 'k6' {
  export function sleep(seconds: number): void;
  export function check<T>(
    value: T,
    sets: Readonly<Record<string, (value: T) => unknown>>,
    tags?: Readonly<Record<string, string>>,
  ): boolean;
}
declare module 'k6/http' {
  interface Response {
    status: number;
    error_code: number;
    body: string | null;
    headers: Record<string, string>;
  }
  interface Params {
    headers: Readonly<Record<string, string>>;
    tags: Record<string, string>;
    timeout: number;
    responseType: 'none' | 'text';
    redirects: number;
  }
  const http: { request(method: string, url: string, body: string | null, params: Params): Response };
  export default http;
}
declare module 'k6/execution' {
  const execution: {
    vu: { idInTest: number; iterationInScenario: number; metrics: { tags: Record<string, string> } };
    scenario: { startTime: number; iterationInInstance: number };
    test: { abort(reason: string): never };
  };
  export default execution;
}
declare module 'k6/metrics' {
  export class Gauge {
    constructor(name: string);
    add(value: number, tags?: Readonly<Record<string, string>>): void;
  }
  export class Counter {
    constructor(name: string);
    add(value: number, tags?: Readonly<Record<string, string>>): void;
  }
}
declare module 'k6/data' {
  /** Built once for all virtual users; elements are read-only copies. */
  export type SharedArray<T> = readonly T[];
  export const SharedArray: new <T>(name: string, build: () => T[]) => SharedArray<T>;
}
/** k6 init-context file loader. Only native.ts and data.ts call it, for trusted staged names. */
declare function open(path: string): string;
