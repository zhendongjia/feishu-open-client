// Cookie-authenticated IM file/image upload via Feishu's internal file gateway.
// Reverse-engineered recipe verified 2026-12-26 (from TensorFu/larkdesk image.go +
// the app's fileType enum FILE=1, IMAGE=2, MEDIA=5):
//   POST https://internal-api-lark-file.feishu.cn/uni_api/upload/file
//   multipart: data = {mime,name,size,file_type,mount_point:"im_file"}, file = bytes
//   response: {code:0,file:{file_key,size,name,mime,crypto_method}}
// No app credentials are needed for upload; the returned key is accepted by
// PUT_MESSAGE (type IMAGE for image, type FILE for file) on the cookie gateway.
'use strict';
const UPLOAD_URL = 'https://internal-api-lark-file.feishu.cn/uni_api/upload/file';
const UPLOAD_HEADERS = {
  'user-agent': 'larkdesk/0.1', origin: 'https://www.feishu.cn', referer: 'https://www.feishu.cn/messenger/',
};
const FILE_TYPE = { FILE: 1, IMAGE: 2, MEDIA: 5 };

function guessMime(name = '', fallback = 'application/octet-stream') {
  const ext = String(name).toLowerCase().split('.').pop();
  const map = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
    txt: 'text/plain', json: 'application/json', pdf: 'application/pdf', zip: 'application/zip', mp4: 'video/mp4' };
  return map[ext] || fallback;
}

async function uploadImFile(cookie, buffer, { name = 'file', mime = null, fileType = FILE_TYPE.FILE, fetchImpl = fetch } = {}) {
  if (!cookie) throw new Error('cookie is required for upload');
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('non-empty buffer is required');
  if (!name) throw new Error('name is required');
  const typ = mime || guessMime(name);
  const fd = new FormData();
  fd.append('data', JSON.stringify({ mime: typ, name, size: buffer.length, file_type: fileType, mount_point: 'im_file' }));
  fd.append('file', new Blob([buffer], { type: typ }), name);
  const res = await fetchImpl(UPLOAD_URL, { method: 'POST', headers: { ...UPLOAD_HEADERS, cookie }, body: fd });
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch { throw new Error('upload HTTP ' + res.status + ': non-JSON response ' + text.slice(0, 200)); }
  if (!res.ok || j.code !== 0 || !j.file || !j.file.file_key) throw new Error('upload HTTP ' + res.status + ' code=' + j.code + ' ' + (j.message || j.msg || text.slice(0, 200)));
  return { key: j.file.file_key, name: j.file.name || name, mime: j.file.mime || typ,
    size: Number(j.file.size || buffer.length), crypto_method: j.file.crypto_method || '' };
}

async function uploadImage(cookie, buffer, { name = 'image.png', mime = null, fetchImpl = fetch } = {}) {
  return await uploadImFile(cookie, buffer, { name, mime: mime || guessMime(name, 'image/png'), fileType: FILE_TYPE.IMAGE, fetchImpl });
}
async function uploadFile(cookie, buffer, { name = 'file', mime = null, fetchImpl = fetch } = {}) {
  return await uploadImFile(cookie, buffer, { name, mime: mime || guessMime(name), fileType: FILE_TYPE.FILE, fetchImpl });
}

module.exports = { UPLOAD_URL, FILE_TYPE, guessMime, uploadImFile, uploadImage, uploadFile };
