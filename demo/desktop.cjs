#!/usr/bin/env node
// Zero-dependency desktop shell: start the local server, open the client in a dedicated
// Chrome/Edge app window (--app, separate profile), and stop the server when the window closes.
// Usage: npm run desktop  (or double-click desktop.cmd on Windows)
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const PORT = Number(process.env.PORT || 3377);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(__dirname, '..');
const PROFILE = process.env.FEISHU_DESKTOP_PROFILE || path.join(ROOT, '.local', 'desktop-profile');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const waitSignal = () => new Promise((resolve) => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });

function browserCandidates() {
  if (process.env.FEISHU_BROWSER) return [process.env.FEISHU_BROWSER];
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
    const rel = [
      'Google\\Chrome\\Application\\chrome.exe',
      'Microsoft\\Edge\\Application\\msedge.exe',
      'Chromium\\Application\\chrome.exe',
      'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ];
    return roots.flatMap((r) => rel.map((x) => path.join(r, x)));
  }
  if (process.platform === 'darwin') {
    return ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'];
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
}

// The initial chrome.exe process can hand off to a browser process and exit immediately, so we
// detect the dedicated app window by command line (--app=BASE + our profile directory).
function appWindowPids() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const ps = 'Get-CimInstance Win32_Process -Filter "Name=\'chrome.exe\' OR Name=\'msedge.exe\' OR Name=\'brave.exe\'"'
        + ' | Where-Object { $_.CommandLine -like \'*desktop-profile*\' -and $_.CommandLine -like \'*--app=' + BASE + '*\' }'
        + ' | ForEach-Object { $_.ProcessId }';
      execFile('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 8000 }, (err, stdout) => {
        if (err) return resolve(null);
        resolve(String(stdout || '').trim().split(/\s+/).filter(Boolean).map(Number));
      });
    } else {
      execFile('pgrep', ['-f', '--app=' + BASE], { timeout: 8000 }, (err, stdout) => {
        if (err) return resolve([]);
        resolve(String(stdout || '').trim().split(/\s+/).filter(Boolean).map(Number));
      });
    }
  });
}

async function isUp() {
  try { const r = await fetch(BASE + '/api/status'); return r.ok; } catch { return false; }
}

async function main() {
  let serverChild = null;
  if (!(await isUp())) {
    serverChild = spawn(process.execPath, [path.join(__dirname, 'server.cjs')], {
      stdio: 'inherit', env: { ...process.env, PORT: String(PORT) },
    });
    for (let i = 0; i < 60 && !(await isUp()); i++) await delay(250);
    if (!(await isUp())) throw new Error('local server did not start on ' + BASE);
  } else {
    console.log('Using the server already running on ' + BASE);
  }

  const exe = browserCandidates().find((p) => p && fs.existsSync(p));
  let appChild = null;
  try {
    if (exe) {
      fs.mkdirSync(PROFILE, { recursive: true });
      console.log('Opening desktop window (app mode). Close the window to exit.');
      appChild = spawn(exe, ['--app=' + BASE + '/', '--user-data-dir=' + PROFILE,
        '--window-size=1320,920', '--no-first-run', '--no-default-browser-check', '--disable-background-mode'], { stdio: 'ignore' });
      let seen = false;
      const started = Date.now();
      while (true) {
        const pids = await appWindowPids();
        if (pids === null) { console.log('Window monitor unavailable; press Ctrl+C to stop.'); await waitSignal(); break; }
        if (pids.length) seen = true;
        else if (seen) { console.log('Desktop window closed.'); break; }
        if (!seen && Date.now() - started > 15000) { console.log('Could not detect app window; press Ctrl+C to stop.'); await waitSignal(); break; }
        await delay(seen ? 1200 : 500);
      }
    } else {
      console.log('No Chromium browser found; opening the default browser. Press Ctrl+C to stop the server.');
      const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', BASE + '/']]
        : process.platform === 'darwin' ? ['open', [BASE + '/']] : ['xdg-open', [BASE + '/']];
      spawn(cmd, args, { stdio: 'ignore' });
      await waitSignal();
    }
  } finally {
    try { if (appChild && !appChild.killed) appChild.kill(); } catch {}
    try { if (serverChild && !serverChild.killed) serverChild.kill(); } catch {}
  }
  process.exit(0);
}

main().catch((e) => { console.error('desktop launcher:', e.message); process.exit(1); });
