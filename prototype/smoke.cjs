// Offline smoke test: encode a synthetic GetChatMessagesRequest, wrap it in
// improto.Packet as the old JS gateway does, then decode both back.
// NOTE: chatId below is synthetic; no real conversation ID is embedded.
'use strict';
const { encode, decode, encodePacket, decodePacket } = require('./codec.cjs');

const sample = {
  chatId: '0123456789012345678',
  scene: 4,            // NEXT_PAGE
  count: 10,
  position: 262,
  strategy: 3,         // SYNC_SERVER_DATA
  redundancyCount: 0,
  subscribChatEvent: false,
  needResponse: true,
};
const req = encode('im.v1.GetChatMessagesRequest', sample);
console.log('GetChatMessagesRequest bytes:', req.length);
console.log(req.toString('hex'));
console.log('decoded:', JSON.stringify(decode('im.v1.GetChatMessagesRequest', req)));

// Old JS gateway's wrapping (ws-client.clean.js:762-769): cmd + payloadType=1 + payload + cid.
// This is only an encoding demonstration for the im.v1 message schema. It is NOT wire evidence:
// the 1020 number is also feed.PULL_FEED_GROUPS, and a sampled GET_CHAT_MESSAGES call was served
// from the local DB without a gateway request (REPORT.md 5.8).
const pkt = encodePacket({ cmd: 1020, payloadType: 1, payload: req, cid: 'testsynthe' });
console.log('improto.Packet bytes:', pkt.length);
console.log(pkt.toString('hex'));
const dec = decodePacket(pkt);
console.log('decoded packet fields:', JSON.stringify({ ...dec, payload: '<' + dec.payload + '>' }).slice(0, 800));

// Sanity: unknown-field preservation / round-trip is not tested; this only validates
// that the copied descriptors are sufficient to build the request.
const rt = decode('im.v1.GetChatMessagesRequest', Buffer.from(dec.payload, 'base64'));
console.log('roundtrip:', JSON.stringify(rt));
