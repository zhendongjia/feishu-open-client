#!/usr/bin/env node
// Download helper for the "official Feishu desktop client on another machine" fallback.
//
// Run this on the Windows machine where the official Feishu desktop app is signed in.
// It imports the local official desktop session and exposes one scoped operation:
//   GET /api/file?chat_id=<id>&message_id=<id>
// Authentication: Authorization: Bearer <FEISHU_HELPER_TOKEN>.
//
// Cookies and chat/file contents stay on this machine. The main demo server calls this
// endpoint only after its own session gets HTTP 403/321001 from Feishu. Bind to loopback
// by default; if exposing to another machine (LAN/Tailscale), set FEISHU_HELPER_HOST and
// use a long random token plus network access controls.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { importDesktopSession } = require('./desktop-login.cjs');
const { MultipipeClient } = require('../prototype/multipipe.cjs');
const { downloadFileMessage } = require('../prototype/media.cjs');

const HOST = process.env.FEISHU_HELPER_HOST || '127.0.0.1';
const PORT = Number(process.env.FEISHU_HELPER_PORT || 3390);
const TOKEN = process.env.FEISHU_HELPER_TOKEN || '';
const MAX_BYTES = Number(process.env.FEISHU_HELPER_MAX_FILE_BYTES || 100 * 1024 * 1024);
const SERVICE_VERSION = '1';

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  res.end(body);
}

function safeHeader(value) {
  return String(value || '').replace(/[\r\n]/g, '').slice(0, 512);
}

function tokenOk(req) {
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Bearer ')) return false;
  const supplied = Buffer.from(header.slice(7), 'utf8');
  const expected = Buffer.from(TOKEN, 'utf8');
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function validId(value) {
  return typeof value === 'string' && /^\d{1,32}$/.test(value);
}

async function loadSession() {
  const local = process.env.FEISHU_HELPER_SESSION_JSON;
  if (local) {
    // Reuse a session produced by desktop_import on this same machine. Credentials are
    // read locally and never returned by any endpoint.
    const s = JSON.parse(fs.readFileSync(local, 'utf8'));
    if (!s.cookie) throw new Error('session file has no cookie: ' + local);
    return { cookie: s.cookie, auth: s.auth || {} };
  }
  return await importDesktopSession({ base: process.env.FEISHU_WEB_BASE || 'https://roborock.feishu.cn' });
}

async function handleFile(req, res, url, client, session) {
  if (!tokenOk(req)) return sendJson(res, 401, { error: 'invalid or missing helper token' });
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET required' });
  const chatId = url.searchParams.get('chat_id') || '';
  const messageId = url.searchParams.get('message_id') || '';
  if (!validId(chatId) || !validId(messageId)) return sendJson(res, 400, { error: 'valid chat_id and message_id required' });
  try {
    const hist = await client.readChatHistory(chatId);
    const m = hist.messages && hist.messages[messageId];
    if (!m || m.type !== 'FILE') return sendJson(res, 404, { error: 'file message not found' });
    const f = await downloadFileMessage(m, { cookie: session.cookie, maxBytes: MAX_BYTES });
    const name = f.name || (messageId + '.bin');
    const headers = {
      'content-type': safeHeader(f.mime || f.contentType || 'application/octet-stream'),
      'content-length': f.buffer.length,
      'cache-control': 'no-store',
      'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name),
      'x-feishu-file-name': safeHeader(encodeURIComponent(name)),
      'x-feishu-file-mime': safeHeader(f.mime || f.contentType || 'application/octet-stream'),
      'x-feishu-download-helper': 'official-desktop',
      'x-feishu-helper-version': SERVICE_VERSION,
    };
    res.writeHead(200, headers);
    res.end(f.buffer);
    console.log(new Date().toISOString(), 'file ok', 'bytes=' + f.buffer.length);
  } catch (e) {
    const status = Number(e.status) === 403 ? 403 : (e.code === 'HELPER_NOT_FOUND' ? 404 : 502);
    const body = { error: 'remote official-client download failed', status: e.status || null, code: e.code || null, policy_blocked: !!e.policyBlocked };
    if (e.userMessage) body.user_err_message = e.userMessage;
    if (e.message && !e.policyBlocked) body.detail = String(e.message).slice(0, 300);
    sendJson(res, status, body);
    console.log(new Date().toISOString(), 'file fail', 'status=' + status, 'code=' + (e.code || ''));
  }
}

(async () => {
  if (!TOKEN) {
    console.error('FEISHU_HELPER_TOKEN is required (set a long random value and use the same value as FEISHU_DOWNLOAD_HELPER_TOKEN in the main server).');
    process.exit(2);
  }
  if (TOKEN.length < 16) console.error('warning: FEISHU_HELPER_TOKEN should be a long random value');
  if (!['127.0.0.1', 'localhost', '::1'].includes(HOST) && TOKEN.length < 32) {
    console.error('refusing to bind a non-loopback address with a short helper token');
    process.exit(2);
  }
  let session;
  try {
    session = await loadSession();
  } catch (e) {
    console.error('could not load official desktop session: ' + e.message);
    process.exit(1);
  }
  const client = new MultipipeClient({ cookie: session.cookie, auth: session.auth || {} });
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/health' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, service: 'feishu-download-helper', version: SERVICE_VERSION, auth_required: true });
      }
      if (url.pathname === '/api/file') return await handleFile(req, res, url, client, session);
      return sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      try { sendJson(res, 500, { error: 'helper internal error' }); } catch {}
    }
  });
  server.on('clientError', (err, socket) => { try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch {} });
  server.listen(PORT, HOST, () => {
    console.log('Feishu download helper listening on http://' + HOST + ':' + PORT + ' (official desktop session loaded; token required)');
  });
  const close = () => { try { server.close(() => process.exit(0)); } catch { process.exit(0); } setTimeout(() => process.exit(0), 500).unref(); };
  process.on('SIGINT', close);
  process.on('SIGTERM', close);
})().catch(e => { console.error('helper fatal: ' + e.message); process.exit(1); });
