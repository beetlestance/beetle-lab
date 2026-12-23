import { encodeJson } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import type { ApiTypes, RunMetricSamplesQuery, PageQuery, AuditQuery, EnvironmentQuery } from '@beetle/contracts/api';

export type PageQueryDecodeResult = { readonly ok: true; readonly value: PageQuery } | { readonly ok: false };

function rawFields(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('query');
  // Fastify's query parser uses its own null-ancestor prototype. Copy only data fields.
  const fields = Object.create(null) as Record<string, unknown>;
  let count = 0;
  for (const key in input) {
    if (!Object.hasOwn(input, key)) continue;
    if (++count > 16) throw new Error('query');
    const field = Object.getOwnPropertyDescriptor(input, key);
    if (!field || !('value' in field)) throw new Error('query');
    fields[key] = field.value;
  }
  return fields;
}

/** Raw HTTP query adapter only. JSON bodies retain strict numeric validation. */
export function decodePageQuery(input: unknown): PageQueryDecodeResult {
  try {
    const snapshot = JSON.parse(encodeJson(rawFields(input), 4096)) as unknown;
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return { ok: false };
    const query = snapshot as Record<string, unknown>;
    if (typeof query.limit !== 'string' || !/^(0|[1-9][0-9]*)$/.test(query.limit)) return { ok: false };
    query.limit = Number(query.limit);
    const checked = validateApi('PageQuery', query);
    return checked.ok ? checked : { ok: false };
  } catch {
    return { ok: false };
  }
}

export function decodeAuditQuery(
  input: unknown,
): { readonly ok: true; readonly value: AuditQuery } | { readonly ok: false } {
  try {
    const query = JSON.parse(encodeJson(rawFields(input), 4096)) as Record<string, unknown>;
    if (typeof query.limit !== 'string' || !/^(0|[1-9][0-9]*)$/.test(query.limit)) return { ok: false };
    query.limit = Number(query.limit);
    const checked = validateApi('AuditQuery', query);
    return checked.ok ? checked : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** No numbers to decode: the schema judges it as sent. */
export function decodeEnvironmentQuery(
  input: unknown,
): { readonly ok: true; readonly value: EnvironmentQuery } | { readonly ok: false } {
  try {
    const checked = validateApi('EnvironmentQuery', JSON.parse(encodeJson(rawFields(input), 4096)));
    return checked.ok ? checked : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** Canonical HTTP-only numeric decoding; the JSON client still requires numbers. */
export function decodeMetricSamplesQuery(
  input: unknown,
): { readonly ok: true; readonly value: RunMetricSamplesQuery } | { readonly ok: false } {
  try {
    const query = JSON.parse(encodeJson(rawFields(input), 4096)) as Record<string, unknown>;
    for (const key of ['limit', 'seriesOrdinal', 'fromTimeMs', 'toTimeMs']) {
      if (query[key] === undefined) continue;
      if (typeof query[key] !== 'string' || !/^(0|[1-9][0-9]*)$/.test(query[key])) return { ok: false };
      query[key] = Number(query[key]);
    }
    const checked = validateApi('RunMetricSamplesQuery', query);
    return checked.ok ? checked : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** Listing fields stay strict; only the HTTP limit string is decoded. */
function decodeLimited<N extends 'RunListQuery' | 'SuiteListQuery'>(
  name: N,
  input: unknown,
): { readonly ok: true; readonly value: ApiTypes[N] } | { readonly ok: false } {
  try {
    const query = JSON.parse(encodeJson(rawFields(input), 4096)) as Record<string, unknown>;
    if (typeof query.limit !== 'string' || !/^(0|[1-9][0-9]*)$/.test(query.limit)) return { ok: false };
    query.limit = Number(query.limit);
    // Only RunListQuery declares `pinned`; any other listing still rejects it by schema.
    for (const name of ['pinned', 'includeCounts']) {
      if (query[name] === undefined) continue;
      if (query[name] !== 'true') return { ok: false };
      query[name] = true;
    }
    const checked = validateApi(name, query);
    return checked.ok ? { ok: true, value: checked.value } : { ok: false };
  } catch {
    return { ok: false };
  }
}
export const decodeRunListQuery = (input: unknown) => decodeLimited('RunListQuery', input);
export const decodeSuiteListQuery = (input: unknown) => decodeLimited('SuiteListQuery', input);

/** A closed parser-kind query; no numeric or permissive coercion. */
export function decodeInputColumnsQuery(input: unknown) {
  try {
    return validateApi('InputColumnsQuery', JSON.parse(encodeJson(rawFields(input), 4096)) as unknown);
  } catch {
    return { ok: false as const };
  }
}
