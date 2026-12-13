import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

/** One stored object, as the fake keeps it. Tests may edit these to simulate tampering. */
export interface FakeObject { body: Buffer; etag: string; checksum: string; meta: Record<string, string>; modified?: Date }
export interface FakeRequest { method: string; key: string; query: URLSearchParams; headers: IncomingMessage['headers'] }
/**
 * Faults, chosen per request by `FakeS3.fault`:
 * status: answer with that status and S3 error code; hang: never answer;
 * truncate: declare the full length, send only N bytes, then drop the socket;
 * drop: apply the request, then drop the socket before replying (a lost reply);
 * short: a complete 206 that is N bytes shorter than its range;
 * corruptChecksum: report a different stored checksum on HEAD.
 */
export type Fault = { status: number; code?: string; body?: string } | { hang: true } | { truncate: number } | { drop: true } | { short: number } | { corruptChecksum: true };
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest();
const md5 = (bytes: Buffer) => createHash('md5').update(bytes).digest('hex');
type Reply = (status: number, headers?: Record<string, string>, payload?: Buffer | string) => void;
const SIGNED = /^AWS4-HMAC-SHA256 Credential=\w+\/\d{8}\/[a-z0-9-]+\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/;
function modified(object: FakeObject): Record<string, string> { return object.modified ? { 'last-modified': object.modified.toUTCString() } : {}; }
function errorXml(code: string): string { return `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>fake</Message></Error>`; }

