#!/usr/bin/env node
// End-to-end SSE push test: GET /api/events, send one message, expect a `push_messages`
// SSE event containing the newly sent message id.
'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const PORT = Number(process.env.SSE_PORT || 38201);
const BASE = `http://127.0.0.1:${PORT}`;

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, 'server.cjs')], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, PORT: String(PORT) } });
  try {
    for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/api/status'); if (r.ok) break; } catch {} await new Promise(r => setTimeout(r, 250)); }
    const ac = new AbortController();
    const resp = await fetch(BASE + '/api/events', { signal: ac.signal });
    console.log('SSE status', resp.status, resp.headers.get('content-type'));
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = '', hello = false, connected = false;
    const events = [];
    async function readUntil(pred, timeout = 25000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const left = end - Date.now();
        let timer;
        const piece = await Promise.race([
          reader.read(),
          new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('read timeout')), left); }),
        ]).finally(() => clearTimeout(timer));
        if (piece.done) throw new Error('SSE closed');
        buf += dec.decode(piece.value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx); buf = buf.slice(idx + 2);
          const dataLine = block.split('\n').find(x => x.startsWith('data: '));
          if (!dataLine) continue;
          let ev; try { ev = JSON.parse(dataLine.slice(6)); } catch { continue; }
          events.push(ev);
          console.log('SSE event', ev.type || '?', ev.type === 'push_messages' ? JSON.stringify(ev.messages) : '');
          if (ev.type === 'hello') hello = true;
          if (ev.type === 'frontier_connected') connected = true;
          if (pred(ev)) return ev;
        }
      }
      throw new Error('wait timed out');
    }
    await readUntil(ev => ev.type === 'hello');
    console.log('hello ok; waiting frontier_connected...');
    if (!connected) await readUntil(ev => ev.type === 'frontier_connected' || ev.type === 'frontier_error');
    const sendResp = await fetch(BASE + '/api/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: '7219294446960836612', text: '【SSE push 验证】通过 /api/send 发送，期待 /api/events 收到 push_messages。' }) });
    const sent = await sendResp.json();
    console.log('send', sendResp.status, sent.message_id, sent.position);
    if (!sent.message_id) throw new Error('send failed');
    const ev = await readUntil(e => e.type === 'push_messages' && (e.messages || []).some(m => m.id === sent.message_id), 25000);
    console.log('PUSH CONFIRMED:', JSON.stringify(ev.messages.find(m => m.id === sent.message_id)));
    try {
      const rr = await fetch(BASE + '/api/recall', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message_id: sent.message_id }) });
      console.log('recall cleanup', rr.status, await rr.text());
    } catch (e) { console.error('recall cleanup failed:', e.message); process.exitCode = 1; }
    ac.abort();
    process.exitCode = 0;
  } catch (e) { console.error('SSE TEST ERROR', e.stack || e.message); process.exitCode = 1; }
  finally { try { server.kill(); } catch {} }
})();
