#!/usr/bin/env node
// Offline, credential-free regression tests. Run: npm test
'use strict';
const assert = require('node:assert/strict');
const { encode, decode, serverRoot, clientRoot } = require('../prototype/codec.cjs');
const { decodeMessageContent, htmlToText } = require('../prototype/content.cjs');
const { FILE_TYPE, guessMime } = require('../prototype/upload.cjs');
const { buildPlainRichText } = require('../prototype/multipipe.cjs');
const { parseFileDownloadError } = require('../prototype/media.cjs');

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok - ' + name); }

test('protobuf descriptors expose gateway + search types', () => {
  assert.ok(serverRoot.lookupType('improto.Packet'));
  assert.ok(serverRoot.lookupType('messages.PutMessageRequest').fields.content);
  assert.ok(clientRoot.lookupType('search.v2.UniversalSearchRequest'));
  assert.ok(serverRoot.lookupEnum('entities.Message.Type').values.IMAGE === 5);
  assert.ok(serverRoot.lookupEnum('entities.Message.Type').values.FILE === 3);
});

test('improto.Packet encode/decode roundtrip', () => {
  const bytes = encode('improto.Packet', { cmd: 11021, payloadType: 1, payload: Buffer.from('abc'), cid: 'cid-1' }, serverRoot);
  const d = decode('improto.Packet', bytes, serverRoot);
  assert.equal(d.cmd, 'UNIVERSAL_SEARCH');
  assert.equal(d.cid, 'cid-1');
  assert.equal(d.payload, 'YWJj');
});

test('search.v2.UniversalSearchRequest roundtrip (clientRoot)', () => {
  const bytes = encode('search.v2.UniversalSearchRequest', { header: { query: 'hello', searchSession: 's1', searchContext: { tagName: 'SEARCH_IN_CHAT_SCENE', entityItems: [{ type: 5 }] } } }, clientRoot);
  const d = decode('search.v2.UniversalSearchRequest', bytes, clientRoot);
  assert.equal(d.header.query, 'hello');
  assert.equal(d.header.searchContext.tagName, 'SEARCH_IN_CHAT_SCENE');
  assert.equal(String(d.header.searchContext.entityItems[0].type), 'MESSAGE');
});

test('TEXT content decodes to text', () => {
  const content = encode('entities.TextContent', { text: 'hello from test' }, serverRoot).toString('base64');
  const d = decodeMessageContent({ type: 'TEXT', content });
  assert.equal(d.text, 'hello from test');
  assert.equal(d.type, 'TEXT');
});

test('POST HTML becomes readable with [图片] blocks', () => {
  const html = '<p>你好</p><figure><img src="x" origin-width="5"></figure><p>世界 &amp; hi</p>';
  const out = htmlToText(html);
  assert.equal(out, '你好\n[图片]\n\n世界 & hi');
  assert.ok(!out.includes('<p>'));
});

test('SYSTEM content interpolates template values', () => {
  const content = encode('entities.SystemContent', {
    messageTemplate: '{user} invited {target}',
    contents: { user: 'Alice', target: 'Bob' },
  }, serverRoot).toString('base64');
  assert.equal(decodeMessageContent({ type: 'SYSTEM', content }).text, '[系统] Alice invited Bob');
});

test('CARD content extracts header and jsonCard text', () => {
  const jsonCard = JSON.stringify({ body: { elements: [{
    tag: 'div',
    property: { text: { tag: 'markdown', property: { elements: [
      { tag: 'plain_text', property: { content: 'Build succeeded' } },
    ] } } },
  }] } });
  const content = encode('entities.CardContent', {
    cardHeader: { title: 'Card title' }, jsonCard, richtext: { elements: {} },
  }, serverRoot).toString('base64');
  const text = decodeMessageContent({ type: 'CARD', content }).text;
  assert.ok(text.startsWith('[卡片] Card title'));
  assert.ok(text.includes('Build succeeded'));
});

