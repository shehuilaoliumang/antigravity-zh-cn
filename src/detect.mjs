/**
 * Read-only inspection of an Antigravity install layout and patch state.
 * Paths are always provided by the caller; this module never hard-codes a user profile.
 */
import fs from 'node:fs';
import path from 'node:path';

import { readAppVersion, statusOfApp, appRoot } from '../patch.mjs';
import { MARKER_BEGIN } from './native-patches.mjs';
import { readAsarEntry, sha256File } from './asar.mjs';

function exists(p) {
  return !!(p && fs.existsSync(p));
}

export function readVersionFromAsar(asarPath) {
  try {
    const buf = readAsarEntry(asarPath, 'package.json');
    if (!buf) return 'unknown';
    const pkg = JSON.parse(buf.toString('utf8'));
    const v = String(pkg.version || '').trim();
    if (/^\d+\.\d+/.test(v)) return v;
  } catch {
    // ignore unreadable or unofficial trees
  }
  return 'unknown';
}

export function isFullyPatched(status) {
  if (!status || !Array.isArray(status.files) || status.files.length === 0) return false;
  return status.files.every((f) => f.state === 'patched-v2' || f.state === 'already-applied' || f.state === 'patched');
}

function preloadHasMarker(appPath) {
  try {
    const text = fs.readFileSync(path.join(appPath, 'dist', 'preload.js'), 'utf8');
    return text.includes(MARKER_BEGIN);
  } catch {
    return false;
  }
}

export function inspectInstall(appDir) {
  const resolved = path.resolve(appDir);
  const resources = path.join(resolved, 'resources');
  const { appPath } = appRoot(resolved);
  const asarPath = path.join(resources, 'app.asar');
  const disabledPath = path.join(resources, 'app.asar.disabled');
  const hasApp = exists(path.join(appPath, 'dist'));
  const hasAsar = exists(asarPath);
  const hasDisabled = exists(disabledPath);

  let layout = 'missing';
  if (hasAsar && hasDisabled) layout = 'asar-with-disabled';
  else if (hasAsar && hasApp) layout = 'asar-shadows-app';
  else if (hasAsar && !hasApp) layout = 'packed-asar';
  else if (hasApp) layout = 'unpacked-app';

  let appVersion = 'unknown';
  if (hasApp) appVersion = readAppVersion(appPath);
  if (appVersion === 'unknown' && hasAsar) appVersion = readVersionFromAsar(asarPath);

  const asarSha256 = hasAsar ? sha256File(asarPath) : null;
  const status = hasApp ? statusOfApp({ appPath }) : { appPath, exists: false, files: [], layout };
  const patched = hasApp && isFullyPatched(status) && preloadHasMarker(appPath);

  const reasons = [];
  let blocked = false;
  if (layout === 'missing') {
    reasons.push('install-missing');
    blocked = true;
  } else if (layout === 'asar-with-disabled') {
    reasons.push('asar-with-disabled');
  } else if (layout === 'packed-asar') {
    reasons.push('packed-asar');
  } else if (layout === 'asar-shadows-app') {
    reasons.push('asar-shadows-app');
  } else if (!patched) {
    if (!preloadHasMarker(appPath)) reasons.push('markers-missing');
    const pending = (status.files || []).filter((f) => f.state !== 'patched-v2' && f.state !== 'already-applied' && f.state !== 'patched');
    if (pending.length) reasons.push('native-unpatched');
    if (!reasons.length) reasons.push('not-patched');
  }

  const needsApply = !blocked && reasons.length > 0;
  return {
    appVersion,
    layout,
    hasApp,
    hasAsar,
    hasDisabled,
    asarSha256,
    patched,
    needsApply,
    blocked,
    reasons,
    patchFiles: (status.files || []).map((f) => ({ file: f.file, state: f.state })),
  };
}

export function planReapply(report, { running = false, dryRun = false } = {}) {
  if (!report) return { action: 'abort', reason: 'no-report' };
  if (report.blocked) return { action: 'blocked', reason: report.reasons[0] || 'blocked' };
  if (!report.needsApply) return { action: 'noop', reason: 'already-patched' };
  if (running && dryRun) return { action: 'would-wait', reason: report.reasons[0] };
  if (running) return { action: 'wait-then-apply', reason: report.reasons[0] };
  if (dryRun) return { action: 'would-apply', reason: report.reasons[0] };
  return { action: 'apply', reason: report.reasons[0] };
}

/**
 * Drive one detect / wait / apply cycle. All side effects are injected.
 * neverKills: there is no kill hook; isRunning is read-only.
 */
export async function runReapplyCycle(options) {
  const {
    inspect,
    isRunning,
    apply,
    sleep = async () => {},
    now = () => Date.now(),
    maxWaitMs = 8 * 60 * 60 * 1000,
    pollMs = 15 * 1000,
    dryRun = false,
    log = () => {},
  } = options;

  const report = inspect();
  const running = !!(isRunning && isRunning());
  const plan = planReapply(report, { running, dryRun });
  const result = { report, plan, waited: false, applied: false, timedOut: false };

  if (plan.action === 'noop') {
    log('already-patched');
    return result;
  }
  if (plan.action === 'blocked') {
    log('blocked:' + plan.reason);
    return result;
  }
  if (plan.action === 'would-wait' || plan.action === 'would-apply') {
    log(plan.action + ':' + plan.reason);
    return result;
  }
  if (plan.action === 'wait-then-apply') {
    log('waiting-for-exit');
    result.waited = true;
    const deadline = now() + maxWaitMs;
    while (isRunning()) {
      if (now() >= deadline) {
        result.timedOut = true;
        log('wait-timeout');
        return result;
      }
      await sleep(pollMs);
    }
    log('process-exited');
  }
  if (dryRun) {
    log('would-apply:' + plan.reason);
    return result;
  }
  log('applying:' + plan.reason);
  result.applyResult = await Promise.resolve(apply());
  result.applied = true;
  log('applied');
  return result;
}


