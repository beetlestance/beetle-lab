// SPIKE-ONLY. Synchronous facade over helper.mjs: post the statement, block on Atomics.wait, then take
// the reply with receiveMessageOnPort. This is the shape a synchronous metadata worker would need.
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
export class SyncPg {
  constructor(conn, { driver = 'pg', timeoutMs = 4000, resourceLimits } = {}) {
    this.sab = new SharedArrayBuffer(4); this.flag = new Int32Array(this.sab); this.timeoutMs = timeoutMs;
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.worker = new Worker(new URL('./helper.mjs', import.meta.url), { workerData: { port: port2, sab: this.sab, conn, driver }, transferList: [port2], ...(resourceLimits ? { resourceLimits } : {}) });
    this.take(30000);
  }
  take(timeoutMs) {
    if (Atomics.wait(this.flag, 0, 0, timeoutMs) === 'timed-out') throw new Error('bridge timeout');
    Atomics.store(this.flag, 0, 0);
    const reply = receiveMessageOnPort(this.port)?.message;
    if (!reply?.ok) throw Object.assign(new Error(reply?.message ?? 'no reply'), { code: reply?.code });
    return reply;
  }
  query(text, values) { this.port.postMessage({ text, values }); return this.take(this.timeoutMs); }
  close() { this.port.close(); return this.worker.terminate(); }
}