test('MERGE_FORWARD summarises nested messages', () => {
  const nested = (s) => encode('entities.TextContent', { text: s }, serverRoot);
  const content = encode('entities.MergeForwardContent', {
    messages: [
      { id: 'm1', type: 'TEXT', content: nested('nested hello') },
      { id: 'm2', type: 'TEXT', content: nested('second line') },
    ],
  }, serverRoot).toString('base64');
  assert.equal(decodeMessageContent({ type: 'MERGE_FORWARD', content }).text,
    '[合并转发] 2 条消息\nnested hello\nsecond line');
});

test('FOLDER decodes as FileContent name and size', () => {
  const content = encode('entities.FileContent', { key: 'k', name: 'rrlog', size: 1234, mime: 'application/x-tar' }, serverRoot).toString('base64');
  const d = decodeMessageContent({ type: 'FOLDER', content });
  assert.equal(d.text, '[文件夹] rrlog (1234 bytes)');
  assert.equal(d.media.kind, 'folder');
  assert.equal(d.media.name, 'rrlog');
});

test('DIAGNOSE and SHARE_CALENDAR_EVENT get readable text', () => {
  assert.equal(decodeMessageContent({ type: 'DIAGNOSE', content: '' }).text, '[诊断信息]');
  const content = encode('entities.ShareCalendarEventContent', { calendarEvent: { summary: 'Planning' }, attendeesCount: 2 }, serverRoot).toString('base64');
  assert.equal(decodeMessageContent({ type: 'SHARE_CALENDAR_EVENT', content }).text, '[共享日程] Planning');
});

test('unknown content type gets a placeholder rather than throwing', () => {
  const d = decodeMessageContent({ type: 'MYSTERY', content: 'AA==' });
  assert.equal(d.text, '[MYSTERY]');
});

test('missing content returns empty text', () => {
  const d = decodeMessageContent({ type: 'TEXT', content: '' });
  assert.equal(d.text, '');
});

test('upload helpers use the verified fileType enum and mime guesses', () => {
  assert.equal(FILE_TYPE.FILE, 1);
  assert.equal(FILE_TYPE.IMAGE, 2);
  assert.equal(guessMime('a.png'), 'image/png');
  assert.equal(guessMime('a.txt'), 'text/plain');
});

test('edit plain richText builds a decodable TEXT element', () => {
  const rt = buildPlainRichText('edited text');
  assert.equal(rt.innerText, 'edited text');
  assert.deepEqual(rt.elementIds, ['1']);
  const el = rt.elements.dictionary['1'];
  assert.equal(el.tag, 'TEXT');
  const prop = decode('entities.RichTextElement.TextProperty', Buffer.from(el.property), serverRoot);
  assert.equal(prop.content, 'edited text');
});

test('file download policy 403 becomes a structured policy error', () => {
  const e = parseFileDownloadError(403, JSON.stringify({
    code: 900, err: { code: 321001, type: 3, user_err_message: '由于管理员设定的权限限制，你无法下载，如有疑问，请联系企业管理员' },
  }));
  assert.equal(e.status, 403);
  assert.equal(e.code, 321001);
  assert.equal(e.policyBlocked, true);
  assert.match(e.message, /管理员限制了当前登录方式的文件下载/);
  assert.match(e.message, /desktop_import|download_cookie/);
});

test('non-policy download errors keep their HTTP status and detail', () => {
  const generic = parseFileDownloadError(500, JSON.stringify({ message: 'gateway unavailable' }));
  assert.equal(generic.policyBlocked, false);
  assert.match(generic.message, /HTTP 500/);
  assert.match(generic.message, /gateway unavailable/);
  const plain = parseFileDownloadError(403, 'forbidden');
  assert.equal(plain.policyBlocked, false);
  assert.match(plain.message, /HTTP 403/);
});

console.log(`\n${passed} offline tests passed`);
