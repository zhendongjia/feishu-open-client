#!/usr/bin/env node
// Read-only live regression for the v0.1.0-alpha.5 desktop-parity features.
// Needs a valid local session; starts its own server. Never sends messages or changes state.
// Run: node demo/smoke-alpha5.cjs
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.SMOKE_ALPHA5_PORT || 38210);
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
  const r = await fetch(BASE + p, { method, headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get('content-type') || '';
  if (ct.includes('application/json')) return { status: r.status, json: await r.json().catch(() => ({})) };
  return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()), ct };
}
function waitServer() {
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const timer = setInterval(async () => {
      attempts++;
      try { const r = await fetch(BASE + '/api/status'); if (r.ok) { clearInterval(timer); resolve(); } } catch {}
      if (attempts > 60) { clearInterval(timer); reject(new Error('server timeout')); }
    }, 250);
  });
}

(async () => {
  server = spawn(process.execPath, [path.join(__dirname, 'server.cjs')], {
    stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PORT: String(PORT) },
  });
  await waitServer();

  const st = await req('GET', '/api/status');
  ok('status', st.status === 200 && st.json.loggedIn === true, 'user_id=' + (st.json.user_id || ''));
  const selfId = String(st.json.user_id || '');

  const chatsResp = await req('GET', '/api/chats');
  const chats = chatsResp.json.chats || [];
  ok('chats', chatsResp.status === 200 && chats.length > 0, 'count=' + chats.length);
  ok('chat metadata fields', chats.some(c => c.chat_mode !== undefined) && chats.every(c => c.type !== undefined));
  const ann = chats.find(c => c.has_announcement);
  ok('has_announcement exposed', !!ann, 'count=' + chats.filter(c => c.has_announcement).length);
  ok('description exposed', chats.some(c => typeof c.description === 'string' && c.description.length > 0));

  const ua = await req('GET', '/api/unread_at');
  ok('unread_at', ua.status === 200 && ua.json.message_count > 0 && ua.json.chat_count > 0,
    'msgs=' + ua.json.message_count + ' chats=' + ua.json.chat_count);
  ok('unread_at chat ids valid', (ua.json.chat_ids || ua.json.chats || []).length > 0 && (ua.json.chats || []).every(x => x.chat_id));

  const bc = await req('GET', '/api/bot_chats');
  ok('bot_chats', bc.status === 200 && bc.json.checked_p2p > 0, 'p2p=' + bc.json.checked_p2p + ' bots=' + bc.json.count);
  ok('bot ids in chat list', (bc.json.chat_ids || []).every(id => chats.some(c => c.chat_id === id)));

  const selfChat = chats.find(c => /自己/.test(c.title || '')) || chats.find(c => c.chat_id === process.env.SMOKE_CHAT_ID) || chats[0];
  const msgsResp = await req('GET', '/api/messages?chat_id=' + encodeURIComponent(selfChat.chat_id));
  const msgs = msgsResp.json.messages || [];
  ok('full history', msgsResp.status === 200 && msgsResp.json.full_history === true && msgs.length > 0,
    'chat=' + selfChat.chat_id + ' count=' + msgs.length);
  const own = msgs.filter(m => String(m.from_id) === selfId && m.status === 'NORMAL').slice(-1)[0];
  ok('own message for read state', !!own);

  if (own) {
    const rs = await req('GET', '/api/read_state?chat_id=' + encodeURIComponent(selfChat.chat_id) + '&message_id=' + encodeURIComponent(own.id));
    ok('read_state', rs.status === 200 && rs.json.read_states && rs.json.read_states[own.id] && typeof rs.json.read_states[own.id].read_count === 'number',
      'readCount=' + (rs.json.read_states && rs.json.read_states[own.id] ? rs.json.read_states[own.id].read_count : '?'));
  }

  const pins = await req('GET', '/api/pins?chat_id=' + encodeURIComponent(selfChat.chat_id));
  ok('pins', pins.status === 200 && Array.isArray(pins.json.pins) && typeof pins.json.pin_count === 'number', 'count=' + pins.json.pin_count);
  const favs = await req('GET', '/api/favorites?count=20');
  ok('favorites', favs.status === 200 && Array.isArray(favs.json.favorites) && favs.json.count > 0 && favs.json.favorites.some(f => f.message), 'count=' + favs.json.count);
  const todos = await req('GET', '/api/todos?count=100');
  ok('todos', todos.status === 200 && todos.json.count > 0 && typeof todos.json.has_more === 'boolean', 'count=' + todos.json.count);
  const docs = await req('GET', '/api/docs_history?count=30');
  ok('docs_history', docs.status === 200 && docs.json.count > 0 && docs.json.docs.some(d => /^https:\/\//.test(d.url || '')), 'count=' + docs.json.count);
  const cals = await req('GET', '/api/calendars');
  ok('calendars', cals.status === 200 && cals.json.count > 0, 'count=' + cals.json.count);
  const calEvents = await req('GET', '/api/calendar_events');
  ok('calendar_events', calEvents.status === 200 && Array.isArray(calEvents.json.events), 'count=' + calEvents.json.count);
  const prof = await req('GET', '/api/profile');
  ok('profile', prof.status === 200 && typeof prof.json.name === 'string' && prof.json.name.length > 0, 'nameLen=' + (prof.json.name || '').length);

  const group = chats.find(c => c.chat_id === '7712011888304884996') || chats.filter(c => c.type !== 'P2P').sort((a, b) => (b.member_count || 0) - (a.member_count || 0))[0] || chats[0];
  const ch = await req('GET', '/api/chatters?chat_id=' + encodeURIComponent(group.chat_id));
  ok('members', ch.status === 200 && (ch.json.chatters || []).length > 1, 'chat=' + group.chat_id + ' count=' + (ch.json.chatters || []).length);

  if (ann) {
    const ci = await req('GET', '/api/chat_info?chat_id=' + encodeURIComponent(ann.chat_id));
    ok('chat_info announcement', ci.status === 200 && !!ci.json.announcement &&
      (String(ci.json.announcement.content || '').length > 0 || !!ci.json.announcement.doc_url),
      'len=' + String(ci.json.announcement && ci.json.announcement.content || '').length + ' docUrl=' + !!(ci.json.announcement && ci.json.announcement.doc_url));
  }

  const rx = await req('GET', '/api/reactions?message_id=7717887913391934490&detail=1');
  const rxGood = (rx.json.message_reactions || []).some(mr => (mr.reactions || []).some(r => Number(r.count) > 0 && Array.isArray(r.userIds) && r.userIds.length > 0));
  ok('reaction detail userIds', rx.status === 200 && rxGood);

  const thread = await req('GET', '/api/thread_messages?chat_id=' + encodeURIComponent(selfChat.chat_id) + '&thread_id=7723582205515009298');
  ok('thread protocol', thread.status === 200 && thread.json.thread_protocol === true, 'count=' + thread.json.count);

  const guardedMute = await req('POST', '/api/chat_mute', { chat_id: selfChat.chat_id, muted: true });
  ok('chat_mute guarded', guardedMute.status === 403, 'status=' + guardedMute.status);
  if (own) {
    const guardedFav = await req('POST', '/api/favorite', { chat_id: selfChat.chat_id, message_id: own.id });
    ok('favorite guarded', guardedFav.status === 403, 'status=' + guardedFav.status);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
})().catch(e => { console.error('smoke-alpha5 error:', e.stack || e.message); process.exitCode = 1; }).finally(() => {
  if (server && server.pid) try { server.kill(); } catch {}
});
