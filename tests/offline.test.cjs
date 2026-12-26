#!/usr/bin/env node
// Offline, credential-free regression tests. Run: npm test
'use strict';
const assert = require('node:assert/strict');
const { encode, decode, serverRoot, clientRoot } = require('../prototype/codec.cjs');
const { decodeMessageContent, htmlToText } = require('../prototype/content.cjs');
const { FILE_TYPE, guessMime } = require('../prototype/upload.cjs');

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

console.log(`\n${passed} offline tests passed`);
