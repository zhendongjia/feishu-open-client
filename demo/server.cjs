#!/usr/bin/env node
// Standalone Feishu read-only demo server (independent of Emacs/DSH).
// Usage: set FEISHU_SESSION_JSON to a local session file, or put session.local.json here.
// Run: node demo/server.cjs ; open http://127.0.0.1:3377
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { MultipipeClient } = require('../prototype/multipipe.cjs');
const { decodeMessageContent } = require('../prototype/content.cjs');
const { decode, serverRoot } = require('../prototype/codec.cjs');
const { downloadImageMessage, downloadStickerMessage, downloadFileMessage } = require('../prototype/media.cjs');
const { FrontierClient } = require('../prototype/frontier.cjs');
const { uploadImage, uploadFile } = require('../prototype/upload.cjs');
const { decodeSheetSnapshot } = require('../prototype/sheet-grid.cjs');
const QRLOGIN = require('./qrlogin-core.cjs');
const DESKTOP_LOGIN = require('./desktop-login.cjs');

const PORT = Number(process.env.PORT || 3377);
const sessionFile = process.env.FEISHU_SESSION_JSON || path.join(__dirname, 'session.local.json');
let client = null;
let downloadCookie = process.env.FEISHU_DOWNLOAD_COOKIE || null;
const downloadHelperUrl = (process.env.FEISHU_DOWNLOAD_HELPER_URL || '').replace(/\/+$/, '');
const downloadHelperToken = process.env.FEISHU_DOWNLOAD_HELPER_TOKEN || '';
const downloadHelperTimeoutMs = Number(process.env.FEISHU_DOWNLOAD_HELPER_TIMEOUT_MS || 120000);
if (fs.existsSync(sessionFile)) {
  const s = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
  client = new MultipipeClient({ cookie: s.cookie, auth: s.auth || {} });
  downloadCookie = s.download_cookie || s.downloadCookie || downloadCookie;
}

// Optional cross-machine fallback: fetch a file through the official desktop client
// running on another machine (demo/download-helper.cjs). The helper holds the official
// cookie locally; only a scoped, token-authenticated file request crosses the network.
async function downloadFileFromHelper(chatId, messageId) {
  if (!downloadHelperUrl) throw new Error('remote download helper is not configured');
  const url = new URL(downloadHelperUrl + '/api/file');
  url.searchParams.set('chat_id', chatId);
  url.searchParams.set('message_id', messageId);
  const headers = { accept: '*/*' };
  if (downloadHelperToken) headers.authorization = 'Bearer ' + downloadHelperToken;
  let r;
  try {
    r = await fetch(url, { headers, signal: AbortSignal.timeout(downloadHelperTimeoutMs) });
  } catch (e) {
    const err = new Error('remote download helper unreachable: ' + e.message);
    err.status = 502; err.code = 'HELPER_UNREACHABLE';
    throw err;
  }
  const ct = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!r.ok || ct === 'application/json') {
    const text = Buffer.from(await r.arrayBuffer()).toString('utf8').slice(0, 4000);
    let j = null; try { j = JSON.parse(text); } catch {}
    const detail = j ? String(j.user_err_message || j.error || j.message || '').slice(0, 300) : '';
    const err = new Error('remote official-client download failed HTTP ' + r.status + (detail ? ': ' + detail : ''));
    err.status = r.status;
    if (j) {
      if (j.code !== undefined && j.code !== null) err.code = j.code;
      if (j.status !== undefined && j.status !== null) err.status = j.status;
      err.userMessage = String(j.user_err_message || '');
      err.policyBlocked = r.status === 403 && (Number(j.code) === 321001 || !!j.policy_blocked);
    }
    err.rawBody = text;
    throw err;
  }
  const buf = Buffer.from(await r.arrayBuffer());
  let name = '';
  try { name = decodeURIComponent(r.headers.get('x-feishu-file-name') || ''); } catch {}
  return {
    buffer: buf, mime: r.headers.get('x-feishu-file-mime') || r.headers.get('content-type') || 'application/octet-stream',
    contentType: ct, size: buf.length, name: name || (messageId + '.bin'), fsUnit: '',
  };
}

let frontier = null;
let botChatCache = { at: 0, data: null };
let frontierConnecting = null;
let frontierReconnectTimer = null;
let loginFlow = null;
const sseClients = new Set();
async function listCalendarsRetry(c = client, tries = 5) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try { return await c.listCalendars(); }
    catch (e) { lastErr = e; if (e.status !== 400 || i === tries - 1) throw e; await new Promise(r => setTimeout(r, 600)); }
  }
  throw lastErr;
}
function sseSend(res, obj) { try { res.write('data: ' + JSON.stringify(obj) + '\n\n'); } catch {} }
function sseBroadcast(obj) { for (const r of sseClients) sseSend(r, obj); }
function publicPushMessages(map) {
  return Object.values(map || {}).map(m => ({ id: m.id, chat_id: m.chatId, position: m.position, type: m.type, from_id: m.fromId }));
}
let qrAutoAuth = null;
function qrCookieValue(cookies, name) {
  for (const c of cookies || []) {
    const kv = String(c).split(';')[0];
    const i = kv.indexOf('=');
    if (i > 0 && kv.slice(0, i).trim() === name) return kv.slice(i + 1).trim();
  }
  return '';
}
function random19() {
  let s = '7';
  while (s.length < 19) s += String(crypto.randomInt(0, 10));
  return s;
}
// Fresh installs have no session/auth.json. QR login still needs the non-secret auth
// template fields (device/user headers). Derive them from the QR flow: passport_web_did
// becomes deviceId when present, userId is filled from enter_app's front_user_id.
function defaultQrAuthTemplate(cookies) {
  const did = qrCookieValue(cookies, 'passport_web_did');
  if (!qrAutoAuth) {
    qrAutoAuth = {
      userId: '', deviceId: did || random19(), installId: random19(),
      deviceType: '20KN000VCD', appId: '1161', appVersion: '8.12.7', terminalType: '1',
    };
  } else if (did) {
    qrAutoAuth.deviceId = did;
  }
  return qrAutoAuth;
}
function authForQrLogin(cookies) {
  if (client && client.auth) return client.auth;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'auth.json'), 'utf8'));
    return j.auth || j;
  } catch { return defaultQrAuthTemplate(cookies); }
}
function scheduleFrontierReconnect(delay = 3000) {
  if (frontierReconnectTimer) return;
  frontierReconnectTimer = setTimeout(async () => {
    frontierReconnectTimer = null;
    if (!client) return;
    try {
      await ensureFrontier();
      sseBroadcast({ type: 'frontier_connected', at: Date.now(), reconnect: true });
    } catch (e) {
      sseBroadcast({ type: 'frontier_error', error: e.message });
      scheduleFrontierReconnect(5000);
    }
  }, delay);
}
async function ensureFrontier() {
  if (frontier && frontier.connected) return frontier;
  if (frontierConnecting) return frontierConnecting;
  frontierConnecting = (async () => {
    const f = new FrontierClient({ cookie: client.cookie, deviceId: (client.auth && client.auth.deviceId) || '' });
    f.on('pushMessages', map => sseBroadcast({ type: 'push_messages', at: Date.now(), messages: publicPushMessages(map) }));
    f.on('close', code => {
      if (frontier === f) frontier = null;
      sseBroadcast({ type: 'frontier_closed', code: String(code || '') });
      scheduleFrontierReconnect();
    });
    f.on('error', () => {});
    f.on('decodeError', () => {});
    await f.connect();
    frontier = f;
    return f;
  })();
  try { return await frontierConnecting; } finally { frontierConnecting = null; }
}

