import { expect, it } from 'vitest';
import { EMPTY_SHA256, signRequest } from '../../src/adapters/outbound/object-store/sigv4.js';
import { address, uriEncode } from '../../src/adapters/outbound/object-store/config.js';
import { s3Target } from '../../src/adapters/outbound/object-store/config.js';

// The worked examples in the S3 "Signature Version 4: authenticating requests (Authorization header)" documentation.
const credentials = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
const now = new Date('2013-05-24T00:00:00Z');
const base = { method: 'GET', host: 'examplebucket.s3.amazonaws.com', payloadHash: EMPTY_SHA256, region: 'us-east-1', now };
const signature = (headers: Record<string, string>) => /Signature=([0-9a-f]{64})$/.exec(headers.authorization!)![1];

it('matches the documented GET Object signature', () => {
  const headers = signRequest({ ...base, path: '/test.txt', query: {}, headers: { range: 'bytes=0-9' } }, credentials);
  expect(headers.authorization).toContain('Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request');
  expect(headers.authorization).toContain('SignedHeaders=host;range;x-amz-content-sha256;x-amz-date');
  expect(signature(headers)).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});
it('matches the documented GET Bucket Lifecycle signature (empty query value)', () => {
  const headers = signRequest({ ...base, path: '/', query: { lifecycle: '' }, headers: {} }, credentials);
  expect(signature(headers)).toBe('fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543');
});
it('matches the documented ListObjects signature (sorted query)', () => {
  const headers = signRequest({ ...base, path: '/', query: { prefix: 'J', 'max-keys': '2' }, headers: {} }, credentials);
  expect(signature(headers)).toBe('34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
});
it('signs the session token and never puts the secret in a header', () => {
  const headers = signRequest({ ...base, path: '/k', query: {}, headers: {} }, { ...credentials, sessionToken: 'TOKEN' });
  expect(headers['x-amz-security-token']).toBe('TOKEN');
  expect(headers.authorization).toContain('x-amz-security-token');
  expect(JSON.stringify(headers)).not.toContain(credentials.secretAccessKey);
});
it('encodes keys per SigV4 and addresses both styles', () => {
  expect(uriEncode('a b/c~d*é', true)).toBe('a%20b/c~d%2A%C3%A9');
  const target = s3Target({ bucket: 'beetle', installationId: '00000000-0000-4000-8000-000000000001', region: 'eu-west-1' });
  expect(target.endpoint).toBe('https://s3.eu-west-1.amazonaws.com');
  expect(address(target, 'p/k')).toEqual({ host: 'beetle.s3.eu-west-1.amazonaws.com', hostname: 'beetle.s3.eu-west-1.amazonaws.com', path: '/p/k' });
  const local = s3Target({ bucket: 'beetle', endpoint: 'http://127.0.0.1:9000', forcePathStyle: true, installationId: '00000000-0000-4000-8000-000000000001' });
  expect(address(local, 'p/k')).toEqual({ host: '127.0.0.1:9000', hostname: '127.0.0.1', path: '/beetle/p/k' });
});
