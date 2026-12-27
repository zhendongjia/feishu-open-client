#!/usr/bin/env node
// Test Frontier auto-reconnect through the SSE endpoint:
//   SSE frontier_connected -> test-hook close -> frontier_closed -> reconnect -> push still works.
'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const PORT = Number(process.env.SSE_PORT || 38251);
const BASE = `http://127.0.0.1:${PORT}`;

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, 'server.cjs')], {
    stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, PORT: String(PORT), FEISHU_TEST_HOOKS: '1' },
  });
  try {
    for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/api/status'); if (r.ok) break; } catch {} await new Promise(r => setTimeout(r, 250)); }
    const ac = new AbortController();
    const resp = await fetch(BASE + '/api/events', { signal: ac.signal });
    console.log('SSE status', resp.status);
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    async function nextMatching(pred, timeout = 20000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        let timer;
        const piece = await Promise.race([reader.read(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), end - Date.now()); })]).finally(() => clearTimeout(timer));
        if (piece.done) throw new Error('SSE closed');
        buf += dec.decode(piece.value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = block.split('\n').find(x => x.startsWith('data: '));
          if (!line) continue;
          let ev; try { ev = JSON.parse(line.slice(6)); } catch { continue; }
          console.log('event', ev.type, ev.reconnect ? 'reconnect' : '');
          if (pred(ev)) return ev;
        }
      }
      throw new Error('event wait timeout');
    }
    await nextMatching(ev => ev.type === 'frontier_connected');
    const closeResp = await fetch(BASE + '/api/_test/frontier/close', { method: 'POST' });
    console.log('test hook close', closeResp.status, await closeResp.text());
    await nextMatching(ev => ev.type === 'frontier_closed');
    const rec = await nextMatching(ev => ev.type === 'frontier_connected' && ev.reconnect === true, 15000);
    console.log('reconnected', rec.reconnect === true);
    const sr = await fetch(BASE + '/api/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: '7219294446960836612', text: '【reconnect 验证】Frontier 自动重连后应收到此 push。' }) });
    const sent = await sr.json();
    console.log('sent', sr.status, sent.message_id, sent.position);
    if (!sent.message_id) throw new Error('send failed');
    const ev = await nextMatching(e => e.type === 'push_messages' && (e.messages || []).some(m => m.id === sent.message_id), 25000);
    console.log('PUSH AFTER RECONNECT CONFIRMED', JSON.stringify(ev.messages.find(m => m.id === sent.message_id)));
    try {
      const rr = await fetch(BASE + '/api/recall', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message_id: sent.message_id }) });
      console.log('recall cleanup', rr.status, await rr.text());
    } catch (e) { console.error('recall cleanup failed:', e.message); process.exitCode = 1; }
    ac.abort();
  } catch (e) { console.error('RECONNECT TEST ERROR', e.stack || e.message); process.exitCode = 1; }
  finally { try { server.kill(); } catch {} }
})();
