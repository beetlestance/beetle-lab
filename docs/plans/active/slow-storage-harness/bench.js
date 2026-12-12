const { DatabaseSync } = require('node:sqlite'); const fs = require('node:fs');
const id = require('node:crypto').randomUUID(); const p = '/data/b-' + id + '.db';
const db = new DatabaseSync(p); db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE t(x BLOB)');
const lat = []; const blob = Buffer.alloc(16384, 7);
const st = db.prepare('INSERT INTO t VALUES (?)');
for (let i = 0; i < 60; i++) { const t = performance.now(); st.run(blob); lat.push(performance.now() - t); }
lat.sort((a, b) => a - b);
const fd = fs.openSync('/data/f-' + id, 'w'); const f = [];
for (let i = 0; i < 20; i++) { fs.writeSync(fd, Buffer.alloc(65536, 1)); const t = performance.now(); fs.fsyncSync(fd); f.push(performance.now() - t); }
f.sort((a, b) => a - b);
console.log(JSON.stringify({ label: process.argv[2], commit16k_p50: +lat[30].toFixed(1), commit16k_p99: +lat[59].toFixed(1), fsync64k_p50: +f[10].toFixed(1), fsync64k_max: +f[19].toFixed(1) }));