/** An in-process, path-style S3 subset: object PUT/GET/HEAD/DELETE, conditional writes and reads, SHA-256 checksums and multipart. */
export class FakeS3 {
  readonly objects = new Map<string, FakeObject>();
  readonly uploads = new Map<string, { key: string; meta: Record<string, string>; parts: Map<number, { body: Buffer; digest: Buffer; etag: string }> }>();
  readonly log: { method: string; key: string; query: string; status: number }[] = [];
  fault: (request: FakeRequest) => Fault | undefined = () => undefined;
  private server!: Server;
  private readonly sockets = new Set<Socket>();
  endpoint = '';
  async start(): Promise<this> {
    this.server = createServer((req, res) => { void this.handle(req, res); });
    this.server.on('connection', (socket) => { this.sockets.add(socket); socket.on('close', () => this.sockets.delete(socket)); });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.endpoint = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  async stop(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
  count(method: string, match: (key: string) => boolean = () => true): number {
    return this.log.filter((entry) => entry.method === method && match(entry.key)).length;
  }
  private async parse(req: IncomingMessage): Promise<{ url: URL; request: FakeRequest; body: Buffer }> {
    const url = new URL(req.url ?? '/', 'http://fake');
    const [, bucket, ...rest] = url.pathname.split('/');
    const key = `${bucket}/${rest.map(decodeURIComponent).join('/')}`;
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk as Buffer);
    return { url, request: { method: req.method ?? '', key, query: url.searchParams, headers: req.headers }, body: Buffer.concat(chunks) };
  }
  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { url, request, body } = await this.parse(req); const key = request.key;
    const fault = this.fault(request);
    const record = (status: number) => this.log.push({ method: request.method, key, query: url.search, status });
    const reply: Reply = (status, headers = {}, payload = '') => {
      record(status); res.writeHead(status, { 'content-length': String(Buffer.byteLength(payload)), ...headers }); res.end(req.method === 'HEAD' ? undefined : payload);
    };
    if (this.refused(request, body, fault, reply)) return;
    if (fault && 'hang' in fault) return void record(0);
    if (fault && 'drop' in fault) { this.route(request, body, () => undefined, fault); record(-1); res.socket?.destroy(); return; }
    this.route(request, body, fault && 'truncate' in fault ? this.truncating(res, fault.truncate, record, reply) : reply, fault);
  }
  /** Declares the full length, sends `bytes`, then drops the connection. */
  private truncating(res: ServerResponse, bytes: number, record: (status: number) => void, reply: Reply): Reply {
    return (status, headers, payload) => {
      if (!Buffer.isBuffer(payload) || status >= 300) return reply(status, headers, payload);
      record(status); res.writeHead(status, { 'content-length': String(payload.byteLength), ...headers }); res.write(payload.subarray(0, bytes));
      setImmediate(() => res.socket?.destroy());
    };
  }
  /** Signature shape, injected statuses and the payload hash, as S3 checks them first. */
  private refused(request: FakeRequest, body: Buffer, fault: Fault | undefined, reply: Reply): boolean {
    if (!SIGNED.test(request.headers.authorization ?? '')) return void reply(403, {}, errorXml('AccessDenied')), true;
    if (fault && 'status' in fault) return void reply(fault.status, {}, fault.body ?? errorXml(fault.code ?? 'InternalError')), true;
    if (fault && 'hang' in fault) return false;
    if (request.headers['x-amz-content-sha256'] !== sha(body).toString('hex')) return void reply(400, {}, errorXml('XAmzContentSHA256Mismatch')), true;
    return false;
  }
  private route(request: FakeRequest, body: Buffer, reply: Reply, fault: Fault | undefined): void {
    const { method, query } = request;
    const multipart = query.has('uploads') ? 'uploads' : query.has('partNumber') ? 'part' : query.has('uploadId') ? 'upload' : 'object';
    const handlers: Record<string, () => void> = {
      'POST uploads': () => this.create(request, reply),
      'PUT part': () => this.part(request, body, reply),
      'POST upload': () => this.complete(request, body, reply),
      'DELETE upload': () => { this.uploads.delete(query.get('uploadId')!); reply(204); },
      'PUT object': () => this.put(request, body, reply),
      'HEAD object': () => this.read(request, reply, fault),
      'GET object': () => this.read(request, reply, fault),
      'DELETE object': () => { this.objects.delete(request.key); reply(204); },
    };
    (handlers[`${method} ${multipart}`] ?? (() => reply(405, {}, errorXml('MethodNotAllowed'))))();
  }
  private meta(request: FakeRequest): Record<string, string> {
    const meta: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) if (name.startsWith('x-amz-meta-') && typeof value === 'string') meta[name] = value;
    return meta;
  }
  private put(request: FakeRequest, body: Buffer, reply: Reply): void {
    const checksum = sha(body).toString('base64');
    if (request.headers['x-amz-checksum-sha256'] !== undefined && request.headers['x-amz-checksum-sha256'] !== checksum) return reply(400, {}, errorXml('BadDigest'));
    if (request.headers['if-none-match'] === '*' && this.objects.has(request.key)) return reply(412, {}, errorXml('PreconditionFailed'));
    const ifMatch = request.headers['if-match'];
    if (ifMatch !== undefined && this.objects.get(request.key)?.etag !== ifMatch) return reply(412, {}, errorXml('PreconditionFailed'));
    const etag = `"${md5(body)}"`;
    this.objects.set(request.key, { body, etag, checksum, meta: this.meta(request), modified: new Date() });
    reply(200, { etag });
  }
  private read(request: FakeRequest, reply: Reply, fault: Fault | undefined): void {
    const object = this.objects.get(request.key);
    if (!object) return reply(404, {}, errorXml('NoSuchKey'));
    const ifMatch = request.headers['if-match'];
    if (ifMatch !== undefined && ifMatch !== object.etag) return reply(412, {}, errorXml('PreconditionFailed'));
    const headers: Record<string, string> = { etag: object.etag, ...object.meta, ...modified(object) };
    if (request.headers['x-amz-checksum-mode'] === 'ENABLED') headers['x-amz-checksum-sha256'] = fault && 'corruptChecksum' in fault ? sha(Buffer.from('other')).toString('base64') : object.checksum;
    if (request.method === 'HEAD') return reply(200, { ...headers, 'content-length': String(object.body.byteLength) });
    this.ranged(request, object, headers, reply, fault && 'short' in fault ? fault.short : 0);
  }
  private ranged(request: FakeRequest, object: FakeObject, headers: Record<string, string>, reply: Reply, short: number): void {
    const range = /^bytes=(\d+)-(\d+)$/.exec(String(request.headers.range ?? ''));
    if (!range) return reply(200, headers, object.body);
    const first = Number(range[1]); const last = Math.min(Number(range[2]), object.body.byteLength - 1);
    reply(206, { ...headers, 'content-range': `bytes ${first}-${last}/${object.body.byteLength}` }, object.body.subarray(first, last + 1 - short));
  }
  private create(request: FakeRequest, reply: Reply): void {
    const id = randomUUID(); this.uploads.set(id, { key: request.key, meta: this.meta(request), parts: new Map() });
    reply(200, {}, `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
  }
  private part(request: FakeRequest, body: Buffer, reply: Reply): void {
    const upload = this.uploads.get(request.query.get('uploadId') ?? '');
    if (!upload) return reply(404, {}, errorXml('NoSuchUpload'));
    const digest = sha(body);
    if (request.headers['x-amz-checksum-sha256'] !== digest.toString('base64')) return reply(400, {}, errorXml('BadDigest'));
    const etag = `"${md5(body)}"`; upload.parts.set(Number(request.query.get('partNumber')), { body, digest, etag }); reply(200, { etag });
  }
  private complete(request: FakeRequest, body: Buffer, reply: Reply): void {
    const id = request.query.get('uploadId') ?? ''; const upload = this.uploads.get(id);
    if (!upload) return reply(404, {}, errorXml('NoSuchUpload'));
    const listed = [...body.toString().matchAll(/<Part><ETag>([^<]+)<\/ETag><PartNumber>(\d+)<\/PartNumber><ChecksumSHA256>([^<]+)<\/ChecksumSHA256><\/Part>/g)];
    const parts = listed.map(([, etag, number, checksum]) => { const part = upload.parts.get(Number(number)); return part && part.etag === etag!.replace(/&quot;/g, '"') && part.digest.toString('base64') === checksum ? part : undefined; });
    if (!parts.length || parts.some((part) => !part)) return reply(400, {}, errorXml('InvalidPart'));
    const whole = Buffer.concat(parts.map((part) => part!.body));
    const checksum = `${sha(Buffer.concat(parts.map((part) => part!.digest))).toString('base64')}-${parts.length}`;
    const etag = `"${md5(Buffer.concat(parts.map((part) => Buffer.from(md5(part!.body.subarray(0)), 'hex'))))}-${parts.length}"`;
    this.objects.set(upload.key, { body: whole, etag, checksum, meta: upload.meta, modified: new Date() }); this.uploads.delete(id);
    reply(200, {}, `<CompleteMultipartUploadResult><ETag>${etag}</ETag></CompleteMultipartUploadResult>`);
  }
}
