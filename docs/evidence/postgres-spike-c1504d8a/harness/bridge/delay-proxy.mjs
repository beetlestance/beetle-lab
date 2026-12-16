// SPIKE-ONLY. TCP proxy that adds a fixed one-way delay to every chunk in both directions, so one
// request/response round trip gains RTT = 2 x one-way. Timers in Node are ~1 ms coarse, so chunks are
// queued with a high-resolution due time and released by a setImmediate poll while the queue is
// non-empty (tens of microseconds of jitter, at the cost of one busy core while traffic flows).
// Usage: node delay-proxy.mjs <listenPort> <targetHost> <targetPort> <rttMs>
import net from 'node:net';
const [listenPort, host, port, rttMs] = process.argv.slice(2);
const oneWayNs = BigInt(Math.round((Number(rttMs) / 2) * 1e6));
const queue = []; // [dueNs, socket, chunk], FIFO; equal delays keep order
let polling = false;
function poll() {
  const now = process.hrtime.bigint();
  while (queue.length && queue[0][0] <= now) {
    const [, socket, chunk] = queue.shift();
    if (!socket.destroyed) socket.write(chunk);
  }
  if (queue.length) setImmediate(poll);
  else polling = false;
}
function forward(from, to) {
  from.on('data', (chunk) => {
    if (oneWayNs === 0n) return void to.write(chunk);
    queue.push([process.hrtime.bigint() + oneWayNs, to, chunk]);
    if (!polling) { polling = true; setImmediate(poll); }
  });
}
net.createServer((client) => {
  client.setNoDelay(true);
  const upstream = net.connect(Number(port), host, () => upstream.setNoDelay(true));
  forward(client, upstream); forward(upstream, client);
  const end = () => { client.destroy(); upstream.destroy(); };
  client.on('error', end); upstream.on('error', end); client.on('close', end); upstream.on('close', end);
}).listen(Number(listenPort), '127.0.0.1', () => console.log(`proxy ${listenPort} -> ${host}:${port} rtt=${rttMs}ms`));
