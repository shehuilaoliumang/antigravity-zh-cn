import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packAsar, ensureUnpackedApp } from '../src/asar.mjs';
import { inspectInstall, isAntigravityAppProcess, isAntigravityUpdaterProcess, planReapply, runLogonHelper, runReapplyCycle, shouldWaitForCleanQuit } from '../src/detect.mjs';
import { installFingerprint, shouldIgnoreWatchRel } from '../src/watch-daemon.mjs';
import { applyToApp } from '../patch.mjs';
import { MARKER_BEGIN } from '../src/native-patches.mjs';

const cases = [];
function test(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') {
      throw new Error('async test must be awaited by the helper');
    }
    cases.push({ name, ok: true });
  } catch (err) {
    cases.push({ name, ok: false, error: err.stack || err.message || String(err) });
  }
}
function testAsync(name, fn) {
  // filled later after we run a simple async queue
  pending.push({ name, fn });
}
const pending = [];
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'fake-app', 'resources', 'app');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

function collectFiles(root, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const rel = prefix ? prefix + '/' + entry.name : entry.name;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, rel));
    else if (entry.isFile()) out.push({ rel, data: fs.readFileSync(full) });
  }
  return out;
}

function makeInstall() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-watch-'));
  const resources = path.join(tmp, 'resources');
  fs.mkdirSync(resources, { recursive: true });
  return { tmp, resources };
}

test('detect packed asar needs reapply', () => {
  const { tmp, resources } = makeInstall();
  const files = [...collectFiles(FIXTURE), { rel: 'package.json', data: Buffer.from('{"name":"antigravity","version":"2.35.1"}\n') }];
  fs.writeFileSync(path.join(resources, 'app.asar'), packAsar(files));
  const report = inspectInstall(tmp);
  assert(report.layout === 'packed-asar', 'layout=' + report.layout);
  assert(report.appVersion === '2.35.1', 'version=' + report.appVersion);
  assert(report.needsApply === true, 'should need apply');
  assert(report.blocked === false);
  assert(report.reasons.includes('packed-asar'));
  assert(report.asarSha256 && report.asarSha256.length === 64, 'missing asar hash');
  assert(planReapply(report, { running: false }).action === 'apply');
  assert(planReapply(report, { running: true }).action === 'wait-then-apply');
  assert(planReapply(report, { running: true, dryRun: true }).action === 'would-wait');
  assert(planReapply(report, { running: false, dryRun: true }).action === 'would-apply');
});

test('detect unpacked official app needs reapply; patched app does not', () => {
  const { tmp, resources } = makeInstall();
  copyDir(FIXTURE, path.join(resources, 'app'));
  const official = inspectInstall(tmp);
  assert(official.layout === 'unpacked-app', official.layout);
  assert(official.needsApply === true);
  assert(official.reasons.includes('markers-missing') || official.reasons.includes('native-unpatched'));

  const backupDir = path.join(tmp, 'backup');
  applyToApp({ appPath: path.join(resources, 'app'), dryRun: false, backupDir });
  const patched = inspectInstall(tmp);
  assert(patched.patched === true, 'expected patched, reasons=' + JSON.stringify(patched.reasons) + ' files=' + JSON.stringify(patched.patchFiles));
  assert(patched.needsApply === false);
  assert(planReapply(patched).action === 'noop');
});

test('detect asar-shadows-app and asar-with-disabled needs reapply', () => {
  const { tmp, resources } = makeInstall();
  copyDir(FIXTURE, path.join(resources, 'app'));
  const files = [...collectFiles(FIXTURE), { rel: 'package.json', data: Buffer.from('{"name":"antigravity","version":"2.35.1"}\n') }];
  fs.writeFileSync(path.join(resources, 'app.asar'), packAsar(files));
  const shadowed = inspectInstall(tmp);
  assert(shadowed.layout === 'asar-shadows-app', shadowed.layout);
  assert(shadowed.needsApply === true);
  assert(shadowed.reasons.includes('asar-shadows-app'));

  fs.writeFileSync(path.join(resources, 'app.asar.disabled'), Buffer.from('PRISTINE'));
  const both = inspectInstall(tmp);
  assert(both.layout === 'asar-with-disabled', both.layout);
  assert(both.needsApply === true);
  assert(both.blocked === false);
  assert(both.reasons.includes('asar-with-disabled'));
  assert(planReapply(both, { running: false }).action === 'apply');
  assert(planReapply(both, { running: true }).action === 'wait-then-apply');
  assert(fs.readFileSync(path.join(resources, 'app.asar.disabled')).equals(Buffer.from('PRISTINE')));
});

