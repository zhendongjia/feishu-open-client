// Feishu 8.12 msg-frontier WebSocket client (push messages).
// Verified against the logged 8.12.15 ws/v2 query: ticket fetched from login.feishu.cn +
// access_key = md5("2" + larkit webAppKey + deviceId + salt), plus the desktop-shaped params.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const EventEmitter = require('node:events');
const WebSocket = require('ws');
const { encode, decode, serverRoot } = require('./codec.cjs');

const WEB_APP_KEY = '5f45da0e6c7a17dcba80494ef0ab9b21';
const ACCESS_KEY_SALT = 'f8a69f1719916z';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.7727.149 Safari/537.36 Lark/8.12.7';
const TICKET_URL = 'https://login.feishu.cn/suite/passport/frontier_ticket/';

function parseCookie(cookie) {
  const out = {};
  for (const part of String(cookie || '').split(';')) {
    const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

class FrontierClient extends EventEmitter {
  constructor({ cookie, deviceId, userAgent = DEFAULT_UA }) {
    super();
    const c = parseCookie(cookie);
    this.cookie = cookie;
    this.cookies = c;
    this.deviceId = c.passport_web_did || deviceId || '';
    this.userAgent = userAgent;
    this.ws = null;
    this.connected = false;
    this.closed = false;
  }

  async connect(timeout = 20000) {
    if (this.connected) return this;
    if (!this.deviceId) throw new Error('no device id for frontier');
    const cookie = this.cookies.passport_web_did ? this.cookie : (this.cookie + '; passport_web_did=' + this.deviceId);
    const tr = await fetch(TICKET_URL + '?local_device_id=' + encodeURIComponent(this.deviceId), {
      headers: { Accept: 'application/json, text/plain, */*', Cookie: cookie, 'User-Agent': this.userAgent },
    });
    const tj = await tr.json();
    const ticket = tj.ticket || '';
    if (!ticket) throw new Error('frontier ticket missing HTTP ' + tr.status);
    // The ticket endpoint issues its own device id. Web sessions already have it in
    // `passport_web_did`, but desktop-imported sessions have a random auth.deviceId;
    // signing with that random id makes the WS handshake fail with HTTP 401.
    const frontierDeviceId = tj.device_id ? String(tj.device_id) : this.deviceId;
    const accessKey = crypto.createHash('md5').update('2' + WEB_APP_KEY + frontierDeviceId + ACCESS_KEY_SALT, 'utf8').digest('hex');
    const query = {
      access_key: accessKey, aid: '1', ticket, device_id: frontierDeviceId, fpid: '2', accept_encoding: 'gzip',
      request_id: crypto.randomUUID().toUpperCase(),
      sdk_version: '8.12.15', version_code: '8.12.15', type: 'sdk_main',
      platform: 'windows', device_platform: 'windows', terminal_type: '1', device_model: '20KN000VCD',
      lark_version: '8.12.7', net_status: '5', lark_env: 'online',
    };
    const ws = new WebSocket('wss://msg-frontier.feishu.cn/ws/v2?' + new URLSearchParams(query), {
      headers: { Cookie: cookie, Origin: 'https://www.feishu.cn', 'User-Agent': this.userAgent },
    });
    this.ws = ws;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('frontier WS handshake timeout')), timeout);
      ws.once('open', () => { clearTimeout(timer); this.connected = true; resolve(); });
      ws.once('error', e => { clearTimeout(timer); reject(e); });
      ws.once('unexpected-response', (req, res) => { clearTimeout(timer); reject(new Error('frontier WS HTTP ' + res.statusCode)); });
    });
    ws.on('message', data => this._onData(data));
    ws.on('close', (code, reason) => { this.connected = false; this.closed = true; this.emit('close', code, reason && reason.toString()); });
    ws.on('error', err => this.emit('error', err));
    this.emit('open');
    return this;
  }

  _onData(data) {
    let buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    try {
      if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
      const frame = decode('frame.Frame', buf, serverRoot);
      const packet = decode('improto.Packet', Buffer.from(frame.payload || '', 'base64'), serverRoot);
      const cmd = String(packet.cmd);
      if (packet.sid) this._sendAck(packet.sid);
      this.emit('packet', { cmd, packet, frame });
      if (cmd === 'PUSH_MESSAGES' || cmd === 6) {
        const req = decode('messages.PushMessagesRequest', Buffer.from(packet.payload || '', 'base64'), serverRoot);
        this.emit('pushMessages', req.messages || {});
      }
    } catch (e) {
      this.emit('decodeError', e);
    }
  }

  close() { try { if (this.ws) this.ws.close(); } catch {} this.closed = true; }

  /** Ack a server push (cmd=1) so Frontier does not retransmit the same packet. */
  _sendAck(sid) {
    try {
      const now = Date.now();
      const packet = encode('improto.Packet', { cmd: 1, sid, payloadType: 1 }, serverRoot);
      const frame = encode('frame.Frame', {
        seqid: String(now), logid: String(now), service: 1, method: 1,
        headers: [{ key: 'x-request-time', value: `${now}000` }],
        payloadType: 'pb', payload: packet,
      }, serverRoot);
      this.ws.send(frame);
    } catch {}
  }
}

module.exports = { FrontierClient, parseCookie };
