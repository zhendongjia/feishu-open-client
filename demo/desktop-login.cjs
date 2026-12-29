'use strict';
// Import the already-signed-in Feishu desktop cookie session on Windows.
// Reads %APPDATA%\LarkShell\aha\users\*\profile_explorer\Network\Cookies.
// The DB is locked while Feishu is running, so stage it through a VSS shadow copy when
// a plain file copy fails. The cookie encryption key comes from "Local State" (DPAPI).
// Secrets never leave this machine and are never logged.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const LOCAL_DIR = path.join(ROOT, '.local');
const WANTED = ['session', 'session_list', 'sl_session'];

function larkBase() {
  return process.env.FEISHU_DESKTOP_USER_DATA || path.join(process.env.APPDATA || '', 'LarkShell');
}

function findCookieDb() {
  const base = larkBase();
  const users = path.join(base, 'aha', 'users');
  let names = [];
  try { names = fs.readdirSync(users, { withFileTypes: true }).filter(x => x.isDirectory()).map(x => x.name); } catch {}
  for (const n of names) {
    const p = path.join(users, n, 'profile_explorer', 'Network', 'Cookies');
    if (fs.existsSync(p)) return { cookieDb: p, base };
  }
  const p2 = path.join(base, 'Default', 'Network', 'Cookies');
  if (fs.existsSync(p2)) return { cookieDb: p2, base };
  throw new Error('Feishu desktop cookie database not found under ' + base + ' (is the Windows Feishu desktop app installed and logged in?)');
}

function psQuote(s) { return "'" + String(s).replace(/'/g, "''") + "'"; }

function runPowerShell(script, timeout = 60000) {
  const enc = Buffer.from(script, 'utf16le').toString('base64');
  return cp.execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc],
    { encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true }).trim();
}

function stageCookieDb(cookieDb) {
  fs.mkdirSync(LOCAL_DIR, { recursive: true });
  const out = path.join(LOCAL_DIR, 'desktop-cookies.sqlite');
  try { fs.copyFileSync(cookieDb, out); return out; } catch {}
  const root = path.parse(cookieDb).root; // e.g. C:\
  const script = [
    "$ErrorActionPreference='Stop'",
    '$src=' + psQuote(cookieDb),
    '$out=' + psQuote(out),
    'try { Copy-Item -LiteralPath $src -Destination $out -Force -ErrorAction Stop; exit 0 } catch {}',
    '$cls=[wmiclass]"root\\cimv2:Win32_ShadowCopy"',
    "$r=$cls.Create(" + psQuote(root) + ",'ClientAccessible')",
    'if(-not $r.ShadowID){ throw "VSS shadow creation failed" }',
    'try {',
    '  $sh=Get-CimInstance Win32_ShadowCopy | Where-Object ID -eq $r.ShadowID',
    '  $dc=$sh.DeviceObject',
    '  $rel=$src.Substring(2)',
    '  Copy-Item -LiteralPath ($dc + "\\" + $rel) -Destination $out -Force -ErrorAction Stop',
    '} finally {',
    '  & vssadmin.exe delete shadows /shadow=$($r.ShadowID) /quiet | Out-Null',
    '}',
    'if(-not (Test-Path -LiteralPath $out)){ throw "cookie db copy failed" }',
  ].join('\r\n');
  runPowerShell(script, 120000);
  return out;
}

function getDpapiKey(base) {
  const lsPath = path.join(base, 'Local State');
  if (!fs.existsSync(lsPath)) throw new Error('Feishu Local State file not found: ' + lsPath);
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$ls=Get-Content -LiteralPath ' + psQuote(lsPath) + ' -Raw | ConvertFrom-Json',
    '$b=[Convert]::FromBase64String($ls.os_crypt.encrypted_key)',
    'if([Text.Encoding]::ASCII.GetString($b[0..4]) -ne "DPAPI"){ throw "unexpected encrypted_key prefix" }',
    '$key=[System.Security.Cryptography.ProtectedData]::Unprotect($b[5..($b.Length-1)],$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Convert]::ToBase64String($key)',
  ].join('\r\n');
  const out = runPowerShell(script, 30000).split(/\r?\n/).filter(Boolean).pop() || '';
  const key = Buffer.from(out.trim(), 'base64');
  if (key.length !== 32) throw new Error('unexpected DPAPI key length ' + key.length);
  return key;
}

function decryptCookie(encrypted, key, host) {
  const ev = Buffer.from(encrypted || []);
  if (ev.length < 31 || ev.subarray(0, 3).toString() !== 'v10') throw new Error('unsupported cookie cipher (not v10)');
  const nonce = ev.subarray(3, 15), tag = ev.subarray(ev.length - 16), ct = ev.subarray(15, ev.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  d.setAuthTag(tag);
  let pt = Buffer.concat([d.update(ct), d.final()]);
  if (pt.length >= 32 && pt.subarray(0, 32).equals(crypto.createHash('sha256').update(host).digest())) pt = pt.subarray(32);
  return pt.toString('utf8');
}

function random19() {
  let s = '7';
  while (s.length < 19) s += String(crypto.randomInt(0, 10));
  return s;
}

// Returns { cookie, auth } for the already-signed-in Windows Feishu desktop app.
// Uses desktop-cohort cookies, which keep full desktop file-download permission.
async function importDesktopSession(opts = {}) {
  const { cookieDb, base } = findCookieDb();
  let staged = null;
  const ownsStaged = !opts.stagedPath;
  let db = null;
  try {
    staged = opts.stagedPath || stageCookieDb(cookieDb);
    const key = getDpapiKey(base);
    db = new DatabaseSync(staged);
    const rows = db.prepare('select host_key,name,value,encrypted_value from cookies').all();
    const got = {};
    for (const r of rows) {
      if (!WANTED.includes(r.name)) continue;
      if (!/^\.?[^.]*feishu\.cn$/.test(r.host_key || '')) continue;
      try {
        const val = r.encrypted_value && Buffer.from(r.encrypted_value).length
          ? decryptCookie(r.encrypted_value, key, r.host_key) : String(r.value || '');
        if (val) got[r.name] = val;
      } catch (e) { /* skip unreadable cookie */ }
    }
    if (!got.session) throw new Error('desktop session cookie not found/decryptable (log in with the Feishu desktop app first)');
    const cookie = WANTED.filter(n => got[n]).map(n => n + '=' + got[n]).join('; ');
    const webBase = opts.base || process.env.FEISHU_WEB_BASE || 'https://roborock.feishu.cn';
    const rr = await fetch(webBase + '/space/api/user/', {
      headers: { cookie, accept: 'application/json', referer: webBase + '/' },
      signal: AbortSignal.timeout(15000),
    });
    const jj = await rr.json().catch(() => ({}));
    const userId = String((jj.data && (jj.data.id || jj.data.user_id)) || '');
    if (!userId) throw new Error('desktop cookie imported but /space/api/user/ did not return a user id (HTTP ' + rr.status + ')');
    const auth = {
      userId, deviceId: random19(), installId: random19(), deviceType: '20KN000VCD',
      appId: '1161', appVersion: '8.12.7', terminalType: '1',
    };
    return { cookie, auth, cookieNames: WANTED.filter(n => got[n]), via: 'desktop' };
  } finally {
    try { if (db) db.close(); } catch {}
    try { if (ownsStaged && staged && fs.existsSync(staged)) fs.unlinkSync(staged); } catch {}
  }
}

module.exports = { importDesktopSession };