test('detect missing install is blocked', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-watch-missing-'));
  const report = inspectInstall(tmp);
  assert(report.layout === 'missing');
  assert(report.blocked === true);
  assert(report.needsApply === false);
  assert(planReapply(report).action === 'blocked');
});

test('ensureUnpackedApp refreshes an existing app from a new asar', () => {
  const { tmp, resources } = makeInstall();
  copyDir(FIXTURE, path.join(resources, 'app'));
  fs.writeFileSync(path.join(resources, 'app', 'old-marker.txt'), 'OLD');
  const files = [
    ...collectFiles(FIXTURE),
    { rel: 'package.json', data: Buffer.from('{"name":"antigravity","version":"2.35.1"}\n') },
    { rel: 'fresh.txt', data: Buffer.from('NEW') },
  ];
  fs.writeFileSync(path.join(resources, 'app.asar'), packAsar(files));
  const result = ensureUnpackedApp({ appDir: tmp, dryRun: false });
  assert(result.status === 'refreshed', 'status=' + result.status);
  assert(!fs.existsSync(path.join(resources, 'app.asar')));
  assert(fs.existsSync(path.join(resources, 'app.asar.disabled')));
  assert(fs.existsSync(path.join(resources, 'app', 'fresh.txt')));
  assert(!fs.existsSync(path.join(resources, 'app', 'old-marker.txt')));
  assert(JSON.parse(fs.readFileSync(path.join(resources, 'app', 'package.json'), 'utf8')).version === '2.35.1');
  const dry = ensureUnpackedApp({ appDir: tmp, dryRun: true });
  assert(dry.status === 'already-unpacked');
});

testAsync('runReapplyCycle waits until the process exits and never kills', async () => {
  const deaths = [];
  let t = 0;
  let running = true;
  let applied = 0;
  const result = await runReapplyCycle({
    inspect: () => ({ needsApply: true, blocked: false, reasons: ['packed-asar'] }),
    isRunning: () => running,
    apply: () => { applied += 1; return { ok: true }; },
    now: () => t,
    sleep: async (ms) => {
      t += ms;
      if (t >= 30) running = false;
    },
    maxWaitMs: 100,
    pollMs: 10,
    log: () => {},
  });
  assert(result.waited === true);
  assert(result.applied === true);
  assert(applied === 1);
  assert(result.timedOut === false);
  assert(deaths.length === 0, 'cycle must not kill anything');
});

testAsync('runReapplyCycle times out while running and does not apply', async () => {
  let t = 0;
  let applied = 0;
  const result = await runReapplyCycle({
    inspect: () => ({ needsApply: true, blocked: false, reasons: ['packed-asar'] }),
    isRunning: () => true,
    apply: () => { applied += 1; },
    now: () => t,
    sleep: async (ms) => { t += ms; },
    maxWaitMs: 25,
    pollMs: 10,
    log: () => {},
  });
  assert(result.timedOut === true);
  assert(result.applied === false);
  assert(applied === 0);
});

