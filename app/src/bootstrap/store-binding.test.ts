import { describe, expect, it } from 'vitest';
import {
  artefactStoreBinding,
  artefactStoreSettings,
  captureStoreBinding,
  compareStoreBinding,
  StoreBindingError,
} from './store-binding.js';
import { startupFailureMessage } from './failure.js';
import { BootstrapError } from './configuration.js';

const installationId = '6f1d2b7a-4c1e-4a8b-9d3e-0a1b2c3d4e5f';
const secret = 'PRIVATE_SECRET_SENTINEL';
const full = {
  BEETLE_S3_BUCKET: 'beetle-artefacts',
  BEETLE_S3_ENDPOINT: 'https://minio.example.internal:9000',
  BEETLE_S3_REGION: 'eu-west-1',
  BEETLE_S3_PREFIX: 'lab/main',
  BEETLE_S3_FORCE_PATH_STYLE: 'true',
};
const reason = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return error instanceof StoreBindingError ? `${error.code}:${error.reason}` : 'other';
  }
  return undefined;
};

describe('parsing and redaction', () => {
  it('selects no store when no BEETLE_S3_* variable is set, and treats empty values as unset', () => {
    expect(artefactStoreSettings({ PATH: '/usr/bin', BEETLE_DATA_DIR: '/data' })).toBeNull();
    expect(artefactStoreSettings({ BEETLE_S3_BUCKET: '', BEETLE_S3_PREFIX: '' })).toBeNull();
  });

  it('records the non-secret settings only, with absent optional settings as null', () => {
    const environment = {
      ...full,
      AWS_ACCESS_KEY_ID: secret,
      AWS_SECRET_ACCESS_KEY: secret,
      AWS_SESSION_TOKEN: secret,
    };
    const settings = artefactStoreSettings(environment);
    expect(settings).toEqual({
      kind: 's3',
      bucket: 'beetle-artefacts',
      endpoint: 'https://minio.example.internal:9000',
      region: 'eu-west-1',
      prefix: 'lab/main',
      forcePathStyle: true,
    });
    expect(JSON.stringify(settings)).not.toContain(secret);
    expect(artefactStoreSettings({ BEETLE_S3_BUCKET: 'b-1', BEETLE_S3_PREFIX: '' })).toEqual({
      kind: 's3',
      bucket: 'b-1',
      endpoint: null,
      region: null,
      prefix: null,
      forcePathStyle: null,
    });
  });

  it('reduces the endpoint to its origin and refuses credentials, paths, queries and other schemes', () => {
    const endpoint = (value: string) =>
      artefactStoreSettings({ BEETLE_S3_BUCKET: 'bucket', BEETLE_S3_ENDPOINT: value });
    expect(endpoint('HTTPS://MinIO.Example:443/')?.endpoint).toBe('https://minio.example');
    expect(endpoint('http://127.0.0.1:9000')?.endpoint).toBe('http://127.0.0.1:9000');
    for (const value of [
      `https://user:${secret}@minio.example`,
      `https://${secret}@minio.example`,
      'https://minio.example/bucket',
      `https://minio.example/?X-Amz-Signature=${secret}`,
      'https://minio.example/#fragment',
      'ftp://minio.example',
      'minio.example:9000',
    ]) {
      let failure: unknown;
      try {
        endpoint(value);
      } catch (error) {
        failure = error;
      }
      expect(failure, value).toBeInstanceOf(StoreBindingError);
      expect(String(failure)).not.toContain(secret);
      expect((failure as StoreBindingError).code).toBe('configuration');
    }
  });

  it('refuses incomplete, malformed and unknown settings with `configuration`', () => {
    for (const environment of [
      { BEETLE_S3_REGION: 'eu-west-1' },
      { BEETLE_S3_BUCKET: 'Upper-Case' },
      { BEETLE_S3_BUCKET: 'ab' },
      { BEETLE_S3_BUCKET: 'two..dots' },
      { BEETLE_S3_BUCKET: 'bucket', BEETLE_S3_REGION: 'EU WEST' },
      { BEETLE_S3_BUCKET: 'bucket', BEETLE_S3_PREFIX: '/leading' },
      { BEETLE_S3_BUCKET: 'bucket', BEETLE_S3_PREFIX: 'trailing/' },
      { BEETLE_S3_BUCKET: 'bucket', BEETLE_S3_PREFIX: 'a//b' },
      { BEETLE_S3_BUCKET: 'bucket', BEETLE_S3_PREFIX: 'a/../b' },
      { BEETLE_S3_BUCKET: 'bucket', BEETLE_S3_FORCE_PATH_STYLE: 'yes' },
      { BEETLE_S3_BUCKET: 'bucket', BEETLE_S3_SECRET_ACCESS_KEY: secret },
      { BEETLE_S3_BUCKET: 'bucket', BEETLE_S3_PREFX: 'typo' },
    ])
      expect(
        reason(() => artefactStoreSettings(environment)),
        JSON.stringify(environment),
      ).toBe('configuration:invalid');
  });
});

