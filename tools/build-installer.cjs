#!/usr/bin/env node
'use strict';
// Build the self-contained Windows installer and portable zip:
//   stage dump -> payload zip -> Setup.exe (payload zip embedded) -> SHA256SUMS.
// Usage: node tools/build-installer.cjs [version] [--node=<node.exe>]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const STAGE = path.join(DIST, 'stage');
let version = process.argv[2] || '0.1.0-alpha.30';
if (version.startsWith('v')) version = version.slice(1);
let nodeExe = process.execPath;
for (const a of process.argv.slice(3)) if (a.startsWith('--node=')) nodeExe = a.slice('--node='.length);

function log(...a) { console.log('[build-installer]', ...a); }
function rcopy(src, dst) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.cpSync(src, dst, { recursive: true }); }
function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function run(file, args) { log('$', path.basename(file), args.join(' ').slice(0, 240)); cp.execFileSync(file, args, { stdio: 'inherit' }); }

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(STAGE, { recursive: true });

for (const f of ['package.json', 'package-lock.json', 'LICENSE', 'README.md']) rcopy(path.join(ROOT, f), path.join(STAGE, f));
for (const d of ['demo', 'prototype', 'descriptors', 'node_modules']) rcopy(path.join(ROOT, d), path.join(STAGE, d));
fs.copyFileSync(nodeExe, path.join(STAGE, 'node.exe'));
if (fs.existsSync(path.join(path.dirname(nodeExe), 'LICENSE'))) {
  fs.mkdirSync(path.join(STAGE, 'third-party'), { recursive: true });
  fs.copyFileSync(path.join(path.dirname(nodeExe), 'LICENSE'), path.join(STAGE, 'third-party', 'node-LICENSE.txt'));
}

fs.writeFileSync(path.join(STAGE, 'VERSION.txt'),
  'Feishu Open Client ' + version + '\r\n' +
  'Unofficial open-source Feishu desktop 8.12 protocol client (local web UI + native app window).\r\n' +
  'Bundled Node runtime: ' + process.version + '\r\n' +
  'Requires Chrome, Edge, Chromium or Brave for the app window (falls back to the default browser).\r\n');
fs.writeFileSync(path.join(STAGE, 'Feishu Open Client.cmd'), [
  '@echo off',
  'setlocal',
  'cd /d "%~dp0"',
  'if not exist "%~dp0node.exe" (',
  '  echo node.exe missing. Reinstall Feishu Open Client.',
  '  pause',
  '  exit /b 1',
  ')',
  '"%~dp0node.exe" "%~dp0app\\demo\\desktop.cjs"',
  'if errorlevel 1 (',
  '  echo.',
  '  echo Feishu Open Client exited with an error.',
  '  pause',
  ')',
  '',
].join('\r\n'));

// The launcher above expects app/; keep staged application files under app/.
// (Restructure: everything except node.exe, launchers, VERSION and third-party -> app/)
const appDir = path.join(STAGE, 'app');
fs.mkdirSync(appDir, { recursive: true });
for (const name of ['demo', 'prototype', 'descriptors', 'node_modules', 'package.json', 'package-lock.json', 'LICENSE', 'README.md']) {
  fs.renameSync(path.join(STAGE, name), path.join(appDir, name));
}

const zipPath = path.join(DIST, `FeishuOpenClient-${version}-win-x64-portable.zip`);
const ps = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
  "[IO.Compression.ZipFile]::CreateFromDirectory('" + STAGE.replace(/'/g, "''") + "','" +
  zipPath.replace(/'/g, "''") + "',[IO.Compression.CompressionLevel]::Optimal,$false)";
run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
log('portable zip', fs.statSync(zipPath).size, 'bytes');

const cscPath = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
if (!fs.existsSync(cscPath)) throw new Error('csc.exe not found: ' + cscPath);
const template = fs.readFileSync(path.join(ROOT, 'tools', 'installer', 'Setup.cs'), 'utf8');
const setupPath = path.join(DIST, `FeishuOpenClient-Setup-${version}-win-x64.exe`);
// csc (net48) fails with CS0016 on the long workspace path, so compile in a short
// temp directory and copy the finished exe back into dist/.
// Node (under the workspace sandbox) cannot write to the system Temp directory, so
// use a short directory in the workspace for csc (which also dislikes long paths).
const buildTmp = path.join(ROOT, '.focbuild');
fs.rmSync(buildTmp, { recursive: true, force: true });
fs.mkdirSync(buildTmp, { recursive: true });
try {
  fs.copyFileSync(zipPath, path.join(buildTmp, 'payload.zip'));
  fs.writeFileSync(path.join(buildTmp, 'Setup.cs'), template.replace(/__APP_VERSION__/g, version));
  // Invoke csc through PowerShell: invoking csc directly from Node hits CS0016 in this
  // sandbox (whereas PowerShell -> csc in the same directory works).
  const commonCsc = ['/nologo', '/optimize+',
    '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:System.IO.Compression.FileSystem.dll'];
  const q = (s) => "'" + s.replace(/'/g, "''") + "'";
  const ps1 = ["$ErrorActionPreference='Stop'", 'Set-Location ' + q(buildTmp),
    // console uninstaller first (no payload resource -> tiny), then setup embeds it
    '& ' + q(cscPath) + ' ' + commonCsc.concat(['/target:exe', '/out:uninstaller.exe', 'Setup.cs']).map(q).join(' '),
    'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
    '& ' + q(cscPath) + ' ' + commonCsc.concat(['/target:winexe', '/out:setup.exe',
      '/resource:payload.zip,payload.zip', '/resource:uninstaller.exe,uninstall.exe',
      'Setup.cs']).map(q).join(' '),
    'exit $LASTEXITCODE', ''].join('\r\n');
  fs.writeFileSync(path.join(buildTmp, 'compile.ps1'), ps1);
  cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(buildTmp, 'compile.ps1')], { stdio: 'inherit' });
  fs.copyFileSync(path.join(buildTmp, 'setup.exe'), setupPath);
} finally {
  fs.rmSync(buildTmp, { recursive: true, force: true });
}
log('setup exe', fs.statSync(setupPath).size, 'bytes');

const git = path.join(ROOT, '..', '.tools', 'mingit', 'cmd', 'git.exe');
let mainSha = process.env.GITHUB_SHA || '';
try { mainSha = cp.execFileSync(git, ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
const files = [setupPath, zipPath].map(function (p) { return { name: path.basename(p), bytes: fs.statSync(p).size, sha256: sha256(p) }; });
const sums = files.map(function (f) { return f.sha256 + '  ' + f.name; }).join('\n') + '\n';
fs.writeFileSync(path.join(DIST, 'SHA256SUMS.txt'), sums);
fs.writeFileSync(path.join(DIST, 'installer-manifest.json'), JSON.stringify({ version, built_at: new Date().toISOString(), main: mainSha,
  node: process.version, files, sha256sums: 'SHA256SUMS.txt' }, null, 2) + '\n');
for (const f of files) log(f.name, f.bytes, 'bytes', f.sha256);
console.log('DIST=' + DIST);
