// Full-resolution image download for Feishu 8.12 message images.
// Verified: ImageSetV2.imageKey + s1-imfile.feishucdn.com URL; body is AES-256-GCM
// ciphertext with the 16-byte tag appended. imageV2.crypto.secret(32)/nonce(12).
'use strict';
const nodeCrypto = require('node:crypto');
const { decode, serverRoot } = require('./codec.cjs');

const BASES = [
  'https://s1-imfile.feishucdn.com/static-resource/image/',
  'https://s3-imfile.feishucdn.com/static-resource/image/',
];

function sniffImage(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 4).toString('hex') === '89504e47') return 'image/png';
  if (b.length >= 12 && b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (b.length >= 6 && (b.subarray(0, 6).toString() === 'GIF87a' || b.subarray(0, 6).toString() === 'GIF89a')) return 'image/gif';
  return 'application/octet-stream';
}

function decryptImageBytes(buf, cryptoInfo) {
  if (!cryptoInfo || !cryptoInfo.cipher) return buf; // maybe plain
  const cp = cryptoInfo.cipher;
  const secret = Buffer.from(cp.secret || '', 'base64');
  const nonce = Buffer.from(cp.nonce || '', 'base64');
  const tag = buf.subarray(-16);
  const data = buf.subarray(0, -16);
  const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', secret, nonce);
  decipher.setAuthTag(tag);
  const aad = cp.additionalData ? Buffer.from(cp.additionalData, 'base64') : null;
  if (aad && aad.length) decipher.setAAD(aad);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/** @param {object} message decoded entities.Message (content = base64 bytes) */
async function downloadImageMessage(message, { fetchImpl = fetch, maxBytes = 60 * 1024 * 1024 } = {}) {
  const decoded = decode('entities.ImageContent', Buffer.from(message.content, 'base64'), serverRoot);
  const v = decoded.imageV2;
  if (!v || !v.imageKey) throw new Error('no ImageSetV2.imageKey');
  let res, lastErr;
  for (const base of BASES) {
    try {
      res = await fetchImpl(base + v.imageKey);
      if (res.ok) break;
      lastErr = new Error('HTTP ' + res.status);
    } catch (e) { lastErr = e; }
  }
  if (!res || !res.ok) throw lastErr || new Error('image download failed');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error('image too large');
  const ct = buf.length ? buf : Buffer.alloc(0);
  let plain;
  const ctType = v.crypto && v.crypto.type;
  if (ctType === 'AES_256_GCM' || ctType === 1) plain = decryptImageBytes(ct, v.crypto);
  else plain = ct;
  return { buffer: plain, mime: sniffImage(plain), contentType: ctType || '', cipherBytes: ct.length, width: (v.images || []).find(x => x.type === 'ORIGIN')?.attribute?.width || 0, height: (v.images || []).find(x => x.type === 'ORIGIN')?.attribute?.height || 0 };
}

/**
 * Download a STICKER image via StickerContent.key from the same image CDN bases.
 * Verified: key v3_0016n_... → static-resource/image/<key> returns a 147234-byte PNG.
 */
async function downloadStickerMessage(message, { fetchImpl = fetch, maxBytes = 20 * 1024 * 1024 } = {}) {
  const decoded = decode('entities.StickerContent', Buffer.from(message.content, 'base64'), serverRoot);
  const key = decoded.key || '';
  if (!key) throw new Error('no StickerContent.key');
  let res, lastErr;
  for (const base of BASES) {
    try { res = await fetchImpl(base + key); if (res.ok) break; lastErr = new Error('HTTP ' + res.status); }
    catch (e) { lastErr = e; }
  }
  if (!res || !res.ok) throw lastErr || new Error('sticker download failed');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error('sticker too large');
  return { buffer: buf, mime: sniffImage(buf), width: Number(decoded.width || 0), height: Number(decoded.height || 0), cipherBytes: buf.length };
}

/**
 * Download a FILE message's original bytes.
 * Verified URL shape from historical logs:
 *   /uni_api/download/file?data=<encodeURIComponent(JSON)>
 * with {src:{scene_type:1,im_ext:{chat_id:"0"},entity_id:<messageId>},ext:{},file_key}.
 * ext must be {} (watermark_scene:IM in ext returned 400 for this message).
 */
async function downloadFileMessage(message, { cookie = '', fetchImpl = fetch, maxBytes = 100 * 1024 * 1024 } = {}) {
  const f = decode('entities.FileContent', Buffer.from(message.content, 'base64'), serverRoot);
  if (!f.key) throw new Error('not a file message (no FileContent.key)');
  const { url, headers } = buildFileDownloadRequest(message, cookie);
  const res = await fetchImpl(url, { headers });
  const ct = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (!res.ok || ct === 'application/json') {
    const t = Buffer.from(await res.arrayBuffer()).toString('utf8').slice(0, 2000);
    throw parseFileDownloadError(res.status, t);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error('file too large');
  return { buffer: buf, mime: f.mime || ct || 'application/octet-stream', contentType: ct, size: buf.length, name: f.name || '', fsUnit: f.fsUnit || '' };
}

// Turn a file-download response into a structured error. Independent QR sessions in this
// tenant receive HTTP 403 with err.code 321001 ("NO_AUTHORITY_FROM_POLICY") and an admin-policy
// message; surface that as a policy block rather than an opaque HTTP error.
function parseFileDownloadError(status, text) {
  let code = null, userMessage = '', message = '';
  try {
    const j = JSON.parse(text);
    const e = j && j.err && typeof j.err === 'object' ? j.err : {};
    code = e.code !== undefined ? e.code : (j && j.code !== undefined ? j.code : null);
    userMessage = String(e.user_err_message || '');
    message = String(j && (j.message || j.msg) || '');
  } catch {}
  const detail = message || userMessage;
  const policyBlocked = status === 403 && (Number(code) === 321001 || /权限限制/.test(userMessage || detail));
  const err = new Error(policyBlocked
    ? '管理员限制了当前登录方式的文件下载（HTTP 403 / 321001）。请改用官方飞书桌面登录态导入（desktop_import）或 download_cookie 回退；独立二维码会话无法下载原始文件。'
    : ('file download failed HTTP ' + status + (detail ? ': ' + detail : '')));
  err.status = status;
  if (code !== null) err.code = code;
  err.policyBlocked = policyBlocked;
  err.userMessage = userMessage || detail;
  err.rawBody = text;
  return err;
}

function buildFileDownloadRequest(message, cookie = '') {
  const f = decode('entities.FileContent', Buffer.from(message.content, 'base64'), serverRoot);
  if (!f.key) throw new Error('not a file message (no FileContent.key)');
  const data = JSON.stringify({
    src: { scene_type: 1, im_ext: { chat_id: '0' }, entity_id: String(message.id) },
    ext: {}, file_key: f.key,
  });
  const url = 'https://internal-api-lark-file.feishu.cn/uni_api/download/file?data=' + encodeURIComponent(data);
  const headers = {
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.7727.149 Safari/537.36 Lark/8.12.7',
    'referer': 'https://www.feishu.cn/', 'accept': '*/*',
  };
  if (cookie) headers.cookie = cookie;
  return { url, headers };
}

module.exports = { downloadImageMessage, downloadStickerMessage, downloadFileMessage, buildFileDownloadRequest, sniffImage, decryptImageBytes, parseFileDownloadError };
