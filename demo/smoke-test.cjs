#!/usr/bin/env node
// Live smoke test for the standalone Feishu demo server (needs a valid session).
// Run from the workspace root: node demo/smoke-test.cjs
// It starts its own server on a random-ish port (SMOKE_PORT or 38200) and reads only;
// it verifies that write endpoints stay guarded when auth.allowSend is absent.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.SMOKE_PORT || 38200);
const BASE = `http://127.0.0.1:${PORT}`;
const sessionFile = process.env.FEISHU_SESSION_JSON || path.join(__dirname, 'session.local.json');
if (!fs.existsSync(sessionFile)) { console.error('missing session:', sessionFile); process.exit(1); }
try {
  const _pre = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
  if (_pre && _pre.auth && _pre.auth.allowSend === true) {
    console.error('Refusing read-only smoke: ' + sessionFile + ' has auth.allowSend=true; guarded-write checks would attempt writes. Use a read-only session (unset allowSend).');
    process.exit(1);
  }
} catch (e) { console.error('cannot parse session for read-only preflight:', e.message); process.exit(1); }

let pass = 0, fail = 0, server;
function ok(name, cond, detail = '') {
  if (cond) { pass++; console.log('PASS', name, detail); }
  else { fail++; console.log('FAIL', name, detail); }
}
async function req(method, p, body) {
  const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || '';
  if (ct.includes('application/json')) return { status: r.status, json: await r.json() };
  return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()), ct };
}
function waitServer() {
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const t = setInterval(async () => {
      attempts++;
      try { const r = await fetch(BASE + '/api/status'); if (r.ok) { clearInterval(t); resolve(); } }
      catch {}
      if (attempts > 40) { clearInterval(t); reject(new Error('server timeout')); }
    }, 250);
  });
}

(async () => {
  server = spawn(process.execPath, [path.join(__dirname, 'server.cjs')], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PORT: String(PORT) } });
  await waitServer();

  const st = await req('GET', '/api/status');
  ok('status', st.status === 200 && st.json.loggedIn === true, 'user_id=' + (st.json.user_id || ''));

  const chatsResp = await req('GET', '/api/chats');
  const chats = chatsResp.json.chats || [];
  ok('chats', chatsResp.status === 200 && chats.length > 0, 'count=' + chats.length);
  const named = chats.filter(c => c.title && c.title.length).length;
  ok('chat titles', named > 0, `named=${named}/${chats.length}`);

  const candidates = chats.filter(c => Number(c.last_message_position) > 0).sort((a, b) => Number(a.last_message_position) - Number(b.last_message_position));
  const pick = process.env.SMOKE_CHAT_ID || (candidates[0] && candidates[0].chat_id) || chats[0].chat_id;
  const msgsResp = await req('GET', '/api/messages?chat_id=' + encodeURIComponent(pick));
  const msgs = msgsResp.json.messages || [];
  ok('full history', msgsResp.status === 200 && msgsResp.json.full_history === true && msgs.length > 0, `chat=${pick} count=${msgs.length} last=${msgsResp.json.last_message_position}`);

  const pos = await req('GET', '/api/position?chat_id=' + encodeURIComponent(pick));
  ok('position', pos.status === 200 && Number(pos.json.last_message_position) === Number(msgsResp.json.last_message_position), 'last=' + pos.json.last_message_position);

  const q = '的';
  const sr = await req('GET', '/api/search?chat_id=' + encodeURIComponent(pick) + '&q=' + encodeURIComponent(q));
  ok('local search', sr.status === 200 && sr.json.scanned === msgs.length, `count=${sr.json.count} scanned=${sr.json.scanned}`);

  const ch = await req('GET', '/api/chatters?chat_id=' + encodeURIComponent(pick));
  ok('chatters', ch.status === 200 && Array.isArray(ch.json.chatters) && ch.json.chatters.length >= 1, 'count=' + (ch.json.chatters || []).length);

  const cals = await req('GET', '/api/calendars');
  ok('calendars', cals.status === 200 && cals.json.count > 0, 'count=' + cals.json.count);
  const ev = await req('GET', '/api/calendar_events');
  ok('calendar events', ev.status === 200 && Array.isArray(ev.json.events), 'count=' + ev.json.count);

  const prof = await req('GET', '/api/profile');
  ok('profile', prof.status === 200 && typeof prof.json.name === 'string' && prof.json.name.length > 0, 'nameLen=' + (prof.json.name || '').length);

  const imgMsg = msgs.find(m => m.media && m.media.kind === 'image');
  if (imgMsg) {
    const ir = await req('GET', '/api/image?chat_id=' + encodeURIComponent(pick) + '&message_id=' + encodeURIComponent(imgMsg.id));
    ok('image download', ir.status === 200 && ir.bytes && ir.bytes.length > 100, `bytes=${ir.bytes ? ir.bytes.length : 0} ${ir.ct}`);
  } else ok('image download', true, 'skipped (no image in picked chat)');

  const fileMsg = msgs.find(m => m.media && m.media.kind === 'file');
  if (fileMsg) {
    const fr = await req('GET', '/api/file?chat_id=' + encodeURIComponent(pick) + '&message_id=' + encodeURIComponent(fileMsg.id));
    ok('file download', fr.status === 200 && fr.bytes && fr.bytes.length === Number(fileMsg.media.size), `bytes=${fr.bytes ? fr.bytes.length : 0} meta=${fileMsg.media.size}`);
  } else ok('file download', true, 'skipped (no file in picked chat)');

  const g1 = await req('POST', '/api/send', { chat_id: pick, text: 'smoke should be blocked' });
  ok('send guarded', g1.status === 403, 'status=' + g1.status);
  const g2 = await req('POST', '/api/recall', { message_id: 'not-sent' });
  ok('recall guarded', g2.status === 403, 'status=' + g2.status);

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
})().catch(e => { console.error('smoke error:', e.stack || e.message); process.exitCode = 1; }).finally(() => {
  if (server && server.pid) try { server.kill(); } catch {}
});
