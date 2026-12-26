// Reusable Feishu web QR-login core (accounts.feishu.cn /accounts/qrlogin/*).
// Kept separate from the CLI so the demo server can offer QR login in the UI.
// State (flowKey/cookies/token) stays in memory; never logged or committed.
'use strict';
const QRCode = require('qrcode');
const BASE = 'https://accounts.feishu.cn';
// Normal web messenger login (not the open-platform developer console): the
// open-platform session got admin-policy 403 on FILE download; this redirect
// yields the regular Feishu web login session.
const REDIRECT_URI = 'https://www.feishu.cn/messenger/';
const HEADERS = {
  'content-type': 'application/json', 'x-device-info': 'platform=websdk',
  'x-terminal-type': '2', 'x-app-id': '7', 'x-api-version': '1.0.0',
  accept: 'application/json, text/plain, */*',
  origin: 'https://accounts.feishu.cn', referer: 'https://accounts.feishu.cn/',
};
function cookieHeader(cookies) { return (cookies || []).map(x => x.split(';')[0]).join('; '); }
function mergeCookies(old, sc) {
  const map = new Map((old || []).map(x => [x.split('=')[0], x]));
  for (const c of sc || []) map.set(c.split('=')[0], c);
  return [...map.values()];
}
async function initQrLogin() {
  const r = await fetch(BASE + '/accounts/qrlogin/init', { method: 'POST', headers: HEADERS, body: JSON.stringify({ biz_type: null, redirect_uri: REDIRECT_URI }), redirect: 'manual' });
  const j = await r.json().catch(() => ({}));
  const flowKey = r.headers.get('x-flow-key') || '';
  const cookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  const token = j.data && j.data.step_info && j.data.step_info.token;
  if (!flowKey || !token) throw new Error('qrlogin init failed HTTP ' + r.status);
  return { createdAt: Date.now(), flowKey, cookies, token, next_step: j.data && j.data.next_step, status: j.data && j.data.step_info && j.data.step_info.status };
}
async function pollQrLogin(state) {
  const headers = { ...HEADERS, 'x-flow-key': state.flowKey, cookie: cookieHeader(state.cookies) };
  const r = await fetch(BASE + '/accounts/qrlogin/polling', { method: 'POST', headers, body: JSON.stringify({ biz_type: null }), redirect: 'manual' });
  const j = await r.json().catch(() => ({}));
  if (r.headers.get('x-flow-key')) state.flowKey = r.headers.get('x-flow-key');
  if (r.headers.getSetCookie) state.cookies = mergeCookies(state.cookies, r.headers.getSetCookie());
  state.last = { status: r.status, at: Date.now(), data: j };
  return { httpStatus: r.status, body: j, data: (j && j.data) || {}, state };
}
async function qrDataUrl(token) {
  return await QRCode.toDataURL(JSON.stringify({ qrlogin: { token } }), { width: 420, margin: 2 });
}
module.exports = { initQrLogin, pollQrLogin, qrDataUrl, cookieHeader };