const publicDir = path.join(__dirname, 'public');
function json(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}
async function readJson(req, limit = 100000) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > limit) throw new Error('request body too large'); }
  if (!s) return {};
  try { return JSON.parse(s); } catch { throw new Error('invalid json'); }
}
const WEB_BASE = process.env.FEISHU_WEB_BASE || 'https://roborock.feishu.cn';
async function webGet(rel, accept = 'application/json') {
  if (!client || !client.cookie) throw new Error('no session web cookie');
  return await fetch(WEB_BASE + rel, { headers: { cookie: client.cookie, accept, referer: WEB_BASE + '/' }, signal: AbortSignal.timeout(25000) });
}
async function webGetJson(rel) {
  const r = await webGet(rel);
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { throw new Error('web non-json HTTP ' + r.status); }
  if (j && j.code !== undefined && j.code !== 0) throw new Error('web code ' + j.code + ': ' + (j.msg || ''));
  return j;
}
async function webPostJson(rel, body) {
  if (!client || !client.cookie) throw new Error('no session web cookie');
  const r = await fetch(WEB_BASE + rel, { method: 'POST', headers: { cookie: client.cookie, accept: 'application/json',
    'content-type': 'application/json', referer: WEB_BASE + '/' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { throw new Error('web non-json HTTP ' + r.status); }
  if (j && j.code !== undefined && j.code !== 0) throw new Error('web code ' + j.code + ': ' + (j.msg || ''));
  return j;
}
function decodeGzipB64(s) {
  if (typeof s !== 'string' || !s) return s;
  try { return JSON.parse(zlib.gunzipSync(Buffer.from(s, 'base64')).toString('utf8')); }
  catch (e) { try { return JSON.parse(s); } catch { throw new Error('gzip-b64 decode failed: ' + e.message); } }
}
function bitableCellText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.length > 500 ? v.slice(0, 500) + '…' : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(bitableCellText).filter(Boolean).join(', ');
  if (typeof v === 'object') {
    for (const k of ['text', 'name', 'enName', 'value', 'link', 'url']) if (v[k] != null) return bitableCellText(v[k]);
    return JSON.stringify(v).slice(0, 300);
  }
  return String(v);
}
function mailStatusFromLabels(labelIds) {
  const ls = labelIds || [];
  return { isRead: !ls.includes('UNREAD'), isSpam: ls.includes('SPAM'), isArchived: ls.includes('ARCHIVED'), isDeleted: ls.includes('TRASH') };
}
function mailHtmlToText(html) {
  if (typeof html !== 'string' || !html) return '';
  const ent = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k === 'amp') return '&'; if (k === 'lt') return '<'; if (k === 'gt') return '>';
    if (k === 'quot') return '"'; if (k === 'apos') return "'"; if (k === 'nbsp') return ' ';
    try { return String.fromCodePoint(k.startsWith('#x') ? parseInt(k.slice(2), 16) : Number(k.slice(1))); }
    catch { return m; }
  });
  let s = html.replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h[1-6]|table|section|article)>/gi, '\n').replace(/<\/t[dh]>/gi, '\t');
  s = s.replace(/<li[^>]*>/gi, '- ').replace(/<[^>]+>/g, ' ');
  return ent(s).replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function messageForApi(m) {
  const dec = decodeMessageContent(m);
  const out = {
    id: m.id, type: m.type, status: m.status, from_id: m.fromId, create_time: m.createTime,
    position: m.position, thread_id: m.threadId, root_id: m.rootId, parent_id: m.parentId,
    reply_count: Number(m.replyCount || 0), thread_reply_count: Number(m.threadReplyCount || 0),
    thread_position: Number(m.threadPosition || 0), edit_version: Number(m.editVersion || 0),
    edit_time_ms: Number(m.editTimeMs || 0), update_time: m.updateTime || 0,
    is_edited: !!(Number(m.editVersion || 0) > 0 || Number(m.editTimeMs || 0) > 0),
    content: m.content, text: dec.text, is_removed: !!m.isRemoved, is_no_trace_removed: !!m.isNoTraceRemoved,
  };
  if (dec.media) out.media = dec.media;
  return out;
}
function forwardResultMessages(out, target) {
  const arr = [];
  const map = (out && out.messages) || {};
  const m = map[String(target)] || Object.values(map)[0] || null;
  if (m && m.id) { arr.push({ message_id: m.id, chat_id: String(m.chatId || target), position: m.position || 0, type: m.type || '' }); return arr; }
  for (const v of Object.values((out && out.threadMessages) || {})) {
    if (v && !v.failed && v.message && v.message.id) arr.push({ message_id: v.message.id, chat_id: String(v.chatId || target), position: v.message.position || 0, type: v.message.type || '' });
  }
  return arr;
}
function sendFile(res, file) {
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8';
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/' || u.pathname === '/index.html') return sendFile(res, path.join(publicDir, 'index.html'));
    if (u.pathname === '/reaction-emoji.js') return sendFile(res, path.join(publicDir, 'reaction-emoji.js'));
    if (u.pathname === '/api/status') return json(res, 200, { loggedIn: !!client, user_id: client ? ((client.auth && client.auth.userId) || null) : null, push_connected: !!(frontier && frontier.connected), download_fallback_configured: !!downloadCookie, download_helper_configured: !!downloadHelperUrl });
    if (u.pathname === '/api/login/qr/init' && req.method === 'POST') {
      loginFlow = await QRLOGIN.initQrLogin();
      const qr_data_url = await QRLOGIN.qrDataUrl(loginFlow.token);
      return json(res, 200, { status: loginFlow.status || 0, next_step: loginFlow.next_step || 'qr_login_polling',
        qr_data_url, has_auth_template: !!authForQrLogin(loginFlow.cookies) });
    }
    if (u.pathname === '/api/login/qr/poll' && req.method === 'POST') {
      if (!loginFlow) return json(res, 400, { error: 'no QR login in progress' });
      const r = await QRLOGIN.pollQrLogin(loginFlow);
      const d = r.data || {}; const s = d.step_info || {};
      const out = { http_status: r.httpStatus, code: r.body && r.body.code, message: r.body && r.body.message,
        next_step: d.next_step || '', status: s.status };
      if (d.next_step === 'enter_app') {
        const template = authForQrLogin(loginFlow.cookies);
        if (!template) { out.need_auth = true; out.error = 'QR login succeeded but no auth template; use qrlogin CLI --auth or demo/auth.json'; return json(res, 200, out); }
        const auth = { ...template, userId: String(s.front_user_id || template.userId || '') };
        delete auth.allowSend;
        const cookie = QRLOGIN.cookieHeader(loginFlow.cookies);
        client = new MultipipeClient({ cookie, auth });
        try {
          const sess = { cookie, auth };
          // Web QR sessions can be denied file downloads by tenant policy. If the local
          // Windows Feishu desktop session belongs to the same user, reuse its cookie only
          // as the download fallback.
          if (!downloadCookie) {
            try {
              const desk = await DESKTOP_LOGIN.importDesktopSession({ base: WEB_BASE });
              if (desk && desk.auth && String(desk.auth.userId) === String(auth.userId)) downloadCookie = desk.cookie;
            } catch {}
          }
          if (downloadCookie) sess.download_cookie = downloadCookie;
          fs.writeFileSync(sessionFile, JSON.stringify(sess));
        } catch {}
        loginFlow = null;
        if (frontier) { try { frontier.close(); } catch {} }
        sseBroadcast({ type: 'logged_in', at: Date.now(), user_id: auth.userId });
        out.logged_in = true; out.user_id = auth.userId;
      } else if (s.status === 5) { out.expired = true; }
      return json(res, 200, out);
    }
    if (u.pathname === '/api/login/qr/cancel' && req.method === 'POST') {
      loginFlow = null;
      return json(res, 200, { ok: true });
    }
    if (u.pathname === '/api/login/desktop_import' && req.method === 'POST') {
      try {
        const desk = await DESKTOP_LOGIN.importDesktopSession({ base: WEB_BASE });
        loginFlow = null;
        client = new MultipipeClient({ cookie: desk.cookie, auth: desk.auth });
        try {
          const sess = { cookie: desk.cookie, auth: desk.auth };
          if (downloadCookie) sess.download_cookie = downloadCookie;
          fs.writeFileSync(sessionFile, JSON.stringify(sess));
        } catch {}
        if (frontier) { try { frontier.close(); } catch {} }
        sseBroadcast({ type: 'logged_in', at: Date.now(), user_id: desk.auth.userId, via: 'desktop' });
        return json(res, 200, { ok: true, logged_in: true, user_id: desk.auth.userId, via: 'desktop', cookie_names: desk.cookieNames });
      } catch (e) {
        return json(res, 400, { error: e.message, hint: '请先完全退出飞书桌面端（包括系统托盘退出）后再点“使用本机飞书登录态”。' });
      }
    }
    if (process.env.FEISHU_TEST_HOOKS === '1' && u.pathname === '/api/_test/frontier/close' && req.method === 'POST') {
      if (!frontier || !frontier.ws) return json(res, 200, { closed: false });
      try { frontier.ws.close(); } catch {}
      return json(res, 200, { closed: true });
    }
    if (u.pathname === '/api/events') {
      if (!client) return json(res, 401, { error: 'no session' });
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform',
        'connection': 'keep-alive', 'x-accel-buffering': 'no',
      });
      sseClients.add(res);
      sseSend(res, { type: 'hello', at: Date.now() });
      req.on('close', () => sseClients.delete(res));
      ensureFrontier().then(() => sseSend(res, { type: 'frontier_connected', at: Date.now() }))
        .catch(e => sseSend(res, { type: 'frontier_error', error: e.message }));
      return;
    }
    if (u.pathname === '/api/chats') {
      if (!client) return json(res, 401, { error: 'no session: put cookie/auth in demo/session.local.json or set FEISHU_SESSION_JSON' });
      const lists = await client.pullChatChangeList(0);
      const ids = [];
      for (const list of lists) for (const s of list.subChangeListLastCursor || []) {
        const id = s.subChangeListIdentity;
        if (id && id.changeListType === 'MESSAGE' && id.belongId != null && !ids.includes(String(id.belongId))) ids.push(String(id.belongId));
      }
      const details = await client.pullChatsByIds(ids); // 64 PULL_CHATS_BY_IDS, chunks of 100
      const selfId = String((client.auth && client.auth.userId) || '');
      await Promise.all(ids.filter(id => details[id] && details[id].type === 'P2P' && !details[id].name).map(async id => {
        try {
          const chatters = Object.values(await client.pullChatChatters(id) || {});
          const peer = chatters.find(x => String(x.id) !== selfId);
          details[id]._p2p_name = peer ? (peer.name || '') : (chatters.length === 1 && chatters[0].id === selfId ? '我（自己）' : '');
        } catch (e) { details[id]._p2p_name = ''; }
      }));
      const chats = ids.map(id => {
        const d = details[id] || {};
        return {
          chat_id: id,
          title: d.name || d._p2p_name || ('私聊 ' + id),
          name: d.name || d._p2p_name || '',
          type: d.type || '',
          member_count: d.memberCount || 0,
          unread_count: d.newMessageCount || 0,
          no_badged_new_message_count: d.noBadgedNewMessageCount || 0,
          update_time: d.updateTime || '',
          last_message_position: d.lastMessagePosition || 0,
          avatar: d.avatar || null,
          chat_mode: d.chatMode || '',
          is_muted: !!((d.userSetting && d.userSetting.isRemind === false) || d.isRemind === false),
          is_meeting: !!d.isMeeting,
          is_customer_service: !!d.isCustomerService,
          description: d.description || '',
          has_announcement: !!(d.announcement && ((d.announcement.content || '').trim() || d.announcement.docUrl)),
        };
      });
      return json(res, 200, { chats });
    }
    if (u.pathname === '/api/bot_chats') {
      if (!client) return json(res, 401, { error: 'no session' });
      if (botChatCache.data && Date.now() - botChatCache.at < 600000) return json(res, 200, { ...botChatCache.data, cached: true });
      const lists = await client.pullChatChangeList(0);
      const ids = [];
      for (const l of lists) for (const sub of l.subChangeListLastCursor || []) {
        const id = sub.subChangeListIdentity;
        if (id && id.changeListType === 'MESSAGE' && id.belongId != null && !ids.includes(String(id.belongId))) ids.push(String(id.belongId));
      }
      const chats = Object.values(await client.pullChatsByIds(ids));
      const p2p = chats.filter(c => c.type === 'P2P');
      const found = []; let idx = 0;
      await Promise.all(Array.from({ length: 8 }, async () => {
        while (idx < p2p.length) {
          const ch = p2p[idx++];
          try {
            const cs = Object.values(await client.pullChatChatters(ch.id) || {});
            const types = cs.map(x => x.type).filter(Boolean);
            if (types.some(t => t === 'BOT' || t === 'AI' || t === 'DOUBAO')) found.push({ chat_id: String(ch.id), types });
          } catch {}
        }
      }));
      const data = { checked_p2p: p2p.length, count: found.length, chat_ids: found.map(x => x.chat_id), chats: found };
      botChatCache = { at: Date.now(), data };
      return json(res, 200, data);
    }
    if (u.pathname === '/api/chat_mute') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      if (!body.chat_id || typeof body.muted !== 'boolean') return json(res, 400, { error: 'chat_id and boolean muted required' });
      const out = await client.setChatRemind(body.chat_id, !body.muted);
      return json(res, 200, { ok: true, chat_id: String(body.chat_id), muted: body.muted,
        is_remind: !!(out.chatSetting && out.chatSetting.isRemind) });
    }
    if (u.pathname === '/api/chat_info') {
      if (!client) return json(res, 401, { error: 'no session' });
      const chatId = u.searchParams.get('chat_id');
      if (!chatId) return json(res, 400, { error: 'chat_id required' });
      const d = Object.values(await client.pullChatsByIds([String(chatId)]))[0] || null;
      if (!d) return json(res, 404, { error: 'chat not found' });
      return json(res, 200, { chat_id: String(d.id || chatId), title: d.name || '', type: d.type || '',
        member_count: d.memberCount || 0, description: d.description || '', read_position: d.readPosition || 0,
        last_message_position: d.lastMessagePosition || 0, owner_id: String(d.ownerId || ''), chat_mode: d.chatMode || '',
        announcement: d.announcement ? { content: d.announcement.content || '', update_time: d.announcement.updateTime || '',
          last_editor_id: String(d.announcement.lastEditorId || ''), doc_url: d.announcement.docUrl || '',
          enable_opendoc: !!d.announcement.enableOpendoc } : null });
    }
    if (u.pathname === '/api/bitable_list') {
      if (!client) return json(res, 401, { error: 'no session' });
      let last = '', pages = 0, items = [], seen = new Set();
      for (; pages < 8; pages++) {
        const rel = '/space/api/explorer/recent/list/?obj_type=8&length=20' + (last ? '&last_label=' + encodeURIComponent(last) : '');
        const out = await webGetJson(rel); const d = out.data || {};
        const nl = d.node_list || [], nodes = (d.entities || {}).nodes || {};
        for (const t of nl) { if (seen.has(t)) continue; seen.add(t); const n = nodes[t]; if (!n) continue;
          items.push({ token: t, name: n.name || '', type: n.type || 0, url: n.url || (WEB_BASE + '/base/' + t),
            owner_id: String(n.owner_id || ''), create_time: Number(n.create_time || 0), edit_time: Number(n.edit_time || 0),
            open_time: Number(n.open_time || 0), is_starred: !!n.is_stared, is_pinned: !!n.is_pined }); }
        if (!d.has_more || !d.last_label || d.last_label === last) break;
        last = d.last_label;
      }
      return json(res, 200, { count: items.length, pages: pages + 1, items });
    }
    if (u.pathname === '/api/bitable_detail') {
      if (!client) return json(res, 401, { error: 'no session' });
      const token = u.searchParams.get('token') || '';
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(token)) return json(res, 400, { error: 'token required' });
      const hr = await webGet('/base/' + encodeURIComponent(token), 'text/html');
      if (!hr.ok) return json(res, 502, { error: 'base page HTTP ' + hr.status });
      const html = await hr.text();
      let first = null; const fm = html.match(/window\.baseFirstBlockInfo\s*=\s*Object\((\{.*?\})\);/);
      if (fm) { try { first = JSON.parse(fm[1]); } catch {} }
      if (!first || !first.id) return json(res, 502, { error: 'baseFirstBlockInfo not found' });
      let tables = [], seenT = new Set();
      try {
        const ssr = await webGetJson('/space/api/bitable/' + encodeURIComponent(token) + '/ssr_data?table=' + encodeURIComponent(first.id) + '&lang=zh&os=windows');
        const sh = (ssr.data && ssr.data.html) || '';
        const re = /data-block-id="(tbl[^"]+)"/g; let mm;
        while ((mm = re.exec(sh))) {
          const id = mm[1]; if (seenT.has(id)) continue; seenT.add(id);
          const seg = sh.slice(mm.index, mm.index + 2000);
          const nm = seg.match(/bitable-table-list-item-name[^>]*>([^<]+)</);
          let name = nm ? nm[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : '';
          if (name) tables.push({ id, name });
        }
      } catch {}
      if (!tables.length) tables = [{ id: first.id, name: first.name || '' }];
      let meta = {}; try { meta = (await webGetJson('/space/api/meta/?type=8&token=' + encodeURIComponent(token))).data || {}; } catch {}
      return json(res, 200, { token, title: meta.title || first.name || '', owner_name: meta.owner_user_name || '',
        owner_id: String(meta.owner_id || ''), first_table_id: first.id, tables });
    }
    if (u.pathname === '/api/bitable_records') {
      if (!client) return json(res, 401, { error: 'no session' });
      const token = u.searchParams.get('token') || '', tableId = u.searchParams.get('table_id') || '';
      const viewIdReq = u.searchParams.get('view_id') || '';
      const limit = Math.max(1, Math.min(200, Number(u.searchParams.get('limit') || 50)));
      const offset = Math.max(0, Number(u.searchParams.get('offset') || 0));
      if (!token || !tableId) return json(res, 400, { error: 'token and table_id required' });
      const payload = { tableIDList: [tableId], tablePartitionFlagList: [0], tablePartitionForNoRankFlagList: [],
        encodingProtocol: { compression: 1, serialization: 0 } };
      const tv = await webPostJson('/space/api/bitable/' + encodeURIComponent(token) + '/tablesv3/', payload);
      const raw = (tv.data || {})[tableId]; if (!raw) return json(res, 404, { error: 'table schema not found' });
      const schema = decodeGzipB64(raw);
      const viewMap = schema.viewMap || {}, fieldMap = schema.fieldMap || {};
      const chosen = (viewIdReq && viewMap[viewIdReq]) ? viewIdReq : (Object.keys(viewMap)[0] || '');
      const vobj = viewMap[chosen] || {};
      const vfields = (vobj.property && Array.isArray(vobj.property.fields)) ? vobj.property.fields : [];
      const fieldIds = [...new Set([...vfields, ...Object.keys(fieldMap)])].filter(id => fieldMap[id]);
      const fields = fieldIds.map(id => ({ id, name: fieldMap[id].name || id, type: fieldMap[id].type || 0 }));
      const views = Object.values(viewMap).map(v => ({ id: v.id || '', name: v.name || '', type: v.type || 0 }));
      let qs = 'tableID=' + encodeURIComponent(tableId) + '&limit=' + limit + '&offset=' + offset + '&viewID=' + encodeURIComponent(chosen);
      const rec = await webGetJson('/space/api/v1/bitable/' + encodeURIComponent(token) + '/records?' + qs);
      const dec = (rec.data && rec.data.records) ? decodeGzipB64(rec.data.records) : {};
      const rmap = dec.recordMap || {}, orderRaw = [];
      for (const g of dec.groupList || []) if (Array.isArray(g.recordIDList)) orderRaw.push(...g.recordIDList);
      let order = [...new Set(orderRaw.length ? orderRaw : Object.keys(rmap))].filter(id => rmap[id]);
      const rows = order.slice(0, limit).map(id => { const r = rmap[id] || {};
        return { id, cells: fields.map(f => bitableCellText(r[f.id] && r[f.id].value)) }; });
      const total = Number(dec.tableRecordNum || 0);
      return json(res, 200, { token, table_id: tableId, view_id: chosen, view_name: vobj.name || '', views, fields,
        total_count: total, returned: rows.length, offset, has_more: offset + rows.length < total, rows });
    }
    if (u.pathname === '/api/navigation_order') {
      if (!client) return json(res, 401, { error: 'no session' });
      const out = await client.pullNavigationOrderV3();
      const apps = (out.appInfoList || []).map(a => ({ id: String(a.id || ''), key: a.key || '',
        name: (a.name && (a.name.zh_cn || a.name.en_us)) || '', names: a.name || {}, icon: a.logo || '',
        app_type: a.appType || '', open_mode: a.openMode || '', primary_only: !!a.primaryOnly,
        unmovable: !!a.unmovable, erasable: !!a.erasable, source: a.source || '' }));
      return json(res, 200, { count: apps.length, version: out.version || '', apps });
    }
    if (u.pathname === '/api/workbench') {
      if (!client) return json(res, 401, { error: 'no session' });
      const out = await client.pullWidgetAppList(); const L = out.list || {};
      const groups = {};
      for (const g of ['navigations', 'workplace', 'quick_tools']) {
        const raw = (L[g] && L[g].widgetAppList) ? L[g].widgetAppList : (Array.isArray(L[g]) ? L[g] : []);
        groups[g] = raw.map(x => ({ name: x.name || '', icon: x.icon || '', color: x.color || '', resource: x.resource || '',
          app_link: x.appLink || '', key: x.key || '' }));
      }
      const total = Object.values(groups).reduce((n, a) => n + a.length, 0);
      return json(res, 200, { groups, total });
    }
    if (u.pathname === '/api/bots') {
      if (!client) return json(res, 401, { error: 'no session' });
      const out = await client.pullBots({ offset: 0, count: 100, needBotInfo: true });
      const bots = (out.bots || []).map(b => ({ id: String(b.id || ''), name: b.name || '', type: b.type || '',
        description: b.description || '', avatar: b.avatar || '', avatar_url: b.avatarUrl || '' }));
      return json(res, 200, { count: bots.length, has_more: !!out.hasMore, bots });
    }
    if (u.pathname === '/api/oncalls') {
      if (!client) return json(res, 401, { error: 'no session' });
      const out = await client.pullOncalls({ count: 20, offset: 0 });
      const extra = {};
      try {
        const ids = [...new Set([...(out.topOncalls || []), ...(out.oncalls || [])].map(x => String(x.id || '')).filter(Boolean))];
        if (ids.length) { const det = await client.pullOncallsByIds(ids); for (const d of det.oncalls || []) extra[String(d.id || '')] = d; }
      } catch {}
      const mk = x => { const d = extra[String(x.id || '')] || {}; return {
        id: String(x.id || ''), name: x.name || '', description: x.description || '', en_name: x.enName || '',
        en_description: x.enDescription || '', name_pinyin: x.namePinyin || '', avatar: x.avatar || '',
        avatar_url: x.avatarUrl || '', chat_id: String(x.chatId || d.chatId || ''), phone_number: String(x.phoneNumber || d.phoneNumber || ''),
        report_location: !!(x.reportLocation ?? d.reportLocation), icon_tags: (x.iconTags || d.iconTags || []).map(Number),
        business_hours_periods_ms: (x.businessHoursPeriodsMs || d.businessHoursPeriodsMs || []).map(v => Number(v)),
        has_i18n: !!(x.i18nInf || d.i18nInf) }; };
      return json(res, 200, { count: (out.oncalls || []).length, has_more: !!out.hasMore,
        oncalls: (out.oncalls || []).map(mk), top_oncalls: (out.topOncalls || []).map(mk) });
    }
    if (u.pathname === '/api/oncall_detail') {
      if (!client) return json(res, 401, { error: 'no session' });
      const id = String(u.searchParams.get('id') || '').trim();
      if (!id) return json(res, 400, { error: 'id required' });
      const out = await client.pullOncallsByIds([id]);
      const x = (out.oncalls || []).find(k => String(k.id) === id) || (out.oncalls || [])[0];
      if (!x) return json(res, 404, { error: 'oncall not found' });
      return json(res, 200, { oncall: { id: String(x.id || ''), name: x.name || '', description: x.description || '',
        en_name: x.enName || '', en_description: x.enDescription || '', name_pinyin: x.namePinyin || '',
        avatar_url: x.avatarUrl || '', chat_id: String(x.chatId || ''), phone_number: String(x.phoneNumber || ''),
        report_location: !!x.reportLocation, icon_tags: (x.iconTags || []).map(Number),
        business_hours_periods_ms: (x.businessHoursPeriodsMs || []).map(v => Number(v)), has_i18n: !!x.i18nInf } });
    }
    if (u.pathname === '/api/oncall_enter') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const id = String(body.id || body.oncall_id || '').trim();
      if (!id) return json(res, 400, { error: 'oncall id required' });
      const out = await client.putOncallChat(id);
      const chatId = String(out.chatId || '');
      let chatTitle = '';
      if (chatId) { try { const d = Object.values(await client.pullChatsByIds([chatId]))[0] || {}; chatTitle = d.name || ''; } catch {} }
      return json(res, 200, { ok: true, oncall_id: id, chat_id: chatId, chat_title: chatTitle });
    }
    if (u.pathname === '/api/vchat_history') {
      if (!client) return json(res, 401, { error: 'no session' });
      const maxNum = Math.max(1, Math.min(50, Number(u.searchParams.get('limit') || 20)));
      const out = await client.pullVchatHistory({ maxNum });
      const ms = (v) => { const n = Number(v || 0); return n && n < 1e12 ? n * 1000 : n; };
      const items = (out.items || []).map(x => { const ab = x.historyAbbrInfo || {};
        return { history_id: String(x.historyId || ''), topic: x.meetingTopic || x.i18nDefaultTopic || '',
          meeting_type: x.meetingType || '', source: x.meetingSource || '', status: x.meetingStatus || '',
          sort_time_ms: ms(x.sortTime), meeting_start_ms: ms(x.meetingStartTime), meeting_id: String(x.meetingId || ''),
          bind_chat_id: String(x.bindChatId || ''), call_status: ab.callStatus || '', call_count: Number(ab.callCount || 0),
          interacter_user_id: String(ab.interacterUserId || ''), meeting_sub_type: x.meetingSubType || '' };
      });
      return json(res, 200, { count: items.length, has_more: !!out.hasMore, items });
    }
    if (u.pathname === '/api/vchat_detail') {
      if (!client) return json(res, 401, { error: 'no session' });
      const historyId = u.searchParams.get('history_id') || '';
      if (!historyId) return json(res, 400, { error: 'history_id required' });
      const out = await client.pullVchatDetail(historyId);
      return json(res, 200, { history_id: out.historyId || historyId, meeting_number: out.meetingNumber || '',
        meeting_url: out.meetingUrl || '', infos_count: (out.infos || []).length, need_subscribe: !!out.needSubscribe });
    }
    if (u.pathname === '/api/vchat_missed') {
      if (!client) return json(res, 401, { error: 'no session' });
      const out = await client.pullVchatMissed();
      return json(res, 200, { info: out.info || {} });
    }
    if (u.pathname === '/api/vchat_create') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const topic = (String(body.topic || '').trim() || 'Feishu Open Client 即时会议').slice(0, 120);
      const uid = String((client.auth && client.auth.userId) || '');
      if (!uid) return json(res, 400, { error: 'self user id unavailable' });
      const out = await client.createVideoChat({ topic, participantIds: [uid] });
      let meetingUrl = '', meetingPassword = '';
      try {
        const info = await client.getMeetingUrlInfo(String(out.id || ''));
        meetingUrl = info.meetingUrl || ''; meetingPassword = info.password || '';
      } catch {}
      return json(res, 200, { ok: true, id: String(out.id || ''), meeting_number: String(out.meetNumber || ''),
        start_time: Number(out.startTime || 0), type: out.type || '', host_id: String(out.hostId || ''),
        participant_count: (out.participants || []).length, topic, meeting_url: meetingUrl, password: meetingPassword });
    }
    if (u.pathname === '/api/vchat_leave') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      await client.leaveVideoChat();
      return json(res, 200, { ok: true });
    }
    if (u.pathname === '/api/contacts_overview') {
      if (!client) return json(res, 401, { error: 'no session' });
      const [org, per] = await Promise.all([
        client.pullUnfoldDepartmentStructure({ offset: 0, count: 20 }),
        client.pullPersonalContacts({ count: 50, cursor: 0, inChatId: '' }),
      ]);
      const mk = (c) => ({ id: String(c.id || ''), name: c.name || '', type: c.type || '', avatar: c.avatar || '',
        description: c.description || '', email: c.email || '' });
      const departments = (org.departmentStructure || []).map(st => {
        const d = st.department || {};
        return { id: String(d.id || ''), name: d.name || '', parent_id: String(d.parentId || ''),
          leader_id: String(d.leaderId || ''), leader: st.leader ? mk(st.leader) : null,
          users: (st.users || []).map(mk), has_more: !!st.hasMore };
      }).filter(x => x.name || x.users.length || x.leader);
      const contacts = (per.contacts || []).filter(x => !x.isDeleted).map(x => {
        const c = x.chatter || {};
        return { contact_id: String(x.id || ''), user_id: String(c.id || ''), name: c.name || '',
          type: c.type || '', avatar: c.avatar || '', description: c.description || '' };
      });
      return json(res, 200, { departments, contacts, has_more: !!per.hasMore });
    }
    if (u.pathname === '/api/mail_message') {
      if (!client) return json(res, 401, { error: 'no session' });
      const mid = u.searchParams.get('message_id') || '';
      if (!mid) return json(res, 400, { error: 'message_id required' });
      const out = await client.mailMessageBodies([mid]);
      const b = (out.messageBodies || [])[0] || {};
      const bodyText = b.bodyPlaintext || '', htmlText = mailHtmlToText(b.bodyHtml || '');
      const full = htmlText.length > bodyText.length ? htmlText : bodyText;
      return json(res, 200, { ok: true, message_id: mid, body_text: bodyText,
        body_text_full: full, body_text_full_length: full.length, html_text_length: htmlText.length,
        body_length: bodyText.length, html_length: (b.bodyHtml || '').length,
        failed: (out.failedMessageBizIds || []).length });
    }
    if (u.pathname === '/api/mail_overview') {
      if (!client) return json(res, 401, { error: 'no session' });
      const [labelsOut, status] = await Promise.all([client.mailLabelList(), client.mailSyncStatus().catch(() => ({}))]);
      const ll = labelsOut.labelList || {};
      const unread = labelsOut.mailUnreadCount || {};
      const labels = (ll.systemLabels || []).map(l => ({ id: l.id, name: l.name, is_system: true,
        total_count: Number(l.totalCount || 0), unread: Number(unread[l.id] || 0) }));
      const folders = (ll.userFolders || []).map(f => ({ id: f.id, name: f.name,
        parent_id: String(f.ParentID || f.parentId || ''), folder_type: f.folderType || '',
        unread: Number(unread[f.id] || 0) }));
      return json(res, 200, { labels, folders, unread_counts: unread,
        unread_messages: status.mailMessageUnreadCount || {}, last_commit_id: status.lastCommitId || '',
        should_cold_start: !!status.shouldColdStart });
    }
    if (u.pathname === '/api/mail_list') {
      if (!client) return json(res, 401, { error: 'no session' });
      const label = u.searchParams.get('label') || 'INBOX';
      const folder = u.searchParams.get('folder') || '';
      const unread = u.searchParams.get('unread') === '1' || u.searchParams.get('unread') === 'true';
      const limit = Math.max(1, Math.min(50, Number(u.searchParams.get('limit') || 20)));
      const before = u.searchParams.get('before') || null;
      const out = await client.mailThreadMetas({ labelId: label, folderId: folder, pageSize: limit, isUnread: unread, before });
      const threadList = out.threads || [];
      const msgIds = [];
      for (const th of threadList) for (const m of th.messages || []) if (m.messageBizId && !msgIds.includes(m.messageBizId)) msgIds.push(m.messageBizId);
      const summaries = { messageSummaries: [] };
      for (let mi = 0; mi < msgIds.length; mi += 20) {
        const part = await client.mailMessageSummaries(msgIds.slice(mi, mi + 20));
        summaries.messageSummaries.push(...(part.messageSummaries || []));
      }
      const smap = {};
      for (const sm of summaries.messageSummaries || []) smap[sm.messageBizId] = sm;
      const threads = threadList.map(th => {
        const msgs = [...(th.messages || [])].sort((a, b) => Number((a.createdTime || {}).value || a.createdTime || 0) - Number((b.createdTime || {}).value || b.createdTime || 0));
        const mi = msgs[msgs.length - 1] || {};
        const sm = smap[mi.messageBizId] || {};
        const c = sm.content || {};
        const f = c.from || {};
        const labelIds = [...new Set(msgs.flatMap(m => m.labelIds || []))];
        return { thread_id: String(th.threadBizId || ''), sort_timestamp: Number(th.sortTimestamp || 0),
          created_time: Number((mi.createdTime || {}).value || mi.createdTime || 0),
          message_count: msgs.length, message_id: String(mi.messageBizId || ''), unread: labelIds.includes('UNREAD'),
          is_draft: msgs.some(m => !!m.isDraft), subject: c.subject || '(无主题)',
          from: { name: f.name || f.displayName || '', address: f.address || '' },
          to_count: (c.to || []).length, cc_count: (c.cc || []).length,
          preview: String(c.bodySummary || '').slice(0, 500), attachment_count: (c.attachments || []).length,
          label_ids: labelIds, status: mailStatusFromLabels(labelIds) };
      });
      const lastTs = threadList.length ? Number(threadList[threadList.length - 1].sortTimestamp || 0) : 0;
      return json(res, 200, { label, folder, unread, count: threads.length, has_more: !!out.hasMore,
        next_before: out.hasMore ? lastTs : 0, threads });
    }
    if (u.pathname === '/api/mail_status') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const threadId = String(body.thread_id || '');
      if (!threadId) return json(res, 400, { error: 'thread_id required' });
      if (!body.old_status || !body.new_status) return json(res, 400, { error: 'old_status and new_status required' });
      const pick = s => ({ isRead: !!s.isRead, isSpam: !!s.isSpam, isArchived: !!s.isArchived, isDeleted: !!s.isDeleted });
      await client.updateMailThreadStatus(threadId, pick(body.old_status), pick(body.new_status));
      return json(res, 200, { ok: true, thread_id: threadId, status: pick(body.new_status) });
    }
    if (u.pathname === '/api/mail_send') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const split = v => (Array.isArray(v) ? v : String(v || '').split(/[;,]/)).map(x => typeof x === 'string' ? x.trim() : x).filter(Boolean);
      const to = split(body.to), cc = split(body.cc), bcc = split(body.bcc);
      if (!to.length) return json(res, 400, { error: 'to required' });
      if (to.length + cc.length + bcc.length > 50) return json(res, 400, { error: 'too many recipients' });
      const text = String(body.text !== undefined ? body.text : (body.bodyText !== undefined ? body.bodyText : (body.body || ''))).trim();
      const htmlIn = body.html !== undefined ? String(body.html) : '';
      if (!text && !htmlIn.trim()) return json(res, 400, { error: 'text or html required' });
      const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      const html = htmlIn || '<div style="white-space:pre-wrap">' + esc(text).replace(/\n/g, '<br>') + '</div>';
      const subject = String(body.subject || '').slice(0, 500);
      const selfId = String(client.auth.userId || '');
      const p = await client.pullUserProfile(selfId, { isSelf: true });
      const from = { name: p.name || '', address: p.email || '', larkEntityType: 'USER',
        larkEntityId: String(p.targetUserId || selfId), mailGroupType: 'CHAT_MAIL_GROUP' };
      if (!from.address) return json(res, 500, { error: 'could not resolve own mail address' });
      const out = await client.sendMailMessage({ from, to, cc, bcc, subject, bodyText: text, bodyHtml: html });
      const changeLog = out.changeLog || {}; const sum = ((changeLog.change || {}).draftSendSummary || {}).meta || {};
      return json(res, 200, { ok: true, thread_id: String(sum.threadBizId || ''), message_id: String(sum.messageBizId || ''),
        label_ids: sum.labelIds || [], delivery_state: sum.deliveryState || '', send_state: sum.sendStateV2 || sum.sendState || '',
        smtp_message_id: sum.smtpMessageId || '', change_id: String(changeLog.serverChangeId || ''), from: from.address, to: to.length });
    }
    if (u.pathname === '/api/mail_empty_trash') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const gather = async () => {
        let all = [], before = null, seen = new Set();
        for (let i = 0; i < 20; i++) {
          const out = await client.mailThreadMetas({ labelId: 'TRASH', pageSize: 50, before });
          const ths = out.threads || []; all.push(...ths.filter(th => { const id = String(th.threadBizId || ''); if (!id || seen.has(id)) return false; seen.add(id); return true; }));
          if (!out.hasMore || !ths.length) break;
          const last = Number(ths[ths.length - 1].sortTimestamp || 0);
          if (!last || String(last) === String(before)) break;
          before = last;
        }
        return all;
      };
      let removed = 0, attempts = 0;
      for (let pass = 0; pass < 3; pass++) {
        const ths = await gather();
        if (!ths.length) break;
        await client.emptyMailTrash(ths);
        removed += ths.length; attempts++;
        await new Promise(r => setTimeout(r, 2200));
      }
      const remaining = (await gather()).length;
      return json(res, 200, { ok: true, removed_threads: removed, attempts, remaining });
    }
    if (u.pathname === '/api/mail_thread_meta') {
      if (!client) return json(res, 401, { error: 'no session' });
      const threadId = String(u.searchParams.get('thread_id') || '');
      if (!threadId) return json(res, 400, { error: 'thread_id required' });
      const out = await client.mailThreadMetasByIds([threadId]);
      const meta = (out.metas || []).find(x => String(x.threadBizId || '') === threadId) || (out.metas || [])[0] || {};
      const msgs = meta.messages || [];
      const labelIds = [...new Set(msgs.flatMap(m => m.labelIds || []))];
      if (!msgs.length) return json(res, 404, { error: 'thread not found' });
      return json(res, 200, { thread_id: threadId, label_ids: labelIds, unread: labelIds.includes('UNREAD'),
        status: mailStatusFromLabels(labelIds), message_count: msgs.length });
    }
    if (u.pathname === '/api/mail_count') {
      if (!client) return json(res, 401, { error: 'no session' });
      const label = u.searchParams.get('label') || 'INBOX';
      const folder = u.searchParams.get('folder') || '';
      const unread = u.searchParams.get('unread') === '1' || u.searchParams.get('unread') === 'true';
      const out = await client.mailThreadCount({ labelId: label, folderId: folder, isUnread: unread });
      return json(res, 200, { label, folder, unread, count: Number(out.count || 0) });
    }
    if (u.pathname === '/api/drive_root') {
      if (!client) return json(res, 401, { error: 'no session' });
      let folders = [], fSeen = new Set(), last = '';
      for (let p = 0; p < 6; p++) {
        const rel = '/space/api/explorer/v2/share/folder/list/?asc=0&rank=3&hidden=0&length=50' + (last ? '&last_label=' + encodeURIComponent(last) : '');
        const j = await webGetJson(rel), d = j.data || {}, nodes = (d.entities || {}).nodes || {};
        for (const t of d.node_list || []) { if (fSeen.has(t)) continue; fSeen.add(t); const n = nodes[t] || {};
          folders.push({ token: String(n.obj_token || t), name: n.name || '', type: n.type || 0,
            url: n.url || (WEB_BASE + '/drive/folder/' + t), owner_id: String(n.owner_id || ''),
            share_time: Number(n.share_time || 0), edit_time: Number(n.edit_time || 0) }); }
        if (!d.has_more || !d.last_label || d.last_label === last) break; last = d.last_label;
      }
      let objects = [], oSeen = new Set(); last = '';
      for (let p = 0; p < 20; p++) {
        let q = 'asc=0&rank=3&thumbnail_width=1028&thumbnail_height=1028&thumbnail_policy=4&thumbnail_mode=0&length=50' + (last ? '&last_label=' + encodeURIComponent(last) : '');
        const j = await webGetJson('/space/api/explorer/v3/my_space/obj/?' + q), d = j.data || {}, nodes = (d.entities || {}).nodes || {};
        for (const t of d.node_list || []) { if (oSeen.has(t)) continue; oSeen.add(t); const n = nodes[t] || {};
          objects.push({ token: String(n.obj_token || t), name: n.name || '', type: n.type || 0, url: n.url || '',
            edit_time: Number(n.edit_time || 0), owner_id: String(n.owner_id || ''), has_child: !!n.has_child }); }
        if (!d.has_more || !d.last_label || d.last_label === last) break; last = d.last_label;
      }
      return json(res, 200, { folders, objects, counts: { folders: folders.length, objects: objects.length } });
    }
    if (u.pathname === '/api/sheet_snapshot') {
      if (!client) return json(res, 401, { error: 'no session' });
      const token = String(u.searchParams.get('token') || '').trim();
      if (!token) return json(res, 400, { error: 'token required' });
      const sheetIdReq = String(u.searchParams.get('sheet_id') || '').trim();
      const body = { token, schemaVersion: 9, clientVersion: 'v0.0.1', memberId: String((client.auth && client.auth.userId) || ''), openType: 1 };
      if (sheetIdReq) body.sheetRange = { sheetId: sheetIdReq };
      const sr = await fetch(WEB_BASE + '/space/api/v3/sheet/client_vars', { method: 'POST', headers: { cookie: client.cookie, accept: 'application/json', 'content-type': 'application/json', referer: WEB_BASE + '/', 'x-command': 'api.sheet.rce.message' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
      let sj; try { sj = await sr.json(); } catch { throw new Error('sheet client_vars non-json HTTP ' + sr.status); }
      if (sj.code !== 0) throw new Error('sheet client_vars code ' + sj.code + ': ' + (sj.msg || ''));
      const d = sj.data || {}, sn = d.snapshot || {};
      let blockMeta = null;
      try { if (sn.gzipBlockMeta) blockMeta = JSON.parse(require('node:zlib').gunzipSync(Buffer.from(sn.gzipBlockMeta, 'base64')).toString('utf8')); } catch {}
      const blocks = Object.keys(sn.blocks || {}).map(id => ({ id, gzip_base64_length: String(sn.blocks[id] || '').length }));
      return json(res, 200, { ok: true, token, requested_sheet_id: sheetIdReq || null, sheet_id: d.sheetId || '', revision: d.revision || 0, schema_version: d.schemaVersion || 0, status: d.status || 0, authorized: d.authorized || 0, perm_status_code: d.permStatusCode || 0, permissions: d.permissions || [], is_history_snapshot: !!d.isHistorySnapshot, block_count: blocks.length, blocks, block_meta: blockMeta, gzip_top_snapshot: sn.gzipTopSnapshot || '', gzip_resource: sn.gzipResource || '', gzip_dependency: sn.gzipDependency || '', snapshot_blocks_base64: sn.blocks || {}, note: 'Sheets V3 client_vars snapshot metadata; block payloads are gzip protobuf (cell grid decoding not implemented yet).' });
    }
    if (u.pathname === '/api/sheet_grid') {
      if (!client) return json(res, 401, { error: 'no session' });
      const token = String(u.searchParams.get('token') || '').trim();
      if (!token) return json(res, 400, { error: 'token required' });
      const sheetIdReq = String(u.searchParams.get('sheet_id') || '').trim();
      const body = { token, schemaVersion: 9, clientVersion: 'v0.0.1', memberId: String((client.auth && client.auth.userId) || ''), openType: 1 };
      if (sheetIdReq) body.sheetRange = { sheetId: sheetIdReq };
      const sr = await fetch(WEB_BASE + '/space/api/v3/sheet/client_vars', { method: 'POST', headers: { cookie: client.cookie, accept: 'application/json', 'content-type': 'application/json', referer: WEB_BASE + '/', 'x-command': 'api.sheet.rce.message' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
      let sj; try { sj = await sr.json(); } catch { throw new Error('sheet client_vars non-json HTTP ' + sr.status); }
      if (sj.code !== 0) throw new Error('sheet client_vars code ' + sj.code + ': ' + (sj.msg || ''));
      const d = sj.data || {};
      const g = decodeSheetSnapshot(d.snapshot || {});
      const maxRows = Math.max(1, Math.min(2000, Number(u.searchParams.get('max_rows') || g.row_count || 200)));
      return json(res, 200, { ok: true, token, requested_sheet_id: sheetIdReq || null, sheet_id: d.sheetId || d.snapshot && d.snapshot.sheetId || '', revision: d.revision || 0, schema_version: d.schemaVersion || 0, row_count: g.row_count, col_count: g.col_count, nonempty_cells: g.nonempty_cells, block_count: g.block_count, mutation_count: g.mutation_count, value_types: g.value_types, mutation_types: g.mutation_types, images: g.images, errors: g.errors, rows: g.rows.slice(0, maxRows) });
    }


    if (u.pathname === '/api/docs_tree') {
      if (!client) return json(res, 401, { error: 'no session' });
      const normUrl = (u) => { u = u || ''; return u.startsWith('/') ? WEB_BASE + u : u; };
      const seenSpace = new Set(), out = []; let errors = 0;
      const addSpace = async (sd, isMine) => {
        const sid = String(sd.space_id || '');
        if (!sid || seenSpace.has(sid)) return;
        seenSpace.add(sid);
        try {
          const tj = await webGetJson('/space/api/wiki/v2/tree/get_info/?space_id=' + encodeURIComponent(sid) +
            '&with_space=false&with_perm=false&expand_shortcut=true&need_shared=true&exclude_fields=5');
          const tr = (tj.data && tj.data.tree) || {}, nodes = tr.nodes || {}, cmap = tr.child_map || {};
          const seen = new Set();
          const mk = (id) => { const n = nodes[id] || {};
            const o = { wiki_token: String(n.wiki_token || id), obj_token: String(n.obj_token || ''), title: n.title || '',
              obj_type: n.obj_type || 0, url: normUrl(n.url || ''), has_child: !!n.has_child, parent: String(n.parent_wiki_token || '') };
            if (seen.has(id)) return { ...o, children: [] };
            seen.add(id);
            o.children = (cmap[id] || []).map(mk);
            return o; };
          const tree = (tr.root_list || []).map(mk);
          const flat = []; (function walk(a) { for (const n of a) { flat.push({ ...n, children: undefined }); if (n.children) walk(n.children); } })(tree);
          out.push({ space_id: sid, space_name: sd.space_name || '', root_token: tr.root_token || sd.root_token || '',
            is_my_library: !!isMine, node_count: Object.keys(nodes).length, root_count: tree.length, count: flat.length, tree });
        } catch (e) { errors++; }
      };
      try {
        const lib = await webGetJson('/space/api/wiki/v2/space/my_library/get/?init_if_none=false');
        await addSpace(lib.data || {}, true);
      } catch (e) { errors++; }
      try {
        let last = '';
        for (let p = 0; p < 10; p++) {
          const sj = await webGetJson('/space/api/wiki/v2/space/get/?size=100&last_label=' + encodeURIComponent(last) + '&pin_first=true');
          const d = sj.data || {}; const arr = d.spaces || [];
          for (const sp of arr) await addSpace(sp, false);
          if (!d.has_more || !d.last_label || d.last_label === last) break;
          last = d.last_label;
        }
      } catch (e) { errors++; }
      let root_count = 0, count = 0, node_count = 0;
      for (const sp of out) { root_count += sp.root_count; count += sp.count; node_count += sp.node_count; }
      const mine = out.find(s => s.is_my_library) || out[0] || {};
      return json(res, 200, { space_count: out.length, root_count, count, node_count, errors,
        spaces: out, space_id: mine.space_id || '', space_name: mine.space_name || '', root_token: mine.root_token || '',
        tree: mine.tree || [] });
    }
    if (u.pathname === '/api/docs_history') {
      if (!client) return json(res, 401, { error: 'no session' });
      const count = Math.max(1, Math.min(100, Number(u.searchParams.get('count') || 30)));
      const out = await client.pullDocsHistory({ count });
      const base = (out.docs || []).map(d => ({ doc_id: d.docId || '', title: d.title || '', url: d.url || '',
        doc_type: d.strDocType || d.docType || '', update_time: Number(d.updateTime || 0), open_time: Number(d.openTime || 0),
        is_cross_tenant: !!d.isCrossTenant, create_uid: String(d.createUid || ''), edit_uid: String(d.editUid || '') }));
      let byUrl = {};
      try {
        const urls = base.map(d => d.url).filter(Boolean);
        if (urls.length) { const meta = await client.pullDocsByUrls(urls); byUrl = meta.docs || {}; }
      } catch {}
      const docs = base.map(d => { const e = byUrl[d.url] || {}; return { ...d,
        title: d.title || e.name || '', doc_type: d.doc_type || e.docType || '',
        owner_name: e.ownerName || '', owner_id: String(e.ownerId || ''),
        create_time: Number(e.createTime || 0), update_time: Number(e.updateTime || d.update_time || 0) }; });
      return json(res, 200, { count: docs.length, total: Number(out.total || 0), has_more: !!out.hasMore,
        next_time: out.nextTime || 0, docs });
    }
    if (u.pathname === '/api/doc_content') {
      if (!client) return json(res, 401, { error: 'no session' });
      const input = String(u.searchParams.get('token') || u.searchParams.get('doc_id') || '').trim();
      if (!input) return json(res, 400, { error: 'token or doc_id required' });
      const maxPages = Math.max(1, Math.min(30, Number(u.searchParams.get('max_pages') || 20)));
      let token = input, resolvedFrom = '', first = null;
      try {
        first = await webGetJson('/space/api/docx/pages/client_vars?id=' + encodeURIComponent(token) + '&mode=7&limit=239');
      } catch (e1) {
        try {
          const mm = await webGetJson('/space/api/wiki/v2/tree/m_get_node/?wiki_tokens=' + encodeURIComponent(input));
          const node = (mm.data || {})[input];
          if (!node || !node.obj_token) return json(res, 404, { error: 'doc not found or not docx' });
          token = String(node.obj_token); resolvedFrom = 'wiki_token';
          first = await webGetJson('/space/api/docx/pages/client_vars?id=' + encodeURIComponent(token) + '&mode=7&limit=239');
        } catch (e2) {
          return json(res, 404, { error: 'doc content unavailable: ' + e1.message.slice(0, 120) });
        }
      }
      const blockMap = {}, blockSeq = [];
      const ingest = d => { Object.assign(blockMap, d.block_map || {}); blockSeq.push(...(d.block_sequence || [])); };
      let pd = first.data || {}; ingest(pd);
      let pages = 1, cursor = pd.cursor || '', hasMore = !!pd.has_more;
      while (hasMore && pages < maxPages && cursor) {
        const j = await webGetJson('/space/api/docx/pages/client_vars?id=' + encodeURIComponent(token) + '&mode=7&limit=239&cursor=' + encodeURIComponent(cursor));
        const d2 = j.data || {}; ingest(d2); pages++;
        hasMore = !!d2.has_more; const next = d2.cursor || '';
        if (!next || next === cursor) { hasMore = false; break; }
        cursor = next;
      }
      const btext = b => { const tx = (b.data && b.data.text && b.data.text.initialAttributedTexts && b.data.text.initialAttributedTexts.text) || {};
        return Object.keys(tx).sort((a, c) => Number(a) - Number(c)).map(k => tx[k] || '').join(''); };
      const pageBlock = Object.values(blockMap).find(b => (b.data || {}).type === 'page');
      const title = pageBlock ? btext(pageBlock).trim() : '';
      const lines = [], types = {}, seen = new Set();
      const renderTable = (d) => {
        const rows = d.rows_id || [], cols = d.columns_id || [];
        if (!rows.length || !cols.length) return ['[表格]'];
        const matrix = [];
        for (const row of rows) {
          const cells = [];
          for (const col of cols) {
            const ce = (d.cell_set || {})[row + col] || (d.cell_set || {})['row' + row + 'col' + col];
            let txt = '';
            const rec = id => { if (!id || seen.has(id)) return; seen.add(id); const b = blockMap[id]; if (!b) return;
              types[(b.data || {}).type || ''] = (types[(b.data || {}).type || ''] || 0) + 1;
              const x = btext(b).trim(); if (x) txt += (txt ? ' ' : '') + x;
              for (const c of (b.data && b.data.children) || []) rec(c); };
            if (ce && ce.block_id) rec(ce.block_id);
            cells.push(String(txt).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim());
          }
          matrix.push(cells);
        }
        const out = ['| ' + matrix[0].join(' | ') + ' |', '| ' + cols.map(() => '---').join(' | ') + ' |'];
        for (let i = 1; i < matrix.length; i++) out.push('| ' + matrix[i].join(' | ') + ' |');
        return out;
       };
      const walk = (id, depth) => {
        if (!id || seen.has(id)) return; seen.add(id);
        const b = blockMap[id]; if (!b) return;
        const d = b.data || {}, ty = d.type || '', t = btext(b).replace(/\s+$/, '');
        types[ty] = (types[ty] || 0) + 1;
        if (ty === 'page') { /* title separately */ }
        else if (/^heading/.test(ty)) lines.push('#'.repeat(Math.max(1, Math.min(6, parseInt(ty.replace(/\D/g, '')) || 2))) + ' ' + t);
        else if (ty === 'bullet') lines.push('  '.repeat(depth) + '- ' + t);
        else if (ty === 'ordered') lines.push('  '.repeat(depth) + '1. ' + t);
        else if (ty === 'divider') lines.push('---');
        else if (ty === 'table') for (const l of renderTable(d)) lines.push('  '.repeat(depth) + l);
        else if (ty === 'image') lines.push('  '.repeat(depth) + '[图片]');
        else if (ty === 'file') lines.push('  '.repeat(depth) + '[文件]');
        else if (t) lines.push('  '.repeat(depth) + t);
        for (const c of d.children || []) walk(c, depth + ((ty === 'bullet' || ty === 'ordered') ? 1 : 0));
      };
      for (const c of (pageBlock && pageBlock.data && pageBlock.data.children) || []) walk(c, 0);
      const text = lines.join('\n');
      const allTypes = {};
      for (const b of Object.values(blockMap)) { const ty = ((b.data || {}).type) || ''; allTypes[ty] = (allTypes[ty] || 0) + 1; }
      return json(res, 200, { ok: true, token, requested_token: input, resolved_from: resolvedFrom, title, text,
        length: text.length, block_count: Object.keys(blockMap).length, visited: seen.size, sequence_count: blockSeq.length,
        block_types: allTypes, table_count: allTypes.table || 0, pages, complete: !hasMore && pages < maxPages,
        note: 'client_vars mode=7 includes table_cell blocks; tables are rendered as markdown tables' });
    }
    if (u.pathname === '/api/doc_title_update') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const input = String(body.token || body.doc_id || '').trim();
      const title = String(body.title || '').trim();
      if (!input) return json(res, 400, { error: 'token or doc_id required' });
      if (!title) return json(res, 400, { error: 'title required' });
      if (title.length > 200) return json(res, 400, { error: 'title too long' });
      let objToken = input, objType = 22, resolvedFrom = '';
      try {
        const mm = await webGetJson('/space/api/wiki/v2/tree/m_get_node/?wiki_tokens=' + encodeURIComponent(input));
        const node = (mm.data || {})[input];
        if (node && node.obj_token) { objToken = String(node.obj_token); objType = Number(node.obj_type || 22); resolvedFrom = 'wiki_token'; }
      } catch {}
      if (objType !== 22) return json(res, 400, { error: 'doc title update currently supports DOCX (obj_type 22) only; got ' + objType });
      await webPostJson('/space/api/doc.v2/update_title', { token: objToken, obj_type: 22, title });
      return json(res, 200, { ok: true, token: objToken, requested_token: input, resolved_from: resolvedFrom, title });
    }
    if (u.pathname === '/api/doc_comments') {
      if (!client) return json(res, 401, { error: 'no session' });
      const input = String(u.searchParams.get('token') || '').trim();
      if (!input) return json(res, 400, { error: 'token required' });
      let objToken = input, resolvedFrom = '', objType = 22;
      try {
        const mm = await webGetJson('/space/api/wiki/v2/tree/m_get_node/?wiki_tokens=' + encodeURIComponent(input));
        const node = (mm.data || {})[input];
        if (node && node.obj_token) { objToken = String(node.obj_token); objType = Number(node.obj_type || 22); resolvedFrom = 'wiki_token'; }
      } catch {}
      const common = { cookie: client.cookie, accept: 'application/json', referer: WEB_BASE + '/docx/' + encodeURIComponent(objToken) };
      const idr = await fetch(WEB_BASE + '/space/api/comment/commentid/all?obj_type=' + objType + '&token=' + encodeURIComponent(objToken) + '&comment_type_list=0&comment_type_list=1&need_comment_relations=true', { method: 'POST', headers: common, signal: AbortSignal.timeout(25000) });
      let idj; try { idj = await idr.json(); } catch { throw new Error('commentid non-json HTTP ' + idr.status); }
      if (idj.code !== 0) throw new Error('commentid code ' + idj.code + ': ' + (idj.msg || ''));
      const d = idj.data || {};
      const whole = (d.wholeCommentIDs || []).map(String), part = (d.partCommentIDs || []).map(String), finish = (d.finishCommentIDs || []).map(String);
      const ids = [...new Set([...whole, ...part, ...finish])];
      const counts = { whole: whole.length, part: part.length, finish: finish.length, total: ids.length };
      if (!ids.length) return json(res, 200, { ok: true, token: objToken, requested_token: input, resolved_from: resolvedFrom, counts, comments: [] });
      const form = new URLSearchParams(); form.append('obj_type', String(objType)); form.append('token', objToken);
      for (const id of ids) form.append('comment_ids', id);
      for (const [k, v] of [['need_msg_box_version', 'true'], ['need_reply', 'true'], ['need_reaction', 'true'], ['no_need_comment_relations', 'false']]) form.append(k, v);
      const br = await fetch(WEB_BASE + '/space/api/comment/batch', { method: 'POST', headers: { ...common, 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(), signal: AbortSignal.timeout(25000) });
      let bj; try { bj = await br.json(); } catch { throw new Error('comment batch non-json HTTP ' + br.status); }
      if (bj.code !== 0) throw new Error('comment batch code ' + bj.code + ': ' + (bj.msg || ''));
      const cmap = (bj.data || {}).comments || {};
      const comments = ids.map(id => {
        const c = cmap[id]; if (!c) return { comment_id: id, missing: true };
        const messages = (c.comment_list || []).map(m => ({ comment_id: String(m.comment_id || ''), reply_id: String(m.reply_id || ''), user_id: String(m.user_id || ''), user_name: m.name || '', content: String(m.content || ''), create_timestamp: Number(m.create_timestamp || 0), image_list_count: (m.extra && Array.isArray(m.extra.image_list)) ? m.extra.image_list.length : 0 }));
        return { comment_id: String(c.comment_id || id), comment_type: Number(c.comment_type || 0), is_whole: !!c.is_whole, finish: !!c.finish, finish_user_name: c.finish_user_name || '', create_timestamp: Number(c.create_timestamp || 0), update_timestamp: Number(c.update_timestamp || 0), user_id: String(c.user_id || ''), quote: String(c.quote || ''), position: c.position || '', messages };
      });
      return json(res, 200, { ok: true, token: objToken, requested_token: input, resolved_from: resolvedFrom, counts, comments });
    }

    if (u.pathname === '/api/todos') {
      if (!client) return json(res, 401, { error: 'no session' });
      const count = Math.max(1, Math.min(100, Number(u.searchParams.get('count') || 100)));
      const out = await client.getTodoItems({ count, itemType: 'DEFAULT', enableUserComplete: true });
      const todos = (out.items || []).map(it => {
        const t = it.todo || {};
        const richText = (t.richSummary && t.richSummary.OriginText) || '';
        const ck = (t.selfPermission && t.selfPermission.canEditCommitKeys) || {};
        return { guid: t.guid || '', category: it.category || '', summary: richText || t.summary || '',
          origin_text: (t.richSummary && t.richSummary.OriginText) || '',
          rich_summary: richText, source: t.source || '',
          can_edit_title: !!(ck['17'] || ck[17]),
          completed: Number(t.completedMilliTime || 0) > 0, completed_time: Number(t.completedMilliTime || 0),
          due_time: Number(t.dueTime || 0), start_time: Number(t.startTime || 0),
          create_time: Number(t.createMilliTime || 0), update_time: Number(t.updateMilliTime || 0),
          is_not_mine: !!t.isNotMine, complete_mode: t.completeMode || '' };
      });
      return json(res, 200, { count: todos.length, has_more: !!out.hasMore, todos });
    }
    if (u.pathname === '/api/todo_create') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const text = String(body.text || '').trim();
      if (!text || text.length > 500) return json(res, 400, { error: 'text required (1..500 chars)' });
      const out = await client.createTodoTask(text);
      if (!out.success) return json(res, 502, { error: 'create failed', failReasons: out.failReasons || [] });
      const t = (out.tasks || [])[0] || {};
      return json(res, 200, { ok: true, guid: t.guid || '', summary: t.summary || (t.richSummary && t.richSummary.OriginText) || text,
        completed: Number(t.completedMilliTime || 0) > 0 });
    }
    if (u.pathname === '/api/todo_update') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const guid = String(body.guid || ''), title = String(body.title !== undefined ? body.title : (body.summary !== undefined ? body.summary : '')).trim();
      if (!guid) return json(res, 400, { error: 'guid required' });
      if (!title || title.length > 500) return json(res, 400, { error: 'title required (1..500 chars)' });
      const out = await client.updateTodoRichSummary(guid, title);
      const applied = (out.appliedCommits || []).length, refused = (out.refusedCommits || []).length;
      const t = out.task || {};
      return json(res, 200, { ok: applied > 0, guid, applied, refused,
        summary: (t.richSummary && t.richSummary.OriginText) || title, task_status: t.taskStatus || '' });
    }
    if (u.pathname === '/api/todo_complete') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      if (!body.guid) return json(res, 400, { error: 'guid required' });
      const wantComplete = body.completed === undefined ? (body.isCompleted === undefined ? true : !!body.isCompleted) : !!body.completed;
      const out = await client.setTodoComplete(body.guid, wantComplete);
      const t = out.todo || {};
      return json(res, 200, { ok: true, guid: t.guid || body.guid, completed: Number(t.completedMilliTime || 0) > 0,
        completed_time: Number(t.completedMilliTime || 0), task_status: t.taskStatus || '' });
    }
    if (u.pathname === '/api/todo_delete') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      if (!body.guid) return json(res, 400, { error: 'guid required' });
      await client.deleteTodos([body.guid]);
      return json(res, 200, { ok: true, guid: body.guid });
    }
    if (u.pathname === '/api/favorites') {
      if (!client) return json(res, 401, { error: 'no session' });
      const count = Math.max(1, Math.min(100, Number(u.searchParams.get('count') || 30)));
      const lastId = Number(u.searchParams.get('last_id') || 0) || 0;
      const out = await client.pullAllFavorites({ lastId, count });
      const favorites = [];
      for (const f of out.favs || []) {
        let message = null;
        try { message = messageForApi(decode('entities.Message', Buffer.from(f.content || '', 'base64'), serverRoot)); } catch {}
        favorites.push({ id: String(f.id), type: f.type || '', create_time: Number(f.createTime || 0), message });
      }
      return json(res, 200, { count: favorites.length, has_more: !!out.hasMore,
        last_id: favorites.length ? favorites[favorites.length - 1].id : 0, favorites });
    }
    if (u.pathname === '/api/favorite') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      let ids = Array.isArray(body.message_ids) ? body.message_ids.map(String) : [];
      if (body.message_id) ids = [...new Set([...ids, String(body.message_id)])];
      if (!body.chat_id || !ids.length) return json(res, 400, { error: 'chat_id and message_id/message_ids required' });
      if (ids.length > 50) return json(res, 400, { error: 'at most 50 messages per favorite' });
      const merge = body.merge === true || ids.length > 1;
      let favIds;
      if (merge) {
        const out = await client.putMergeFavorite(ids, body.chat_id, body.origin_merge_forward_id || '');
        favIds = out.id ? [String(out.id)] : [];
        if (!favIds.length) return json(res, 502, { ok: false, error: 'merge favorite did not return an id' });
      } else {
        const out = await client.putFavorite(ids[0], body.chat_id);
        favIds = (out.ids || []).map(String);
      }
      return json(res, 200, { ok: true, merge, favorite_ids: favIds, favorite_id: favIds[0] || '', message_ids: ids });
    }
    if (u.pathname === '/api/unfavorite') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      let ids = Array.isArray(body.favorite_ids) ? body.favorite_ids.map(String) : [];
      if (body.favorite_id) ids = [...new Set([...ids, String(body.favorite_id)])];
      if (!ids.length) return json(res, 400, { error: 'favorite_id or favorite_ids required' });
      await client.deleteFavorites(ids);
      return json(res, 200, { ok: true, favorite_ids: ids });
    }
    if (u.pathname === '/api/read_state') {
      if (!client) return json(res, 401, { error: 'no session' });
      const chatId = u.searchParams.get('chat_id');
      let ids = [];
      if (u.searchParams.get('message_id')) ids.push(String(u.searchParams.get('message_id')));
      if (u.searchParams.get('message_ids')) ids.push(...String(u.searchParams.get('message_ids')).split(',').filter(Boolean));
      ids = [...new Set(ids)];
      if (!chatId || !ids.length) return json(res, 400, { error: 'chat_id and message_id(s) required' });
      const out = await client.pullMessageReadState(chatId, ids.slice(0, 50), { needUsers: true });
      const states = out.readStates || {};
      const read_states = {};
      for (const id of ids) {
        const st = states[String(id)];
        if (st) read_states[String(id)] = { read_count: Number(st.readCount || 0), unread_count: Number(st.unreadCount || 0),
          read_user_ids: (st.readUserIds || []).map(String), unread_user_ids: (st.unreadUserIds || []).map(String) };
      }
      return json(res, 200, { chat_id: chatId, message_ids: ids, read_states });
    }
    if (u.pathname === '/api/feed_unread') {
      if (!client) return json(res, 401, { error: 'no session' });
      const count = Math.max(1, Math.min(100, Number(u.searchParams.get('limit') || 100)));
      const out = await client.pullFeedCards({ type: 1, count, pullType: 1 });
      const cards = out.cards || [];
      const markedChats = [], marks = [];
      for (const c of cards) {
        const m = c.feedCardField && c.feedCardField.markAsUnread;
        if (m && m.unread) {
          markedChats.push(String(c.id));
          marks.push({ id: String(c.id), type: c.type || '', read_pos: Number(m.readPos || 0), update_time_ms: Number(m.updateTimeMs || 0) });
        }
      }
      return json(res, 200, { ok: true, cards: cards.length, next_cursor: out.nextCursor || 0,
        marked_count: marks.length, marked_chat_ids: markedChats, marks });
    }
    if (u.pathname === '/api/chat_mark_unread') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const chatId = String(body.chat_id || '').trim();
      if (!chatId) return json(res, 400, { error: 'chat_id required' });
      const unread = body.unread !== false;
      const out = await client.patchFeedCardUnread(chatId, unread, Number(body.read_pos || 0));
      const m = out.card && out.card.feedCardField && out.card.feedCardField.markAsUnread;
      return json(res, 200, { ok: true, chat_id: chatId, unread: m ? !!m.unread : unread,
        mark: m ? { unread: !!m.unread, read_pos: Number(m.readPos || 0), update_time_ms: Number(m.updateTimeMs || 0) } : null });
    }
    if (u.pathname === '/api/unread_at') {
      if (!client) return json(res, 401, { error: 'no session' });
      const ua = await client.pullUnreadAtMessageIds();
      const ids = ua.messageIds || [];
      const byChat = {};
      if (ids.length) {
        const mm = await client.pullMessagesByIds(ids);
        for (const m of Object.values(mm.messages || {})) {
          const cid = String(m.chatId || '');
          if (!byChat[cid]) byChat[cid] = [];
          byChat[cid].push(String(m.id));
        }
      }
      const chats = Object.entries(byChat).map(([chat_id, message_ids]) => ({ chat_id, count: message_ids.length, message_ids }))
        .sort((a, b) => b.count - a.count);
      return json(res, 200, { message_count: ids.length, chat_count: chats.length, message_ids: ids,
        chats, unread_at_chat_ids: chats.map(c => c.chat_id), message_thread_ids: ua.messageThreadIds || {} });
    }
    if (u.pathname === '/api/messages') {
      if (!client) return json(res, 401, { error: 'no session' });
      const chatId = u.searchParams.get('chat_id');
      if (!chatId) return json(res, 400, { error: 'chat_id required' });
      const hist = await client.readChatHistory(chatId);
      const messages = hist.list.map(messageForApi);
      return json(res, 200, { chat_id: chatId, count: messages.length, full_history: true,
        last_message_position: hist.lastMessagePosition, pages: hist.pages, messages });
    }
    if (u.pathname === '/api/thread_messages') {
      if (!client) return json(res, 401, { error: 'no session' });
      const chatId = u.searchParams.get('chat_id');
      if (!chatId) return json(res, 400, { error: 'chat_id required' });
      const hist = await client.readChatHistory(chatId);
      const all = hist.list || [];
      let threadId = u.searchParams.get('thread_id') || '';
      const messageId = u.searchParams.get('message_id');
      if (!threadId && messageId) {
        const mm = all.find(m => String(m.id) === String(messageId));
        threadId = (mm && (mm.threadId || mm.rootId || mm.id)) || '';
      }
      if (!threadId) return json(res, 400, { error: 'thread_id or message_id required' });
      let matched = all.filter(m => String(m.threadId || '') === String(threadId));
      if (!matched.length) matched = all.filter(m => String(m.rootId || '') === String(threadId) || String(m.id) === String(threadId));
      let threadError = '';
      try {
        const tr = await client.pullThreadsByIds([threadId]);
        const threads = tr.threads || {};
        const threadMeta = threads[String(threadId)] || Object.values(threads)[0] || null;
        const combined = new Map();
        for (const m of Object.values(tr.rootMessages || {})) if (m && m.id) combined.set(String(m.id), m);
        for (const m of matched) combined.set(String(m.id), m);
        let threadMessageCount = 0;
        const rc = Math.min(500, Math.max(0, Number(threadMeta && threadMeta.replyCount || 0)));
        if (threadMeta && rc > 0) {
          const positions = Array.from({ length: rc }, (_, i) => i);
          for (let off = 0; off < positions.length; off += 100) {
            const out = await client.pullThreadMessagesByPositions(threadId, positions.slice(off, off + 100), { channelId: chatId });
            const entries = Object.entries(out.messages || {}).sort((a, b) => Number(a[0]) - Number(b[0]));
            for (const [, m] of entries) if (m && m.id) { combined.set(String(m.id), m); threadMessageCount++; }
          }
        }
        const rootId = threadMeta && threadMeta.rootMessageId ? String(threadMeta.rootMessageId) : String(threadId);
        let root = combined.get(rootId) || matched.find(m => Number(m.replyCount || 0) > 0) || combined.get(String(threadId)) || null;
        const arr = [...combined.values()].sort((a, b) => (Number(a.createTime || 0) - Number(b.createTime || 0)) || (Number(a.position || 0) - Number(b.position || 0)));
        const messages = arr.map(messageForApi);
        return json(res, 200, { chat_id: chatId, thread_id: threadId, count: messages.length,
          root_id: root ? root.id : rootId, reply_count: root ? Number(root.replyCount || 0) : 0,
          thread_reply_count: threadMeta ? Number(threadMeta.replyCount || 0) : null,
          thread_message_count: threadMessageCount, thread_protocol: true,
          full_history: rc < 500, messages });
      } catch (e) { threadError = e.message; }
      const messages = matched.map(messageForApi);
      const root = matched.find(m => Number(m.replyCount || 0) > 0) || matched.find(m => String(m.id) === String(threadId)) || null;
      return json(res, 200, { chat_id: chatId, thread_id: threadId, count: messages.length,
        root_id: root ? root.id : '', reply_count: root ? Number(root.replyCount || 0) : 0,
        full_history: true, messages, thread_protocol: false, thread_error: threadError });
    }
    if (u.pathname === '/api/avatar') {
      if (!client) return json(res, 401, { error: 'no session' });
      let key = u.searchParams.get('key') || '';
      const chatId = u.searchParams.get('chat_id');
      if (!key && chatId) {
        const det = await client.pullChatsByIds([String(chatId)]);
        const av = det[String(chatId)] && det[String(chatId)].avatar;
        key = (av && av.key) || '';
      }
      if (!key || !/^[A-Za-z0-9._-]+$/.test(key)) return json(res, 404, { error: 'avatar key not found' });
      let r = null;
      for (const base of ['https://s1-imfile.feishucdn.com/static-resource/image/', 'https://s3-imfile.feishucdn.com/static-resource/image/']) {
        try { r = await fetch(base + encodeURIComponent(key)); if (r.ok) break; } catch {}
      }
      if (!r || !r.ok) return json(res, 502, { error: 'avatar CDN HTTP ' + (r ? r.status : 'network') });
      const buf = Buffer.from(await r.arrayBuffer());
      res.writeHead(200, { 'content-type': r.headers.get('content-type') || 'image/png', 'cache-control': 'public, max-age=3600', 'content-length': buf.length });
      res.end(buf); return;
    }
    if (u.pathname === '/api/snapshot') {
      if (!client) return json(res, 401, { error: 'no session' });
      const r = await client.readAllCurrentMessages();
      const byChat = {};
      for (const m of Object.values(r.messages)) (byChat[m.chatId] ||= []).push(messageForApi(m));
      return json(res, 200, { chat_count: Object.keys(byChat).length, message_count: Object.keys(r.messages).length, chats: byChat });
    }
    if (u.pathname === '/api/search') {
      if (!client) return json(res, 401, { error: 'no session' });
      const chatId = u.searchParams.get('chat_id');
      const q = (u.searchParams.get('q') || '').trim();
      if (!chatId || !q) return json(res, 400, { error: 'chat_id and q required' });
      const hist = await client.readChatHistory(chatId); // local search over the full fetched history
      const needle = q.toLowerCase();
      const messages = hist.list.filter(m => decodeMessageContent(m).text.toLowerCase().includes(needle)).map(messageForApi);
      return json(res, 200, { chat_id: chatId, query: q, scanned: hist.list.length, count: messages.length, messages });
    }
    if (u.pathname === '/api/search_server') {
      if (!client) return json(res, 401, { error: 'no session' });
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) return json(res, 400, { error: 'q required' });
      const chatId = u.searchParams.get('chat_id') || null;
      const limit = Math.max(1, Math.min(50, Number(u.searchParams.get('limit') || 20)));
      const all = ['1', 'true', 'yes'].includes(String(u.searchParams.get('all') || '').toLowerCase());
      const maxPages = Math.max(1, Math.min(30, Number(u.searchParams.get('max_pages') || 12)));
      const endTime = u.searchParams.get('end_time') ? Number(u.searchParams.get('end_time')) : null;
      const typeNames = { message: 5, messages: 5, user: 1, users: 1, contact: 1, contacts: 1, bot: 2, bots: 2,
        group_chat: 3, group: 3, groups: 3, doc: 6, docs: 6, wiki: 7, app: 8, apps: 8, oncall: 9, thread: 10,
        department: 13, mail_contact: 21 };
      const typesRaw = String(u.searchParams.get('types') || '').trim();
      let entityTypes = null;
      if (typesRaw) {
        const names = typesRaw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        const picked = [];
        for (const n of names) {
          if (n === 'all' || n === '*') picked.push(1, 2, 3, 5, 6, 7, 8, 9, 10, 13, 21);
          else if (typeNames[n]) picked.push(typeNames[n]);
          else if (/^\d+$/.test(n) && Number(n) > 0) picked.push(Number(n));
          else return json(res, 400, { error: 'unknown search type: ' + n });
        }
        entityTypes = [...new Set(picked)];
        if (!entityTypes.length) return json(res, 400, { error: 'types required' });
      }
      const out = await client.searchMessages(q, { chatId, pageSize: limit, fetchAll: all, maxPages, endTime,
        ...(entityTypes ? { entityTypes } : {}) });
      return json(res, 200, { query: q, chat_id: chatId, ...(entityTypes ? { entity_types: entityTypes } : {}), ...out });
    }
    if (u.pathname === '/api/chatters') {
      if (!client) return json(res, 401, { error: 'no session' });
      const chatId = u.searchParams.get('chat_id');
      if (!chatId) return json(res, 400, { error: 'chat_id required' });
      const raw = await client.pullChatChatters(chatId);
      const chatters = Object.values(raw || {}).map(x => ({ id: String(x.id), name: x.name || '', type: x.type || '' }));
      return json(res, 200, { chat_id: chatId, chatters });
    }
    if (u.pathname === '/api/image') {
      if (!client) return json(res, 401, { error: 'no session' });
      const chatId = u.searchParams.get('chat_id');
      const messageId = u.searchParams.get('message_id');
      if (!chatId || !messageId) return json(res, 400, { error: 'chat_id and message_id required' });
      const hist = await client.readChatHistory(chatId);
      const m = hist.messages[messageId];
      if (!m || (m.type !== 'IMAGE' && m.type !== 'STICKER')) return json(res, 404, { error: 'image message not found' });
      const img = m.type === 'STICKER' ? await downloadStickerMessage(m) : await downloadImageMessage(m);
      res.writeHead(200, { 'content-type': img.mime, 'content-length': img.buffer.length, 'cache-control': 'no-store' });
      return res.end(img.buffer);
    }
    if (u.pathname === '/api/file') {
      if (!client) return json(res, 401, { error: 'no session' });
      const chatId = u.searchParams.get('chat_id');
      const messageId = u.searchParams.get('message_id');
      if (!chatId || !messageId) return json(res, 400, { error: 'chat_id and message_id required' });
      const hist = await client.readChatHistory(chatId);
      const m = hist.messages[messageId];
      if (!m || m.type !== 'FILE') return json(res, 404, { error: 'file message not found' });
      let f; let usedFallback = false; let usedHelper = false;
      try {
        try {
          f = await downloadFileMessage(m, { cookie: client.cookie });
        } catch (e) {
          if (downloadCookie && downloadCookie !== client.cookie && (e.status === 403 || /HTTP 403/.test(e.message))) {
            f = await downloadFileMessage(m, { cookie: downloadCookie });
            usedFallback = true;
          } else throw e;
        }
      } catch (e) {
        let err = e;
        if (err.policyBlocked && downloadHelperUrl) {
          try {
            f = await downloadFileFromHelper(chatId, messageId);
            usedHelper = true;
            err = null;
          } catch (he) {
            err = he;
          }
        }
        if (err && err.policyBlocked) {
          return json(res, 403, {
            error: err.message,
            code: err.code,
            policy_blocked: true,
            hint: '独立二维码会话被企业管理员策略禁止下载原始文件。请使用“使用本机飞书登录态”导入桌面会话，或在会话中配置 download_cookie / FEISHU_DOWNLOAD_HELPER_URL 回退（后者可让官方客户端运行在另一台机器）；如必须使用独立二维码下载，请联系企业管理员调整租户策略。',
          });
        }
        if (err) throw err;
      }
      res.writeHead(200, {
        'content-type': f.mime, 'content-length': f.buffer.length, 'cache-control': 'no-store',
        ...(usedFallback ? { 'x-feishu-download-fallback': 'download_cookie' }
          : usedHelper ? { 'x-feishu-download-fallback': 'remote-helper' } : {}),
        'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(f.name || (messageId + '.bin')),
      });
      return res.end(f.buffer);
    }
    if (u.pathname === '/api/position') {
      if (!client) return json(res, 401, { error: 'no session' });
      const chatId = u.searchParams.get('chat_id');
      if (!chatId) return json(res, 400, { error: 'chat_id required' });
      const d = Object.values(await client.pullChatsByIds([chatId]))[0] || {};
      return json(res, 200, {
        chat_id: chatId,
        last_message_position: d.lastMessagePosition || 0,
        unread_count: d.newMessageCount || 0,
      });
    }
    if (u.pathname === '/api/calendars') {
      if (!client) return json(res, 401, { error: 'no session' });
      const out = await listCalendarsRetry();
  const calendars = (out.calendars || []).filter(c => !c.isDeleted).map(c => ({
        id: c.id, summary: c.summary || '', description: c.description || '',
        type: c.type || '', access_role: c.accessRole || '', default_role: c.defaultRole || '',
        is_primary: !!c.isPrimary, is_default: !!c.isDefault, is_visible: !!c.isVisible,
        timezone: c.defaultTimezone || '', foreground_color: c.foregroundColor || '',
        background_color: c.backgroundColor || '', create_time: c.createTime || '', update_time: c.updateTime || '',
      }));
  return json(res, 200, { count: calendars.length, calendars });
  }
  if (u.pathname === '/api/calendar_create') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
    if (!client) return json(res, 401, { error: 'no session' });
    if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
    const body = await readJson(req);
    const summary = String(body.summary || '').trim();
    if (!summary || summary.length > 100) return json(res, 400, { error: 'summary required (1..100 chars)' });
    const cal = { creatorUserId: String(client.auth.userId || ''), summary, description: String(body.description || '').slice(0, 1000),
      defaultTimezone: String(body.timezone || 'Asia/Shanghai'), type: 'OTHER', selfAccessRole: 'OWNER', defaultAccessRole: 'OWNER' };
    await client.call(1001004, 'calendarweb.CreateCalendarRequest', { calendar: cal });
    let found = null, out = null;
    for (let i = 0; i < 4 && !found; i++) {
      try { out = await client.listCalendars(); } catch (e) { await new Promise(r => setTimeout(r, 600)); continue; }
      found = (out.calendars || []).find(c => String(c.summary || '') === summary && !c.isDeleted &&
        String(c.creatorUserId || '') === String(client.auth.userId || ''));
    }
    if (!found) return json(res, 200, { ok: true, created: false, note: 'calendar create sent; not found in list yet' });
    return json(res, 200, { ok: true, created: true, calendar: { id: found.id, summary: found.summary || summary, description: found.description || '',
      type: found.type || '', access_role: found.accessRole || '', default_role: found.defaultRole || '' } });
  }
  if (u.pathname === '/api/calendar_delete') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
    if (!client) return json(res, 401, { error: 'no session' });
    if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
    const body = await readJson(req);
    const calendarId = String(body.calendar_id || '');
    if (!calendarId) return json(res, 400, { error: 'calendar_id required' });
    await client.call(1001005, 'calendarweb.DeleteCalendarRequest', { calendarId });
    return json(res, 200, { ok: true, calendar_id: calendarId });
  }
  if (u.pathname === '/api/calendar_event_move') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
    if (!client) return json(res, 401, { error: 'no session' });
    if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
    const body = await readJson(req);
    const calendarId = String(body.calendar_id || ''), key = String(body.key || body.unique_key || ''), dest = String(body.destination_calendar_id || '');
    if (!calendarId || !key || !dest) return json(res, 400, { error: 'calendar_id, key and destination_calendar_id required' });
    if (calendarId === dest) return json(res, 400, { error: 'destination calendar is the same' });
    await client.call(1010044, 'calendarevents.SwitchEventCalendarRequest', { calendarId, uid: key,
      originalTime: Number(body.original_time || 0), destinationCalendarId: dest, needsRemoveOriginalOrganizer: false });
    return json(res, 200, { ok: true, calendar_id: calendarId, key, destination_calendar_id: dest });
  }
  if (u.pathname === '/api/calendar_events') {
      if (!client) return json(res, 401, { error: 'no session' });
      let calendarId = u.searchParams.get('calendar_id');
      if (!calendarId) {
        const cs = await listCalendarsRetry();
        const primary = (cs.calendars || []).find(c => c.isPrimary) || (cs.calendars || [])[0];
        if (!primary) return json(res, 404, { error: 'no calendar' });
        calendarId = primary.id;
      }
      const all = u.searchParams.get('all') === '1' || u.searchParams.get('all') === 'true';
      const limit = Math.max(1, Math.min(100, Number(u.searchParams.get('limit') || (all ? 100 : 50))));
      const maxPages = Math.max(1, Math.min(200, Number(u.searchParams.get('max_pages') || 50)));
      const out = all
        ? await client.listAllCalendarEvents(calendarId, { pageSize: limit, maxPages })
        : await client.listCalendarEvents(calendarId, { limit });
      const vchatByUnique = new Map((out.vchats || []).map(v => [String(v.uniqueId), v]));
      const meetingById = new Map((out.meetings || []).map(m => [String(m.id), m]));
      const events = (out.calendarEvents || []).filter(ev => !(ev.basicEvent && ev.basicEvent.isDeleted)).map(ev => {
        const b = ev.basicEvent || {};
        const att = ev.attendees || [];
        const stCounts = {};
        for (const a of att) { const k = String(a.status || 'UNKNOWN'); stCounts[k] = (stCounts[k] || 0) + 1; }
        const org = att.find(a => a.isOrganizer) || null;
        const vc = vchatByUnique.get(String(ev.vchatUniqueId)) || null;
        const mt = meetingById.get(String(ev.meetingId)) || null;
        return {
          calendar_id: ev.calendarId || calendarId, event_id: b.eventId || ev.uniqueKey || '',
          unique_key: ev.uniqueKey || '', ref_id: (ev.calendarEventRef && ev.calendarEventRef.id) || '',
          summary: b.summary || '', start: b.start || '', end: b.end || '',
          is_all_day: !!b.isAllDay, is_deleted: !!b.isDeleted, status: b.status || '', type: ev.type || '',
          original_time: String(ev.originalTime || ''),
          self_attendee_status: String((ev.calendarEventRef && ev.calendarEventRef.selfAttendeeStatus) || b.selfAttendeeStatus || ''),
          attendee_count: att.length, attendee_status_counts: stCounts,
          organizer_name: org ? (org.displayName || '') : '', organizer_email: org ? String(org.email || '') : '',
          meeting_id: ev.meetingId || '', vchat_unique_id: ev.vchatUniqueId || '', has_video: !!ev.videoConfig,
          meeting_url: (vc && vc.meetingUrl) || (ev.videoConfig && ev.videoConfig.meetingUrl) || '',
          meeting_no: vc ? (vc.meetingNo || '') : '', vchat_expired: vc ? !!vc.isExpired : null,
          vchat_type: vc ? String(vc.type || '') : '', meeting_chat_id: mt ? String(mt.chatId || '') : '',
          location_names: (ev.locations || []).map(l => l.name || '').filter(Boolean),
          attendee_preview: att.slice(0, 10).map(a => ({ name: a.displayName || '', status: String(a.status || ''),
            is_organizer: !!a.isOrganizer, is_optional: !!a.isOptional, email: String(a.email || '') })),
        };
      });
      const body = { calendar_id: calendarId, count: events.length,
        require_more: all ? !out.complete : !!(out.calendarInfos && out.calendarInfos[0] && out.calendarInfos[0].requireMore), events };
      if (all) Object.assign(body, { complete: out.complete, pages: out.pages, raw_count: out.raw_count,
        unique_count: out.unique_count, max_pages_reached: out.max_pages_reached });
      return json(res, 200, body);
    }
    if (u.pathname === '/api/calendar_event_detail') {
      if (!client) return json(res, 401, { error: 'no session' });
      const refId = String(u.searchParams.get('ref_id') || u.searchParams.get('id') || '');
      if (!refId) return json(res, 400, { error: 'ref_id required' });
      const out = await client.call(1002006, 'calendarweb.MGetEventsWithIdsRequest', { ids: [refId] });
      const ev = (out.events && out.events[refId]) || (out.events && Object.values(out.events)[0]) || null;
      if (!ev) return json(res, 404, { error: 'event not found' });
      return json(res, 200, { ref_id: refId, calendar_id: ev.calendarId || '', summary: ev.summary || '',
        description: ev.description || '', docs_description: ev.docsDescription || '',
        start: ev.startTime || '', end: ev.endTime || '', status: ev.status || '', rrule: ev.rrule || '' });
    }
    if (u.pathname === '/api/calendar_event_create') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const summary = String(body.summary || '').trim();
      const start = Math.floor(Number(body.start)), end = Math.floor(Number(body.end));
      if (!summary || summary.length > 200) return json(res, 400, { error: 'summary required (1..200 chars)' });
      if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end <= start) {
        return json(res, 400, { error: 'start/end epoch seconds required (end>start)' });
      }
      let calendarId = String(body.calendar_id || '');
      if (!calendarId) {
        const cs = await listCalendarsRetry();
        const primary = (cs.calendars || []).find(c => c.isPrimary) || (cs.calendars || [])[0];
        if (!primary) return json(res, 404, { error: 'no calendar' });
        calendarId = String(primary.id);
      }
      const tz = String(body.timezone || 'Asia/Shanghai');
      const event = { calendarId, organizerCalendarId: calendarId, creatorCalendarId: calendarId,
        summary, startTime: start, endTime: end, startTimezone: tz, endTimezone: tz,
        isAllDay: !!body.is_all_day, isFree: !!body.is_free };
      if (body.add_self_attendee) {
        const p = await client.pullUserProfile(String((client.auth && client.auth.userId) || ''), { isSelf: true });
        const me = { displayName: p.name || '', attendeeCalendarId: calendarId, isOrganizer: false, isOptional: false,
          status: 'NEEDS_ACTION', category: 'USER',
          user: { userId: String(p.targetUserId || (client.auth && client.auth.userId) || ''), tenantId: String(p.tenantId || '') } };
        event.attendees = [me];
        event.organizer = { ...me, isOrganizer: true };
      }
      if (body.description) event.description = String(body.description).slice(0, 2000);
      await client.createWebCalendarEvent(event);
      const out = await client.listCalendarEvents(calendarId, { limit: 100 });
      const match = (out.calendarEvents || []).find(e => { const b = e.basicEvent || {};
        return String(b.summary || '') === summary &&
          (Number(b.start) === start || (!!body.is_all_day && !!b.isAllDay)); });
      if (!match) return json(res, 200, { ok: true, calendar_id: calendarId, created: false, note: 'created but not found in first screen' });
      const b = match.basicEvent || {};
      return json(res, 200, { ok: true, calendar_id: calendarId, event: { calendar_id: match.calendarId || calendarId,
        unique_key: match.uniqueKey || b.uniqueKey || '', original_time: String(match.originalTime || 0),
        event_id: b.eventId || '', summary: b.summary || summary, start: String(b.start || start), end: String(b.end || end) } });
    }
    if (u.pathname === '/api/calendar_rsvp') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const calendarId = String(body.calendar_id || ''), key = String(body.key || body.unique_key || '');
      const replyType = String(body.reply_type || '').toUpperCase();
      if (!calendarId || !key) return json(res, 400, { error: 'calendar_id and key required' });
      if (!['ACCEPT', 'TENTATIVE', 'DECLINE'].includes(replyType)) return json(res, 400, { error: 'reply_type must be ACCEPT/TENTATIVE/DECLINE' });
      await client.replyCalendarInvitation({ calendarId, uniqueKey: key, originalTime: Number(body.original_time || 0), replyType });
      const out = await client.listCalendarEvents(calendarId, { limit: 100 });
      const e = (out.calendarEvents || []).find(x => String(x.uniqueKey || '') === key) || {};
      return json(res, 200, { ok: true, calendar_id: calendarId, key, reply_type: replyType,
        self_attendee_status: String((e.calendarEventRef && e.calendarEventRef.selfAttendeeStatus) || '') });
    }
    if (u.pathname === '/api/calendar_event_delete') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const calendarId = String(body.calendar_id || ''), key = String(body.key || body.unique_key || '');
      if (!calendarId || !key) return json(res, 400, { error: 'calendar_id and key required' });
      await client.deleteWebCalendarEvent({ calendarId, key, originalTime: Number(body.original_time || 0),
        span: Number(body.span || 0), instanceStartTime: Number(body.instance_start_time || 0), notificationType: Number(body.notification_type || 0) });
      return json(res, 200, { ok: true, calendar_id: calendarId, key });
    }
    if (u.pathname === '/api/calendar_event_update') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const calendarId = String(body.calendar_id || ''), key = String(body.key || body.unique_key || '');
      if (!calendarId || !key) return json(res, 400, { error: 'calendar_id and key required' });
      const out = await client.listCalendarEvents(calendarId, { limit: 100 });
      const e = (out.calendarEvents || []).find(x => String(x.uniqueKey || '') === key);
      if (!e) return json(res, 404, { error: 'event not found in first screen' });
      const b = e.basicEvent || {};
      const summary = body.summary !== undefined ? String(body.summary).trim() : String(b.summary || '');
      const start = body.start !== undefined ? Math.floor(Number(body.start)) : Number(b.start || 0);
      const end = body.end !== undefined ? Math.floor(Number(body.end)) : Number(b.end || 0);
      if (!summary || summary.length > 200) return json(res, 400, { error: 'summary required (1..200 chars)' });
      if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end <= start) {
        return json(res, 400, { error: 'start/end epoch seconds invalid (end>start)' });
      }
      const refId = (e.calendarEventRef && e.calendarEventRef.id) || '';
      if (!refId) return json(res, 502, { error: 'calendarEventRef.id missing' });
      const tz = String(body.timezone || b.startTimezone || 'Asia/Shanghai');
      const event = { calendarId, organizerCalendarId: calendarId, creatorCalendarId: calendarId, id: refId,
        key: e.uniqueKey || key, originalTime: Number(e.originalTime || 0), summary, startTime: start, endTime: end,
        startTimezone: tz, endTimezone: tz, isAllDay: body.is_all_day !== undefined ? !!body.is_all_day : !!b.isAllDay, isFree: false };
      if (body.description !== undefined) event.description = String(body.description).slice(0, 2000);
      await client.updateWebCalendarEvent(event, { span: Number(body.span || 1), notificationType: Number(body.notification_type || 0) });
      return json(res, 200, { ok: true, calendar_id: calendarId, key: event.key, summary, start: String(start), end: String(end), ref_id: refId });
    }
    if (u.pathname === '/api/profile') {
      if (!client) return json(res, 401, { error: 'no session' });
      const selfId = String((client.auth && client.auth.userId) || '');
      const uid = String(u.searchParams.get('user_id') || selfId);
      if (!uid) return json(res, 400, { error: 'user_id required' });
      const p = await client.pullUserProfile(uid, { isSelf: uid === selfId });
      return json(res, 200, {
        user_id: String(p.targetUserId || uid), name: p.name || '', en_name: p.enName || '',
        email: p.email || '', employee_id: p.employeeId || '', department_name: p.departmentName || '',
        tenant_name: p.tenantName || '', tenant_id: p.tenantId || '', city: p.city || '',
        description: p.description || '', is_friend: !!p.isFriend, is_resigned: !!p.isResigned,
        gender: p.gender || '', avatar_key: p.avatarKey || '', avatar_fs_unit: p.avatarFsUnit || '',
      });
    }
    if (u.pathname === '/api/reactions') {
      if (!client) return json(res, 401, { error: 'no session' });
      let ids = [];
      const chatId = u.searchParams.get('chat_id');
      const messageId = u.searchParams.get('message_id');
      if (chatId) ids = (await client.readChatHistory(chatId)).list.map(m => m.id);
      else if (messageId) ids = messageId.split(',').filter(Boolean);
      if (!ids.length) return json(res, 400, { error: 'chat_id or message_id required' });
      ids = ids.slice(0, 500);
      const detail = u.searchParams.get('detail') === '1' || u.searchParams.get('detail') === 'true';
      const out = detail ? await client.pullReactions(ids, { fetchUsers: true }) : await client.pullReactions(ids);
      return json(res, 200, { message_reactions: out.messageReactions || [], self_reaction_status: out.selfReactionStatus || [] });
    }
    if (u.pathname === '/api/reaction') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      if (!body.message_id || !body.reaction_type) return json(res, 400, { error: 'message_id and reaction_type required' });
      const remove = body.action === 'remove';
      const r = remove
        ? await client.deleteReaction(body.message_id, String(body.reaction_type))
        : await client.putReaction(body.message_id, String(body.reaction_type));
      return json(res, 200, { ok: true, action: remove ? 'remove' : 'add', message_id: body.message_id,
        reaction_type: body.reaction_type, count: r && r.count !== undefined ? r.count : null });
    }
    if (u.pathname === '/api/pins') {
      if (!client) return json(res, 401, { error: 'no session' });
      const chatId = u.searchParams.get('chat_id');
      if (!chatId) return json(res, 400, { error: 'chat_id required' });
      const limit = Math.max(1, Math.min(100, Number(u.searchParams.get('limit') || 50)));
      const cursor = Number(u.searchParams.get('cursor') || 0) || 0;
      const [out, countOut] = await Promise.all([
        client.pullChatPins(chatId, { cursor, count: limit, withMessages: false }),
        client.pullChatPinCount(chatId),
      ]);
      const pins = (out.pins || []).map(p => ({
        id: String(p.id), chat_id: String(p.chatId), message_id: String(p.messageId),
        chatter_id: String(p.chatterId || ''), create_time: p.createTime || 0,
      }));
      return json(res, 200, { chat_id: chatId, pins, pin_count: Number(countOut.count || 0),
        has_more: !!out.hasMore, cursor: out.nextCursor || 0 });
    }
    if (u.pathname === '/api/pin') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      if (!body.chat_id || !body.message_id) return json(res, 400, { error: 'chat_id and message_id required' });
      const out = await client.putPin(body.chat_id, body.message_id);
      const p = out.pin || {};
      return json(res, 200, { ok: true, pin_id: String(p.id || ''), chat_id: String(p.chatId || body.chat_id),
        message_id: String(p.messageId || body.message_id), create_time: p.createTime || 0 });
    }
    if (u.pathname === '/api/unpin') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      if (!body.chat_id || (!body.pin_id && !body.message_id)) return json(res, 400, { error: 'chat_id and pin_id or message_id required' });
      let pinId = body.pin_id ? String(body.pin_id) : '';
      if (!pinId) {
        const out = await client.pullChatPins(body.chat_id, { count: 100 });
        const found = (out.pins || []).find(p => String(p.messageId) === String(body.message_id));
        if (!found) return json(res, 404, { error: 'pin not found for this message' });
        pinId = String(found.id);
      }
      await client.deletePin(pinId, body.chat_id);
      return json(res, 200, { ok: true, pin_id: pinId, chat_id: String(body.chat_id),
        message_id: body.message_id ? String(body.message_id) : null });
    }
    if (u.pathname === '/api/translate') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      const body = await readJson(req);
      let ids = Array.isArray(body.message_ids) ? body.message_ids.map(String) : [];
      if (body.message_id) ids = [...new Set([...ids, String(body.message_id)])];
      if (!ids.length) return json(res, 400, { error: 'message_id or message_ids required' });
      const target = String(body.target_language || body.target || 'en');
      const out = await client.translateMessages(ids, { targetLanguage: target, messageLanguage: body.message_language || '' });
      return json(res, 200, { ok: true, message_ids: ids, target_language: target, translations: out });
    }
    if (u.pathname === '/api/forward') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      const target = String(body.chat_id || body.to_chat_id || '');
      let ids = Array.isArray(body.message_ids) ? body.message_ids.map(String) : [];
      if (body.message_id) ids = [...new Set([...ids, String(body.message_id)])];
      if (!target || !ids.length) return json(res, 400, { error: 'chat_id and message_id/message_ids required' });
      if (ids.length > 50) return json(res, 400, { error: 'at most 50 messages per forward' });
      const merge = body.merge === true;
      const results = []; const failed = [];
      if (merge) {
        try { results.push(...forwardResultMessages(await client.mergeForwardMessages(ids, target), target)); }
        catch (e) { failed.push({ message_ids: ids, error: e.message }); }
      } else {
        for (const id of ids) {
          try { results.push(...forwardResultMessages(await client.forwardMessage(id, target), target)); }
          catch (e) { failed.push({ message_id: id, error: e.message }); }
        }
      }
      if (!results.length) return json(res, 502, { ok: false, error: failed[0] ? failed[0].error : 'forward did not return a message', failed });
      return json(res, 200, { ok: failed.length === 0, mode: merge ? 'merge' : 'single', chat_id: target,
        results, failed, message_ids: results.map(r => r.message_id) });
    }
    if (u.pathname === '/api/send') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) {
        return json(res, 403, { error: 'send disabled; set auth.allowSend=true in the local session for an explicitly chosen test chat' });
      }
      const body = await readJson(req);
      if (!body.chat_id || typeof body.text !== 'string' || !body.text.trim()) return json(res, 400, { error: 'chat_id and non-empty text required' });
      if (body.text.length > 10000) return json(res, 400, { error: 'text too long (max 10000)' });
      const out = await client.sendTextMessage(body.chat_id, body.text, {
        rootId: body.root_id, parentId: body.parent_id, isReplyInThread: !!body.is_reply_in_thread,
        atUserIds: body.at_user_ids,
      });
      const m = out.message || {};
      return json(res, 200, { ok: true, message_id: m.id, chat_id: m.chatId, position: m.position, type: m.type });
    }
    if (u.pathname === '/api/recall') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      if (!body.message_id) return json(res, 400, { error: 'message_id required' });
      const out = await client.recallMessage(body.message_id);
      return json(res, 200, { ok: true, message_id: body.message_id, result: out.message || '' });
    }
    if (u.pathname === '/api/derive_doc') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      let ids = Array.isArray(body.message_ids) ? body.message_ids.map(String) : [];
      if (body.message_id) ids = [...new Set([...ids, String(body.message_id)])];
      if (!body.chat_id || !ids.length) return json(res, 400, { error: 'chat_id and message_id/message_ids required' });
      const out = await client.deriveMessagesToDoc(body.chat_id, ids, { userTimeZone: body.user_timezone || 'Asia/Shanghai' });
      return json(res, 200, { ok: true, doc_url: out.docUrl || '', doc_title: out.docTitle || '', document_token: out.documentToken || '',
        derived_message_ids: (out.deriveMessageIds || []).map(String), restricted_message_ids: (out.restrictedMessageIds || []).map(String) });
    }
    if (u.pathname === '/api/remove_message') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      let ids = Array.isArray(body.message_ids) ? body.message_ids.map(String) : [];
      if (body.message_id) ids = [...new Set([...ids, String(body.message_id)])];
      if (!ids.length) return json(res, 400, { error: 'message_id or message_ids required' });
      await client.removeMessagesFromUser(ids);
      return json(res, 200, { ok: true, removed_for_user: true, message_ids: ids });
    }
    if (u.pathname === '/api/edit') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      if (!body.message_id || typeof body.text !== 'string' || !body.text.trim()) return json(res, 400, { error: 'message_id and non-empty text required' });
      try {
        const out = await client.editTextMessage(body.message_id, body.text);
        const m = out.message || {};
        return json(res, 200, { ok: true, message_id: m.id || body.message_id,
          type: m.type || 'TEXT', edit_version: Number(m.editVersion || 0), edit_time_ms: Number(m.editTimeMs || 0) });
      } catch (e) {
        return json(res, 502, { error: 'edit failed: ' + e.message, gateway_status: e.status || null,
          hint: 'gateway may reject edits (for example tenant admin disables message editing)' });
      }
    }
    if (u.pathname === '/api/send_image') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      if (!body.chat_id || !body.image_key) return json(res, 400, { error: 'chat_id and image_key required (upload is not implemented yet; reuse an existing image_key)' });
      const out = await client.sendImageMessage(body.chat_id, body.image_key, {
        thumbnailKey: body.thumbnail_key, rootId: body.root_id, parentId: body.parent_id,
        isReplyInThread: !!body.is_reply_in_thread,
      });
      const m = out.message || {};
      return json(res, 200, { ok: true, message_id: m.id, chat_id: m.chatId, position: m.position, type: m.type });
    }
    if (u.pathname === '/api/send_file') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      if (!body.chat_id || !body.file_key || !body.file_name) return json(res, 400, { error: 'chat_id, file_key and file_name required (upload is not implemented yet; reuse an existing file_key)' });
      const out = await client.sendFileMessage(body.chat_id, body.file_key, body.file_name, {
        fileSize: body.file_size, fileMime: body.file_mime, rootId: body.root_id, parentId: body.parent_id,
        isReplyInThread: !!body.is_reply_in_thread,
      });
      const m = out.message || {};
      return json(res, 200, { ok: true, message_id: m.id, chat_id: m.chatId, position: m.position, type: m.type });
    }
    if (u.pathname === '/api/upload_image' || u.pathname === '/api/upload_file') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req, 50 * 1024 * 1024);
      if (!body.data_base64 || typeof body.data_base64 !== 'string') return json(res, 400, { error: 'data_base64 required' });
      const buf = Buffer.from(body.data_base64, 'base64');
      if (!buf.length) return json(res, 400, { error: 'empty file' });
      const isImage = u.pathname === '/api/upload_image';
      if (isImage && body.mime && !String(body.mime).startsWith('image/')) return json(res, 400, { error: 'image upload needs image/* mime (use upload_file for other types)' });
      const out = isImage
        ? await uploadImage(client.cookie, buf, { name: body.name || 'image.png', mime: body.mime || null })
        : await uploadFile(client.cookie, buf, { name: body.name || 'file', mime: body.mime || null });
      const result = { ok: true, key: out.key, name: out.name, size: out.size, mime: out.mime };
      if (isImage) result.image_key = out.key; else result.file_key = out.key;
      return json(res, 200, result);
    }
    if (u.pathname === '/api/read') {
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
      if (!client) return json(res, 401, { error: 'no session' });
      if (!client.auth || client.auth.allowSend !== true) return json(res, 403, { error: 'write disabled; requires auth.allowSend=true' });
      const body = await readJson(req);
      if (!body.chat_id) return json(res, 400, { error: 'chat_id required' });
      const r = await client.markChatRead(body.chat_id, { maxPosition: body.max_position });
      let feed_unread_cleared = false;
      if (body.clear_feed_mark !== false) {
        try { await client.patchFeedCardUnread(body.chat_id, false, 0); feed_unread_cleared = true; }
        catch (e) { console.error('[demo] feed unread clear:', e.message); }
      }
      return json(res, 200, { ok: true, chat_id: body.chat_id, max_position: r.maxPosition, result: r.result, feed_unread_cleared });
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    console.error('[demo]', e.message);
    json(res, 500, { error: e.message });
  }
});
server.listen(PORT, '127.0.0.1', () => console.log(`Feishu read-only demo: http://127.0.0.1:${PORT}`));
const sseHeartbeat = setInterval(() => { for (const r of sseClients) { try { r.write(': ping\n\n'); } catch {} } }, 20000);
if (sseHeartbeat.unref) sseHeartbeat.unref();