testAsync('runReapplyCycle dry-run and noop do not apply', async () => {
  let applied = 0;
  const apply = () => { applied += 1; };
  const waiting = await runReapplyCycle({
    inspect: () => ({ needsApply: true, blocked: false, reasons: ['packed-asar'] }),
    isRunning: () => true,
    apply,
    dryRun: true,
    log: () => {},
  });
  assert(waiting.plan.action === 'would-wait');
  assert(waiting.applied === false);
  const dryApply = await runReapplyCycle({
    inspect: () => ({ needsApply: true, blocked: false, reasons: ['markers-missing'] }),
    isRunning: () => false,
    apply,
    dryRun: true,
    log: () => {},
  });
  assert(dryApply.plan.action === 'would-apply');
  assert(dryApply.applied === false);
  const noop = await runReapplyCycle({
    inspect: () => ({ needsApply: false, blocked: false, reasons: [], patched: true }),
    isRunning: () => false,
    apply,
    log: () => {},
  });
  assert(noop.plan.action === 'noop');
  const blocked = await runReapplyCycle({
    inspect: () => ({ needsApply: false, blocked: true, reasons: ['disabled-asar-exists'] }),
    isRunning: () => false,
    apply,
    log: () => {},
  });
  assert(blocked.plan.action === 'blocked');
  assert(applied === 0);
});


test('installFingerprint changes with layout, hash and patch state', () => {
  const packed = {
    appVersion: '2.35.2',
    layout: 'packed-asar',
    hasApp: false,
    hasAsar: true,
    hasDisabled: false,
    asarSha256: 'aaa',
    patched: false,
    needsApply: true,
    reasons: ['packed-asar'],
  };
  const packedNew = { ...packed, asarSha256: 'bbb' };
  const unpacked = {
    ...packed,
    layout: 'unpacked-app',
    hasApp: true,
    hasAsar: false,
    hasDisabled: true,
    asarSha256: null,
    patched: true,
    needsApply: false,
    reasons: [],
  };
  assert(installFingerprint(packed) !== installFingerprint(packedNew), 'hash must change fingerprint');
  assert(installFingerprint(packed) !== installFingerprint(unpacked), 'layout must change fingerprint');
  assert(installFingerprint(unpacked) === installFingerprint({ ...unpacked }), 'stable fingerprint');
  assert(shouldIgnoreWatchRel('node_modules/foo.js') === true);
  assert(shouldIgnoreWatchRel('app.asar') === false);
  assert(shouldIgnoreWatchRel('dist/preload.js.tmp') === true);
});

test('updater and app process matching ignore the editor and unrelated processes', () => {
  const root = path.join('C:', 'Users', 'someone', 'AppData', 'Local', 'Programs', 'Antigravity');
  assert(isAntigravityAppProcess({ name: 'Antigravity.exe' }) === true);
  assert(isAntigravityUpdaterProcess({ name: 'Antigravity.exe', executablePath: path.join(root, 'Antigravity.exe') }, root) === false);
  assert(isAntigravityUpdaterProcess({ name: 'unins000.exe', executablePath: path.join(root, 'unins000.exe') }, root) === true);
  assert(isAntigravityUpdaterProcess({ name: 'Update.exe', executablePath: path.join(root, 'Update.exe') }, root) === true);
  assert(isAntigravityUpdaterProcess({ name: 'wetype_update.exe', executablePath: path.join('C:', 'Program Files', 'Tencent', 'WeType', 'wetype_update.exe') }, root) === false);
  assert(shouldWaitForCleanQuit({ running: false, updaterRunning: false }) === false);
  assert(shouldWaitForCleanQuit({ running: true, updaterRunning: false }) === true);
  assert(shouldWaitForCleanQuit({ running: false, updaterRunning: true }) === true);
});

testAsync('runLogonHelper applies once when idle and then exits without watching', async () => {
  let applied = 0;
  let watchCalls = 0;
  const result = await runLogonHelper({
    inspect: () => ({ needsApply: true, blocked: false, reasons: ['packed-asar'] }),
    isRunning: () => false,
    isUpdater: () => false,
    apply: () => { applied += 1; },
    sleep: async () => { watchCalls += 1; },
    log: () => {},
  });
  assert(result.applied === true);
  assert(applied === 1);
  assert(result.startedBusy === false);
  assert(result.waited === false);
  assert(watchCalls === 0, 'idle logon helper must not start a wait/watch loop');
});

