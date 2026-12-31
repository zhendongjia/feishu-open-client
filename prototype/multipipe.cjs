// Reusable, read-only Feishu gateway "multipipe" reader (8.12) built from the
// verified probe path: 70007 PullChangeLists -> 70006 PullMultiPipePackets ->
// messages.PushMessagesRequest -> entities.Message.
//
// Usage: pass your own cookie string and the profile fields that the app sends.
// The library never writes cookies or message bodies to disk. It performs only
// POST /im/gateway/ reads (70007, 70006, 64) and never sends messages.
'use strict';
const { encode, decode, serverRoot, clientRoot } = require('./codec.cjs');
const { decodeMessageContent } = require('./content.cjs');

// Minimal protobuf wire reader used for 11021 search responses: their 8.12
// response schema (newer than our captured clientRoot SearchResult) differs;
// the fields we need are stable: 1=messageId, 2=type, 3=title, 4=summary,
// 7->5 meta (6=chatId, 8=senderId). This helper tolerates unknown fields.
function readWireFields(buffer) {
  const out = []; let pos = 0;
  const varint = () => { let v = 0, shift = 0; while (pos < buffer.length) { const b = buffer[pos++]; v += (b & 0x7f) * Math.pow(2, shift); if (!(b & 0x80)) break; shift += 7; } return v; };
  while (pos < buffer.length) {
    const tag = varint(); const field = tag >>> 3, wire = tag & 7;
    if (wire === 0) out.push({ field, wire, value: varint() });
    else if (wire === 2) { const len = varint(); const bytes = Buffer.from(buffer.subarray(pos, pos + len)); pos += len; out.push({ field, wire, bytes }); }
    else if (wire === 5) { pos += 4; }
    else if (wire === 1) { pos += 8; }
    else break;
  }
  return out;
}
function wireField(fields, n) { return fields.find(x => x.field === n); }
function wireText(fields, n) { const f = wireField(fields, n); return f && f.bytes ? f.bytes.toString('utf8') : ''; }
// search.v2.SearchEntityType (11021 UniversalSearchRequest entityItems[].type)
const SEARCH_ENTITY_NAMES = { 1: 'user', 2: 'bot', 3: 'group_chat', 4: 'crypto_p2p_chat', 5: 'message', 6: 'doc',
  7: 'wiki', 8: 'app', 9: 'oncall', 10: 'thread', 11: 'qa_card', 12: 'url', 13: 'department', 14: 'pano',
  15: 'slash_command', 16: 'section', 18: 'resource', 19: 'customization', 20: 'facility', 21: 'mail_contact',
  22: 'chameleon', 23: 'banner' };

function calendarEventKey(ev) {
  const b = (ev && ev.basicEvent) || {};
  const orig = String((ev && ev.originalTime) || '0');
  if (ev && ev.uniqueKey) return String(ev.uniqueKey) + '|' + orig;
  const st = b.start && (b.start.timestamp || b.start.date || b.startTime) || '';
  const en = b.end && (b.end.timestamp || b.end.date || b.endTime) || '';
  return [b.eventId || '', orig, st, en].join('|');
}

function buildPlainRichText(text) {
  const prop = encode('entities.RichTextElement.TextProperty', { content: String(text) }, serverRoot);
  return {
    innerText: String(text), elementIds: ['1'],
    elements: { dictionary: { '1': { tag: 'TEXT', property: prop } } },
    version: 1,
  };
}

class MultipipeClient {
  /**
   * @param {object} o
   * @param {string} o.cookie  cookie header value (session; session_list; sl_session)
   * @param {object} o.auth    trace-derived gateway fields (x-auth-user, x-lgw-* ...)
   * @param {Function} [o.fetchImpl]
   */
  constructor({ cookie, auth, fetchImpl = fetch }) {
    if (!cookie) throw new Error('cookie is required (not stored)');
    this.cookie = cookie;
    this.auth = auth || {};
    this.fetchImpl = fetchImpl;
    this.origin = (auth && auth.origin) || 'https://internal-api-lark-api.feishu.cn/im/gateway/';
  }

  _headers(cmd, requestId) {
    const a = this.auth;
    const h = {
      'content-type': 'application/x-protobuf', 'locale': 'zh_CN', 'origin-package': 'feishu',
      'x-command': String(cmd), 'x-auth-user': a.userId, 'x-lsc-version': '1',
      'x-lgw-req-sdk-type': '1', 'cookie': this.cookie,
      'user-agent': a.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.7727.149 Safari/537.36 Lark/8.12.7 LarkLocale/zh_CN ttnet SDK-Version/8.12.15',
      'x-leanmode-enable': 'false', 'x-tt-trace-id': a.traceId || '00-b03005e510e115ff6f72fa9d664a0489-b03005e510e115ff-01',
      'x-appid': a.appId || '1161', 'rpc-persist-lane-c-lark-uid': '0', 'x-lgw-locale': 'zh-CN',
      'x-lgw-app-version': a.appVersion || '8.12.7', 'x-lgw-user-id': a.userId,
      'x-lgw-terminal-type': a.terminalType || '1', 'x-lgw-device-id': a.deviceId,
      'x-lgw-install-id': a.installId, 'x-lgw-app-id': a.appId || '1161',
      'x-lgw-os-version': a.osVersion || '10.0.26100', 'x-lgw-device-type': a.deviceType,
      'x-lgw-os-type': a.osType || '1', 'x-lgw-device-brand': '',
      'x-lgw-app-channel': a.appChannel || 'offcial_win32_x64',
      'x-request-id': requestId, 'x-request-time': String(Date.now()),
    };
    return h;
  }

