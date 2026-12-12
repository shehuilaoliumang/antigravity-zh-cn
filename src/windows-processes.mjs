import { execFileSync } from 'node:child_process';
import { win32 } from 'node:path';
import { isAntigravityAppProcess, isAntigravityUpdaterProcess } from './detect.mjs';

// Use Windows PowerShell's CIM API, not the retired WMIC executable.
// Force UTF-8 so paths containing non-ASCII characters match appDir.
const script = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  '$rows = @(Get-CimInstance -ClassName Win32_Process -Property Name,ExecutablePath,CommandLine | Select-Object Name,ExecutablePath,CommandLine)',
  'ConvertTo-Json -InputObject @{ processes = $rows } -Compress -Depth 3',
].join('; ');

const updaterCandidate = /update|setup|installer|squirrel|^(_?unins|un_a|install-ia|elevated)/i;
const nullableText = (value) => value === null || typeof value === 'string';

/**
 * true = app or updater present; false = verified clear; null = unknown.
 * Never log the snapshot: process command lines may contain private data.
 */
export function probeWindowsProcesses(appDir, {
  run = execFileSync,
  systemRoot = process.env.SystemRoot,
} = {}) {
  if (!systemRoot || !win32.isAbsolute(systemRoot)) return null;
  const exe = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const stdout = run(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const { processes } = JSON.parse(stdout.replace(/^\uFEFF/, ''));
    if (!Array.isArray(processes)) return null;
    let ambiguous = false;
    for (const row of processes) {
      if (!row || typeof row.Name !== 'string' || !row.Name.trim() ||
          !nullableText(row.ExecutablePath) || !nullableText(row.CommandLine)) return null;
      const proc = { name: row.Name, executablePath: row.ExecutablePath, commandLine: row.CommandLine };
      if (isAntigravityAppProcess(proc) || isAntigravityUpdaterProcess(proc, appDir)) return true;
      // Generic updater names may need a path or command line to identify the product.
      if (updaterCandidate.test(proc.name) && !proc.executablePath?.trim() && !proc.commandLine?.trim()) {
        ambiguous = true;
      }
    }
    return ambiguous ? null : false;
  } catch {
    return null;
  }
}