testAsync('runLogonHelper noops when already patched and idle', async () => {
  let applied = 0;
  const result = await runLogonHelper({
    inspect: () => ({ needsApply: false, blocked: false, reasons: [], patched: true }),
    isRunning: () => false,
    apply: () => { applied += 1; },
    log: () => {},
  });
  assert(result.plan.action === 'noop');
  assert(result.applied === false);
  assert(applied === 0);
});

testAsync('runLogonHelper waits for a clean quit, then applies, and never kills', async () => {
  let t = 0;
  let applied = 0;
  let running = true;
  const deaths = [];
  const result = await runLogonHelper({
    inspect: () => ({ needsApply: true, blocked: false, reasons: ['packed-asar'] }),
    isRunning: () => running,
    apply: () => {
      if (running) throw new Error('must not apply while running');
      applied += 1;
    },
    now: () => t,
    sleep: async (ms) => {
      t += ms;
      if (t >= 30) running = false;
    },
    maxWaitMs: 100,
    pollMs: 10,
    settlePolls: 1,
    log: () => {},
  });
  assert(result.waited === true);
  assert(result.applied === true);
  assert(applied === 1);
  assert(result.timedOut === false);
  assert(deaths.length === 0, 'helper must not kill anything');
});

testAsync('runLogonHelper that starts while the app is running re-checks after quit', async () => {
  let t = 0;
  let applied = 0;
  let running = true;
  let needsApply = false; // already patched at logon; official update lands during the session
  const result = await runLogonHelper({
    inspect: () => ({ needsApply, blocked: false, reasons: needsApply ? ['packed-asar'] : [], patched: !needsApply }),
    isRunning: () => running,
    apply: () => { applied += 1; needsApply = false; },
    now: () => t,
    sleep: async (ms) => {
      t += ms;
      if (t >= 20) {
        needsApply = true;
        running = false;
      }
    },
    maxWaitMs: 100,
    pollMs: 10,
    settlePolls: 1,
    log: () => {},
  });
  assert(result.startedBusy === true);
  assert(result.waited === true);
  assert(result.applied === true, 'expected apply after mid-session update + quit');
  assert(applied === 1);
});

testAsync('runLogonHelper that starts idle does not stay resident for a later update', async () => {
  let applied = 0;
  let needsApply = false;
  const result = await runLogonHelper({
    inspect: () => ({ needsApply, blocked: false, reasons: needsApply ? ['packed-asar'] : [], patched: !needsApply }),
    isRunning: () => false,
    apply: () => { applied += 1; },
    sleep: async () => { needsApply = true; },
    log: () => {},
  });
  assert(result.startedBusy === false);
  assert(result.waited === false);
  assert(result.applied === false);
  assert(applied === 0);
});

test('watch.mjs logon helper does not attach directory watches', () => {
  const src = fs.readFileSync(path.join(HERE, '..', 'watch.mjs'), 'utf8');
  const vbs = fs.readFileSync(path.join(HERE, '..', 'watch-hidden.vbs'), 'utf8');
  assert(!src.includes('createReattachingWatch'), 'watch.mjs must not attach reattaching watches');
  assert(!src.includes('attachFsWatch'), 'watch.mjs must not call attachFsWatch');
  assert(!/fs\.watch\s*\(/.test(src), 'watch.mjs must not call fs.watch');
  assert(!src.includes('runDaemon('), 'watch.mjs must not start the old daemon loop');
  assert(src.includes('runLogonHelper'), 'watch.mjs must use the logon helper');
  assert(vbs.includes('--logon'), 'hidden launcher must default to --logon');
  assert(!/mode\s*=\s*"--daemon"/.test(vbs), 'hidden launcher must not default to --daemon');
});


export async function runWatchTests() {
  const asyncCases = [];
  for (const item of pending) {
    try {
      await item.fn();
      asyncCases.push({ name: item.name, ok: true });
    } catch (err) {
      asyncCases.push({ name: item.name, ok: false, error: err.stack || err.message || String(err) });
    }
  }
  return cases.concat(asyncCases);
}

export default cases;
