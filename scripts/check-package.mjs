// Behavioural checks on the packaged build (run `npm run pack` first).
// Proves the fuses and asar integrity actually take effect, not just that they are configured.
import { spawn } from 'node:child_process';
import { cp, open, rm, stat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DIR = path.resolve('release/win-unpacked');
const EXE = path.join(DIR, 'N Launcher.exe');
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

/** Starts the exe, waits `ms`, reports whether it is still running, then kills it. */
function run(exe, args = [], env = {}, ms = 4000) {
  return new Promise(resolve => {
    const child = spawn(exe, args, { env: { ...process.env, ...env }, windowsHide: false });
    let out = '';
    child.stdout.on('data', d => (out += d));
    child.stderr.on('data', d => (out += d));
    let exited = null;
    child.on('exit', code => (exited = code));
    setTimeout(() => {
      const alive = exited === null;
      if (alive) child.kill();
      resolve({ alive, code: exited, out });
    }, ms);
  });
}

const portOpen = port => new Promise(resolve => {
  const s = createConnection({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});

await stat(EXE);

const normal = await run(EXE);
check('Paket startet normal und läuft', normal.alive);

const asNode = await run(EXE, ['-e', 'console.log("NODE_RAN")'], { ELECTRON_RUN_AS_NODE: '1' });
check('RunAsNode aus: ELECTRON_RUN_AS_NODE führt keinen Code aus', !asNode.out.includes('NODE_RAN'));

const inspectPort = 9339;
const inspectRun = spawn(EXE, [`--inspect=${inspectPort}`]);
await new Promise(r => setTimeout(r, 3000));
const inspectOpen = await portOpen(inspectPort);
inspectRun.kill();
check('NodeCliInspect aus: --inspect öffnet keinen Debug-Port', !inspectOpen);

const cdpPort = 9338;
const cdpRun = await run(EXE, [`--remote-debugging-port=${cdpPort}`], {}, 3000);
check('--remote-debugging-port: Paket verweigert den Start', !cdpRun.alive, `exit ${cdpRun.code}`);

// Tamper with one byte of app.asar in a copy; integrity validation must refuse to run it.
const copy = path.join(tmpdir(), `n-launcher-tamper-${Date.now()}`);
await cp(DIR, copy, { recursive: true });
const asar = path.join(copy, 'resources', 'app.asar');
const fh = await open(asar, 'r+');
const { size } = await fh.stat();
const pos = size - 200;
const buf = Buffer.alloc(1);
await fh.read(buf, 0, 1, pos);
buf[0] ^= 0xff;
await fh.write(buf, 0, 1, pos);
await fh.close();
const tampered = await run(path.join(copy, 'N Launcher.exe'), [], {}, 4000);
check('asar-Integrität: verändertes app.asar wird nicht ausgeführt', !tampered.alive, `exit ${tampered.code}`);
await rm(copy, { recursive: true, force: true }).catch(() => {});

const failed = results.filter(ok => !ok).length;
console.log(`\n${results.length - failed}/${results.length} Paketprüfungen bestanden.`);
process.exit(failed ? 1 : 0);
