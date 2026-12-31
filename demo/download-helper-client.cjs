// Client for the optional cross-machine official-client download helper
// (demo/download-helper.cjs). The helper keeps the official desktop cookie on its own
// machine and exposes only a bearer-token-protected GET /api/file endpoint.
'use strict';

const HELPER_MARKER = 'official-desktop';

function makeError(message, fields = {}) {
  const err = new Error(message);
  Object.assign(err, fields);
  return err;
}

function helperError(status, text) {
  let j = null;
  try { j = JSON.parse(text); } catch {}
  const detail = j ? String(j.user_err_message || j.error || j.message || '').slice(0, 300) : '';
  const err = makeError('remote official-client download failed HTTP ' + status + (detail ? ': ' + detail : ''), {
    status,
    rawBody: text,
  });
  if (j) {
    if (j.code !== undefined && j.code !== null) err.code = j.code;
    if (j.status !== undefined && j.status !== null) err.upstreamStatus = j.status;
    err.userMessage = String(j.user_err_message || '');
    err.policyBlocked = status === 403 && (Number(j.code) === 321001 || !!j.policy_blocked);
  }
  return err;
}

async function downloadFileFromHelper(chatId, messageId, {
  helperUrl = '', token = '', timeoutMs = 120000, fetchImpl = fetch,
} = {}) {
  const base = String(helperUrl || '').replace(/\/+$/, '');
  if (!base) {
    throw makeError('remote download helper is not configured', { status: 500, code: 'HELPER_NOT_CONFIGURED' });
  }
  const url = new URL(base + '/api/file');
  url.searchParams.set('chat_id', chatId);
  url.searchParams.set('message_id', messageId);
  const headers = { accept: '*/*' };
  if (token) headers.authorization = 'Bearer ' + token;
  const ms = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 120000;
  let r;
  try {
    r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(ms) });
  } catch (e) {
    throw makeError('remote download helper unreachable: ' + (e && e.message ? e.message : String(e)), {
      status: 502, code: 'HELPER_UNREACHABLE',
    });
  }
  const ct = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  // Success is identified by the helper's explicit marker, not by Content-Type:
  // a legitimate chat attachment can itself be application/json.
  const isHelperFile = r.ok && r.headers.get('x-feishu-download-helper') === HELPER_MARKER;
  if (!isHelperFile) {
    const text = Buffer.from(await r.arrayBuffer()).toString('utf8').slice(0, 4000);
    if (r.ok) {
      throw makeError('remote download helper returned an unexpected response without its file marker', {
        status: 502, code: 'HELPER_BAD_RESPONSE', rawBody: text,
      });
    }
    throw helperError(r.status, text);
  }
  const buf = Buffer.from(await r.arrayBuffer());
  let name = '';
  try { name = decodeURIComponent(r.headers.get('x-feishu-file-name') || ''); } catch {}
  return {
    buffer: buf,
    mime: r.headers.get('x-feishu-file-mime') || r.headers.get('content-type') || 'application/octet-stream',
    contentType: ct,
    size: buf.length,
    name: name || (messageId + '.bin'),
    fsUnit: '',
  };
}

module.exports = { downloadFileFromHelper, HELPER_MARKER };