describe('comparison with the recorded binding', () => {
  const settings = artefactStoreSettings(full)!;
  const recorded = artefactStoreBinding(settings, installationId);

  it('keeps a local installation local and serves a matching binding', () => {
    expect(compareStoreBinding(null, undefined)).toEqual({ kind: 'local' });
    expect(compareStoreBinding(artefactStoreSettings({ ...full }), recorded)).toEqual({
      kind: 'external',
      artefacts: { ...settings, installationId },
    });
  });

  it('refuses a store named for an installation that keeps its artefacts locally', () => {
    expect(reason(() => compareStoreBinding(settings, undefined))).toBe('binding_changed:not_moved');
  });

  it('refuses every dropped variable, and every dropped store, as `binding_changed`', () => {
    expect(reason(() => compareStoreBinding(null, recorded))).toBe('binding_changed:changed');
    for (const name of Object.keys(full).filter((key) => key !== 'BEETLE_S3_BUCKET')) {
      const dropped = artefactStoreSettings({ ...full, [name]: undefined });
      expect(
        reason(() => compareStoreBinding(dropped, recorded)),
        name,
      ).toBe('binding_changed:changed');
    }
  });

  it('refuses every changed setting as `binding_changed`', () => {
    for (const [name, value] of [
      ['BEETLE_S3_BUCKET', 'other-bucket'],
      ['BEETLE_S3_ENDPOINT', 'https://minio.example.internal:9001'],
      ['BEETLE_S3_REGION', 'us-east-1'],
      ['BEETLE_S3_PREFIX', 'lab'],
      ['BEETLE_S3_FORCE_PATH_STYLE', 'false'],
    ] as const) {
      const changed = artefactStoreSettings({ ...full, [name]: value });
      expect(
        reason(() => compareStoreBinding(changed, recorded)),
        name,
      ).toBe('binding_changed:changed');
    }
  });

  it('reads the selector’s binding strictly, for its own installation only', () => {
    const artefacts = { ...settings, installationId };
    expect(captureStoreBinding({ artefacts }, installationId)).toEqual(recorded);
    for (const value of [
      {},
      { artefacts: { ...artefacts, accessKeyId: secret } },
      { artefacts, metadata: { kind: 'postgres' } },
      { artefacts: { ...artefacts, kind: 'gcs' } },
      { artefacts: { ...artefacts, endpoint: 'https://minio.example/path' } },
      { artefacts: { ...artefacts, forcePathStyle: 'true' } },
      { artefacts: { ...artefacts, region: undefined } },
      { artefacts: { ...artefacts, installationId: '00000000-0000-4000-8000-000000000000' } },
      [],
      null,
    ])
      expect(() => captureStoreBinding(value, installationId), JSON.stringify(value)).toThrow('Invalid store binding');
  });
});

it('names the fix in fixed startup text that repeats no setting', () => {
  const notMoved = new BootstrapError('binding_changed', { cause: new StoreBindingError('not_moved') });
  expect(startupFailureMessage(notMoved)).toContain('binding_changed');
  expect(startupFailureMessage(notMoved)).toContain('setup store move artefacts --to external');
  const changed = new BootstrapError('binding_changed', { cause: new StoreBindingError('changed') });
  expect(startupFailureMessage(changed)).toContain('Restore the recorded settings');
  const unsupported = new BootstrapError('configuration', { cause: new StoreBindingError('unsupported') });
  expect(startupFailureMessage(unsupported)).toContain('cannot use an external artefact store yet');
  expect(startupFailureMessage(new BootstrapError('configuration'))).toContain('Check installation configuration');
});