function slash(p) {
  return String(p || '').replace(/\//g, '\\').toLowerCase();
}

export function isAntigravityAppProcess(proc) {
  const name = String(proc && proc.name ? proc.name : '').toLowerCase();
  return name === 'antigravity' || name === 'antigravity.exe';
}

export function isAntigravityUpdaterProcess(proc, appDir) {
  const name = String(proc && proc.name ? proc.name : '').toLowerCase();
  if (isAntigravityAppProcess(proc)) return false;
  const exe = slash(proc && (proc.executablePath || proc.path));
  const cmd = slash(proc && proc.commandLine);
  const hay = (exe + ' ' + cmd).trim();
  if (hay.includes('antigravity-zh-cn')) return false;
  const root = slash(appDir).replace(/\\+$/, '');
  const related = Boolean(
    (root && hay.includes(root)) ||
    hay.includes('\\programs\\antigravity') ||
    hay.includes('antigravity setup') ||
    hay.includes('antigravity-setup') ||
    hay.includes('antigravity installer') ||
    hay.includes('\\antigravity\\update.exe') ||
    hay.includes('\\antigravity\\unins')
  );
  if (/^unins\d+(\.exe)?$/.test(name) && related) return true;
  if (name === 'update.exe' && related) return true;
  if (name === 'squirrel.exe' && related) return true;
  if (/antigravity[\s\-_]*setup(\.exe)?$/.test(name)) return true;
  if (/antigravity[\s\-_]*updater?(\.exe)?$/.test(name)) return true;
  if (/antigravity[\s\-_]*installer(\.exe)?$/.test(name)) return true;
  if (related && /setup|installer|update/.test(name) && /antigravity/.test(name + ' ' + hay)) return true;
  if (related && /^(_?unins|un_a|install-ia|elevated)/.test(name)) return true;
  return false;
}

export function shouldWaitForCleanQuit({ running = false, updaterRunning = false } = {}) {
  return !!(running || updaterRunning);
}

/**
 * Logon-only helper. Never watches directories.
 * If the app / official updater is already running at start, wait by
 * process poll only, then apply if needed, then exit.
 * If they are already gone at start, check once and exit (do not stay
 * resident for a later mid-day launch).
 */
export async function runLogonHelper(options) {
  const {
    inspect,
    isRunning,
    isUpdater = () => false,
    probeProcesses = () => isRunning?.() || isUpdater(),
    apply,
    sleep = async () => {},
    now = () => Date.now(),
    maxWaitMs = 8 * 60 * 60 * 1000,
    pollMs = 2000,
    settlePolls = 2,
    dryRun = false,
    log = () => {},
    shouldStop = () => false,
  } = options;

  const probe = () => {
    try {
      const value = probeProcesses();
      return typeof value === 'boolean' ? value : null;
    } catch {
      return null;
    }
  };
  const initial = probe();
  const result = {
    startedBusy: initial === true,
    waited: false,
    applied: false,
    timedOut: false,
    probeUnknown: false,
    report: null,
    plan: null,
  };
  const skipUnknown = () => {
    result.probeUnknown = true;
    result.plan = { action: 'skip', reason: 'process-state-unknown' };
    log('process-state-unknown; not writing');
    return result;
  };
  if (initial === null) return skipUnknown();

  if (result.startedBusy) {
    log('waiting-for-clean-quit');
    result.waited = true;
    const deadline = now() + maxWaitMs;
    let idleHits = 0;
    while (!shouldStop()) {
      const current = probe();
      if (current === null) return skipUnknown();
      if (current === false) {
        idleHits += 1;
        if (idleHits >= settlePolls) break;
      } else {
        idleHits = 0;
      }
      if (now() >= deadline) {
        result.timedOut = true;
        log('wait-timeout');
        return result;
      }
      await sleep(pollMs);
    }
    if (shouldStop()) {
      log('logon-stop');
      return result;
    }
    log('process-exited');
  }

  const report = inspect();
  result.report = report;
  const plan = planReapply(report, { dryRun });
  result.plan = plan;
  if (plan.action !== 'apply' && plan.action !== 'would-apply') {
    log(plan.action + (plan.reason ? ':' + plan.reason : ''));
    return result;
  }

  // Inspecting or hashing the installation can take time; recheck just before writing.
  const current = probe();
  if (current === null) return skipUnknown();
  if (current || shouldStop()) {
    if (current) result.plan = planReapply(report, { running: true, dryRun });
    log(current ? 'busy-before-apply; not writing' : 'logon-stop');
    return result;
  }
  if (dryRun) {
    log('would-apply:' + plan.reason);
    return result;
  }
  log('applying:' + plan.reason);
  result.applyResult = await Promise.resolve(apply());
  result.applied = true;
  log('applied');
  return result;
}