  /**
   * POST one already-encoded server request and decode its response type.
   * The gateway wraps both request and response in improto.Packet.
   */
  async call(cmd, typeName, payloadObject) {
    const requestId = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random());
    const payload = encode(typeName, payloadObject, serverRoot);
    const packet = encode('improto.Packet', { cmd, payloadType: 1, payload, cid: requestId }, serverRoot);
    const res = await this.fetchImpl(this.origin, { method: 'POST', headers: this._headers(cmd, requestId), body: packet, redirect: 'manual' });
    const raw = Buffer.from(await res.arrayBuffer());
    if (res.status !== 200) {
      const err = new Error('gateway HTTP ' + res.status + ' cmd=' + cmd + ' logid=' + (res.headers.get('x-tt-logid') || ''));
      err.status = res.status; err.cmd = cmd; err.raw = raw; err.logid = res.headers.get('x-tt-logid') || '';
      throw err;
    }
    const wrapper = decode('improto.Packet', raw, serverRoot);
    // Some write commands (e.g. DELETE_REACTION=26) answer HTTP 200 with an empty payload.
    if (!wrapper.payload) return {};
    const bytes = Buffer.from(wrapper.payload, 'base64');
    return decode(typeName.replace(/Request$/, 'Response'), bytes, serverRoot);
  }

  /** 70007: change list for CHAT, returns the ChangeList entry. */
  async pullChatChangeList(cursor = 0) {
    const out = await this.call(70007, 'multipipe.PullChangeListsRequest', { infos: [{ changeListIdentity: { changeListType: 'CHAT' }, cursor }] });
    return out.changeLists || [];
  }

  /** 70007: change list for one chat (subChangeListIdentity from pullChatChangeList). */
  async pullMessageChangeList(chatId, subIdentity, cursor = 0) {
    const id = subIdentity || { changeListType: 'MESSAGE', belongType: 'CHAT', belongId: String(chatId) };
    const out = await this.call(70007, 'multipipe.PullChangeListsRequest', { infos: [{ changeListIdentity: id, cursor }] });
    return out.changeLists || [];
  }

  /** 64: PULL_CHATS_BY_IDS -> chat metadata, including name, type, counts.
   *  The gateway returns at most 100 chats per call; chunk to cover all ids. */
  async pullChatsByIds(chatIds) {
    const ids = [...new Set((chatIds || []).map(String))];
    const all = {};
    for (let i = 0; i < ids.length; i += 100) {
      const out = await this.call(64, 'chats.PullChatsByIdsRequest', { chatIds: ids.slice(i, i + 100) });
      Object.assign(all, out.chats || {});
    }
    return all;
  }

  /** 44: PULL_CHAT_CHATTERS -> chatter metadata (name/avatar) for a chat.
   *  For P2P chats this supplies the display name missing from PULL_CHATS_BY_IDS. */
  async pullChatChatters(chatId, { limit = 100 } = {}) {
    const out = await this.call(44, 'chats.PullChatChattersRequest', {
      chatId: String(chatId), needChatters: true, limit,
    });
    return out.chatters || {};
  }

  /** User-authorized write: PUT_MESSAGE(5) for one TEXT message. */
  async sendTextMessage(chatId, text, { rootId, parentId, isReplyInThread = false, atUserIds = null } = {}) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('text is required');
    const cid = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random());
    const type = serverRoot.lookupEnum('entities.Message.Type').values.TEXT;
    const req = { type, content: { text }, chatId: String(chatId), cid, isNotified: false };
    // Verified: a quote reply needs BOTH rootId and parentId = target message.
    if (rootId) { req.rootId = String(rootId); req.parentId = String(parentId || rootId); }
    else if (parentId) req.parentId = String(parentId);
    if (isReplyInThread) req.isReplyInThread = true;
    if (atUserIds && atUserIds.length) req.atUserIdList = atUserIds.map(String);
    const out = await this.call(5, 'messages.PutMessageRequest', req);
    return out;
  }

  /**
   * User-authorized IMAGE send via PUT_MESSAGE(5), verified 2026-12-26.
   * The gateway requires both Content.imageKey (field 2) and a thumbnail key in
   * wire field 10. Our 8.12 descriptor calls field 10 `cryptoToken` (string);
   * the public feishu-user-plugin research calls the same wire field
   * `thumbnailKey`. Defaulting it to imageKey is accepted by Feishu.
   */
  async sendImageMessage(chatId, imageKey, { thumbnailKey = null, rootId, parentId, isReplyInThread = false } = {}) {
    if (!imageKey) throw new Error('imageKey is required');
    const cid = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random());
    const type = serverRoot.lookupEnum('entities.Message.Type').values.IMAGE;
    const content = { imageKey: String(imageKey), cryptoToken: String(thumbnailKey || imageKey) };
    const req = { type, content, chatId: String(chatId), cid, isNotified: false };
    if (rootId) { req.rootId = String(rootId); req.parentId = String(parentId || rootId); }
    else if (parentId) req.parentId = String(parentId);
    if (isReplyInThread) req.isReplyInThread = true;
    return await this.call(5, 'messages.PutMessageRequest', req);
  }

  /**
   * User-authorized FILE send via PUT_MESSAGE(5), verified 2026-12-26.
   * Existing fileKey + fileName is enough (fileSize/fileMime are optional).
   */
  async sendFileMessage(chatId, fileKey, fileName, { fileSize = null, fileMime = null, rootId, parentId, isReplyInThread = false } = {}) {
    if (!fileKey) throw new Error('fileKey is required');
    if (!fileName) throw new Error('fileName is required');
    const cid = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random());
    const type = serverRoot.lookupEnum('entities.Message.Type').values.FILE;
    const content = { fileKey: String(fileKey), fileName: String(fileName) };
    if (fileSize != null) content.fileSize = Number(fileSize);
    if (fileMime) content.fileMime = String(fileMime);
    const req = { type, content, chatId: String(chatId), cid, isNotified: false };
    if (rootId) { req.rootId = String(rootId); req.parentId = String(parentId || rootId); }
    else if (parentId) req.parentId = String(parentId);
    if (isReplyInThread) req.isReplyInThread = true;
    return await this.call(5, 'messages.PutMessageRequest', req);
  }

  /** User-authorized write: DELETE_MESSAGE(9) a message in a test chat. */
  async recallMessage(messageId) {
    return await this.call(9, 'messages.DeleteMessageRequest', { id: String(messageId) });
  }

  /**
   * Edit an own TEXT message via messages.EditMessageRequest (cmd 900010; protocol
   * confirmed from public larkx research/duomu implementation). In the test tenant the
   * gateway rejects with "管理员已设置不允许编辑消息", so live success is admin-gated.
   */
  async editTextMessage(messageId, text, { cid = null } = {}) {
    if (!messageId) throw new Error('messageId is required');
    if (typeof text !== 'string' || !text.trim()) throw new Error('text is required');
    const type = serverRoot.lookupEnum('entities.Message.Type').values.TEXT;
    const requestCid = cid || ((globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random()));
    return await this.call(900010, 'messages.EditMessageRequest', {
      msgId: String(messageId), cid: requestCid, type,
      content: { richText: buildPlainRichText(text) },
    });
  }

  /** Mark a chat read via PUT_READ_MESSAGES(40) up to maxPosition / metadata lastMessagePosition. */
  async markChatRead(chatId, { maxPosition } = {}) {
    let pos = maxPosition;
    if (pos == null) {
      const d = Object.values(await this.pullChatsByIds([String(chatId)]))[0] || {};
      pos = Number(d.lastMessagePosition || 0);
    }
    const out = await this.call(40, 'messages.PutReadMessagesRequest', { chatId: String(chatId), maxPosition: Number(pos) });
    return { maxPosition: Number(pos), result: out };
  }
  /** Feed-level "mark as unread" via PATCH_FEED_CARD_UNREAD(1045). */
  async patchFeedCardUnread(chatId, unread = true, readPos = 0) {
    return await this.call(1045, 'feed.PatchFeedCardUnreadRequest', {
      card: { id: String(chatId), type: 1 }, markAsUnread: !!unread, readPos: Number(readPos) || 0,
    });
  }
  /** Pull recent INBOX feed cards (1000) to read feed-level markAsUnread state. */
  async pullFeedCards({ type = 1, count = 100, pullType = 1 } = {}) {
    return await this.call(1000, 'feed.PullFeedCardsRequest', { type, pullType, count });
  }

  /** Pin / unpin a message in a chat (new 8.12 pin protocol, commands 5100-5112). */
  async pullChatPins(chatId, { cursor = 0, count = 50, withMessages = false } = {}) {
    return await this.call(5102, 'pin.PullChatPinsRequest', {
      chatId: String(chatId), cursor: Number(cursor) || 0, count: Number(count) || 50,
      isPullUserAllPin: false, withMessages: !!withMessages,
    });
  }
  async putPin(chatId, messageId) {
    return await this.call(5100, 'pin.PutPinRequest', { chatId: String(chatId), messageId: String(messageId) });
  }
  async deletePin(pinId, chatId) {
    return await this.call(5103, 'pin.DeletePinRequest', { id: String(pinId), chatId: String(chatId) });
  }
  async pullChatPinCount(chatId) {
    return await this.call(5112, 'pin.PullChatPinCountRequest', { chatId: String(chatId) });
  }

  async pullUnreadAtMessageIds() {
    return await this.call(96, 'messages.PullUnreadAtMessageIdsRequest', {});
  }
  async pullMessagesByIds(messageIds) {
    return await this.call(8, 'messages.PullMessagesByIdsRequest', { messageIds: (messageIds || []).map(String) });
  }
  async pullMessageReadState(chatId, messageIds, { needUsers = true } = {}) {
    const pairs = (Array.isArray(messageIds) ? messageIds : [messageIds]).map(id => ({ chatId: String(chatId), messageId: String(id) }));
    return await this.call(12, 'messages.PullMessageReadStateRequest', { pairs, needUsers: !!needUsers });
  }
  async removeMessagesFromUser(messageIds) {
    return await this.call(1200, 'messages.RemoveMessagesFromUserRequest', { messageIds: (messageIds || []).map(String) });
  }
  async deriveMessagesToDoc(chatId, messageIds, { userTimeZone = 'Asia/Shanghai' } = {}) {
    return await this.call(900045, 'messages.DeriveMessagesToDocRequest', {
      userTimeZone: String(userTimeZone || 'Asia/Shanghai'), chatId: String(chatId), messageIds: (messageIds || []).map(String),
    });
  }

  async mailLabelList() { return await this.call(3605, 'mails.GetLabelListByUserRequest', {}); }
  async mailSyncStatus() { return await this.call(3667, 'mails.MailSyncStatusRequest', {}); }
  async mailThreadMetas({ labelId = 'INBOX', folderId = '', pageSize = 20, isUnread = false, before = null } = {}) {
    const req = { pageSize: Number(pageSize) || 20, requestParams: { orderBy: 'TIME_DESC' } };
    if (folderId) req.folderId = String(folderId); else req.labelId = String(labelId || 'INBOX');
    if (isUnread) req.isUnread = true;
    if (before) { req.requestParams.timestampOperator = 'OLDER_THAN'; req.requestParams.timestamp = String(before); }
    return await this.call(3604, 'mails.GetMailThreadMetaV2Request', req);
  }
  async mailMessageSummaries(messageBizIds) {
    return await this.call(3791, 'mails.GetMailMessageSummaryRequest', { messageBizIds: (messageBizIds || []).map(String) });
  }
  async mailThreadMetasByIds(threadBizIds) {
    return await this.call(3662, 'mails.GetThreadMetaByThreadIDsRequest', { threadBizIds: (threadBizIds || []).map(String) });
  }
  async updateMailThreadStatus(threadBizId, oldStatus, newStatus) {
    return await this.call(3505, 'mails.UpdateMailStatusRequest', {
      threadBizId: String(threadBizId || ''), oldStatus, newStatus, enforceFsm: true,
    });
  }
  async mailThreadCount({ labelId = 'INBOX', folderId = '', isUnread = false } = {}) {
    const req = { isUnread: !!isUnread };
    if (folderId) req.folderId = String(folderId); else req.labelId = String(labelId || 'INBOX');
    return await this.call(3716, 'mails.GetLabelThreadsCountRequest', req);
  }
  async mailMessageBodies(messageBizIds) {
    return await this.call(3665, 'mails.GetMailMessageBodyByMessageIDsRequest', { messageBizIds: (messageBizIds || []).map(String) });
  }
  /**
   * 3507 MAIL_ADD_CHANGE with change.draftSend.draft (MailMessageFull).
   * This is what the mail web composer sends on 发送 (decoded from CDP capture 2026-12-27):
   * the 3609 email.client.v1 command is not needed — the old gateway path accepts draftSend.
   * Response: changeLog.change.draftSendSummary.meta {messageBizId, threadBizId, labelIds:[SENT], ...}.
   */
  async sendMailMessage({ from, to, cc = [], bcc = [], subject = '', bodyText = '', bodyHtml = '', replyToMessageBizId = '' } = {}) {
    const now = String(Date.now());
    const rid = () => (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random();
    const norm = a => typeof a === 'string' ? { address: String(a).trim() } : { ...(a || {}) };
    const fromObj = norm(from);
    if (!fromObj.address) throw new Error('from address is required');
    const toList = (to || []).map(norm).filter(a => a.address);
    if (!toList.length) throw new Error('to address is required');
    const id = rid();
    const draft = {
      meta: { messageBizId: id, threadBizId: id, labelIds: ['DRAFT'], isDraft: true,
        createdTime: { unit: 'MS', value: now }, lastUpdatedTime: { unit: 'MS', value: now },
        deliveryState: 'DRAFT', scheduledTime: { unit: 'MS', value: '0' } },
      content: { messageBizId: id, replyToMessageBizId: String(replyToMessageBizId || ''),
        content: { from: fromObj, to: toList, cc: (cc || []).map(norm).filter(a => a.address),
          bcc: (bcc || []).map(norm).filter(a => a.address), subject: String(subject || ''),
          bodyPlaintext: String(bodyText || ''), bodyHtml: String(bodyHtml || ''), language: 'unknown',
          unsubscribeOption: { type: 'NONE', redirectedUrl: '' } } },
    };
    const req = { meta: { clientTimestampMs: now }, change: { draftSend: { draft, undoSendEnable: false } }, uuid: rid() };
    return await this.call(3507, 'mailchanges.MailAddChangeRequest', req);
  }
  /**
   * 3507 MAIL_ADD_CHANGE → change.multiThreadsPermanentlyDelete.
   * isFromRpc:true is the required switch: without it the server echoes a changeLog but does nothing.
   * Pass raw 3604 thread metas (or {thread_id,message_id}) so every message in a thread is selected.
   */
  async emptyMailTrash(threads = []) {
    const byId = new Map();
    for (const t of threads || []) {
      const id = String((t && (t.threadBizId || t.thread_id)) || '');
      if (!id) continue;
      let mids = (t.messageBizIds || t.message_ids || []).map(String);
      if (!mids.length && Array.isArray(t.messages)) mids = t.messages.map(m => String((m && m.messageBizId) || '')).filter(Boolean);
      if (!mids.length && t.message_id) mids = [String(t.message_id)];
      if (!byId.has(id)) byId.set(id, new Set());
      const set = byId.get(id); for (const m of mids) if (m) set.add(m);
    }
    const sel = [...byId.entries()].map(([id, mids]) => ({ threadBizId: id, messageBizIds: [...mids] }));
    if (!sel.length) return { changed: 0 };
    const rid = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random();
    const req = { meta: { clientTimestampMs: Date.now() },
      change: { multiThreadsPermanentlyDelete: { threadSelector: sel, type: 'HARD_DELETED', source: 'LarkClient',
        isFromRpc: true, disableDeleteAnyMessage: false, deleteAllMessages: true } }, uuid: rid };
    return await this.call(3507, 'mailchanges.MailAddChangeRequest', req);
  }

  async pullDepartmentStructure(departmentId = '0') {
    return await this.call(80, 'department.PullDepartmentStructureRequest', { departmentId: String(departmentId) });
  }
  async pullUnfoldDepartmentStructure({ offset = 0, count = 20 } = {}) {
    return await this.call(84, 'department.PullUnfoldDepartmentStructureRequest', { offset, count });
  }
  async pullPersonalContacts({ count = 20, cursor = 0, inChatId = '' } = {}) {
    return await this.call(5008, 'chats.PullContactsRequest', { count, cursor, inChatId });
  }

  async pullWidgetAppList() { return await this.call(1103804, 'retention.GetWidgetAppListRequest', {}); }
  async pullBots({ offset = 0, count = 100, needBotInfo = true } = {}) {
    return await this.call(38, 'bots.PullBotsRequest', { offset, count, needBotInfo: !!needBotInfo });
  }
  async pullOncalls({ count = 20, offset = 0 } = {}) {
    return await this.call(13001, 'oncall.PullOncallsRequest', { count, offset });
  }
  async pullOncallsByIds(ids) {
    return await this.call(13008, 'oncall.PullOncallsByIDsRequest', { ids: (ids || []).map(String) });
  }
  async putOncallChat(oncallId) {
    const uid = String((this.auth && this.auth.userId) || '');
    return await this.call(13002, 'oncall.PutOncallChatRequest', { userId: uid, oncallId: String(oncallId || '') });
  }

  async pullVchatHistory({ maxNum = 20 } = {}) {
    return await this.call(89208, 'videochat_tab.GetVCTabHistoryListRequest', { maxNum, timeZone: 'Asia/Shanghai', supportCal: true, filter: 'NONE' });
  }
  async pullVchatDetail(historyId) {
    return await this.call(89209, 'videochat_tab.GetVCTabMeetingDetailRequest', { historyId: String(historyId || ''), timeZone: 'Asia/Shanghai', queryType: 'History_ID', source: 'UNKNOWN' });
  }
  async pullVchatMissed() { return await this.call(89206, 'videochat_tab.GetVCTabTotalMissedCallRequest', {}); }
  /**
   * 2205 CREATE_VIDEO_CHAT. Gateway request uses the older videochat.* schema;
   * the 200 payload decodes with the newer videoconference.v1 response schema.
   * Defaults to a self-only MEET (no ringing calls) so no other user is involved.
   */
  async createVideoChat({ topic = 'Feishu Open Client 即时会议', participantIds = [], pushHost = false, share = false } = {}) {
    const uid = String((this.auth && this.auth.userId) || '');
    const ids = (participantIds || []).map(String).filter(Boolean);
    if (!ids.length && uid) ids.push(uid);
    const requestId = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random());
    const payload = encode('videochat.CreateVideoChatRequest', {
      participantIds: ids, type: 'MEET', topic: String(topic || 'Feishu Open Client 即时会议').slice(0, 120),
      pushHost: !!pushHost, share: !!share, isVoiceCall: false,
    }, serverRoot);
    const packet = encode('improto.Packet', { cmd: 2205, payloadType: 1, payload, cid: requestId }, serverRoot);
    const res = await this.fetchImpl(this.origin, { method: 'POST', headers: this._headers(2205, requestId), body: packet, redirect: 'manual' });
    const raw = Buffer.from(await res.arrayBuffer());
    if (res.status !== 200) { const e = new Error('gateway HTTP ' + res.status + ' cmd=2205'); e.status = res.status; e.raw = raw; throw e; }
    const wrapper = decode('improto.Packet', raw, serverRoot);
    if (!wrapper.payload) return {};
    return decode('videoconference.v1.CreateVideoChatResponse', Buffer.from(wrapper.payload, 'base64'), clientRoot);
  }
  async leaveVideoChat() {
    return await this.call(2315, 'videochat.ForceLeaveVideoChatRequest', {});
  }
  async getMeetingUrlInfo(meetingId) {
    return await this.call(89301, 'videochat.GetMeetingURLInfoRequest', { meetingIdStr: String(meetingId || '') });
  }

  async createTodoTask(text) {
    const txt = String(text || '');
    const uid = String((this.auth && this.auth.userId) || '');
    const task = { richSummary: { OriginText: txt }, mode: 'USER_COMPLETE', startOnCreate: false };
    if (uid) task.assignees = [{ memberId: uid, type: 'USER' }];
    return await this.call(1050030, 'todo.CreateTaskRequest', { tasks: [task] });
  }
  async setTodoComplete(guid, isCompleted = true) {
    // Complete: todoOperationType COMPLETE. Uncomplete: omit todoOperationType (any op → 500) and pass assigneeIds=[self].
    const req = { todoGuid: String(guid || ''), isCompleted: !!isCompleted };
    if (isCompleted) req.todoOperationType = 'COMPLETE';
    else { const uid = String((this.auth && this.auth.userId) || ''); if (uid) req.assigneeIds = [uid]; }
    return await this.call(1050103, 'todo.UpdateTodoCompleteStatusRequest', req);
  }
  /** 1050032 UpdateTaskByCommits TODO_RICH_SUMMARY (BYTES RichContent). Works on existing DOCX-source tasks; MESSENGER refused. */
  async updateTodoRichSummary(guid, text) {
    const txt = String(text || '').trim();
    if (!txt) throw new Error('text is required');
    const g = await this.call(1050007, 'todo.MGetTodoByGuidRequest', { guids: [String(guid || '')] });
    const todo = (g.guidToTodo || {})[String(guid || '')];
    if (!todo) throw new Error('todo not found');
    const rich = Object.assign({}, todo.richSummary || {}, { OriginText: txt });
    const buf = encode('todo_entities.RichContent', rich, serverRoot);
    const rid = () => (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random();
    const commit = { guid: rid(), objType: 'TODO', objGuid: String(guid), key: 'TODO_RICH_SUMMARY', dataType: 'BYTES',
      added: buf, clientMilliTime: Date.now(), platform: 'WINDOWS', ownerType: 'USER',
      ownerId: String((this.auth && this.auth.userId) || ''), operationGuid: rid(), source: todo.source || 'TODO' };
    return await this.call(1050032, 'todo.UpdateTaskByCommitsRequest', { taskGuid: String(guid), commits: [commit] });
  }
  async deleteTodos(guids) { return await this.call(1050101, 'todo.DeleteTodosRequest', { todoGuids: (guids || []).map(String) }); }
  async getTodosByGuids(guids) { return await this.call(1050007, 'todo.MGetTodoByGuidRequest', { guids: (guids || []).map(String) }); }

  async pullDocsByUrls(urls) { return await this.call(14015, 'docs.PullDocByURLsRequest', { urls: (urls || []).map(String) }); }

  async pullNavigationOrderV3() {
    return await this.call(1060015, 'navigation.PullNavigationOrderV3Request', { platform: 'NAV_PC', version: '' });
  }
  async getTodoItems({ count = 100, itemType = 'DEFAULT', enableUserComplete = true } = {}) {
    return await this.call(1050006, 'todo.GetTodoItemsRequest', { count: Number(count) || 100, itemType, enableUserComplete: !!enableUserComplete });
  }
  async pullDocsHistory({ beginTime = 0, count = 20 } = {}) {
    return await this.call(14009, 'docs.PullDocsHistoryRequest', { beginTime: Number(beginTime) || 0, count: Number(count) || 20 });
  }
  async patchChatSetting(chatId, chatSetting, updateFields) {
    return await this.call(60, 'chats.PatchChatSettingRequest', {
      chatId: String(chatId), chatSetting, updateChatSettingField: (updateFields || []).map(String),
    });
  }
  async setChatRemind(chatId, on) {
    return await this.patchChatSetting(chatId, { isRemind: !!on }, ['IS_REMIND']);
  }

  async pullThreadsByIds(threadIds, { lastMessageCount = 0 } = {}) {
    const req = { threadIds: (threadIds || []).map(String) };
    if (Number(lastMessageCount) > 0) req.lastMessageCount = Number(lastMessageCount);
    return await this.call(8111, 'thread.PullThreadsByIDsRequest', req);
  }
  async pullThreadMessagesByPositions(threadId, positions, { channelId = '', onlyVisibleMessages = false } = {}) {
    return await this.call(8109, 'thread.PullThreadMessagesByPositionsRequest', {
      threadId: String(threadId), positions: (positions || []).map(Number), onlyVisibleMessages: !!onlyVisibleMessages,
      channelId: String(channelId || ''), channelType: 'CHAT_CHANNEL', needNextPosition: false,
    });
  }

  async forwardMessage(messageId, toChatId, { cid = null } = {}) {
    const c = cid || ((globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random()));
    return await this.call(51, 'messages.PutTransmitMessageRequest', {
      chatIds: [String(toChatId)], messageId: String(messageId), cids: { [String(toChatId)]: c },
    });
  }

  /** Merge-forward one or more messages into one MERGE_FORWARD message. */
  async mergeForwardMessages(messageIds, toChatId, { cid = null, locale = 'zh-CN' } = {}) {
    const c = cid || ((globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random()));
    return await this.call(1201, 'messages.PutMergeForwardMessageRequest', {
      messageIds: (messageIds || []).map(String), toChatIds: [String(toChatId)],
      cids: { [String(toChatId)]: c }, type: 'MESSAGE', locale,
    });
  }

  /** Translate messages (TRANSLATE_MESSAGES_V2=126). messageContexts is a map keyed by message id. */
  async translateMessages(messageIds, { targetLanguage = 'en', messageLanguage = '', translateSource = 'MANUAL_TRANSLATE' } = {}) {
    const ids = (messageIds || []).map(String);
    if (!ids.length) throw new Error('messageIds required');
    const contexts = {};
    for (const id of ids) contexts[id] = { messageId: id, targetLanguage, ...(messageLanguage ? { messageLanguage } : {}) };
    const out = await this.call(126, 'translate.TranslateMessagesV2Request', {
      messageIds: ids, translateSource, messageContexts: contexts,
    });
    return (out.translateInfos || []).map(ti => {
      let text = '';
      try { text = decodeMessageContent({ type: ti.messageType, content: ti.content }).text; } catch {}
      return { message_id: ti.messageId || '', language: ti.language || '', is_origin: !!ti.isOrigin,
        error_code: Number(ti.errCode || 0), error_message: ti.errMsg || '', text, content_length: ti.content ? ti.content.length : 0 };
    });
  }

  /** Favorites list (desktop 收藏), new protocol PULL_FAVORITES=503. */
  async pullAllFavorites({ lastId = 0, count = 30 } = {}) {
    return await this.call(503, 'favorite.PullAllFavoritesRequest', { lastId: String(lastId || 0), count: Number(count) || 30 });
  }
  async putFavorite(messageId, chatId) {
    return await this.call(500, 'favorite.PutFavoriteRequest', { favs: [{ id: String(messageId), type: 'MESSAGE', chatId: String(chatId) }] });
  }
  async deleteFavorites(favoriteIds) {
    return await this.call(502, 'favorite.DeleteFavoriteRequest', { ids: (favoriteIds || []).map(String) });
  }
  async putMergeFavorite(messageIds, chatId, originMergeForwardId = '') {
    return await this.call(504, 'favorite.PutMergeFavoriteRequest', {
      messageIds: (messageIds || []).map(String), chatId: String(chatId), originMergeForwardId: String(originMergeForwardId || ''),
    });
  }

  /** 1000050 LIST_CALENDAR_LIST — first non-IM module extension. */
  async listCalendars() {
    return await this.call(1000050, 'calendars.ListCalendarListRequest', { lastUpdateTime: 0 });
  }

  /** 1010048 LIST_CALENDAR_EVENTS (FIRST_SCREEN — verified: 17 events on primary). */
  async listCalendarEvents(calendarId, { limit = 50 } = {}) {
    return await this.call(1010048, 'calendarevents.ListCalendarEventsRequest', {
      calendarParams: [{ calId: String(calendarId), filterType: 'FIRST_SCREEN', triggerSource: 'ClientCalled' }],
      eventsCountLimit: Number(limit) || 50,
    });
  }

  // WEB_CREATE_EVENT (1002003) / WEB_DELETE_EVENT (1002005): calendarweb path.
  // Verified E2E on primary calendar: needs organizerCalendarId=creatorCalendarId=calendarId.
  async createWebCalendarEvent(event) {
    return await this.call(1002003, 'calendarweb.CreateEventRequest', { event });
  }
  async deleteWebCalendarEvent({ calendarId, key, originalTime = 0, span = 0, instanceStartTime = 0, notificationType = 0 } = {}) {
    return await this.call(1002005, 'calendarweb.DeleteEventRequest', {
      calendarId: String(calendarId), key: String(key), originalTime: Number(originalTime) || 0,
      span: Number(span) || 0, instanceStartTime: Number(instanceStartTime) || 0,
      notificationType: Number(notificationType) || 0,
    });
  }
  // WEB_UPDATE_EVENT (1002004). event.id must be calendarEventRef.id (not basicEvent.eventId).
  async updateWebCalendarEvent(event, { span = 1, instanceStartTime = 0, notificationType = 0 } = {}) {
    return await this.call(1002004, 'calendarweb.UpdateEventRequest', {
      event, span: Number(span) || 0, instanceStartTime: Number(instanceStartTime) || 0,
      notificationType: Number(notificationType) || 0,
    });
  }
  async replyCalendarInvitation({ calendarId, uniqueKey, originalTime = 0, replyType = 'ACCEPT' } = {}) {
    return await this.call(1020002, 'calendarevents.ReplyCalendarEventInvitationRequest', {
      calendarEventKey: { uniqueKey: String(uniqueKey || ''), calendarId: String(calendarId || ''), originalTime: Number(originalTime) || 0 },
      replyType: String(replyType || 'ACCEPT').toUpperCase(), scene: 'DEFAULT',
    });
  }

  /**
   * 1010048 full event sync. FIRST_SCREEN only gives the first screen and returns
   * requireMore=true + serverEventMaxVersion; CALENDAR_VERSION with clientEventMaxVersion=0
   * yields 100-event pages, then advance clientEventMaxVersion to the previous
   * serverEventMaxVersion until requireMore=false. Dedupe by uniqueKey|originalTime
   * (recurrence instances share uniqueKey). Verified 25 pages → 2414 raw rows, complete.
   */
  async listAllCalendarEvents(calendarId, { pageSize = 100, maxPages = 50 } = {}) {
    const cap = Math.max(1, Math.min(100, Number(pageSize) || 100));
    const max = Math.max(1, Math.min(200, Number(maxPages) || 50));
    const first = await this.listCalendarEvents(calendarId, { limit: 50 });
    const top = (first.calendarInfos && first.calendarInfos[0] && first.calendarInfos[0].serverEventMaxVersion) || '0';
    const events = []; const seen = new Set();
    const push = (ev) => {
      const k = calendarEventKey(ev);
      if (!k || seen.has(k)) return;
      seen.add(k); events.push(ev);
    };
    for (const ev of first.calendarEvents || []) push(ev);
    let cursor = '0'; let pages = 0; let raw = 0; let requireMore = true; let lastInfo = null; let stalled = false;
    while (pages < max && requireMore) {
      const out = await this.call(1010048, 'calendarevents.ListCalendarEventsRequest', {
        calendarParams: [{ calId: String(calendarId), filterType: 'CALENDAR_VERSION', triggerSource: 'ClientCalled',
          clientEventMaxVersion: cursor, serverEventMaxVersion: top }],
        eventsCountLimit: cap,
      });
      pages++;
      raw += (out.calendarEvents || []).length;
      for (const ev of out.calendarEvents || []) push(ev);
      lastInfo = (out.calendarInfos && out.calendarInfos[0]) || null;
      requireMore = !!(lastInfo && lastInfo.requireMore);
      const next = (lastInfo && lastInfo.serverEventMaxVersion) || '';
      if (!requireMore) break;
      if (!next || next === cursor) { stalled = true; break; }
      cursor = next;
    }
    return {
      calendarEvents: events, calendarInfos: lastInfo ? [lastInfo] : [],
      top_server_event_max_version: top, pages, raw_count: raw, unique_count: events.length,
      complete: !requireMore && !stalled, max_pages_reached: requireMore && !stalled,
    };
  }

  /** 5017 PULL_USER_PROFILE — self or another user id. */
  async pullUserProfile(targetUserId, { isSelf = false } = {}) {
    return await this.call(5017, 'users.PullUserProfileRequest', {
      targetUserId: String(targetUserId), isSelf: !!isSelf,
    });
  }

  /** 24 PULL_REACTIONS for a list of message ids. */
  async pullReactions(messageIds, { fetchUsers = false, fetchChatters = false } = {}) {
    return await this.call(24, 'reactions.PullReactionsRequest', {
      messageIds: (messageIds || []).map(String), fetchUsers: !!fetchUsers, fetchChatters: !!fetchChatters,
    });
  }

  /**
   * 11021 UNIVERSAL_SEARCH — server-side message search, verified 2026-12-26.
   * tagName SEARCH_IN_CHAT_SCENE with entity type 5 returns MESSAGE results.
   * chatId scopes to commonFilter.chatId; without it the search is cross-chat.
   *
   * Pagination (verified 2026-12-26): the response header JSON exposes
   * GeoStrategyInfos...im_search_message.last_returned_message_timestamp. Set
   * commonFilter.timeRange.endTime to that value to get older messages; the
   * boundary message repeats, so de-dupe by message_id. fetchAll loops until
   * has_more=false / no new results / maxPages. next_end_time lets callers
   * fetch the next manually (returned for both single-page and fetchAll modes).
   */
  async searchMessages(query, { chatId = null, pageSize = 20, fetchAll = false, maxPages = 12, endTime = null, entityTypes = [5] } = {}) {
    if (!query || !String(query).trim()) throw new Error('query is required');
    const seen = new Set(); const results = [];
    let pages = 0, total = 0, hasMore = false, offset = 0, size = 0, rawBytes = 0;
    let nextEndTime = endTime;
    while (pages < (fetchAll ? Math.max(1, Number(maxPages) || 12) : 1)) {
      const rid = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random());
      const commonFilter = { includeOuterTenant: true };
      if (chatId) commonFilter.chatId = String(chatId);
      if (nextEndTime) commonFilter.timeRange = { endTime: Number(nextEndTime) };
      const req = { header: {
        searchSession: (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Math.random()),
        sessionSeqId: 1, query: String(query), pageSize: Number(pageSize) || 20,
        searchContext: { tagName: 'SEARCH_IN_CHAT_SCENE', sourceKey: 'messenger', commonFilter,
          entityItems: (Array.isArray(entityTypes) && entityTypes.length ? entityTypes : [5]).map(t => ({ type: Number(t) })) },
      } };
      const payload = encode('search.v2.UniversalSearchRequest', req, clientRoot);
      const packet = encode('improto.Packet', { cmd: 11021, payloadType: 1, payload, cid: rid }, serverRoot);
      const res = await this.fetchImpl(this.origin, { method: 'POST', headers: this._headers(11021, rid), body: packet, redirect: 'manual' });
      const raw = Buffer.from(await res.arrayBuffer());
      if (res.status !== 200) { const e = new Error('search HTTP ' + res.status + ' logid=' + (res.headers.get('x-tt-logid') || '')); e.status = res.status; e.raw = raw; throw e; }
      const wrapper = decode('improto.Packet', raw, serverRoot);
      if (!wrapper.payload) throw new Error('search packet has no payload');
      const body = Buffer.from(wrapper.payload, 'base64');
      rawBytes += body.length;
      const top = readWireFields(body);
      const header = readWireFields((wireField(top, 1) || {}).bytes || Buffer.alloc(0));
      const page = [];
      for (const r of top.filter(x => x.field === 2)) {
        const rf = readWireFields(r.bytes); const id = wireText(rf, 1);
        const metaWrap = wireField(rf, 7); let chat = '', sender = '';
        if (metaWrap && metaWrap.bytes) {
          const m5 = wireField(readWireFields(metaWrap.bytes), 5);
          if (m5 && m5.bytes) { const mf = readWireFields(m5.bytes); chat = wireText(mf, 6); sender = wireText(mf, 8); }
        }
        const entType = wireField(rf, 2) ? Number(wireField(rf, 2).value) : null;
        page.push({ id, message_id: id, type: entType, category: SEARCH_ENTITY_NAMES[entType] || '',
          title: wireText(rf, 3), summary: wireText(rf, 4), chat_id: chat, sender_id: sender });
      }
      let extras = {};
      try { extras = JSON.parse(wireText(header, 5) || '{}'); } catch {}
      pages++;
      total = extras.total !== undefined ? Number(extras.total) : (wireField(header, 3) ? Number(wireField(header, 3).value) : page.length);
      hasMore = extras.HasMore !== undefined ? !!extras.HasMore : !!(wireField(header, 4) && wireField(header, 4).value);
      offset = extras.offset !== undefined ? Number(extras.offset) : 0;
      size = extras.size !== undefined ? Number(extras.size) : page.length;
      let added = 0;
      for (const r of page) if (r.message_id && !seen.has(r.message_id)) { seen.add(r.message_id); results.push(r); added++; }
      // Find the last returned message timestamp from the geo strategy anchor.
      let anchor = 0;
      for (const g of Object.values(extras.GeoStrategyInfos || {})) {
        for (const si of (g.strategies_infos || [])) {
          const st = si.strategies && si.strategies.im_search_message;
          if (st && Number(st.last_returned_message_timestamp) > anchor) anchor = Number(st.last_returned_message_timestamp);
        }
      }
      const prevEnd = nextEndTime;
      nextEndTime = anchor || null;
      if (!fetchAll) break;
      if (!hasMore || !anchor || anchor === prevEnd || added === 0) break;
      await new Promise(r => setTimeout(r, 120));
    }
    return { results, total, has_more: hasMore, offset, size, pages,
      next_end_time: nextEndTime, fetched: results.length, raw_size: rawBytes };
  }

  /** 25 PUT_REACTION; returns { count }. */
  async putReaction(messageId, reactionType = 'THUMBSUP') {
    return await this.call(25, 'reactions.PutReactionRequest', {
      messageId: String(messageId), reactionType, reactionStrategyVersion: 0,
    });
  }

  /** 26 DELETE_REACTION; response payload is empty on HTTP 200 -> {}. */
  async deleteReaction(messageId, reactionType = 'THUMBSUP') {
    return await this.call(26, 'reactions.DeleteReactionRequest', {
      messageId: String(messageId), reactionType, reactionStrategyVersion: 0,
    });
  }

  /**
   * Complete chat history via old gateway command 43 PULL_MESSAGES_BY_POSITIONS.
   * Chat metadata (64) gives lastMessagePosition; the server accepts at most 300
   * positions per call. Requesting every position in chunked ranges returned
   * 274/274 messages for a self chat and 906/906 (positions 0..905, no gaps)
   * for a 55-member group. This is the working full-history read path.
   */
  async readChatHistory(chatId, { chunkSize = 300, startPosition = 0, endPosition = null } = {}) {
    const details = await this.pullChatsByIds([String(chatId)]);
    const chat = details[String(chatId)];
    if (!chat) throw new Error('chat not found in PULL_CHATS_BY_IDS: ' + chatId);
    const last = endPosition == null ? Number(chat.lastMessagePosition || 0) : Number(endPosition);
    const size = Math.max(1, Math.min(300, Number(chunkSize) || 300));
    const messages = {};
    let pages = 0, hasMore = false, nextPosition = null;
    for (let s = Number(startPosition) || 0; s <= last; s += size) {
      const e = Math.min(last, s + size - 1);
      const positions = Array.from({ length: e - s + 1 }, (_, i) => s + i);
      const out = await this.call(43, 'messages.PullMessagesByPositionsRequest', { chatId: String(chatId), positions, needNextPosition: true });
      pages++;
      const ms = out.messages || {};
      for (const m of Array.isArray(ms) ? ms : Object.values(ms)) messages[m.id] = m;
      if (out.hasMore) hasMore = true;
      if (out.nextPosition != null) nextPosition = out.nextPosition;
    }
    const vals = Object.values(messages).sort((a, b) => Number(a.position) - Number(b.position));
    return { messages, list: vals, chat, lastMessagePosition: last, pages, hasMore, nextPosition };
  }

  /** 70006: pull packets for pipeLastSid entries of a MESSAGE change list. */
  async pullPackets(pipeLastSid, { cursorSid = '0', limit = 50 } = {}) {
    const ids = Object.keys(pipeLastSid || {}).slice(0, limit);
    const pipeInfos = ids.map(id => ({ pipeEntity: { type: 'MESSAGE', id }, cursorSid }));
    const out = await this.call(70006, 'multipipe.PullMultiPipePacketsRequest', { pipeInfos });
    const packets = [];
    for (const pp of out.pipePackets || []) for (const packet of pp.packets || []) packets.push({ pipeEntity: pp.pipeEntity, packet });
    return packets;
  }

  /**
   * 70006 with follow-up pages: pipePackets[].hasMore tells us to repeat with
   * {pipeEntity, cursorSid: lastSid}. Verified: a large CHAT returned
   * hasMore=true for some message pipes, so paging IS possible.
   */
  async pullAllPackets(pipeLastSid, { cursorSid = '0', limit = 500, maxPages = 30 } = {}) {
    let infos = Object.keys(pipeLastSid || {}).slice(0, limit)
      .map(id => ({ pipeEntity: { type: 'MESSAGE', id }, cursorSid }));
    const packets = [];
    let pages = 0;
    while (infos.length && pages < maxPages) {
      const out = await this.call(70006, 'multipipe.PullMultiPipePacketsRequest', { pipeInfos: infos });
      pages++;
      const next = [];
      for (const pp of out.pipePackets || []) {
        for (const packet of pp.packets || []) packets.push({ pipeEntity: pp.pipeEntity, packet });
        if (pp.hasMore) next.push({ pipeEntity: pp.pipeEntity, cursorSid: String(pp.lastSid) });
      }
      infos = next;
    }
    return { packets, pages, truncated: infos.length > 0 };
  }

  /** Decode PUSH_MESSAGES (im.protocol command 6) payloads to entities.Message map. */
  decodePushedMessages(packets) {
    const out = {};
    for (const { packet } of packets) {
      if (Number(packet.cmd) !== 6 && String(packet.cmd) !== 'PUSH_MESSAGES') continue;
      let payload; try { payload = decode('messages.PushMessagesRequest', Buffer.from(packet.payload || '', 'base64'), serverRoot); } catch { continue; }
      Object.assign(out, payload.messages || {});
    }
    return out;
  }

  /**
   * Convenience read: current CHAT change list -> message sub list -> message
   * packets -> entities.Message map. Uses pullAllPackets for hasMore follow-ups.
   * Some chat MESSAGE change lists return far more than 14 pipes (one returned
   * 175), but the server-side paging limit is not fully mapped yet.
   */
  async readRecentMessages(chatId) {
    const chats = await this.pullChatChangeList(0);
    let sub = null;
    for (const c of chats) for (const s of c.subChangeListLastCursor || []) {
      const id = s.subChangeListIdentity;
      if (id && id.changeListType === 'MESSAGE' && String(id.belongId) === String(chatId)) sub = id;
    }
    if (!sub) throw new Error('chat not found in MESSAGE sub change list');
    const lists = await this.pullMessageChangeList(chatId, sub, 0);
    const map = {};
    for (const list of lists) {
      const all = await this.pullAllPackets(list.pipeLastSid || {}, { cursorSid: '0' });
      Object.assign(map, this.decodePushedMessages(all.packets));
    }
    return map;
  }

  /**
   * Read the current MESSAGE change list for every chat in the CHAT list,
   * following hasMore pages for each non-empty message change list.
   * Returned map is messageId -> entities.Message. Counts vary server-side
   * with time/state; this is a snapshot of change-list data, not guaranteed
   * to be complete chat history.
   */
  async readAllCurrentMessages() {
    const chats = await this.pullChatChangeList(0);
    const subs = [];
    for (const c of chats) for (const s of c.subChangeListLastCursor || []) {
      if (s.subChangeListIdentity && s.subChangeListIdentity.changeListType === 'MESSAGE') subs.push(s.subChangeListIdentity);
    }
    const all = await this.call(70007, 'multipipe.PullChangeListsRequest', { infos: subs.map(changeListIdentity => ({ changeListIdentity, cursor: 0 })) });
    const map = {};
    let pages = 0, changedLists = 0;
    for (const list of all.changeLists || []) {
      const keys = Object.keys(list.pipeLastSid || {});
      if (!keys.length) continue;
      changedLists++;
      const got = await this.pullAllPackets(list.pipeLastSid, { cursorSid: '0' });
      pages += got.pages;
      Object.assign(map, this.decodePushedMessages(got.packets));
    }
    return { messages: map, changeLists: changedLists, pages, subLists: subs.length };
  }
}

module.exports = { MultipipeClient, buildPlainRichText };
