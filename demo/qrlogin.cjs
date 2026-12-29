#!/usr/bin/env node
// Feishu web QR-login bootstrap (accounts.feishu.cn qrlogin init/polling).
// This is a login helper for the Demo; it complements (not replaces) the current desktop-cookie mode.
// State (token, flow key, cookies) is written only to a local git-ignored temp path and is deleted by `clean`.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DEFAULT_STATE = path.join(ROOT, '.local', 'qrlogin.local.json');
const QR_MODULE = 'qrcode';

const BASE = 'https://accounts.feishu.cn';
const REDIRECT_URI = 'https://www.feishu.cn/messenger/';
const HEADERS = {
  'content-type': 'application/json', 'x-device-info': 'platform=websdk',
  'x-terminal-type': '2', 'x-app-id': '1', 'x-api-version': '1.0.0',
  accept: 'application/json, text/plain, */*',
  origin: 'https://accounts.feishu.cn', referer: 'https://accounts.feishu.cn/',
};

const args = process.argv.slice(2);
const cmd = args.shift() || 'help';
let stateFile = DEFAULT_STATE;
const si = args.indexOf('--state');
if (si >= 0) { stateFile = path.resolve(args[si + 1]); args.splice(si, 2); }
let sessionOut = path.join(__dirname, 'session.local.json');
const oi = args.indexOf('--out');
if (oi >= 0) { sessionOut = path.resolve(args[oi + 1]); args.splice(oi, 2); }
let authFile = null;
const ai = args.indexOf('--auth');
if (ai >= 0) { authFile = path.resolve(args[ai + 1]); args.splice(ai, 2); }

function loadState() { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); }
function saveState(s) { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s)); }
function cookieFromSetCookies(sc) { return (sc || []).map(x => x.split(';')[0]).join('; '); }
function mergeSetCookies(old, sc) {
  const map = new Map((old || []).map(x => [x.split('=')[0], x]));
  for (const c of sc || []) map.set(c.split('=')[0], c);
  return [...map.values()];
}

async function init() {
  const r = await fetch(BASE + '/accounts/qrlogin/init', { method: 'POST', headers: HEADERS, body: JSON.stringify({ biz_type: null, redirect_uri: REDIRECT_URI }), redirect: 'manual' });
  const j = await r.json().catch(() => ({}));
  const flowKey = r.headers.get('x-flow-key') || '';
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  const token = j.data && j.data.step_info && j.data.step_info.token;
  if (!flowKey || !token) { console.log('init failed', r.status, JSON.stringify(j).slice(0, 400)); process.exit(1); }
  const st = { createdAt: Date.now(), flowKey, cookies: sc, token, init: j };
  saveState(st);
  const qrContent = JSON.stringify({ qrlogin: { token } });
  const qrPath = stateFile.replace(/\.json$/, '.png');
  try {
    const QRCode = require(QR_MODULE);
    await QRCode.toFile(qrPath, qrContent, { width: 420, margin: 2 });
    console.log('QR image:', qrPath);
  } catch (e) { console.log('QR image failed (install qrcode?):', e.message); }
  console.log('init OK; state saved (token not printed). next_step=' + (j.data.next_step || '?') + '; status=' + j.data.step_info.status);
  console.log('QR string is JSON {"qrlogin":{"token":"<from state>"}}; use `poll` or `wait` after scanning with Feishu mobile.');
}
async function poll() {
  const st = loadState();
  const headers = { ...HEADERS, 'x-flow-key': st.flowKey, cookie: cookieFromSetCookies(st.cookies) };
  const r = await fetch(BASE + '/accounts/qrlogin/polling', { method: 'POST', headers, body: JSON.stringify({ biz_type: null }), redirect: 'manual' });
  const j = await r.json().catch(() => ({}));
  if (r.headers.get('x-flow-key')) st.flowKey = r.headers.get('x-flow-key');
  if (r.headers.getSetCookie) st.cookies = mergeSetCookies(st.cookies, r.headers.getSetCookie());
  st.last = { status: r.status, at: Date.now(), data: j };
  saveState(st);
  const d = (j && j.data) || {};
  const s = d.step_info || {};
  console.log('poll', r.status, 'code', j.code, 'next_step', d.next_step, 'status', s.status, 'message', j.message || '');
  if (d.next_step && d.next_step !== 'qr_login_polling') {
    console.log('NEXT', JSON.stringify(d).slice(0, 1200));
    console.log('state saved; post-scan handoff/bootstrap still needs implementing.');
    return 2;
  }
  return s.status === 5 ? 3 : 0;
}
async function wait(maxSec = 300) {
  const end = Date.now() + maxSec * 1000;
  let lastStatus = null;
  while (Date.now() < end) {
    try {
      const rc = await poll();
      const st = loadState();
      const s = st.last && st.last.data && st.last.data.data && st.last.data.data.step_info || {};
      if (s.status !== lastStatus) { lastStatus = s.status; console.log('status ->', s.status); }
      if (rc === 2) return 0;
      if (rc === 3) return 3;
    } catch (e) { console.log('poll error', e.message); }
    await new Promise(r => setTimeout(r, 1500));
  }
  console.log('wait timeout'); return 4;
}
function clean() {
  for (const f of [stateFile, stateFile.replace(/\.json$/, '.png')]) { try { fs.unlinkSync(f); console.log('removed', f); } catch {} }
}

function random19() {
  let s = '7';
  while (s.length < 19) s += String(Math.floor(Math.random() * 10));
  return s;
}

function writeSession() {
  const st = loadState();
  const d = (st.last && st.last.data && st.last.data.data) || {};
  if (d.next_step !== 'enter_app') throw new Error('login not complete: next_step=' + d.next_step);
  const frontId = d.step_info && d.step_info.front_user_id;
  let auth = {};
  try { auth = (JSON.parse(fs.readFileSync(sessionOut, 'utf8')).auth) || {}; } catch {}
  if (authFile) {
    const a = JSON.parse(fs.readFileSync(authFile, 'utf8'));
    auth = { ...(a.auth || a) };
  }
  if (!auth.userId && frontId) auth.userId = frontId;
  if (!auth.userId) throw new Error('no auth.userId (pass --auth file or create session.local.json auth first)');
  if (!auth.deviceId) {
    let did = '';
    for (const c of st.cookies || []) {
      const kv = String(c).split(';')[0];
      if (kv.startsWith('passport_web_did=')) did = kv.slice('passport_web_did='.length);
    }
    auth.deviceId = did || random19();
  }
  if (!auth.installId) auth.installId = random19();
  if (!auth.deviceType) auth.deviceType = '20KN000VCD';
  if (!auth.appId) auth.appId = '1161';
  if (!auth.appVersion) auth.appVersion = '8.12.7';
  const cookie = (st.cookies || []).map(x => x.split(';')[0]).join('; ');
  const out = { cookie, auth };
  fs.writeFileSync(sessionOut, JSON.stringify(out));
  console.log('wrote session (cookie values not printed):', sessionOut, 'cookies', (st.cookies || []).length, 'authKeys', Object.keys(auth).join(','));
}

(async () => {
  if (cmd === 'help') console.log('usage: qrlogin.cjs init | poll | wait [maxSec] | session [--auth auth.json] [--out session.local.json] | clean [--state file]');
  else if (cmd === 'init') await init();
  else if (cmd === 'poll') await poll();
  else if (cmd === 'wait') process.exit(await wait(Number(args[0] || 300)));
  else if (cmd === 'clean') clean();
  else if (cmd === 'session') writeSession();
  else console.log('unknown command', cmd);
})().catch(e => { console.error('qrlogin:', e.message); process.exit(1); });
