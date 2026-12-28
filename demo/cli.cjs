#!/usr/bin/env node
// Small generic CLI over the local feishu-protocol demo HTTP API.
// Usage: node demo/cli.cjs <command> ...
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const BASE = (process.env.FEISHU_DEMO_URL || 'http://127.0.0.1:3377').replace(/\/$/, '');
const args = process.argv.slice(2);
const cmd = args.shift() || 'help';
const JSON_MODE = args.includes('--json');
const rest = args.filter(a => a !== '--json');

async function api(method, path, body) {
  const r = await fetch(BASE + path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data; try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  if (!r.ok) throw new Error((data && data.error) || ('HTTP ' + r.status));
  return data;
}
function ts(v) {
  if (!v) return '';
  const n = Number(v);
  return Number.isFinite(n) ? new Date(n * 1000).toLocaleString() : String(v);
}
function msgLine(m) {
  const st = m.status && m.status !== 'NORMAL' ? ' [' + m.status + ']' : '';
  const txt = (m.text != null ? m.text : m.content || '').replace(/\n/g, ' ').slice(0, 160);
  return `${String(m.position).padStart(6)}  ${ts(m.create_time)}  ${m.type || '?'}${st}  ${m.from_id || ''}  ${m.id}\n${txt}`;
}
function out(x) { if (JSON_MODE) console.log(JSON.stringify(x, null, 2)); else console.log(x); }
function takeFlag(name, def) { const i = rest.indexOf(name); if (i < 0) return def; const v = rest[i + 1]; rest.splice(i, 2); return v; }

(async () => {
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(`Feishu demo CLI  (base=${BASE})

  status
  chats
  calendars
  calendar-events [calendarId] [--limit N] [--all] [--max-pages N]
  calendar-create <summary> --start-epoch N --end-epoch N [--calendar ID] [--description text] [--all-day]
  calendar-delete <calendarId> <key> [--original-time N]
  calendar-update <calendarId> <key> [--summary text] [--start-epoch N] [--end-epoch N] [--original-time N]
  calendar-rsvp <calendarId> <key> <accept|tentative|decline> [--original-time N]
  calendar-new <summary> [--description text] [--timezone TZ]
  calendar-delete-calendar <calendarId>
  calendar-move <calendarId> <key> <destinationCalendarId> [--original-time N]
  profile [userId]
  favorites [--count N]
  todos [--count N]
  todo-create <text...>
  todo-complete <guid>
  todo-uncomplete <guid>
  todo-edit <guid> <new title...>
  todo-delete <guid>
  docs-history [--count N]
  doc-content <token> [--max-pages N]
  doc-rename <token> <new title...>
  doc-comments <token>
  sheet-snapshot <token> [--sheet-id ID]
  sheet-grid <token> [--sheet-id ID] [--max-rows N]
  docs-tree
  drive-root
  mail-overview
  mail-list [--label INBOX] [--folder ID] [--unread] [--limit N] [--before TS]
  mail-count [--label INBOX] [--folder ID] [--unread]
  mail-read <messageId> [--full]
  mail-status <thread_id> <read|unread|delete|restore|archive|unarchive>
  mail-send <to> --subject S [--text T] [--cc A,B] [--bcc A,B] [--html HTML]
  mail-empty-trash   (permanent; empties TRASH)
  contacts
  workbench
  nav-order
  bots [filter]
  oncalls
  oncall-detail <id>
  oncall-enter <id>
  bitables
  bitable-tables <token>
  bitable-records <token> <tableId> [--view ID] [--limit N] [--offset N]
  vchat-history [--limit 20]
  vchat-detail <historyId>
  vchat-missed
  vchat-create [topic...]   (self-only instant meeting)
  vchat-leave
  chat-info <chatId>
  chat-mute <chatId> on|off
  favorite <chatId> <messageId...> [--merge]
  unfavorite <favoriteId...>
  reactions <messageId...> | --chat <chatId>
  reaction-users <messageId>
  pins <chatId> [--limit N]
  pin <chatId> <messageId>
  unpin <chatId> <messageId>
  messages <chatId> [--tail N] [--json]
  thread-messages <chatId> <threadId> [--json]
  thread-messages <chatId> --message <messageId>
  search <chatId> <query...>
  search-server <query...> [--chat <chatId>] [--types message|user|group_chat|wiki|app|all] [--limit N] [--all] [--max-pages N] [--end-time N]
  position <chatId>
  send <chatId> <text...> [--root <messageId>] [--at <userId>] [--in-thread]
  send-image <chatId> <imageKey> [--root <messageId>] [--thumbnail <imageKey>]
  send-file <chatId> <fileKey> <fileName...> [--root <messageId>]
  forward <messageId...> --to <chatId> [--merge]
  translate <messageId...> [--to en]
  upload-image <localFile> [--name N] [--mime M]
  upload-file <localFile> [--name N] [--mime M]
  recall <messageId>
  delete <messageId>
  derive-doc <chatId> <messageId...>
  edit <messageId> <newText...>
  read <chatId>
  read-state <chatId> <messageId>
  feed-unread
  chat-mark-unread <chatId> [--off]
  image <chatId> <messageId> <outFile>
  file <chatId> <messageId> <outFile>

Set FEISHU_DEMO_URL if server is elsewhere. Writes (send/recall/read) need the
session's auth.allowSend=true. image/file write only when an output path is given.`);
    return;
  }
  if (cmd === 'status') {
    const j = await api('GET', '/api/status');
    out(j); return;
  }
  if (cmd === 'chats') {
    const j = await api('GET', '/api/chats');
    if (JSON_MODE) return out(j);
    console.log(`chats: ${j.chats.length}`);
    for (const c of j.chats) console.log(`${c.chat_id}  [${c.type}]  unread=${c.unread_count}  members=${c.member_count}  ${c.title}`);
    return;
  }
  if (cmd === 'calendars') {
    const j = await api('GET', '/api/calendars');
    if (JSON_MODE) return out(j);
    console.log(`calendars: ${j.count}`);
    for (const c of j.calendars) console.log(`${c.id}  [${c.type}]  primary=${c.is_primary}  ${c.summary}`);
    return;
  }
  if (cmd === 'calendar-events') {
    const allIdx = rest.indexOf('--all'); let all = false;
    if (allIdx >= 0) { all = true; rest.splice(allIdx, 1); }
    const limit = takeFlag('--limit', all ? '100' : '50');
    const maxPages = takeFlag('--max-pages', null);
    const cid = rest[0] || '';
    let qs = '?limit=' + encodeURIComponent(limit) + (cid ? '&calendar_id=' + encodeURIComponent(cid) : '');
    if (all) qs += '&all=1';
    if (maxPages) qs += '&max_pages=' + encodeURIComponent(maxPages);
    const j = await api('GET', '/api/calendar_events' + qs);
    if (JSON_MODE) return out(j);
    console.log(`calendar ${j.calendar_id}: ${j.count} events (require_more=${j.require_more}${all ? ', complete=' + j.complete + ', pages=' + j.pages + ', raw=' + j.raw_count : ''})`);
    for (const e of j.events) console.log(`${e.start}  ${e.end}  ${e.is_all_day ? 'all-day' : 'timed'}  ${e.summary}  (${e.event_id})`);
    return;
  }
  if (cmd === 'calendar-create') {
    let allDay = false; const ai = rest.indexOf('--all-day'); if (ai >= 0) { allDay = true; rest.splice(ai, 1); }
    const startEpoch = takeFlag('--start-epoch', ''), endEpoch = takeFlag('--end-epoch', '');
    const cid = takeFlag('--calendar', ''), desc = takeFlag('--description', '');
    const summary = rest.join(' ').trim();
    if (!summary) throw new Error('summary required');
    if (!startEpoch || !endEpoch) throw new Error('--start-epoch and --end-epoch required');
    const body = { summary, start: Number(startEpoch), end: Number(endEpoch) };
    if (cid) body.calendar_id = cid; if (desc) body.description = desc; if (allDay) body.is_all_day = true;
    const j = await api('POST', '/api/calendar_event_create', body);
    if (JSON_MODE) return out(j);
    if (j.event) console.log(`calendar-create: ${j.event.unique_key}  ${j.event.summary}  ${j.event.start}-${j.event.end}  cal=${j.event.calendar_id}`);
    else console.log('calendar-create: ok, event not found in first screen');
    return;
  }
  if (cmd === 'calendar-delete') {
    const originalTime = takeFlag('--original-time', '0');
    const calendarId = rest[0] || '', key = rest[1] || '';
    if (!calendarId || !key) throw new Error('calendarId and key required');
    const j = await api('POST', '/api/calendar_event_delete', { calendar_id: calendarId, key, original_time: Number(originalTime) || 0 });
    if (JSON_MODE) return out(j);
    console.log(`calendar-delete: ${j.calendar_id} ${j.key} ok=${!!j.ok}`);
    return;
  }
  if (cmd === 'calendar-update') {
    const summary = takeFlag('--summary', ''), st = takeFlag('--start-epoch', ''), en = takeFlag('--end-epoch', '');
    const ot = takeFlag('--original-time', '0');
    const calendarId = rest[0] || '', key = rest[1] || '';
    if (!calendarId || !key) throw new Error('calendarId and key required');
    const body = { calendar_id: calendarId, key, original_time: Number(ot) || 0 };
    if (summary) body.summary = summary;
    if (st) body.start = Number(st);
    if (en) body.end = Number(en);
    const j = await api('POST', '/api/calendar_event_update', body);
    if (JSON_MODE) return out(j);
    console.log(`calendar-update: ${j.key}  ${j.summary}  ${j.start}-${j.end}  ok=${!!j.ok}`);
    return;
  }
  if (cmd === 'calendar-rsvp') {
    const ot = takeFlag('--original-time', '0');
    const calendarId = rest[0] || '', key = rest[1] || '', reply = (rest[2] || '').toUpperCase();
    if (!calendarId || !key || !reply) throw new Error('calendarId, key and reply (accept|tentative|decline) required');
    const j = await api('POST', '/api/calendar_rsvp', { calendar_id: calendarId, key, original_time: Number(ot) || 0, reply_type: reply });
    if (JSON_MODE) return out(j);
    console.log(`calendar-rsvp: ${j.key} reply=${j.reply_type} self=${j.self_attendee_status || ''}`);
    return;
  }
  if (cmd === 'calendar-new') {
    const description = takeFlag('--description', ''), timezone = takeFlag('--timezone', 'Asia/Shanghai');
    const summary = rest.join(' ').trim();
    if (!summary) throw new Error('summary required');
    const body = { summary };
    if (description) body.description = description;
    if (timezone) body.timezone = timezone;
    const j = await api('POST', '/api/calendar_create', body);
    if (JSON_MODE) return out(j);
    if (j.created) console.log(`calendar-new: ${j.calendar.id}  ${j.calendar.summary}`);
    else console.log(`calendar-new: ${j.note || 'created but not found in list yet'}`);
    return;
  }
  if (cmd === 'calendar-delete-calendar') {
    const calendarId = rest[0] || '';
    if (!calendarId) throw new Error('calendarId required');
    const j = await api('POST', '/api/calendar_delete', { calendar_id: calendarId });
    if (JSON_MODE) return out(j);
    console.log(`calendar-delete-calendar: ${j.calendar_id} ok=${!!j.ok}`);
    return;
  }
  if (cmd === 'calendar-move') {
    const ot = takeFlag('--original-time', '0');
    const calendarId = rest[0] || '', key = rest[1] || '', dest = rest[2] || '';
    if (!calendarId || !key || !dest) throw new Error('calendarId, key and destinationCalendarId required');
    const j = await api('POST', '/api/calendar_event_move', { calendar_id: calendarId, key, destination_calendar_id: dest, original_time: Number(ot) || 0 });
    if (JSON_MODE) return out(j);
    console.log(`calendar-move: ${j.key} -> ${j.destination_calendar_id} ok=${!!j.ok}`);
    return;
  }
  if (cmd === 'profile') {
    const uid = rest[0] || '';
    const j = await api('GET', '/api/profile' + (uid ? '?user_id=' + encodeURIComponent(uid) : ''));
    if (JSON_MODE) return out(j);
    console.log(`${j.name}  (${j.en_name || ''})  ${j.email || ''}\n${j.department_name || ''} / ${j.tenant_name || ''}  id=${j.user_id}`);
    return;
  }
  if (cmd === 'favorites') {
    const count = takeFlag('--count', '30');
    const j = await api('GET', '/api/favorites?count=' + encodeURIComponent(count));
    if (JSON_MODE) return out(j);
    console.log(`favorites: ${j.count}${j.has_more ? ' (has_more)' : ''}`);
    for (const f of j.favorites || []) {
      const m = f.message || {};
      console.log(`${f.id}  ${f.type}  ${new Date(Number(f.create_time) * 1000).toLocaleString()}  ${m.type || '?'}  ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 120)}`);
    }
    return;
  }
  if (cmd === 'favorite') {
    const chatId = rest.shift(); let merge = false;
    const mi = rest.indexOf('--merge'); if (mi >= 0) { merge = true; rest.splice(mi, 1); }
    if (!chatId || !rest.length) throw new Error('chatId and messageId(s) required');
    if (rest.length > 1 || merge) out(await api('POST', '/api/favorite', { chat_id: chatId, message_ids: rest, merge: true }));
    else out(await api('POST', '/api/favorite', { chat_id: chatId, message_id: rest[0] }));
    return;
  }
  if (cmd === 'unfavorite') {
    if (!rest.length) throw new Error('favoriteId required');
    out(await api('POST', '/api/unfavorite', { favorite_ids: rest }));
    return;
  }
  if (cmd === 'chat-mute') {
    const chatId = rest[0], state = rest[1];
    if (!chatId || !/^(on|off|true|false)$/i.test(state || '')) throw new Error('chatId and on|off required');
    const muted = /^(on|true)$/i.test(state);
    out(await api('POST', '/api/chat_mute', { chat_id: chatId, muted }));
    return;
  }
  if (cmd === 'chat-info') {
    const chatId = rest[0]; if (!chatId) throw new Error('chatId required');
    const j = await api('GET', '/api/chat_info?chat_id=' + encodeURIComponent(chatId));
    if (JSON_MODE) return out(j);
    console.log(`${j.title}  (${j.type})  members=${j.member_count}  id=${j.chat_id}`);
    console.log('description: ' + (j.description || '-'));
    const ann = j.announcement ? (j.announcement.content || '') : '';
    console.log('announcement: ' + (ann ? ann.slice(0, 1000) : '-'));
    if (j.announcement && j.announcement.doc_url) console.log('doc: ' + j.announcement.doc_url);
    return;
  }
  if (cmd === 'docs-history') {
    const count = takeFlag('--count', '30');
    const j = await api('GET', '/api/docs_history?count=' + encodeURIComponent(count));
    if (JSON_MODE) return out(j);
    console.log(`docs-history: ${j.count} / total ${j.total} has_more=${j.has_more}`);
    for (const d of j.docs || []) console.log(`${d.doc_type || '?'}  ${d.title || d.doc_id}  ${d.url}`);
    return;
  }
  if (cmd === 'docs-tree') {
    const j = await api('GET', '/api/docs_tree');
    if (JSON_MODE) return out(j);
    console.log(`docs-tree: ${j.space_count || 0} spaces · ${j.root_count} roots / ${j.count} nodes`);
    const walk = (arr, d = 0) => { for (const n of arr || []) { console.log('  '.repeat(d) + (n.title || n.wiki_token) + '  ' + (n.url || '')); if (n.children) walk(n.children, d + 1); } };
    for (const sp of j.spaces || []) { console.log(`[${sp.space_name || sp.space_id}] ${sp.root_count} roots / ${sp.count} nodes`); walk(sp.tree || []); }
    return;
  }
  if (cmd === 'doc-content') {
    const token = rest[0] || ''; if (!token) throw new Error('token required');
    const mp = takeFlag('--max-pages', '20');
    const j = await api('GET', '/api/doc_content?token=' + encodeURIComponent(token) + '&max_pages=' + encodeURIComponent(mp));
    if (JSON_MODE) return out(j);
    console.log(`doc-content: ${j.title || ''} blocks=${j.block_count} pages=${j.pages} chars=${j.length} complete=${j.complete}`);
    console.log(j.text || '');
    return;
  }
  if (cmd === 'doc-rename') {
    const token = rest[0] || ''; if (!token) throw new Error('token required');
    const title = rest.slice(1).join(' ').trim(); if (!title) throw new Error('new title required');
    const j = await api('POST', '/api/doc_title_update', { token, title });
    if (JSON_MODE) return out(j);
    console.log(`doc-rename: ${j.title} (token=${j.token})`);
    return;
  }
  if (cmd === 'doc-comments') {
    const token = rest[0] || ''; if (!token) throw new Error('token required');
    const j = await api('GET', '/api/doc_comments?token=' + encodeURIComponent(token));
    if (JSON_MODE) return out(j);
    console.log(`doc-comments: total=${j.counts.total} whole=${j.counts.whole} part=${j.counts.part} finish=${j.counts.finish}`);
    for (const c of j.comments || []) {
      console.log(`${c.comment_id} finished=${c.finish} type=${c.comment_type} msgs=${(c.messages || []).length}`);
      for (const m of c.messages || []) console.log(`  ${m.user_name || m.user_id}: ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 500)}`);
    }
    return;
  }

  if (cmd === 'sheet-snapshot') {
    const token = rest[0] || ''; if (!token) throw new Error('token required');
    const si = takeFlag('--sheet-id', '');
    const j = await api('GET', '/api/sheet_snapshot?token=' + encodeURIComponent(token) + (si ? '&sheet_id=' + encodeURIComponent(si) : ''));
    if (JSON_MODE) return out(j);
    console.log(`sheet-snapshot: sheetId=${j.sheet_id} rev=${j.revision} schema=${j.schema_version} blocks=${j.block_count} perms=${(j.permissions || []).length}`);
    return;
  }

  if (cmd === 'sheet-grid') {
    const token = rest[0] || ''; if (!token) throw new Error('token required');
    const si = takeFlag('--sheet-id', '');
    const mr = takeFlag('--max-rows', '50');
    const j = await api('GET', '/api/sheet_grid?token=' + encodeURIComponent(token) + (si ? '&sheet_id=' + encodeURIComponent(si) : '') + '&max_rows=' + encodeURIComponent(mr));
    if (JSON_MODE) return out(j);
    console.log(`sheet-grid: sheetId=${j.sheet_id} rows=${j.row_count} cols=${j.col_count} nonempty=${j.nonempty_cells} images=${(j.images || []).length}`);
    for (const row of j.rows || []) console.log(row.map(x => String(x).replace(/\t/g, ' ').replace(/\n/g, ' ⏎ ')).join('\t'));
    return;
  }

  if (cmd === 'drive-root') {
    const j = await api('GET', '/api/drive_root');
    if (JSON_MODE) return out(j);
    const c = j.counts || {};
    console.log(`drive-root: folders=${c.folders || 0} objects=${c.objects || 0}`);
    for (const f of (j.folders || []).slice(0, 30)) console.log('folder  ' + (f.name || f.token) + '  ' + f.url);
    for (const o of (j.objects || []).slice(0, 30)) console.log('file    ' + (o.name || o.token) + '  type=' + o.type + '  ' + o.url);
    if ((j.objects || []).length > 30) console.log('... ' + ((j.objects || []).length - 30) + ' more objects (use --json)');
    return;
  }
  if (cmd === 'mail-overview') {
    const j = await api('GET', '/api/mail_overview');
    if (JSON_MODE) return out(j);
    const u = j.unread_counts || {}, um = j.unread_messages || {};
    console.log(`mail: unread threads INBOX=${u.INBOX || 0}, unread messages INBOX=${um.INBOX || 0}, labels=${(j.labels || []).length}, folders=${(j.folders || []).length}`);
    for (const l of j.labels || []) console.log(`label ${l.id}  ${l.name}  total=${l.total_count} unread=${l.unread}`);
    for (const f of j.folders || []) console.log(`folder ${f.id}  ${f.name}  unread=${f.unread}`);
    return;
  }
  if (cmd === 'mail-list') {
    const before = takeFlag('--before', ''); const label = takeFlag('--label', 'INBOX');
    const folder = takeFlag('--folder', ''); const limit = takeFlag('--limit', '20');
    const ui = rest.indexOf('--unread'); const unread = ui >= 0; if (unread) rest.splice(ui, 1);
    let qs = 'limit=' + encodeURIComponent(limit) + '&unread=' + (unread ? 1 : 0);
    if (folder) qs += '&folder=' + encodeURIComponent(folder); else qs += '&label=' + encodeURIComponent(label);
    if (before) qs += '&before=' + encodeURIComponent(before);
    const j = await api('GET', '/api/mail_list?' + qs);
    if (JSON_MODE) return out(j);
    console.log(`mail-list: ${j.count} has_more=${j.has_more} next_before=${j.next_before}`);
    for (const t of j.threads || []) console.log(`${t.unread ? '●' : '○'} ${new Date(t.created_time || t.sort_timestamp).toLocaleString()}  ${(t.from && (t.from.name || t.from.address)) || '?'}  ${t.subject || '(no subject)'}  [msgs=${t.message_count} att=${t.attachment_count}]`);
    return;
  }
  if (cmd === 'mail-count') {
    const label = takeFlag('--label', 'INBOX'); const folder = takeFlag('--folder', '');
    const ui = rest.indexOf('--unread'); const unread = ui >= 0; if (unread) rest.splice(ui, 1);
    let qs = 'unread=' + (unread ? 1 : 0);
    if (folder) qs += '&folder=' + encodeURIComponent(folder); else qs += '&label=' + encodeURIComponent(label);
    const j = await api('GET', '/api/mail_count?' + qs);
    if (JSON_MODE) return out(j);
    console.log(`mail-count: ${j.count} (label=${j.label || '-'} folder=${j.folder || '-'} unread=${j.unread})`);
    return;
  }
  if (cmd === 'mail-status') {
    const threadId = rest[0] || '', action = (rest[1] || '').toLowerCase();
    if (!threadId || !action) throw new Error('thread_id and action (read|unread|delete|restore|archive|unarchive) required');
    const meta = await api('GET', '/api/mail_thread_meta?thread_id=' + encodeURIComponent(threadId));
    const old = meta.status || {};
    const ns = { ...old };
    if (action === 'read') ns.isRead = true;
    else if (action === 'unread') ns.isRead = false;
    else if (action === 'delete') ns.isDeleted = true;
    else if (action === 'restore') ns.isDeleted = false;
    else if (action === 'archive') ns.isArchived = true;
    else if (action === 'unarchive') ns.isArchived = false;
    else throw new Error('action must be read|unread|delete|restore|archive|unarchive');
    const j = await api('POST', '/api/mail_status', { thread_id: threadId, old_status: old, new_status: ns });
    if (JSON_MODE) return out(j);
    console.log(`mail-status: ${threadId} ${action} -> isRead=${j.status.isRead} isDeleted=${j.status.isDeleted} isArchived=${j.status.isArchived}`);
    return;
  }
  if (cmd === 'mail-read') {
    const id = rest[0]; if (!id) throw new Error('messageId required');
    const wantFull = rest.includes('--full');
    const j = await api('GET', '/api/mail_message?message_id=' + encodeURIComponent(id));
    if (JSON_MODE) return out(j);
    console.log(`mail-read: ${id} body_length=${j.body_length} html_length=${j.html_length} html_text_length=${j.html_text_length}`);
    if (wantFull && j.body_text_full) console.log(j.body_text_full);
    else if (j.body_text) console.log(j.body_text);
    if (!wantFull && j.body_text_full_length > j.body_length) console.log(`(完整 HTML→文本 ${j.body_text_full_length} 字: use --full)`);
    return;
  }
  if (cmd === 'mail-send') {
    const to = rest[0] || ''; if (!to) throw new Error('to address required');
    const subject = takeFlag('--subject', '');
    const text = takeFlag('--text', '');
    const html = takeFlag('--html', '');
    const cc = takeFlag('--cc', '');
    const bcc = takeFlag('--bcc', '');
    if (!subject && !text && !html) throw new Error('subject and text/html required');
    const j = await api('POST', '/api/mail_send', { to, cc: cc || undefined, bcc: bcc || undefined, subject, text: text || undefined, html: html || undefined });
    if (JSON_MODE) return out(j);
    console.log(`mail-send: thread=${j.thread_id} message=${j.message_id} send_state=${j.send_state} delivery=${j.delivery_state}`);
    return;
  }
  if (cmd === 'mail-empty-trash') {
    const j = await api('POST', '/api/mail_empty_trash', {});
    if (JSON_MODE) return out(j);
    console.log(`mail-empty-trash: removed=${j.removed_threads||0} attempts=${j.attempts||0} remaining=${j.remaining||0}`);
    return;
  }
  if (cmd === 'contacts') {
    const j = await api('GET', '/api/contacts_overview');
    if (JSON_MODE) return out(j);
    let members = 0;
    for (const dep of j.departments || []) members += (dep.users || []).length + (dep.leader ? 1 : 0);
    console.log(`contacts: departments=${(j.departments || []).length} members=${members} personal=${(j.contacts || []).length}`);
    for (const dep of j.departments || []) {
      console.log(`department ${dep.id}  ${dep.name || '(unnamed)'}`);
      if (dep.leader) console.log(`  leader  ${dep.leader.name || dep.leader.id}  ${dep.leader.id}`);
      for (const u of dep.users || []) console.log(`  member  ${u.name || u.id}  ${u.id}`);
    }
    for (const c of j.contacts || []) console.log(`contact  ${c.name || c.user_id}  ${c.user_id}`);
    return;
  }
  if (cmd === 'workbench') {
    const j = await api('GET', '/api/workbench');
    if (JSON_MODE) return out(j);
    console.log('workbench: ' + j.total + ' widgets');
    for (const [g, arr] of Object.entries(j.groups || {})) {
      console.log('[' + g + '] ' + arr.length);
      for (const x of arr) console.log('  ' + x.name + '  ' + x.key + '  ' + (x.app_link || ''));
    }
    return;
  }
  if (cmd === 'nav-order') {
    const j = await api('GET', '/api/navigation_order');
    if (JSON_MODE) return out(j);
    console.log('nav-order: ' + j.count + ' apps  version_len=' + String(j.version || '').length);
    for (const a of j.apps || []) console.log('  ' + (a.name || '?') + '  ' + a.key + '  id=' + a.id + '  ' + a.open_mode + '  ' + a.app_type);
    return;
  }
  if (cmd === 'bots') {
    const q = String(rest[0] || '').toLowerCase();
    const j = await api('GET', '/api/bots'); if (JSON_MODE) return out(j);
    const list = (j.bots || []).filter(x => !q || String(x.name || '').toLowerCase().includes(q) || String(x.description || '').toLowerCase().includes(q));
    console.log('bots: ' + list.length + ' / ' + j.count);
    for (const b of list) console.log(b.name + '  ' + b.id + (b.description ? '  ' + b.description : ''));
    return;
  }
  if (cmd === 'oncalls') {
    const j = await api('GET', '/api/oncalls'); if (JSON_MODE) return out(j);
    console.log('oncalls: ' + j.count + ' top=' + (j.top_oncalls || []).length);
    for (const c of j.top_oncalls || []) console.log('top  ' + c.name + '  ' + (c.description || ''));
    for (const c of j.oncalls || []) console.log('  ' + c.name + '  ' + (c.description || ''));
    return;
  }
  if (cmd === 'oncall-detail') {
    const id = rest[0] || ''; if (!id) throw new Error('id required');
    const j = await api('GET', '/api/oncall_detail?id=' + encodeURIComponent(id));
    if (JSON_MODE) return out(j);
    const c = j.oncall || {};
    console.log(`oncall: ${c.name || c.id}${c.en_name && c.en_name !== c.name ? ' · ' + c.en_name : ''}`);
    if (c.phone_number) console.log('phone: ' + c.phone_number);
    if (c.chat_id) console.log('chat: ' + c.chat_id);
    console.log(c.description || '');
    const arr = (c.business_hours_periods_ms || []).map(Number);
    for (let i = 0; i + 1 < arr.length; i += 2) console.log('hours: ' + new Date(arr[i]).toLocaleString() + ' -> ' + new Date(arr[i + 1]).toLocaleString());
    return;
  }
  if (cmd === 'oncall-enter') {
    const id = rest[0] || ''; if (!id) throw new Error('id required');
    const j = await api('POST', '/api/oncall_enter', { id });
    if (JSON_MODE) return out(j);
    console.log(`oncall-enter: ${j.chat_title || ''}  chat=${j.chat_id}`);
    return;
  }
  if (cmd === 'bitables') {
    const j = await api('GET', '/api/bitable_list');
    if (JSON_MODE) return out(j);
    console.log('bitables: ' + j.count);
    for (const b of j.items || []) console.log(`${(b.name || '(unnamed)').slice(0, 80)}  ${b.token}  edited ${b.edit_time ? new Date(b.edit_time * 1000).toLocaleString() : '-'}`);
    return;
  }
  if (cmd === 'bitable-tables') {
    const token = rest[0]; if (!token) throw new Error('token required');
    const j = await api('GET', '/api/bitable_detail?token=' + encodeURIComponent(token));
    if (JSON_MODE) return out(j);
    console.log(`bitable-tables: ${j.title || ''} (${(j.tables || []).length})`);
    for (const t of j.tables || []) console.log(`${t.name || '(unnamed)'}  ${t.id}`);
    return;
  }
  if (cmd === 'bitable-records') {
    const token = rest[0], tableId = rest[1]; if (!token || !tableId) throw new Error('token and tableId required');
    const view = takeFlag('--view', ''); const limit = takeFlag('--limit', '50'); const offset = takeFlag('--offset', '0');
    let qs = 'token=' + encodeURIComponent(token) + '&table_id=' + encodeURIComponent(tableId) + '&limit=' + encodeURIComponent(limit) + '&offset=' + encodeURIComponent(offset);
    if (view) qs += '&view_id=' + encodeURIComponent(view);
    const j = await api('GET', '/api/bitable_records?' + qs);
    if (JSON_MODE) return out(j);
    console.log(`bitable-records: total=${j.total_count} returned=${j.returned} fields=${(j.fields || []).length} views=${(j.views || []).length} view=${j.view_name || j.view_id}`);
    console.log((j.fields || []).slice(0, 15).map(f => f.name).join(' | '));
    for (const r of (j.rows || []).slice(0, 5)) console.log(r.cells.slice(0, 15).join(' | ').slice(0, 400));
    return;
  }
  if (cmd === 'vchat-history') {
    const limit = takeFlag('--limit', '20');
    const j = await api('GET', '/api/vchat_history?limit=' + encodeURIComponent(limit));
    if (JSON_MODE) return out(j);
    const types = {}; for (const x of j.items || []) types[x.meeting_type] = (types[x.meeting_type] || 0) + 1;
    console.log(`vchat-history: ${j.count} has_more=${j.has_more} types=${JSON.stringify(types)}`);
    for (const x of j.items || []) console.log(`${x.meeting_type}  ${x.status}  ${new Date(x.sort_time_ms || 0).toLocaleString()}  ${x.topic || '(no topic)'}  ${x.history_id}`);
    return;
  }
  if (cmd === 'vchat-detail') {
    const id = rest[0]; if (!id) throw new Error('historyId required');
    const j = await api('GET', '/api/vchat_detail?history_id=' + encodeURIComponent(id));
    if (JSON_MODE) return out(j);
    console.log(`vchat-detail: history_id=${j.history_id} meeting_number=${j.meeting_number || '-'} meeting_url_len=${(j.meeting_url || '').length} infos=${j.infos_count}`);
    return;
  }
  if (cmd === 'vchat-missed') {
    const j = await api('GET', '/api/vchat_missed');
    if (JSON_MODE) return out(j);
    console.log('vchat-missed: total=' + ((j.info || {}).totalMissedCalls || 0) + ' confirmed=' + ((j.info || {}).confirmedMissedCalls || 0));
    return;
  }
  if (cmd === 'vchat-create') {
    const topic = rest.join(' ').trim() || 'Feishu Open Client 即时会议';
    const j = await api('POST', '/api/vchat_create', { topic });
    if (JSON_MODE) return out(j);
    console.log(`vchat-create: id=${j.id} meeting_number=${j.meeting_number} type=${j.type} participants=${j.participant_count}`);
    if (j.meeting_url) console.log('meeting_url: ' + j.meeting_url + (j.password ? '  password: ' + j.password : ''));
    console.log('call `vchat-leave` to end the meeting');
    return;
  }
  if (cmd === 'vchat-leave') {
    const j = await api('POST', '/api/vchat_leave', {});
    if (JSON_MODE) return out(j);
    console.log('vchat-leave: ' + (j.ok ? 'ok' : JSON.stringify(j)));
    return;
  }
  if (cmd === 'reaction-users') {
    const messageId = rest[0]; if (!messageId) throw new Error('messageId required');
    const j = await api('GET', '/api/reactions?message_id=' + encodeURIComponent(messageId) + '&detail=1');
    if (JSON_MODE) return out(j);
    const mr = (j.message_reactions || []).find(x => String(x.messageId) === String(messageId));
    if (!mr || !(mr.reactions || []).length) { console.log('no reactions'); return; }
    for (const r of mr.reactions) {
      console.log(`${r.type} × ${r.count}`);
      console.log(' users: ' + (r.userIds || r.chatterIds || []).join(', '));
    }
    return;
  }
  if (cmd === 'todos') {
    const count = takeFlag('--count', '100');
    const j = await api('GET', '/api/todos?count=' + encodeURIComponent(count));
    if (JSON_MODE) return out(j);
    const done = (j.todos || []).filter(t => t.completed).length;
    console.log(`todos: ${j.count} (completed ${done}, has_more=${j.has_more})`);
    for (const t of j.todos || []) console.log(`${t.completed ? '✓' : '○'} ${String(t.summary || '').replace(/\s+/g, ' ').slice(0, 120)}  ${t.guid}`);
    return;
  }
  if (cmd === 'todo-create') {
    const text = rest.join(' ').trim(); if (!text) throw new Error('text required');
    const j = await api('POST', '/api/todo_create', { text });
    if (JSON_MODE) return out(j);
    console.log('todo-create: ' + (j.guid || '') + '  ' + (j.summary || ''));
    return;
  }
  if (cmd === 'todo-complete') {
    const guid = rest[0]; if (!guid) throw new Error('guid required');
    const j = await api('POST', '/api/todo_complete', { guid });
    if (JSON_MODE) return out(j);
    console.log(`todo-complete: ${j.guid} completed=${j.completed} (${j.task_status || ''})`);
    return;
  }
  if (cmd === 'todo-uncomplete') {
    const guid = rest[0]; if (!guid) throw new Error('guid required');
    const j = await api('POST', '/api/todo_complete', { guid, completed: false });
    if (JSON_MODE) return out(j);
    console.log(`todo-uncomplete: ${j.guid} completed=${j.completed} (${j.task_status || ''})`);
    return;
  }
  if (cmd === 'todo-delete') {
    const guid = rest[0]; if (!guid) throw new Error('guid required');
    const j = await api('POST', '/api/todo_delete', { guid });
    if (JSON_MODE) return out(j);
    console.log('todo-delete: ' + j.guid);
    return;
  }
  if (cmd === 'todo-edit') {
    const guid = rest[0] || ''; const title = rest.slice(1).join(' ').trim();
    if (!guid || !title) throw new Error('guid and new title required');
    const j = await api('POST', '/api/todo_update', { guid, title });
    if (JSON_MODE) return out(j);
    console.log(`todo-edit: ${guid} applied=${j.applied} refused=${j.refused} summary=${j.summary || ''}`);
    return;
  }
  if (cmd === 'reactions') {
    const chatId = takeFlag('--chat', null);
    const path = chatId ? '/api/reactions?chat_id=' + encodeURIComponent(chatId)
      : '/api/reactions?message_id=' + rest.map(encodeURIComponent).join(',');
    const j = await api('GET', path);
    if (JSON_MODE) return out(j);
    console.log('message reactions: ' + (j.message_reactions || []).length);
    for (const mr of j.message_reactions || []) console.log(mr.messageId || '', (mr.reactions || []).map(r => (r.type || r.reactionType || '?') + '×' + (r.count || 0)).join(' '));
    return;
  }
  if (cmd === 'pins') {
    const chatId = rest[0]; if (!chatId) throw new Error('chatId required');
    const limit = takeFlag('--limit', '50');
    const j = await api('GET', '/api/pins?chat_id=' + encodeURIComponent(chatId) + '&limit=' + encodeURIComponent(limit));
    if (JSON_MODE) return out(j);
    console.log(`pins in ${chatId}: count=${j.pin_count}, onPage=${j.pins.length}, has_more=${j.has_more}`);
    for (const p of j.pins) console.log(`${p.id}  message=${p.message_id}  chatter=${p.chatter_id}  ${p.create_time}`);
    return;
  }
  if (cmd === 'pin' || cmd === 'unpin') {
    const chatId = rest[0], messageId = rest[1];
    if (!chatId || !messageId) throw new Error('chatId and messageId required');
    out(await api('POST', cmd === 'pin' ? '/api/pin' : '/api/unpin', { chat_id: chatId, message_id: messageId }));
    return;
  }
  if (cmd === 'messages') {
    const chatId = rest[0]; if (!chatId) throw new Error('chatId required');
    const tail = takeFlag('--tail', null);
    const j = await api('GET', '/api/messages?chat_id=' + encodeURIComponent(chatId));
    if (JSON_MODE) return out(j);
    const list = tail ? j.messages.slice(-Number(tail)) : j.messages;
    console.log(`chat ${chatId}: ${j.count} messages, last_position=${j.last_message_position}`);
    for (const m of list) console.log(msgLine(m) + '\n');
    return;
  }
  if (cmd === 'thread-messages' || cmd === 'thread_messages') {
    const chatId = rest.shift(); if (!chatId) throw new Error('chatId required');
    const messageId = takeFlag('--message', null);
    const threadId = rest[0] || '';
    if (!threadId && !messageId) throw new Error('threadId or --message required');
    let qs = '?chat_id=' + encodeURIComponent(chatId);
    qs += threadId ? '&thread_id=' + encodeURIComponent(threadId) : '&message_id=' + encodeURIComponent(messageId);
    const j = await api('GET', '/api/thread_messages' + qs);
    if (JSON_MODE) return out(j);
    console.log(`thread ${j.thread_id}: ${j.count} messages (root ${j.root_id}, reply_count ${j.reply_count})`);
    for (const m of j.messages) console.log(msgLine(m) + '\n');
    return;
  }
  if (cmd === 'search') {
    const chatId = rest.shift(); const q = rest.join(' ');
    if (!chatId || !q) throw new Error('chatId and query required');
    const j = await api('GET', '/api/search?chat_id=' + encodeURIComponent(chatId) + '&q=' + encodeURIComponent(q));
    if (JSON_MODE) return out(j);
    console.log(`search "${q}" in ${chatId}: ${j.count} / scanned ${j.scanned}`);
    for (const m of j.messages) console.log(msgLine(m) + '\n');
    return;
  }
  if (cmd === 'search-server' || cmd === 'search_server') {
    const allIdx = rest.indexOf('--all'); let all = false;
    if (allIdx >= 0) { all = true; rest.splice(allIdx, 1); }
    const chatId = takeFlag('--chat', null);
    const types = takeFlag('--types', null);
    const limit = takeFlag('--limit', '20');
    const maxPages = takeFlag('--max-pages', null);
    const endTime = takeFlag('--end-time', null);
    const q = rest.join(' ').trim();
    if (!q) throw new Error('query required');
    let qs = '?q=' + encodeURIComponent(q) + '&limit=' + encodeURIComponent(limit) + (chatId ? '&chat_id=' + encodeURIComponent(chatId) : '');
    if (types) qs += '&types=' + encodeURIComponent(types);
    if (all) qs += '&all=1';
    if (maxPages) qs += '&max_pages=' + encodeURIComponent(maxPages);
    if (endTime) qs += '&end_time=' + encodeURIComponent(endTime);
    const j = await api('GET', '/api/search_server' + qs);
    if (JSON_MODE) return out(j);
    console.log(`server search "${q}": ${j.results.length} results (total=${j.total}, has_more=${j.has_more}, pages=${j.pages || 1}${j.next_end_time ? ', next_end_time=' + j.next_end_time : ''})`);
    for (const r of j.results) console.log(`${r.category || 'message'}  ${r.chat_id || '-'}  ${r.message_id}  ${String(r.title || '').replace(/<[^>]+>/g, '')}  ${String(r.summary || '').replace(/<[^>]+>/g, '')}`);
    return;
  }
  if (cmd === 'position') {
    const chatId = rest[0]; if (!chatId) throw new Error('chatId required');
    out(await api('GET', '/api/position?chat_id=' + encodeURIComponent(chatId))); return;
  }
  if (cmd === 'send') {
    const chatId = rest.shift();
    if (!chatId) throw new Error('chatId and text required');
    const root = takeFlag('--root', null), at = takeFlag('--at', null);
    const inThread = rest.includes('--in-thread'); if (inThread) rest.splice(rest.indexOf('--in-thread'), 1);
    const text = rest.join(' ');
    if (!text) throw new Error('chatId and text required');
    const body = { chat_id: chatId, text };
    if (root) body.root_id = root;
    if (at) body.at_user_ids = [at];
    if (inThread) body.is_reply_in_thread = true;
    out(await api('POST', '/api/send', body)); return;
  }
  if (cmd === 'send-image' || cmd === 'send_image') {
    const chatId = rest.shift(); const imageKey = rest.shift();
    if (!chatId || !imageKey) throw new Error('chatId and imageKey required');
    const root = takeFlag('--root', null), thumbnail = takeFlag('--thumbnail', null);
    const body = { chat_id: chatId, image_key: imageKey };
    if (root) body.root_id = root;
    if (thumbnail) body.thumbnail_key = thumbnail;
    out(await api('POST', '/api/send_image', body)); return;
  }
  if (cmd === 'send-file' || cmd === 'send_file') {
    const chatId = rest.shift(); const fileKey = rest.shift();
    const root = takeFlag('--root', null);
    const fileName = rest.join(' ');
    if (!chatId || !fileKey || !fileName) throw new Error('chatId, fileKey and fileName required');
    const body = { chat_id: chatId, file_key: fileKey, file_name: fileName };
    if (root) body.root_id = root;
    out(await api('POST', '/api/send_file', body)); return;
  }
  if (['upload-image', 'upload_image', 'upload-file', 'upload_file'].includes(cmd)) {
    const file = rest.shift();
    if (!file) throw new Error('local file required');
    const name = takeFlag('--name', path.basename(file));
    const mime = takeFlag('--mime', null);
    const data = fs.readFileSync(file).toString('base64');
    const isImage = cmd.includes('image');
    const body = { data_base64: data, name };
    if (mime) body.mime = mime;
    const j = await api('POST', isImage ? '/api/upload_image' : '/api/upload_file', body);
    if (JSON_MODE) return out(j);
    console.log(`uploaded ${j.name} (${j.size} bytes, ${j.mime})`);
    console.log(`key: ${j.key}`);
    return;
  }
  if (cmd === 'forward') {
    const to = takeFlag('--to', null);
    const mi = rest.indexOf('--merge'); let merge = false;
    if (mi >= 0) { merge = true; rest.splice(mi, 1); }
    if (!to || !rest.length) throw new Error('messageIds and --to chatId required');
    out(await api('POST', '/api/forward', { chat_id: to, message_ids: rest, merge }));
    return;
  }
  if (cmd === 'translate') {
    const to = takeFlag('--to', 'en');
    if (!rest.length) throw new Error('messageIds required');
    const j = await api('POST', '/api/translate', { message_ids: rest, target_language: to });
    if (JSON_MODE) return out(j);
    console.log(`translations: ${j.translations.length} -> ${to}`);
    for (const t of j.translations) console.log(t.message_id, t.language || '', t.error_code ? ('ERR ' + t.error_message) : t.text);
    return;
  }
  if (cmd === 'recall') {
    const id = rest[0]; if (!id) throw new Error('messageId required');
    out(await api('POST', '/api/recall', { message_id: id })); return;
  }
  if (cmd === 'delete') {
    const id = rest[0]; if (!id) throw new Error('messageId required');
    out(await api('POST', '/api/remove_message', { message_id: id })); return;
  }
  if (cmd === 'derive-doc') {
    const chatId = rest.shift();
    if (!chatId || !rest.length) throw new Error('chatId and messageId(s) required');
    out(await api('POST', '/api/derive_doc', { chat_id: chatId, message_ids: rest, user_timezone: 'Asia/Shanghai' })); return;
  }
  if (cmd === 'edit') {
    const id = rest.shift(); const text = rest.join(' ');
    if (!id || !text.trim()) throw new Error('messageId and new text required');
    out(await api('POST', '/api/edit', { message_id: id, text })); return;
  }
  if (cmd === 'read') {
    const id = rest[0]; if (!id) throw new Error('chatId required');
    out(await api('POST', '/api/read', { chat_id: id })); return;
  }
  if (cmd === 'read-state') {
    const chatId = rest[0], messageId = rest[1];
    if (!chatId || !messageId) throw new Error('chatId and messageId required');
    const j = await api('GET', '/api/read_state?chat_id=' + encodeURIComponent(chatId) + '&message_id=' + encodeURIComponent(messageId));
    if (JSON_MODE) return out(j);
    const st = (j.read_states || {})[messageId];
    if (!st) { console.log('no read state'); return; }
    console.log(`read ${st.read_count} · unread ${st.unread_count}`);
    console.log('read users: ' + (st.read_user_ids || []).join(', '));
    return;
  }
  if (cmd === 'feed-unread') {
    const j = await api('GET', '/api/feed_unread?limit=100');
    if (JSON_MODE) return out(j);
    console.log(`feed-unread: ${j.marked_count} marked / ${j.cards} cards`);
    for (const m of j.marks || []) console.log(`${m.id} ${m.type || ''} read_pos=${m.read_pos}`);
    return;
  }
  if (cmd === 'chat-mark-unread') {
    const id = rest[0] || ''; if (!id) throw new Error('chatId required');
    const unread = !rest.includes('--off');
    const j = await api('POST', '/api/chat_mark_unread', { chat_id: id, unread });
    if (JSON_MODE) return out(j);
    console.log(`chat-mark-unread: ${j.chat_id} unread=${j.unread}`);
    return;
  }
  if (cmd === 'image' || cmd === 'file') {
    const [chatId, msgId, outFile] = rest;
    if (!chatId || !msgId || !outFile) throw new Error('chatId messageId outFile required');
    const r = await fetch(BASE + '/' + cmd + '?chat_id=' + encodeURIComponent(chatId) + '&message_id=' + encodeURIComponent(msgId));
    if (!r.ok) throw new Error((await r.text()).slice(0, 300) || ('HTTP ' + r.status));
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(outFile));
    console.log(`wrote ${outFile} (${fs.statSync(outFile).size} bytes)`); return;
  }
  throw new Error('unknown command: ' + cmd + ' (try help)');
})().catch(e => { console.error('feishu-demo-cli:', e.message); process.exitCode = 1; });
